/**
 * Decoder Registry
 *
 * Central registry for image format decoders.
 * Provides format detection by magic number and decoder dispatch.
 *
 * Detection functions (magic byte checks) are inlined here to avoid
 * statically importing heavy decoder modules. Full decoder modules are
 * lazy-loaded via dynamic import() on first use, so they don't contribute
 * to initial bundle cost.
 */

import type { DPXDecodeOptions } from './DPXDecoder';
import type { CineonDecodeOptions } from './CineonDecoder';
import type { EXRDecodeOptions, EXRLayerInfo } from './EXRDecoder';
import type { JP2DecodeOptions } from './JP2Decoder';
import type { ColorPrimaries } from '../core/image/Image';
import { isIntegerTIFF } from './TIFFTags';
import { isTGAFile, decodeTGA } from './TGADecoder';
import { isSGIFile, decodeSGI } from './SGIDecoder';

/** Built-in format names (autocomplete-friendly) */
export type BuiltinFormatName =
  | 'exr'
  | 'DPX'
  | 'Cineon'
  | 'TIFF'
  | 'tiff-int'
  | 'jpeg-gainmap'
  | 'heic-gainmap'
  | 'avif-gainmap'
  | 'avif'
  | 'raw-preview'
  | 'hdr'
  | 'jxl'
  | 'jp2'
  | 'png16'
  | 'sgi'
  | 'tga';
// Note: 'mxf' is intentionally excluded — MXF is a container format, not a
// still-image format.  Use isMXFFile / parseMXFHeader from MXFDemuxer instead.
/** Format name type: includes built-in names plus any string for plugin formats */
export type FormatName = BuiltinFormatName | (string & {}) | null;

/** Map from format name to its decoder-specific options type.
 *  Extensible via declaration merging for plugins. */
export interface DecoderOptionsMap {
  exr: EXRDecodeOptions;
  DPX: DPXDecodeOptions;
  Cineon: CineonDecodeOptions;
  TIFF: NoDecoderOptions;
  'tiff-int': NoDecoderOptions;
  'jpeg-gainmap': NoDecoderOptions;
  'heic-gainmap': NoDecoderOptions;
  'avif-gainmap': NoDecoderOptions;
  avif: NoDecoderOptions;
  'raw-preview': NoDecoderOptions;
  hdr: NoDecoderOptions;
  jxl: NoDecoderOptions;
  jp2: JP2DecodeOptions;
  png16: NoDecoderOptions;
  sgi: NoDecoderOptions;
  tga: NoDecoderOptions;
}

/** Result returned by FormatDecoder.decode() and detectAndDecode() */
export interface DecodeResult {
  width: number;
  height: number;
  data: Float32Array;
  channels: number;
  colorSpace: string;
  metadata: Record<string, unknown>;
  /** Named source primaries, when the file declares non-BT.709 ones. */
  colorPrimaries?: ColorPrimaries;
  /** Source chromaticities [Rx, Ry, Gx, Gy, Bx, By, Wx, Wy] without a named value. */
  chromaticities?: number[];
  /** Layers of an EXR file, the one shown by default first. */
  layers?: EXRLayerInfo[];
}

/** Options type for decoders that accept no options */
export type NoDecoderOptions = Record<string, never>;

export interface FormatDecoder<TOptions = NoDecoderOptions> {
  formatName: string;
  canDecode(buffer: ArrayBuffer): boolean;
  decode(buffer: ArrayBuffer, options?: TOptions): Promise<DecodeResult>;
}

// =============================================================================
// Inline detection helpers
//
// These are inlined to avoid static imports of heavy decoder modules,
// enabling Vite/Rollup to code-split them into lazy chunks.
// =============================================================================

// --- ISOBMFF box helpers (shared by HEIC, JXL, JP2 detection) ---

function readBoxTypeAt(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  );
}

function findBoxInRange(
  view: DataView,
  type: string,
  start: number,
  end: number,
  isFullBox = false,
): { dataStart: number; dataEnd: number } | null {
  let offset = start;
  while (offset + 8 <= end) {
    const boxSize = view.getUint32(offset);
    if (boxSize < 8 || offset + boxSize > end) break;
    if (readBoxTypeAt(view, offset + 4) === type) {
      const headerSize = isFullBox ? 12 : 8;
      return { dataStart: offset + headerSize, dataEnd: offset + boxSize };
    }
    offset += boxSize;
  }
  return null;
}

// --- EXR detection ---

const EXR_MAGIC = 0x01312f76;

