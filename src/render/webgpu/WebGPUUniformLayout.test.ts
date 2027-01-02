/**
 * The uniform bytes the uploader writes, read back through the layout of the
 * shader's own `Uniforms` struct. A field that is added to a struct, moved or
 * packed in another order fails here; nothing in the shader compiler or in
 * WebGPU validation would notice, because every byte is a valid number.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  WebGPUStateUploader,
  INPUT_DECODE_OFFSETS,
  COLOR_PIPELINE_OFFSETS,
  DIAGNOSTICS_OFFSETS,
} from './WebGPUStateUploader';
import type { WGPUDevice } from './WebGPUTypes';
import { createDefaultInternalState } from '../ShaderStateTypes';
import type { InternalShaderState } from '../ShaderStateTypes';
import type { StageId } from '../ShaderStage';
import inputDecodeSrc from './shaders/input_decode.wgsl?raw';
import linearizeSrc from './shaders/linearize.wgsl?raw';
import colorPipelineSrc from './shaders/color_pipeline.wgsl?raw';
import diagnosticsSrc from './shaders/diagnostics.wgsl?raw';
import compositingSrc from './shaders/compositing.wgsl?raw';

interface Field {
  name: string;
  type: string;
  offset: number;
}

/** Size, alignment and component count of the WGSL types these structs use (WGSL spec, 14.4.1). */
const WGSL_TYPES: Record<string, { align: number; size: number; components: number }> = {
  i32: { align: 4, size: 4, components: 1 },
  u32: { align: 4, size: 4, components: 1 },
  f32: { align: 4, size: 4, components: 1 },
  vec2f: { align: 8, size: 8, components: 2 },
  vec3f: { align: 16, size: 12, components: 3 },
  vec4f: { align: 16, size: 16, components: 4 },
  vec4i: { align: 16, size: 16, components: 4 },
};

function parseUniforms(source: string): { fields: Field[]; size: number } {
  const body = /struct Uniforms \{([\s\S]*?)\n\}/.exec(source)![1]!.replace(/\/\/.*$/gm, '');
  const fields: Field[] = [];
  let offset = 0;
  for (const [, name, type] of body.matchAll(/(\w+)\s*:\s*(\w+)\s*,/g)) {
    const layout = WGSL_TYPES[type!];
    if (!layout) throw new Error(`Unknown WGSL type ${type} of ${name}`);
    offset = Math.ceil(offset / layout.align) * layout.align;
    fields.push({ name: name!, type: type!, offset });
    offset += layout.size;
  }
  return { fields, size: Math.ceil(offset / 16) * 16 };
}

function pack(stageId: StageId, state: InternalShaderState): DataView {
  const writeBuffer = vi.fn();
  const device = { createBuffer: () => ({ destroy: vi.fn() }), queue: { writeBuffer } } as unknown as WGPUDevice;
  const uploader = new WebGPUStateUploader();
  uploader.setResolution(1921, 1081);
  uploader.uploadStageUniforms(device, stageId, state);
  const data = writeBuffer.mock.calls[0]![2] as Uint8Array;
  return new DataView(data.buffer, data.byteOffset, data.byteLength);
}

function readField(view: DataView, field: Field): number[] {
  return Array.from({ length: WGSL_TYPES[field.type]!.components }, (_, i) => {
    const offset = field.offset + i * 4;
    if (field.type === 'u32') return view.getUint32(offset, true);
    return field.type.endsWith('i') || field.type === 'i32'
      ? view.getInt32(offset, true)
      : view.getFloat32(offset, true);
  });
}

