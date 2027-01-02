/**
 * Layers, parts and integer channels in files written by the OpenEXR library.
 */

import { describe, it, expect } from 'vitest';
import { decodeEXR, exrToIPImage, getEXRInfo } from './EXRDecoder';
import { EXR_LAYER_FILES } from '../../test/fixtures/exrLayerReferenceFiles';

const W = 8;
const H = 6;

type FileName = keyof typeof EXR_LAYER_FILES;
type PixelFn = (x: number, y: number) => number;

const load = (name: FileName): ArrayBuffer =>
  Uint8Array.from(atob(EXR_LAYER_FILES[name]), (c) => c.charCodeAt(0)).buffer;

/** Channel number k, as written by the script. */
const ramp =
  (k: number): PixelFn =>
  (x, y) =>
    (x + 1) * (k + 1) + y * 0.25;
const rgba = (k: number) => [ramp(k), ramp(k + 1), ramp(k + 2), ramp(k + 3)];
const xyz = (k: number) => [ramp(k), ramp(k + 1), ramp(k + 2), () => 1];
const grey = (value: PixelFn) => [value, value, value, () => 1];
const ids: PixelFn = (x, y) => x + y * 1000;

/** Decode and compare every pixel with the expected R, G, B and A. */
async function expectImage(name: FileName, layer: string | undefined, expected: PixelFn[]) {
  const result = await decodeEXR(load(name), layer === undefined ? undefined : { layer });
  const want = new Float32Array(W * H * 4);
  for (let i = 0; i < want.length; i++) {
    const pixel = i >> 2;
    want[i] = expected[i % 4]?.(pixel % W, Math.floor(pixel / W)) ?? 0;
  }
  expect([result.width, result.height]).toEqual([W, H]);
  expect(result.data).toEqual(want);
  return result;
}

describe('EXR layers vs files from the OpenEXR library', () => {
  it('EXR-LAYER-001: a file with named layers only opens on its finished image', async () => {
    const result = await expectImage('blender', undefined, rgba(0));
    expect(result.decodedLayer).toBe('ViewLayer.Combined');
    expect(result.isData).toBe(false);
    expect(result.layers?.map((l) => l.name)).toEqual([
      'ViewLayer.Combined',
      'ViewLayer.CryptoObject00',
      'ViewLayer.Depth',
      'ViewLayer.Normal',
    ]);
    await expectImage('blender', 'ViewLayer.Depth', grey(ramp(8)));
    await expectImage('blender', 'ViewLayer.Normal', xyz(9));
  });

  it('EXR-LAYER-002: a depth-only file is shown as grey data', async () => {
    const result = await expectImage('depth', undefined, grey(ramp(0)));
    expect(result.decodedLayer).toBe('Z');
    expect(result.isData).toBe(true);
  });

  it('EXR-LAYER-003: a matte on its own is shown as grey, not as transparency', async () => {
    await expectImage('matte', undefined, grey(ramp(0)));
  });

  it('EXR-LAYER-004: a layer does not mix with the layers below it', async () => {
    await expectImage('nested', 'beauty', rgba(0));
    await expectImage('nested', 'beauty.spec', rgba(4));
  });
});

describe('EXR parts as layers', () => {
  const layers = [
    { name: 'beauty', partIndex: 1, expected: rgba(0), isData: false },
    { name: 'beauty.id', partIndex: 1, expected: grey(ids), isData: true },
    { name: 'depth', partIndex: 0, expected: grey(ramp(20)), isData: true },
    { name: 'diffuse', partIndex: 2, expected: rgba(24), isData: false },
    { name: 'spec', partIndex: 3, expected: rgba(28), isData: false },
    { name: 'tech.N', partIndex: 4, expected: xyz(32), isData: true },
    { name: 'tech.P', partIndex: 4, expected: xyz(35), isData: true },
  ];

  it('EXR-PART-001: lists the layers of every part, the one with the picture first', async () => {
    const list = [(await decodeEXR(load('parts'))).layers, getEXRInfo(load('parts'))?.layers];
    for (const found of list) {
      expect(found?.map(({ name, partIndex }) => ({ name, partIndex }))).toEqual(
        layers.map(({ name, partIndex }) => ({ name, partIndex })),
      );
    }
  });

  it.each(layers)('EXR-PART-002: decodes layer $name', async ({ name, partIndex, expected, isData }) => {
    const result = await expectImage('parts', name, expected);
    expect(result.decodedPartIndex).toBe(partIndex);
    expect(result.isData).toBe(isData);
  });

  it('EXR-PART-003: starts with the first part that holds a picture', async () => {
    const result = await expectImage('parts', undefined, rgba(0));
    expect(result.decodedPartIndex).toBe(1);
    expect(result.decodedLayer).toBe('beauty');
    // The name the layer has inside the part also works
    await expectImage('parts', 'id', grey(ids));
  });

  it('EXR-PART-004: a part chosen by number names the layer it shows', async () => {
    const result = await decodeEXR(load('parts'), { partIndex: 0 });
    expect(result.decodedLayer).toBe('depth');
    expect(result.data[0]).toBe(21);
    expect(exrToIPImage(result).metadata.attributes?.exrDecodedLayer).toBe('depth');
  });
});

describe('EXR integer channels', () => {
  const compressions = ['no', 'rle', 'zip', 'piz', 'pxr24', 'b44', 'dwaa', 'tiled'] as const;

  it.each(compressions)('EXR-UINT-001: reads object IDs as numbers, %s', async (compression) => {
    const result = await expectImage(`ids_${compression}`, 'id', grey(ids));
    expect(result.isData).toBe(true);
  });

  it('EXR-UINT-002: a file with IDs only opens', async () => {
    const result = await expectImage('ids', undefined, grey(ids));
    expect(result.decodedLayer).toBe('id');
  });

  it('EXR-UINT-003: an ID channel does not stop the fast reduced decode of the colours', async () => {
    const reduced = await decodeEXR(load('ids_zip'), { downscale: 2 });
    expect([reduced.width, reduced.height]).toEqual([W / 2, H / 2]);
    // Mean of x = 0, 1 and y = 0, 1 in channel 0
    expect(reduced.data[0]).toBeCloseTo(1.625, 6);

    const reducedIds = await decodeEXR(load('ids_zip'), { downscale: 2, layer: 'id' });
    expect([reducedIds.width, reducedIds.height]).toEqual([W / 2, H / 2]);
    expect(reducedIds.data[0]).toBeCloseTo(500.5, 3);
  });
});