function isEXRFile(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 4) return false;
  return new DataView(buffer).getUint32(0, true) === EXR_MAGIC;
}

// --- DPX detection ---

const DPX_MAGIC_BE = 0x53445058; // "SDPX"
const DPX_MAGIC_LE = 0x58504453; // "XPDS"

function isDPXFile(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 4) return false;
  const magic = new DataView(buffer).getUint32(0, false);
  return magic === DPX_MAGIC_BE || magic === DPX_MAGIC_LE;
}

// --- Cineon detection ---

const CINEON_MAGIC = 0x802a5fd7;

function isCineonFile(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 4) return false;
  return new DataView(buffer).getUint32(0, false) === CINEON_MAGIC;
}

// --- TIFF / Float TIFF detection ---

const TIFF_LE_MARK = 0x4949; // "II"
const TIFF_BE_MARK = 0x4d4d; // "MM"
const TIFF_MAGIC_42 = 42;
const TAG_ID_BITS_PER_SAMPLE = 258;
const TAG_ID_SAMPLE_FORMAT = 339;
const SAMPLE_FMT_FLOAT = 3;

function isTIFFAndFloat(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 8) return false;
  const view = new DataView(buffer);
  const byteOrder = view.getUint16(0, false);
  if (byteOrder !== TIFF_LE_MARK && byteOrder !== TIFF_BE_MARK) return false;
  const le = byteOrder === TIFF_LE_MARK;
  if (view.getUint16(2, le) !== TIFF_MAGIC_42) return false;

  // Parse first IFD to check SampleFormat and BitsPerSample
  const ifdOffset = view.getUint32(4, le);
  if (ifdOffset + 2 > buffer.byteLength) return false;
  const numEntries = view.getUint16(ifdOffset, le);

  let bitsPerSample = 8;
  let sampleFormat = 1; // uint default

  for (let i = 0; i < numEntries; i++) {
    const pos = ifdOffset + 2 + i * 12;
    if (pos + 12 > buffer.byteLength) break;
    const tagId = view.getUint16(pos, le);
    const tagType = view.getUint16(pos + 2, le);

    if (tagId === TAG_ID_BITS_PER_SAMPLE || tagId === TAG_ID_SAMPLE_FORMAT) {
      const count = view.getUint32(pos + 4, le);
      let val: number;
      if (tagType === 3) {
        // SHORT
        if (count <= 2) {
          // Value fits inline in the 4-byte value/offset field
          val = view.getUint16(pos + 8, le);
        } else {
          // Value/offset field contains an offset to the actual values
          const dataOffset = view.getUint32(pos + 8, le);
          if (dataOffset + 2 > buffer.byteLength) continue;
          val = view.getUint16(dataOffset, le);
        }
      } else if (tagType === 4) {
        // LONG
        if (count <= 1) {
          val = view.getUint32(pos + 8, le);
        } else {
          const dataOffset = view.getUint32(pos + 8, le);
          if (dataOffset + 4 > buffer.byteLength) continue;
          val = view.getUint32(dataOffset, le);
        }
      } else {
        continue;
      }
      if (tagId === TAG_ID_BITS_PER_SAMPLE) bitsPerSample = val;
      if (tagId === TAG_ID_SAMPLE_FORMAT) sampleFormat = val;
    }
  }

  // 16-bit half, 32-bit float and 64-bit double are all handled by TIFFFloatDecoder
  return sampleFormat === SAMPLE_FMT_FLOAT && (bitsPerSample === 16 || bitsPerSample === 32 || bitsPerSample === 64);
}

// --- 16-bit PNG detection ---

/**
 * True for PNGs whose IHDR declares 16 bits per sample. 8-bit (and lower)
 * PNGs are deliberately not claimed: they keep the browser-native path.
 */
function isPNG16(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 33) return false;
  const view = new DataView(buffer);
  return (
    view.getUint32(0) === 0x89504e47 &&
    view.getUint32(4) === 0x0d0a1a0a &&
    view.getUint32(12) === 0x49484452 && // IHDR
    view.getUint8(24) === 16
  );
}

// --- JPEG Gainmap detection ---

function isGainmapJPEG(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 4) return false;
  const view = new DataView(buffer);
  if (view.getUint16(0) !== 0xffd8) return false;
  // Scan for MPF APP2 marker
  return findMPFMarker(view) !== -1;
}

