/**
 * EXRHTCodec - HTJ2K (High-Throughput JPEG 2000) compression of OpenEXR 3.4.
 *
 * A chunk is a small header followed by one HTJ2K codestream, in which every
 * channel is a component. The header maps the components to the channels of the
 * file, because R, G and B come first to share a color transform:
 *
 *   uint16 "HT", uint32 size of the rest of the header,
 *   uint16 number of channels, uint16 channel index per component (big endian)
 *
 * The codestream is decoded by OpenJPH, the WASM module that JPEG 2000 files use
 * as well. That module returns 16 bits per sample, enough for HALF channels.
 * FLOAT and UINT channels come out as zeros; `unreadableHTChannels()` tells
 * which ones, so that the decoder can refuse to show them.
 */

import { DecoderError } from '../core/errors';
import { blockRowOffsets, EXRPixelType, type BlockContext } from './EXRBlockLayout';
import { getOpenJPH, sampleIndexOf } from './JP2WasmCodecs';

const HT_MAGIC = 0x4854; // "HT"

interface HTChunk {
  /** Index of the channel in the file for each component of the codestream */
  channelOfComponent: number[];
  codestream: Uint8Array;
}

function parseChunk(packed: Uint8Array, channelCount: number): HTChunk {
  const view = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
  const fail = (what: string) => new DecoderError('EXR', `HTJ2K: ${what}`);

  if (packed.length < 8 || view.getUint16(0) !== HT_MAGIC) throw fail('missing chunk header');
  const codestreamStart = 6 + view.getUint32(2);
  const count = view.getUint16(6);
  if (count !== channelCount) throw fail(`${count} components for ${channelCount} channels`);
  if (codestreamStart < 8 + count * 2 || codestreamStart >= packed.length) throw fail('bad chunk header size');

  const channelOfComponent = Array.from({ length: count }, (_, i) => view.getUint16(8 + i * 2));
  if (new Set(channelOfComponent).size !== count || channelOfComponent.some((c) => c >= count)) {
    throw fail('bad channel map');
  }
  return { channelOfComponent, codestream: packed.subarray(codestreamStart) };
}

/** The channels among `names` whose samples this codec cannot return. */
export function unreadableHTChannels(
  channels: readonly { name: string; pixelType: EXRPixelType }[],
  names: Iterable<string>,
): string[] {
  const wanted = new Set(names);
  return channels.filter((ch) => wanted.has(ch.name) && ch.pixelType !== EXRPixelType.HALF).map((ch) => ch.name);
}

export async function decompressHT(
  packed: Uint8Array,
  uncompressedSize: number,
  ctx: BlockContext,
): Promise<Uint8Array> {
  const { channelOfComponent, codestream } = parseChunk(packed, ctx.channels.length);
  if (ctx.channels.some((ch) => ch.xSampling !== 1 || ch.ySampling !== 1)) {
    throw new DecoderError('EXR', 'HTJ2K: subsampled channels are not supported');
  }

  const { module, output } = await getOpenJPH();
  if (!module.HTJ2KDecoder) throw new DecoderError('EXR', 'HTJ2K: the OpenJPH module has no decoder');

  output.lastError = '';
  const decoder = new module.HTJ2KDecoder();
  try {
    decoder.getEncodedBuffer(codestream.length).set(codestream);
    decoder.decode();
    const info = decoder.getFrameInfo();
    const decoded = decoder.getDecodedBuffer();
    if (info.width !== ctx.width || info.height !== ctx.numLines || info.componentCount !== ctx.channels.length) {
      throw new DecoderError(
        'EXR',
        output.lastError
          ? `HTJ2K: ${output.lastError}`
          : `HTJ2K: got ${info.width}x${info.height}x${info.componentCount}, ` +
              `expected ${ctx.width}x${ctx.numLines}x${ctx.channels.length}`,
      );
    }
    if (!info.isSigned) {
      // The first component is UINT, and the module clips all others to its range
      throw new DecoderError('EXR', 'HTJ2K: files whose first channel is UINT are not supported');
    }

    // Samples are 16-bit, but lines are spaced for the sample size of the first component
    const samples = new DataView(decoded.buffer, decoded.byteOffset, decoded.byteLength);
    const lineStride = info.width * info.componentCount * Math.ceil(info.bitsPerSample / 8);
    if (decoded.length < lineStride * info.height) {
      throw new DecoderError('EXR', `HTJ2K: got ${decoded.length} bytes, expected ${lineStride * info.height}`);
    }

    const result = new Uint8Array(uncompressedSize);
    const out = new DataView(result.buffer);
    const rowOffsets = blockRowOffsets(ctx);
    channelOfComponent.forEach((channel, component) => {
      if (ctx.channels[channel]?.pixelType !== EXRPixelType.HALF) return;
      for (let y = 0; y < info.height; y++) {
        const { line, slot } = sampleIndexOf(info, component, y);
        let from = line * lineStride + slot * 2;
        let to = rowOffsets[channel]?.[y] ?? 0;
        for (let x = 0; x < info.width; x++) {
          out.setInt16(to, samples.getInt16(from, true), true);
          from += info.componentCount * 2;
          to += 2;
        }
      }
    });
    return result;
  } catch (error) {
    if (error instanceof DecoderError) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw new DecoderError('EXR', `HTJ2K: ${output.lastError || detail}`);
  } finally {
    decoder.delete();
  }
}
