/**
 * Luminance of one RGB reading in cd/m², from the signal it is encoded with.
 *
 * Working values use 1.0 = HDR reference white (203 cd/m², ITU-R BT.2408), the same
 * scale as the viewer shader and the scopes.
 */

import type { ColorPrimaries, IPImage } from '../core/image/Image';
import {
  HDR_REFERENCE_WHITE_NITS,
  OUTPUT_ENCODING_HLG,
  OUTPUT_ENCODING_LINEAR,
  OUTPUT_ENCODING_PQ,
  type OutputEncodingCode,
} from '../config/RenderConfig';
import { srgbToLinear } from '../formats/GainMapMetadata';
import { CHROMATICITIES, rgbToXYZMatrix, type Chromaticities } from './ColorPrimariesMath';
import { hlgDecode, pqDecode, smpte240mDecode } from './TransferFunctions';

export type SignalTransfer = 'linear' | 'srgb' | 'pq' | 'hlg' | 'smpte240m';

export interface SignalEncoding {
  transfer: SignalTransfer;
  /** Primaries of the signal: a name, or xy chromaticities. Default BT.709. */
  primaries?: ColorPrimaries | Chromaticities;
}

const PQ_PEAK_NITS = 10000;
/** BT.2100 HLG display peak; its OOTF has gamma 1.2 there. */
const HLG_PEAK_NITS = 1000;
/** Below this scene luminance the viewer shader replaces the OOTF by a line (hlgToLinear). */
const HLG_OOTF_THRESHOLD = 0.01;

/** sRGB curve, continued above 1 and mirrored below 0 as extended-range canvases do. */
function extendedSRGBToLinear(v: number): number {
  return Math.sign(v) * srgbToLinear(Math.abs(v));
}

function luminanceWeights(primaries: ColorPrimaries | Chromaticities = 'bt709'): [number, number, number] {
  const xy = typeof primaries === 'string' ? CHROMATICITIES[primaries] : primaries;
  const m = rgbToXYZMatrix(xy) ?? rgbToXYZMatrix(CHROMATICITIES.bt709)!;
  return [m[3], m[4], m[5]];
}

/** Luminance in cd/m² of an RGB signal. Negative light counts as none. */
export function signalToNits(r: number, g: number, b: number, encoding: SignalEncoding): number {
  const [kr, kg, kb] = luminanceWeights(encoding.primaries);
  const luminance = (decode: (v: number) => number): number =>
    Math.max(kr * decode(r) + kg * decode(g) + kb * decode(b), 0);

  switch (encoding.transfer) {
    case 'pq':
      return luminance(pqDecode) * PQ_PEAK_NITS;
    case 'hlg': {
      const scene = luminance(hlgDecode);
      const gain = scene < HLG_OOTF_THRESHOLD ? scene * Math.pow(HLG_OOTF_THRESHOLD, 0.2 - 1) : Math.pow(scene, 0.2);
      return scene * gain * HLG_PEAK_NITS;
    }
    case 'smpte240m':
      return luminance(smpte240mDecode) * HDR_REFERENCE_WHITE_NITS;
    case 'srgb':
      return luminance(extendedSRGBToLinear) * HDR_REFERENCE_WHITE_NITS;
    default:
      return luminance((v) => v) * HDR_REFERENCE_WHITE_NITS;
  }
}

/** Signal of the pixels the viewer shows, from the encoding its shader wrote. */
export function encodingOfOutput(code: OutputEncodingCode): SignalEncoding {
  if (code === OUTPUT_ENCODING_LINEAR) return { transfer: 'linear' };
  if (code === OUTPUT_ENCODING_PQ) return { transfer: 'pq', primaries: 'bt2020' };
  if (code === OUTPUT_ENCODING_HLG) return { transfer: 'hlg', primaries: 'bt2020' };
  // SDR and extended-range canvases are both read by the browser with the sRGB curve,
  // whichever display transfer the viewer applied before.
  return { transfer: 'srgb' };
}

/** Signal of the pixels of a source image, from its metadata. */
export function encodingOfImage(image: Pick<IPImage, 'metadata' | 'dataType'>): SignalEncoding {
  const { transferFunction, colorPrimaries, chromaticities } = image.metadata;
  return {
    // Untagged float pixels are linear light, untagged integer ones are display code values
    transfer: transferFunction ?? (image.dataType === 'float32' ? 'linear' : 'srgb'),
    primaries: colorPrimaries ?? chromaticities,
  };
}