function findMPFMarker(view: DataView): number {
  let offset = 2; // Skip SOI
  const length = view.byteLength;

  while (offset < length - 4) {
    if (view.getUint8(offset) !== 0xff) {
      offset++;
      continue;
    }
    const marker = view.getUint8(offset + 1);
    if (marker === 0xda || marker === 0xd9) break; // SOS or EOI
    if (marker === 0xff) {
      offset++;
      continue;
    } // padding
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0xd8 || marker === 0x01) {
      offset += 2;
      continue; // standalone markers
    }
    if (offset + 3 >= length) break;
    const segLen = view.getUint16(offset + 2);
    if (segLen < 2) break;
    // APP2 (0xE2) with 'MPF\0'
    if (
      marker === 0xe2 &&
      offset + 7 < length &&
      view.getUint8(offset + 4) === 0x4d &&
      view.getUint8(offset + 5) === 0x50 &&
      view.getUint8(offset + 6) === 0x46 &&
      view.getUint8(offset + 7) === 0x00
    ) {
      return offset;
    }
    offset += 2 + segLen;
  }
  return -1;
}

// --- AVIF Gainmap detection ---

function isGainmapAVIF(buffer: ArrayBuffer): boolean {
  // Check AVIF file (ftyp with AVIF brands, excluding HEIC)
  if (buffer.byteLength < 16) return false;
  const view = new DataView(buffer);
  if (readBoxTypeAt(view, 4) !== 'ftyp') return false;
  const ftypSize = view.getUint32(0);
  if (ftypSize < 16 || ftypSize > buffer.byteLength) return false;

  const majorBrand = readBoxTypeAt(view, 8);
  if (HEIC_BRANDS.has(majorBrand)) return false;

  let isAVIF = AVIF_BRANDS.has(majorBrand);
  if (!isAVIF && majorBrand === 'mif1') {
    for (let offset = 16; offset + 4 <= ftypSize; offset += 4) {
      const compat = readBoxTypeAt(view, offset);
      if (HEIC_BRANDS.has(compat)) return false;
      if (AVIF_BRANDS.has(compat)) {
        isAVIF = true;
        break;
      }
    }
  }
  if (!isAVIF) return false;

  // Look for gainmap auxC in meta -> iprp -> ipco
  const meta = findBoxInRange(view, 'meta', ftypSize, buffer.byteLength, true);
  if (!meta) return false;
  const iprp = findBoxInRange(view, 'iprp', meta.dataStart, meta.dataEnd);
  if (!iprp) return false;
  const ipco = findBoxInRange(view, 'ipco', iprp.dataStart, iprp.dataEnd);
  if (!ipco) return false;

  // Scan ipco for auxC box with gainmap URN
  let offset = ipco.dataStart;
  while (offset + 8 <= ipco.dataEnd) {
    const boxSize = view.getUint32(offset);
    if (boxSize < 8 || offset + boxSize > ipco.dataEnd) break;
    if (readBoxTypeAt(view, offset + 4) === 'auxC') {
      // auxC is FullBox: header(8) + version+flags(4) then null-terminated URN
      const urnStart = offset + 12;
      const urnEnd = offset + boxSize;
      if (urnStart < urnEnd) {
        const chars: string[] = [];
        for (let i = urnStart; i < urnEnd; i++) {
          const c = view.getUint8(i);
          if (c === 0) break;
          chars.push(String.fromCharCode(c));
        }
        const urn = chars.join('');
        if (urn === APPLE_GAINMAP_URN || urn === ISO_GAINMAP_URN) return true;
      }
    }
    offset += boxSize;
  }
  return false;
}

// --- Plain AVIF detection ---

function isPlainAVIF(buffer: ArrayBuffer): boolean {
  // Check for AVIF file (ftyp box with AVIF brands)
  if (buffer.byteLength < 12) return false;
  const view = new DataView(buffer);
  if (readBoxTypeAt(view, 4) !== 'ftyp') return false;
  const brand = readBoxTypeAt(view, 8);
  return brand === 'avif' || brand === 'avis' || brand === 'mif1';
}

// --- RAW Preview detection ---

const RAW_TIFF_LE = 0x4949;
const RAW_TIFF_BE = 0x4d4d;