/** A state where every field the stages read has a value of its own. */
function distinctState(): InternalShaderState {
  return {
    ...createDefaultInternalState(),
    texelSize: [0.125, 0.0625],
    // input decode
    deinterlaceEnabled: true,
    deinterlaceMethod: 2,
    deinterlaceFieldOrder: 1,
    perspectiveEnabled: true,
    perspectiveQuality: 1,
    perspectiveInvH: new Float32Array([11, 12, 13, 14, 15, 16, 17, 18, 19]),
    sphericalEnabled: true,
    sphericalFov: 1.5,
    sphericalAspect: 1.75,
    sphericalYaw: 0.25,
    sphericalPitch: -0.5,
    channelSwizzle: [3, 2, 1, 5],
    premultMode: 2,
    // linearize
    linearizeLogType: 3,
    linearizeSRGB2linear: true,
    linearizeRec709ToLinear: true,
    linearizeFileGamma: 2.25,
    linearizeInputTransfer: 7,
    linearizeAlphaType: 4,
    // color pipeline
    colorWheelsEnabled: true,
    wheelLift: [21, 22, 23, 24],
    wheelGamma: [25, 26, 27, 28],
    wheelGain: [29, 30, 31, 32],
    cdlEnabled: true,
    cdlColorspace: 1,
    cdlSaturation: 1.125,
    cdlSlope: [41, 42, 43],
    cdlOffset: [44, 45, 46],
    cdlPower: [47, 48, 49],
    hslQualifierEnabled: true,
    hslInvert: true,
    hslMattePreview: true,
    hslHueCenter: 51,
    hslHueWidth: 52,
    hslHueSoftness: 53,
    hslSatCenter: 54,
    hslSatWidth: 55,
    hslSatSoftness: 56,
    hslLumCenter: 57,
    hslLumWidth: 58,
    hslLumSoftness: 59,
    hslCorrHueShift: 60,
    hslCorrSatScale: 61,
    hslCorrLumScale: 62,
    filmEnabled: true,
    filmIntensity: 63,
    filmSaturation: 64,
    filmGrainIntensity: 65,
    filmGrainSeed: 66,
    inputPrimariesEnabled: true,
    inputPrimariesMatrix: new Float32Array([71, 72, 73, 74, 75, 76, 77, 78, 79]),
    fileLUT3DEnabled: true,
    fileLUT3DIntensity: 81,
    fileLUT3DSize: 82,
    fileLUT3DDomainMin: [83, 84, 85],
    fileLUT3DDomainMax: [86, 87, 88],
    lut3DEnabled: true,
    lut3DIntensity: 91,
    lut3DSize: 92,
    lookLUT3DDomainMin: [93, 94, 95],
    lookLUT3DDomainMax: [96, 97, 98],
    // diagnostics
    channelModeCode: 5,
    falseColorEnabled: true,
    contourEnabled: true,
    contourDesaturate: true,
    ditherMode: 1,
    quantizeBits: 10,
    zebraEnabled: true,
    zebraHighEnabled: true,
    zebraLowEnabled: true,
    zebraHighThreshold: 0.75,
    zebraLowThreshold: 0.1875,
    zebraTime: 101,
    contourLevels: 20,
    contourLineColor: [0.5, 0.625, 0.875],
    // compositing
    bgPatternCode: 3,
    bgCheckerSize: 16,
    bgColor1: [0.375, 0.4375, 0.6875],
    bgColor2: [0.8125, 0.9375, 0.3125],
  };
}

/** Shader fields whose name in the state is another one. */
function expectedValue(name: string, state: InternalShaderState): unknown {
  const row = /^(\w+)_row(\d)$/.exec(name);
  if (row) {
    const matrix = state[row[1] as 'perspectiveInvH' | 'inputPrimariesMatrix'];
    const start = Number(row[2]) * 3;
    return [...matrix.slice(start, start + 3), 0];
  }
  switch (name) {
    case 'resolution':
      return [1921, 1081];
    case 'filmEmulationEnabled':
      return state.filmEnabled;
    case 'lookLUT3DEnabled':
      return state.lut3DEnabled;
    case 'lookLUT3DIntensity':
      return state.lut3DIntensity;
    case 'lookLUT3DSize':
      return state.lut3DSize;
    case 'logType':
    case 'sRGB2linear':
    case 'rec709ToLinear':
    case 'fileGamma':
    case 'inputTransfer':
    case 'alphaType':
      return state[`linearize${name[0]!.toUpperCase()}${name.slice(1)}` as 'linearizeLogType' | 'linearizeSRGB2linear'];
    default:
      return state[name as keyof InternalShaderState];
  }
}

const STAGES: [StageId, string, Record<string, number> | null][] = [
  ['inputDecode', inputDecodeSrc, INPUT_DECODE_OFFSETS],
  ['linearize', linearizeSrc, null],
  ['colorPipeline', colorPipelineSrc, COLOR_PIPELINE_OFFSETS],
  ['diagnostics', diagnosticsSrc, DIAGNOSTICS_OFFSETS],
  ['compositing', compositingSrc, null],
];

describe('WebGPU uniform layout', () => {
  it.each(STAGES)('WGPU-UL-001: %s gets every uniform where its shader reads it', (stageId, source) => {
    const state = distinctState();
    const view = pack(stageId, state);
    const { fields } = parseUniforms(source);

    for (const field of fields) {
      const actual = readField(view, field);
      if (field.name.startsWith('_pad')) {
        expect(actual, field.name).toEqual(actual.map(() => 0));
        continue;
      }
      const value = expectedValue(field.name, state);
      const expected = (Array.isArray(value) ? value : [value]).map(Number);
      while (expected.length < actual.length) expected.push(0);
      expect(actual, field.name).toEqual(expected);
    }
  });

  it.each(STAGES)('WGPU-UL-002: %s writes nothing past the end of the struct', (stageId, source) => {
    const view = pack(stageId, distinctState());
    const { size } = parseUniforms(source);
    for (let offset = size; offset < view.byteLength; offset += 4) {
      expect(view.getUint32(offset, true), `byte ${offset}`).toBe(0);
    }
  });

  it.each(STAGES.filter(([, , offsets]) => offsets))(
    'WGPU-UL-003: the exported offsets of %s are those of the struct',
    (_stageId, source, offsets) => {
      const { fields } = parseUniforms(source);
      const expected: Record<string, number> = {};
      for (const { name, offset } of fields) {
        if (name.startsWith('_pad') || /_row[12]$/.test(name)) continue;
        expected[name.replace(/_row0$/, '')] = offset;
      }
      expect(offsets).toEqual(expected);
    },
  );
});