function isRAWPreviewFile(buffer: ArrayBuffer): boolean {
  // RAW files use TIFF as container but are NOT float TIFFs.
  // Check for TIFF header (II or MM + magic 42) and exclude float TIFFs.
  if (buffer.byteLength < 8) return false;
  const view = new DataView(buffer);
  const byteOrder = view.getUint16(0, false);
  if (byteOrder !== RAW_TIFF_LE && byteOrder !== RAW_TIFF_BE) return false;
  const le = byteOrder === RAW_TIFF_LE;
  if (view.getUint16(2, le) !== 42) return false;

  // Exclude float and integer TIFFs (handled by the TIFF decoders above in the chain)
  if (isTIFFAndFloat(buffer) || isIntegerTIFF(buffer)) return false;

  return true;
}

// --- Radiance HDR detection ---

function isHDRFile(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 6) return false;
  const len = Math.min(buffer.byteLength, 10);
  const bytes = new Uint8Array(buffer, 0, len);
  const header = String.fromCharCode(...bytes);
  return header.startsWith('#?RADIANCE') || header.startsWith('#?RGBE');
}

// --- JPEG XL detection ---

function isJXLFile(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 2) return false;
  const bytes = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 12));
  // Bare codestream magic
  if (bytes[0] === 0xff && bytes[1] === 0x0a) return true;
  // ISOBMFF container: ftyp box with 'jxl ' brand
  if (buffer.byteLength >= 12) {
    const view = new DataView(buffer);
    if (readBoxTypeAt(view, 4) === 'ftyp' && readBoxTypeAt(view, 8) === 'jxl ') return true;
  }
  return false;
}

// --- HEIC Gainmap detection ---

const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'heim', 'heis', 'hevm', 'hevx']);
const AVIF_BRANDS = new Set(['avif', 'avis']);
const APPLE_GAINMAP_URN = 'urn:com:apple:photo:2020:aux:hdrgainmap';
const ISO_GAINMAP_URN = 'urn:com:photo:aux:hdrgainmap';

function isGainmapHEIC(buffer: ArrayBuffer): boolean {
  // Check HEIC file (ftyp with HEIC brands, excluding AVIF)
  if (buffer.byteLength < 16) return false;
  const view = new DataView(buffer);
  if (readBoxTypeAt(view, 4) !== 'ftyp') return false;
  const ftypSize = view.getUint32(0);
  if (ftypSize < 16 || ftypSize > buffer.byteLength) return false;

  const majorBrand = readBoxTypeAt(view, 8);
  if (AVIF_BRANDS.has(majorBrand)) return false;

  let isHEIC = HEIC_BRANDS.has(majorBrand);
  if (!isHEIC && majorBrand === 'mif1') {
    for (let offset = 16; offset + 4 <= ftypSize; offset += 4) {
      const compat = readBoxTypeAt(view, offset);
      if (AVIF_BRANDS.has(compat)) return false;
      if (HEIC_BRANDS.has(compat)) {
        isHEIC = true;
        break;
      }
    }
  }
  if (!isHEIC) return false;

  // Look for gainmap auxC in meta → iprp → ipco
  const meta = findBoxInRange(view, 'meta', ftypSize, buffer.byteLength, true);
  if (!meta) return false;
  const iprp = findBoxInRange(view, 'iprp', meta.dataStart, meta.dataEnd);
  if (!iprp) return false;
  const ipco = findBoxInRange(view, 'ipco', iprp.dataStart, iprp.dataEnd);
  if (!ipco) return false;

  // Scan ipco for auxC box with gainmap URN
  let offset = ipco.dataStart;
  while (offset + 8 <= ipco.dataEnd) {
    const boxSize = view.getUint32(offset);
    if (boxSize < 8 || offset + boxSize > ipco.dataEnd) break;
    if (readBoxTypeAt(view, offset + 4) === 'auxC') {
      // auxC is FullBox: header(8) + version+flags(4) then null-terminated URN
      const urnStart = offset + 12;
      const urnEnd = offset + boxSize;
      if (urnStart < urnEnd) {
        const chars: string[] = [];
        for (let i = urnStart; i < urnEnd; i++) {
          const c = view.getUint8(i);
          if (c === 0) break;
          chars.push(String.fromCharCode(c));
        }
        const urn = chars.join('');
        if (urn === APPLE_GAINMAP_URN || urn === ISO_GAINMAP_URN) return true;
      }
    }
    offset += boxSize;
  }
  return false;
}

// --- JPEG 2000 / HTJ2K detection ---

function isJP2File(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 2) return false;
  const bytes = new Uint8Array(buffer);
  // Raw J2K codestream SOC marker
  if (bytes[0] === 0xff && bytes[1] === 0x4f) return true;
  // JP2 box format signature
  if (buffer.byteLength >= 12) {
    const view = new DataView(buffer);
    if (
      view.getUint32(0, false) === 0x0000000c &&
      bytes[4] === 0x6a &&
      bytes[5] === 0x50 &&
      bytes[6] === 0x20 &&
      bytes[7] === 0x20 &&
      view.getUint32(8, false) === 0x0d0a870a
    ) {
      return true;
    }
  }
  return false;
}

// MXF detection removed — MXF routes through video/container classification (Issue #147).
// Use isMXFFile from MXFDemuxer for direct detection.

// =============================================================================
// Decoder adapters (lazy-load full modules via dynamic import)
// =============================================================================

/**
 * EXR format decoder adapter
 */
const exrDecoder: FormatDecoder<EXRDecodeOptions> = {
  formatName: 'exr',
  canDecode: isEXRFile,
  async decode(buffer: ArrayBuffer, options?: EXRDecodeOptions) {
    const { decodeEXR } = await import('./EXRDecoder');
    const { primariesMetadataFromChromaticities } = await import('../color/ColorPrimariesMath');
    const result = await decodeEXR(buffer, options);
    return {
      width: result.width,
      height: result.height,
      data: result.data,
      channels: result.channels,
      colorSpace: 'linear',
      metadata: {
        format: 'exr',
        compression: result.header.compression,
      },
      // The primaries describe colour channels: normals or motion must keep their values
      ...(result.isData ? {} : primariesMetadataFromChromaticities(result.header.chromaticities)),
      layers: result.layers,
    };
  },
};

/**
 * DPX format decoder adapter
 */
const dpxDecoder: FormatDecoder<DPXDecodeOptions> = {
  formatName: 'DPX',
  canDecode: isDPXFile,
  async decode(buffer: ArrayBuffer, options?: DPXDecodeOptions) {
    const { decodeDPX } = await import('./DPXDecoder');
    const result = await decodeDPX(buffer, {
      applyLogToLinear: options?.applyLogToLinear ?? false,
      logLinearOptions: options?.logLinearOptions,
    });
    return {
      width: result.width,
      height: result.height,
      data: result.data,
      channels: result.channels,
      colorSpace: result.colorSpace,
      metadata: result.metadata,
    };
  },
};

/**
 * Cineon format decoder adapter
 */
const cineonDecoder: FormatDecoder<CineonDecodeOptions> = {
  formatName: 'Cineon',
  canDecode: isCineonFile,
  async decode(buffer: ArrayBuffer, options?: CineonDecodeOptions) {
    const { decodeCineon } = await import('./CineonDecoder');
    const result = await decodeCineon(buffer, {
      applyLogToLinear: options?.applyLogToLinear ?? true,
      logLinearOptions: options?.logLinearOptions,
    });
    return {
      width: result.width,
      height: result.height,
      data: result.data,
      channels: result.channels,
      colorSpace: result.colorSpace,
      metadata: result.metadata,
    };
  },
};

/**
 * TIFF float format decoder adapter
 */
const tiffDecoder: FormatDecoder = {
  formatName: 'TIFF',
  canDecode: isTIFFAndFloat,
  async decode(buffer: ArrayBuffer) {
    const { decodeTIFFFloat } = await import('./TIFFFloatDecoder');
    const result = await decodeTIFFFloat(buffer);
    return {
      width: result.width,
      height: result.height,
      data: result.data,
      channels: result.channels,
      colorSpace: result.colorSpace,
      metadata: result.metadata,
    };
  },
};

/**
 * JPEG Gainmap format decoder adapter
 */
const jpegGainmapDecoder: FormatDecoder = {
  formatName: 'jpeg-gainmap',
  canDecode: isGainmapJPEG,
  async decode(buffer: ArrayBuffer) {
    const { parseGainmapJPEG, decodeGainmapToFloat32 } = await import('./JPEGGainmapDecoder');
    const info = parseGainmapJPEG(buffer);
    if (!info) {
      throw new Error('Failed to parse JPEG gainmap metadata');
    }
    const result = await decodeGainmapToFloat32(buffer, info);
    return {
      width: result.width,
      height: result.height,
      data: result.data,
      channels: result.channels,
      colorSpace: 'linear',
      metadata: {
        formatName: 'jpeg-gainmap',
        headroom: info.headroom,
        transferFunction: result.transferFunction,
        colorPrimaries: result.colorPrimaries,
      },
    };
  },
};

/**
 * HEIC Gainmap format decoder adapter
 */
const heicGainmapDecoder: FormatDecoder = {
  formatName: 'heic-gainmap',
  canDecode: isGainmapHEIC,
  async decode(buffer: ArrayBuffer) {
    const { parseHEICGainmapInfo, decodeHEICGainmapToFloat32 } = await import('./HEICGainmapDecoder');
    const info = parseHEICGainmapInfo(buffer);
    if (!info) {
      throw new Error('Failed to parse HEIC gainmap metadata');
    }
    const result = await decodeHEICGainmapToFloat32(buffer, info);
    return {
      width: result.width,
      height: result.height,
      data: result.data,
      channels: result.channels,
      colorSpace: 'linear',
      metadata: {
        formatName: 'heic-gainmap',
        headroom: info.headroom,
        transferFunction: result.transferFunction,
        colorPrimaries: result.colorPrimaries,
      },
    };
  },
};

/**
 * AVIF Gainmap format decoder adapter
 */
const avifGainmapDecoder: FormatDecoder = {
  formatName: 'avif-gainmap',
  canDecode: isGainmapAVIF,
  async decode(buffer: ArrayBuffer) {
    const { parseGainmapAVIF, decodeAVIFGainmapToFloat32 } = await import('./AVIFGainmapDecoder');
    const info = parseGainmapAVIF(buffer);
    if (!info) {
      throw new Error('Failed to parse AVIF gainmap metadata');
    }
    const result = await decodeAVIFGainmapToFloat32(buffer, info);
    return {
      width: result.width,
      height: result.height,
      data: result.data,
      channels: result.channels,
      colorSpace: 'linear',
      metadata: {
        formatName: 'avif-gainmap',
        headroom: info.headroom,
        transferFunction: result.transferFunction,
        colorPrimaries: result.colorPrimaries,
      },
    };
  },
};

/**
 * RAW Preview format decoder adapter.
 * Extracts the largest embedded JPEG preview from TIFF-based camera RAW files
 * (CR2, NEF, ARW, DNG, ORF, PEF, SRW) without decoding RAW sensor data.
 * Non-TIFF RAW containers (CR3, RAF, RW2) are not supported by this parser.
 * The returned image is the SDR JPEG preview decoded to float32.
 */
const rawPreviewDecoder: FormatDecoder = {
  formatName: 'raw-preview',
  canDecode: isRAWPreviewFile,
  async decode(buffer: ArrayBuffer) {
    const { extractRAWPreview } = await import('./RAWPreviewDecoder');
    const preview = extractRAWPreview(buffer);
    if (!preview) {
      throw new Error('Failed to extract RAW preview JPEG');
    }
    // Decode the embedded JPEG preview to pixel data via createImageBitmap
    const bitmap = await createImageBitmap(preview.jpegBlob);
    const width = bitmap.width;
    const height = bitmap.height;
    const canvas =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(width, height)
        : (() => {
            const c = document.createElement('canvas');
            c.width = width;
            c.height = height;
            return c;
          })();
    const ctx = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
    if (!ctx) {
      bitmap.close();
      throw new Error('Failed to acquire 2D canvas context for RAW preview');
    }
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    const imageData = ctx.getImageData(0, 0, width, height);
    const pixels = imageData.data;
    const float32 = new Float32Array(width * height * 4);
    const scale = 1.0 / 255.0;
    for (let i = 0; i < pixels.length; i++) {
      float32[i] = (pixels[i] ?? 0) * scale;
    }
    return {
      width,
      height,
      data: float32,
      channels: 4,
      colorSpace: 'srgb',
      metadata: {
        formatName: 'raw-preview',
        make: preview.exif.make,
        model: preview.exif.model,
        iso: preview.exif.iso,
        orientation: preview.exif.orientation,
      },
    };
  },
};

/**
 * Radiance HDR format decoder adapter
 */
const hdrDecoder: FormatDecoder = {
  formatName: 'hdr',
  canDecode: isHDRFile,
  async decode(buffer: ArrayBuffer) {
    const { decodeHDR } = await import('./HDRDecoder');
    const result = await decodeHDR(buffer);
    return {
      width: result.width,
      height: result.height,
      data: result.data,
      channels: result.channels,
      colorSpace: result.colorSpace,
      metadata: result.metadata,
      ...(result.colorPrimaries ? { colorPrimaries: result.colorPrimaries } : {}),
      ...(result.chromaticities ? { chromaticities: result.chromaticities } : {}),
    };
  },
};

/**
 * JPEG XL format decoder adapter
 */
const jxlDecoder: FormatDecoder = {
  formatName: 'jxl',
  canDecode: isJXLFile,
  async decode(buffer: ArrayBuffer) {
    const { decodeJXL } = await import('./JXLDecoder');
    const result = await decodeJXL(buffer);
    return {
      width: result.width,
      height: result.height,
      data: result.data,
      channels: result.channels,
      colorSpace: result.colorSpace,
      metadata: result.metadata,
    };
  },
};

/**
 * JPEG 2000 / HTJ2K format decoder adapter
 */
const jp2Decoder: FormatDecoder<JP2DecodeOptions> = {
  formatName: 'jp2',
  canDecode: isJP2File,
  async decode(buffer: ArrayBuffer, options?: JP2DecodeOptions) {
    const { decodeJP2, getJP2WasmDecoder } = await import('./JP2Decoder');
    const wasmDecoder = getJP2WasmDecoder() ?? undefined;
    const result = await decodeJP2(buffer, options, wasmDecoder);
    // JPEG 2000 samples are display-referred (sRGB / greyscale / sYCC→sRGB).
    // The float pipeline treats float32 data as scene-linear, so linearize the
    // colour channels here; otherwise the display transfer is applied on top of
    // already-encoded values and the image looks washed out.
    const { srgbToLinear } = await import('./GainMapMetadata');
    const data = result.data;
    const channels = result.channels;
    for (let i = 0; i < data.length; i += channels) {
      const colorChannels = channels === 4 || channels === 2 ? channels - 1 : channels;
      for (let c = 0; c < colorChannels; c++) {
        data[i + c] = srgbToLinear(data[i + c] ?? 0);
      }
    }
    return {
      width: result.width,
      height: result.height,
      data,
      channels,
      colorSpace: 'linear',
      metadata: {
        format: 'jp2',
        sourceColorSpace: result.colorSpace,
        bitsPerComponent: result.bitsPerComponent,
        isSigned: result.isSigned,
      },
    };
  },
};

// MXF is intentionally not registered as a still-image decoder (Issue #147).
// It routes through video/container classification instead (see SupportedMediaFormats).
// Direct MXF header parsing is available via MXFDemuxer.parseMXFHeader().

/**
 * Plain AVIF format decoder adapter.
 * Decodes standard AVIF files (non-gainmap) via browser's built-in decoder.
 * Placed after avifGainmapDecoder in the chain so gainmap AVIFs are matched first.
 */
const avifDecoder: FormatDecoder = {
  formatName: 'avif',
  canDecode: isPlainAVIF,
  async decode(buffer: ArrayBuffer) {
    const { decodeAvif } = await import('./AVIFDecoder');
    const result = await decodeAvif(buffer);
    return {
      width: result.width,
      height: result.height,
      data: result.data,
      channels: result.channels,
      colorSpace: 'srgb',
      metadata: {
        formatName: 'avif',
      },
    };
  },
};

/**
 * Integer TIFF decoder adapter (8/16-bit plates; browsers other than Safari
 * cannot decode TIFF). Display-referred, like the browser image path.
 */
const tiffIntDecoder: FormatDecoder = {
  formatName: 'tiff-int',
  canDecode: isIntegerTIFF,
  async decode(buffer: ArrayBuffer) {
    const { decodeTIFFInteger } = await import('./TIFFFloatDecoder');
    const result = await decodeTIFFInteger(buffer);
    return {
      width: result.width,
      height: result.height,
      data: result.data,
      channels: result.channels,
      colorSpace: result.colorSpace,
      metadata: result.metadata,
    };
  },
};

/**
 * SGI image decoder adapter (.sgi/.rgb/.rgba/.bw)
 */
const sgiDecoder: FormatDecoder = {
  formatName: 'sgi',
  canDecode: isSGIFile,
  decode: decodeSGI,
};

/**
 * TGA decoder adapter. TGA has no leading magic number, so it is detected
 * by strict header validation and registered last.
 */
const tgaDecoder: FormatDecoder = {
  formatName: 'tga',
  canDecode: isTGAFile,
  decode: decodeTGA,
};

/**
 * 16-bit PNG decoder adapter (8-bit PNGs are not claimed)
 */
const png16Decoder: FormatDecoder = {
  formatName: 'png16',
  canDecode: isPNG16,
  async decode(buffer: ArrayBuffer) {
    const { decodePNG16 } = await import('./PNG16Decoder');
    return decodePNG16(buffer);
  },
};

/**
 * Registry for image format decoders.
 * Detects format by magic number and dispatches to the appropriate decoder.
 */
export class DecoderRegistry {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private decoders: FormatDecoder<any>[] = [];

  constructor() {
    // Register built-in decoders in detection order.
    // EXR first (most common in VFX), then DPX, Cineon, TIFF (float, then integer),
    // RAW preview (TIFF-based, neither float nor a plain integer image), JPEG Gainmap, HEIC/AVIF Gainmap,
    // plain AVIF (after gainmap), RAW, HDR, etc.
    this.decoders.push(exrDecoder);
    this.decoders.push(dpxDecoder);
    this.decoders.push(cineonDecoder);
    this.decoders.push(tiffDecoder);
    this.decoders.push(tiffIntDecoder);
    this.decoders.push(rawPreviewDecoder);
    this.decoders.push(jpegGainmapDecoder);
    this.decoders.push(heicGainmapDecoder);
    this.decoders.push(avifGainmapDecoder);
    this.decoders.push(avifDecoder);
    this.decoders.push(hdrDecoder);
    this.decoders.push(jxlDecoder);
    this.decoders.push(jp2Decoder);
    this.decoders.push(png16Decoder);
    this.decoders.push(sgiDecoder);
    // TGA last: it is the only format detected without a magic number.
    this.decoders.push(tgaDecoder);
    // MXF is intentionally NOT registered here — it routes through
    // video/container classification instead of the still-image decode path.
  }

  /**
   * Detect the format of a buffer by checking magic numbers
   */
  detectFormat(buffer: ArrayBuffer): FormatName {
    for (const decoder of this.decoders) {
      if (decoder.canDecode(buffer)) {
        return decoder.formatName as FormatName;
      }
    }
    return null;
  }

  /**
   * Get the appropriate decoder for a buffer
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  getDecoder(buffer: ArrayBuffer): FormatDecoder<any> | null {
    for (const decoder of this.decoders) {
      if (decoder.canDecode(buffer)) {
        return decoder;
      }
    }
    return null;
  }

  /**
   * Get a decoder by its format name.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  getDecoderByName(name: string): FormatDecoder<any> | null {
    return this.decoders.find((d) => d.formatName === name) ?? null;
  }

  /**
   * Detect the format and decode in one step.
   * Iterates registered decoders, calls each decoder's canDecode() check,
   * and returns the first match's decode result.
   *
   * @param buffer - The raw file data
   * @param options - Decoder-specific options (passed through to the matched decoder)
   * @returns The decode result with format name, or null if no decoder matched
   */
  async detectAndDecode(
    buffer: ArrayBuffer,
    // Intentionally loosely typed: the format isn't known until runtime.
    // For compile-time type safety, use the standalone `decodeAs()` helper instead.
    options?: Record<string, unknown>,
  ): Promise<(DecodeResult & { formatName: string }) | null> {
    const decoder = this.getDecoder(buffer);
    if (!decoder) {
      return null;
    }
    const result = await decoder.decode(buffer, options);
    return { ...result, formatName: decoder.formatName };
  }

  /**
   * Register a new format decoder
   * New decoders are added to the end of the detection chain
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  registerDecoder(decoder: FormatDecoder<any>): void {
    // Avoid duplicates
    const existing = this.decoders.findIndex((d) => d.formatName === decoder.formatName);
    if (existing >= 0) {
      this.decoders[existing] = decoder;
    } else {
      this.decoders.push(decoder);
    }
  }

  /**
   * Unregister a format decoder by format name.
   * Returns true if a decoder was found and removed.
   */
  unregisterDecoder(formatName: string): boolean {
    const index = this.decoders.findIndex((d) => d.formatName === formatName);
    if (index >= 0) {
      this.decoders.splice(index, 1);
      return true;
    }
    return false;
  }
}

/**
 * Type-safe decode: infers the correct options type from the format name.
 * Use when the format is known at compile time for full autocomplete support.
 */
export async function decodeAs<F extends keyof DecoderOptionsMap>(
  registry: DecoderRegistry,
  formatName: F,
  buffer: ArrayBuffer,
  options?: DecoderOptionsMap[F],
): Promise<DecodeResult & { formatName: F }> {
  const decoder = registry.getDecoderByName(formatName);
  if (!decoder) {
    throw new Error(`No decoder registered for format: ${formatName}`);
  }
  const result = await decoder.decode(buffer, options as Record<string, unknown>);
  return { ...result, formatName };
}

/** Pre-populated singleton registry with all built-in format decoders */
export const decoderRegistry = new DecoderRegistry();
