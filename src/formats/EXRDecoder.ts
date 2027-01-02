/**
 * EXR (OpenEXR) File Format Decoder
 *
 * Supports:
 * - Half-float (16-bit) and float (32-bit) pixel data
 * - RGBA, RGB, and Y (grayscale) channels
 * - Luminance/chroma (Y, RY, BY) images, converted to RGB
 * - Subsampled channels (xSampling/ySampling > 1, scanline images), upsampled
 *   with nearest-neighbour replication
 * - INCREASING_Y and DECREASING_Y line order (chunks are placed by their own y)
 * - Scanline and ONE_LEVEL tiled images
 * - Deep scanline images (deepscanline) with front-to-back Over compositing
 * - Uncompressed (NONE), RLE, ZIP, ZIPS, PIZ, PXR24, B44, B44A, DWAA, DWAB, and HTJ2K compression
 * - Data window / display window handling
 * - Multi-part EXR files (scanline and tiled parts; part selection via partIndex)
 *
 * Not yet supported:
 * - MIPMAP and RIPMAP tiled images
 * - Deep tiled images (deeptile)
 * - FLOAT and UINT channels with HTJ2K compression (HALF channels are read)
 * - LJ2K and ZSTD compression (OpenEXR 3.5)
 *
 * Based on the OpenEXR file format specification.
 */

import { downsampleFloatImage } from './downsampleFloatImage';
import { IPImage, type ImageMetadata, type ColorPrimaries } from '../core/image/Image';
import {
  CHROMATICITIES_LABELS,
  identifyChromaticities,
  isValidChromaticities,
  namedPrimariesForChromaticities,
} from '../color/ColorPrimariesMath';
import { decompressPIZ } from './EXRPIZCodec';
import { decompressB44 } from './EXRB44Codec';
import { blockByteSize, divp, EXRPixelType, modp, numSamples, type BlockContext } from './EXRBlockLayout';
import { expandRLE, inflateRaw, reconstructPredictor } from './EXRByteCoding';
import { decompressDWA } from './EXRDWACodec';
import { decompressHT, unreadableHTChannels } from './EXRHTCodec';
import { getHalfToFloatTable, halfToFloat } from './EXRHalf';
import { validateImageDimensions } from './shared';
import { DecoderError } from '../core/errors';
import { Logger } from '../utils/Logger';

const logger = new Logger('EXRDecoder');

export { EXRPixelType };

// EXR magic number
const EXR_MAGIC = 0x01312f76;

/**
 * Maximum number of tiles allowed in a single level of a tiled EXR image.
 * This prevents excessive memory allocation from malformed files.
 * A 65536x65536 image with 1x1 tiles would need ~4 billion tiles, which is
 * clearly malicious. Even a 65536x65536 image with 32x32 tiles needs ~4M tiles,
 * which is reasonable. We set the limit at 16 million tiles per level, which
 * accommodates any realistic tiled image within the IMAGE_LIMITS constraints.
 */
const MAX_TILES_PER_LEVEL = 16_777_216; // 2^24 = 16M tiles

// Compression types
export enum EXRCompression {
  NONE = 0,
  RLE = 1,
  ZIPS = 2,
  ZIP = 3,
  PIZ = 4,
  PXR24 = 5,
  B44 = 6,
  B44A = 7,
  DWAA = 8,
  DWAB = 9,
  HTJ2K256 = 10,
  HTJ2K32 = 11,
  LJ2K = 12,
  ZSTD = 13,
}

// Line order
export enum EXRLineOrder {
  INCREASING_Y = 0,
  DECREASING_Y = 1,
  RANDOM_Y = 2,
}

// Tile level mode
export enum EXRLevelMode {
  ONE_LEVEL = 0,
  MIPMAP_LEVELS = 1,
  RIPMAP_LEVELS = 2,
}

// Tile rounding mode
export enum EXRRoundingMode {
  ROUND_DOWN = 0,
  ROUND_UP = 1,
}

// Tile description
export interface EXRTileDesc {
  xSize: number;
  ySize: number;
  levelMode: EXRLevelMode;
  roundingMode: EXRRoundingMode;
}

export interface EXRChannel {
  name: string;
  pixelType: EXRPixelType;
  pLinear: number;
  xSampling: number;
  ySampling: number;
}

export interface EXRBox2i {
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
}

export interface EXRHeader {
  version: number;
  tiled: boolean;
  longNames: boolean;
  nonImage: boolean;
  multiPart: boolean;

  // Standard attributes
  channels: EXRChannel[];
  compression: EXRCompression;
  dataWindow: EXRBox2i;
  displayWindow: EXRBox2i;
  lineOrder: EXRLineOrder;
  pixelAspectRatio: number;

  // Optional attributes
  chromaticities?: Float32Array;
  screenWindowCenter?: [number, number];
  screenWindowWidth?: number;

  // Multi-part: type attribute ("scanlineimage", "tiledimage", "deepscanline", "deeptile")
  type?: string;
  // Multi-part: name attribute
  name?: string;
  // Multi-part: view attribute (for stereo: "left" / "right")
  view?: string;
  // Tile description (present for tiled images)
  tileDesc?: EXRTileDesc;
  // Multi-view: list of view names (e.g., ["left", "right"])
  multiView?: string[];

  // All attributes for metadata
  attributes: Map<string, { type: string; value: unknown }>;
}

export interface EXRDecodeResult {
  width: number;
  height: number;
  data: Float32Array;
  channels: number;
  header: EXRHeader;
  /** Available layers in this EXR file */
  layers?: EXRLayerInfo[];
  /**
   * The layer that was decoded, as named in `layers` (undefined = the R, G, B, A
   * channels without a layer name). Set even if no layer was asked for when the
   * file has no such channels, because then another layer is shown.
   */
  decodedLayer?: string;
  /** The image holds data (depth, normals, object IDs...) and not colour. */
  isData?: boolean;
  /** For multi-part files: info about all available parts */
  parts?: EXRPartInfo[];
  /** For multi-part files: which part index was decoded */
  decodedPartIndex?: number;
  /** Set when `data` is reduced: the image is 1/downscale of the file's size. */
  downscale?: number;
  /** Set when part of the file could not be read. The missing area is transparent black. */
  damage?: EXRDamage;
}

/** How much of a damaged or unfinished file is missing. */
export interface EXRDamage {
  /** Scanline blocks or tiles that could not be read */
  missingBlocks: number;
  /** Scanline blocks or tiles the image should have */
  totalBlocks: number;
}

/**
 * Information about a part in a multi-part EXR file
 */
export interface EXRPartInfo {
  /** Part index (0-based) */
  index: number;
  /** Part name (from "name" attribute) */
  name?: string;
  /** Part type (e.g., "scanlineimage", "tiledimage") */
  type?: string;
  /** View name for stereo (e.g., "left", "right") */
  view?: string;
  /** Channel names in this part */
  channels: string[];
  /** Data window for this part */
  dataWindow: EXRBox2i;
  /** Compression used for this part */
  compression: string;
}

/**
 * Information about a layer/AOV in a multi-layer EXR file
 */
export interface EXRLayerInfo {
  /** Layer name (e.g., "diffuse", "specular", "beauty") */
  name: string;
  /** Channel names within this layer (e.g., ["R", "G", "B", "A"]) */
  channels: string[];
  /** Full channel names (e.g., ["diffuse.R", "diffuse.G", "diffuse.B"]) */
  fullChannelNames: string[];
  /** For multi-part files: the part that holds the layer */
  partIndex?: number;
}

/**
 * Channel remapping configuration
 * Allows mapping arbitrary EXR channels to RGBA output
 */
export interface EXRChannelRemapping {
  /** Source channel name to map to Red output (e.g., "diffuse.R" or "specular.G") */
  red?: string;
  /** Source channel name to map to Green output */
  green?: string;
  /** Source channel name to map to Blue output */
  blue?: string;
  /** Source channel name to map to Alpha output */
  alpha?: string;
}

/**
 * Options for decoding EXR files
 */
export interface EXRDecodeOptions {
  /**
   * Layer to decode, as named in `EXRDecodeResult.layers` (e.g., "diffuse"). If
   * not specified, decodes the R, G, B, A channels, or the layer that looks most
   * like the main image when the file has no such channels.
   */
  layer?: string;
  /** Custom channel remapping configuration */
  channelRemapping?: EXRChannelRemapping;
  /**
   * For multi-part EXR: index of the part to decode (0-based). Defaults to the
   * part that holds `layer`, or to the first part with a colour image.
   */
  partIndex?: number;
  /**
   * Decode at 1/downscale of the size (rounded up), averaging blocks of pixels.
   * A positive integer, default 1. Plain scanline images skip the full-size
   * buffer, which makes this cheaper than decoding and resizing.
   */
  downscale?: number;
}

// Maximum string length in EXR header (prevent denial of service)
const MAX_STRING_LENGTH = 256;

// Maximum attribute size (prevent memory exhaustion)
const MAX_ATTRIBUTE_SIZE = 16777216; // 16 MB

/**
 * DataView wrapper with position tracking and bounds checking
 */
class EXRDataReader {
  private view: DataView;
  private pos: number = 0;
  private littleEndian: boolean = true;

  constructor(buffer: ArrayBuffer) {
    this.view = new DataView(buffer);
  }

  get position(): number {
    return this.pos;
  }

  set position(value: number) {
    if (value < 0 || value > this.view.byteLength) {
      throw new DecoderError('EXR', `Invalid position: ${value} (buffer size: ${this.view.byteLength})`);
    }
    this.pos = value;
  }

  get remaining(): number {
    return this.view.byteLength - this.pos;
  }

  get byteLength(): number {
    return this.view.byteLength;
  }

  private checkBounds(bytesNeeded: number): void {
    if (this.pos + bytesNeeded > this.view.byteLength) {
      throw new DecoderError(
        'EXR',
        `Unexpected end of EXR data: need ${bytesNeeded} bytes at position ${this.pos}, but only ${this.remaining} bytes remaining`,
      );
    }
  }

  readUint8(): number {
    this.checkBounds(1);
    const value = this.view.getUint8(this.pos);
    this.pos += 1;
    return value;
  }

  readInt32(): number {
    this.checkBounds(4);
    const value = this.view.getInt32(this.pos, this.littleEndian);
    this.pos += 4;
    return value;
  }

  readUint32(): number {
    this.checkBounds(4);
    const value = this.view.getUint32(this.pos, this.littleEndian);
    this.pos += 4;
    return value;
  }

  readUint64(): bigint {
    this.checkBounds(8);
    const lo = BigInt(this.view.getUint32(this.pos, this.littleEndian));
    const hi = BigInt(this.view.getUint32(this.pos + 4, this.littleEndian));
    this.pos += 8;
    return lo + (hi << 32n);
  }

  readFloat32(): number {
    this.checkBounds(4);
    const value = this.view.getFloat32(this.pos, this.littleEndian);
    this.pos += 4;
    return value;
  }

  readHalf(): number {
    this.checkBounds(2);
    const h = this.view.getUint16(this.pos, this.littleEndian);
    this.pos += 2;
    return halfToFloat(h);
  }

  readString(): string {
    const start = this.pos;
    let length = 0;

    while (this.pos < this.view.byteLength && this.view.getUint8(this.pos) !== 0) {
      this.pos++;
      length++;
      if (length > MAX_STRING_LENGTH) {
        throw new DecoderError('EXR', `String exceeds maximum length of ${MAX_STRING_LENGTH} bytes`);
      }
    }

    if (this.pos >= this.view.byteLength) {
      throw new DecoderError('EXR', 'Unterminated string in EXR header');
    }

    const bytes = new Uint8Array(this.view.buffer, start, this.pos - start);
    this.pos++; // Skip null terminator
    return new TextDecoder().decode(bytes);
  }

  readBytes(length: number): Uint8Array {
    if (length < 0) {
      throw new DecoderError('EXR', `Invalid byte length: ${length}`);
    }
    this.checkBounds(length);
    const bytes = new Uint8Array(this.view.buffer, this.pos, length);
    this.pos += length;
    return bytes;
  }

  skip(bytes: number): void {
    if (bytes < 0) {
      throw new DecoderError('EXR', `Invalid skip size: ${bytes}`);
    }
    this.checkBounds(bytes);
    this.pos += bytes;
  }

  getBuffer(): ArrayBuffer {
    return this.view.buffer as ArrayBuffer;
  }
}

/**
 * Read a string value attribute (null-terminated string within known size)
 */
function readStringValue(reader: EXRDataReader, size: number): string {
  const bytes = reader.readBytes(size);
  // Remove null terminator if present
  let end = bytes.length;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0) {
      end = i;
      break;
    }
  }
  return new TextDecoder().decode(bytes.subarray(0, end));
}

/**
 * Parse a stringVector attribute value.
 * Format: total byte count (int32), then for each string: int32 length + chars (no null terminator).
 * The total byte count is the sum of all (4 + len) for each string.
 */
export function parseStringVector(reader: EXRDataReader, attrSize: number): string[] {
  const strings: string[] = [];
  const endPos = reader.position + attrSize;
  const decoder = new TextDecoder();

  while (reader.position < endPos) {
    if (reader.remaining < 4) break;
    const strLen = reader.readInt32();
    if (strLen < 0 || strLen > MAX_STRING_LENGTH) {
      throw new DecoderError('EXR', `Invalid string length in stringVector: ${strLen}`);
    }
    if (reader.remaining < strLen) {
      throw new DecoderError(
        'EXR',
        `Truncated stringVector: need ${strLen} bytes but only ${reader.remaining} remaining`,
      );
    }
    const bytes = reader.readBytes(strLen);
    strings.push(decoder.decode(bytes));
  }

  return strings;
}

/**
 * Read the version/flags field from the EXR file and return parsed version info.
 */
function parseVersionField(reader: EXRDataReader): {
  version: number;
  tiled: boolean;
  longNames: boolean;
  nonImage: boolean;
  multiPart: boolean;
} {
  const magic = reader.readUint32();
  if (magic !== EXR_MAGIC) {
    throw new DecoderError('EXR', 'Invalid EXR file: wrong magic number');
  }

  const versionField = reader.readUint32();
  const version = versionField & 0xff;
  const tiled = (versionField & 0x200) !== 0;
  const longNames = (versionField & 0x400) !== 0;
  const nonImage = (versionField & 0x800) !== 0;
  const multiPart = (versionField & 0x1000) !== 0;

  if (version !== 2) {
    throw new DecoderError('EXR', `Unsupported EXR version: ${version}`);
  }

  return { version, tiled, longNames, nonImage, multiPart };
}

/**
 * Parse attributes for one header (single-part or one part of multi-part).
 * Reads until the empty-string terminator.
 * Returns a partially-populated EXRHeader (without version flags).
 */
function parseHeaderAttributes(reader: EXRDataReader): {
  header: Omit<EXRHeader, 'version' | 'tiled' | 'longNames' | 'nonImage' | 'multiPart'>;
  hasChannels: boolean;
  hasDataWindow: boolean;
  hasDisplayWindow: boolean;
} {
  const header: Omit<EXRHeader, 'version' | 'tiled' | 'longNames' | 'nonImage' | 'multiPart'> = {
    channels: [],
    compression: EXRCompression.NONE,
    dataWindow: { xMin: 0, yMin: 0, xMax: 0, yMax: 0 },
    displayWindow: { xMin: 0, yMin: 0, xMax: 0, yMax: 0 },
    lineOrder: EXRLineOrder.INCREASING_Y,
    pixelAspectRatio: 1,
    attributes: new Map(),
  };

  let hasChannels = false;
  let hasDataWindow = false;
  let hasDisplayWindow = false;

  while (true) {
    const attrName = reader.readString();
    if (attrName === '') {
      break; // End of this header
    }

    const attrType = reader.readString();
    const attrSize = reader.readInt32();

    if (attrSize < 0) {
      throw new DecoderError('EXR', `Invalid negative attribute size for '${attrName}': ${attrSize}`);
    }
    if (attrSize > MAX_ATTRIBUTE_SIZE) {
      throw new DecoderError(
        'EXR',
        `Attribute '${attrName}' size ${attrSize} exceeds maximum of ${MAX_ATTRIBUTE_SIZE}`,
      );
    }

    const attrStart = reader.position;

    switch (attrName) {
      case 'channels':
        header.channels = parseChannels(reader, attrSize);
        hasChannels = true;
        break;
      case 'compression':
        header.compression = reader.readUint8() as EXRCompression;
        break;
      case 'dataWindow':
        header.dataWindow = parseBox2i(reader);
        hasDataWindow = true;
        break;
      case 'displayWindow':
        header.displayWindow = parseBox2i(reader);
        hasDisplayWindow = true;
        break;
      case 'lineOrder':
        header.lineOrder = reader.readUint8() as EXRLineOrder;
        break;
      case 'pixelAspectRatio':
        header.pixelAspectRatio = reader.readFloat32();
        break;
      case 'screenWindowCenter':
        header.screenWindowCenter = [reader.readFloat32(), reader.readFloat32()];
        break;
      case 'screenWindowWidth':
        header.screenWindowWidth = reader.readFloat32();
        break;
      case 'chromaticities':
        header.chromaticities = new Float32Array(8);
        for (let i = 0; i < 8; i++) {
          header.chromaticities[i] = reader.readFloat32();
        }
        break;
      case 'type':
        header.type = readStringValue(reader, attrSize);
        break;
      case 'name':
        header.name = readStringValue(reader, attrSize);
        break;
      case 'view':
        header.view = readStringValue(reader, attrSize);
        break;
      case 'multiView':
        header.multiView = parseStringVector(reader, attrSize);
        break;
      case 'tiles': {
        const xSize = reader.readInt32();
        const ySize = reader.readInt32();
        const modeByte = reader.readUint8();
        const levelMode = modeByte & 0xf;
        const roundingMode = (modeByte >> 4) & 0xf;
        if (levelMode < 0 || levelMode > 2) {
          throw new DecoderError('EXR', `Invalid tile level mode: ${levelMode}`);
        }
        if (roundingMode < 0 || roundingMode > 1) {
          throw new DecoderError('EXR', `Invalid tile rounding mode: ${roundingMode}`);
        }
        if (xSize <= 0 || ySize <= 0) {
          throw new DecoderError('EXR', `Invalid tile size: ${xSize}x${ySize}`);
        }
        header.tileDesc = {
          xSize,
          ySize,
          levelMode: levelMode as EXRLevelMode,
          roundingMode: roundingMode as EXRRoundingMode,
        };
        break;
      }
      default:
        header.attributes.set(attrName, {
          type: attrType,
          value: reader.readBytes(attrSize),
        });
        break;
    }

    reader.position = attrStart + attrSize;
  }

  return { header, hasChannels, hasDataWindow, hasDisplayWindow };
}

/**
 * Validate a parsed header has the required attributes and valid dimensions.
 */
function validateHeaderAttributes(
  header: Omit<EXRHeader, 'version' | 'tiled' | 'longNames' | 'nonImage' | 'multiPart'>,
  hasChannels: boolean,
  hasDataWindow: boolean,
  hasDisplayWindow: boolean,
  partLabel?: string,
): void {
  const prefix = partLabel ? `Part '${partLabel}': ` : '';

  if (!hasChannels) {
    throw new DecoderError('EXR', `${prefix}Missing required EXR attribute: channels`);
  }
  if (!hasDataWindow) {
    throw new DecoderError('EXR', `${prefix}Missing required EXR attribute: dataWindow`);
  }
  if (!hasDisplayWindow) {
    throw new DecoderError('EXR', `${prefix}Missing required EXR attribute: displayWindow`);
  }

  const dw = header.dataWindow;
  const width = dw.xMax - dw.xMin + 1;
  const height = dw.yMax - dw.yMin + 1;

  if (width <= 0 || height <= 0) {
    throw new DecoderError(
      'EXR',
      `${prefix}Invalid EXR dimensions: ${width}x${height} (dataWindow: ${dw.xMin},${dw.yMin} to ${dw.xMax},${dw.yMax})`,
    );
  }

  validateImageDimensions(width, height, 'EXR');

  if (header.channels.length === 0) {
    throw new DecoderError('EXR', `${prefix}EXR file has no channels`);
  }
}

/**
 * Parse EXR header (single-part file)
 */
function parseHeader(reader: EXRDataReader): EXRHeader {
  const versionInfo = parseVersionField(reader);

  const { header: attrs, hasChannels, hasDataWindow, hasDisplayWindow } = parseHeaderAttributes(reader);

  validateHeaderAttributes(attrs, hasChannels, hasDataWindow, hasDisplayWindow);

  const header: EXRHeader = {
    ...versionInfo,
    ...attrs,
  };

  return header;
}

/**
 * Maximum number of parts allowed in a multi-part EXR file
 */
const MAX_MULTI_PART_COUNT = 1024;

/**
 * Parse all part headers from a multi-part EXR file.
 * The reader should be positioned right after the version field.
 * Returns the version info and an array of per-part headers.
 */
function parseMultiPartHeaders(reader: EXRDataReader): {
  versionInfo: { version: number; tiled: boolean; longNames: boolean; nonImage: boolean; multiPart: boolean };
  partHeaders: EXRHeader[];
} {
  const versionInfo = parseVersionField(reader);

  const partHeaders: EXRHeader[] = [];

  // Read part headers. Each part header is terminated by an empty attribute name.
  // The list of part headers is terminated by another empty attribute name (empty header).
  while (partHeaders.length < MAX_MULTI_PART_COUNT) {
    // Peek at the next byte: if it's a null byte, we've reached the end of all headers
    const nextByte = reader.readUint8();
    if (nextByte === 0) {
      // Empty header = end of part headers
      break;
    }
    // Put back the byte by rewinding - we need to re-read it as part of the attribute name
    reader.position = reader.position - 1;

    const { header: attrs, hasChannels, hasDataWindow, hasDisplayWindow } = parseHeaderAttributes(reader);
    const partLabel = attrs.name || `part ${partHeaders.length}`;

    validateHeaderAttributes(attrs, hasChannels, hasDataWindow, hasDisplayWindow, partLabel);

    partHeaders.push({
      ...versionInfo,
      ...attrs,
    });
  }

  if (partHeaders.length === 0) {
    throw new DecoderError('EXR', 'Multi-part EXR file contains no parts');
  }

  return { versionInfo, partHeaders };
}

/**
 * Parse channels attribute
 */
function parseChannels(reader: EXRDataReader, size: number): EXRChannel[] {
  const channels: EXRChannel[] = [];
  const endPos = reader.position + size;

  // Sanity check: limit number of channels
  const MAX_CHANNELS = 128;

  while (reader.position < endPos && channels.length < MAX_CHANNELS) {
    const name = reader.readString();
    if (name === '' || reader.position >= endPos) {
      break;
    }

    const pixelType = reader.readInt32();

    // Validate pixel type
    // UINT (type 0), HALF (type 1), and FLOAT (type 2) are the three EXR spec pixel types.
    if (pixelType !== EXRPixelType.UINT && pixelType !== EXRPixelType.HALF && pixelType !== EXRPixelType.FLOAT) {
      throw new DecoderError('EXR', `Invalid pixel type ${pixelType} for channel '${name}'`);
    }

    const pLinear = reader.readUint8();
    reader.skip(3); // Reserved
    const xSampling = reader.readInt32();
    const ySampling = reader.readInt32();

    // Validate sampling (must be positive)
    if (xSampling <= 0 || ySampling <= 0) {
      throw new DecoderError(
        'EXR',
        `Invalid sampling for channel '${name}': xSampling=${xSampling}, ySampling=${ySampling}`,
      );
    }

    channels.push({
      name,
      pixelType: pixelType as EXRPixelType,
      pLinear,
      xSampling,
      ySampling,
    });
  }

  return channels;
}

/**
 * Parse Box2i (bounding box)
 */
function parseBox2i(reader: EXRDataReader): EXRBox2i {
  return {
    xMin: reader.readInt32(),
    yMin: reader.readInt32(),
    xMax: reader.readInt32(),
    yMax: reader.readInt32(),
  };
}

/**
 * Lines per scanline block for each compression type.
 */
function getLinesPerBlock(compression: EXRCompression): number {
  switch (compression) {
    case EXRCompression.PIZ:
    case EXRCompression.B44:
    case EXRCompression.B44A:
    case EXRCompression.DWAA:
    case EXRCompression.HTJ2K32:
      return 32;
    case EXRCompression.ZIP:
    case EXRCompression.PXR24:
      return 16;
    case EXRCompression.DWAB:
    case EXRCompression.HTJ2K256:
      return 256;
    default:
      return 1;
  }
}

function pixelTypeSize(pixelType: EXRPixelType): number {
  return pixelType === EXRPixelType.HALF ? 2 : 4;
}

function makeBlockContext(
  channels: EXRChannel[],
  xMin: number,
  width: number,
  y0: number,
  numLines: number,
  ignoreSampling = false,
): BlockContext {
  return {
    xMin,
    width,
    y0,
    numLines,
    channels: channels.map((ch) => {
      const xSampling = ignoreSampling ? 1 : ch.xSampling;
      const ySampling = ignoreSampling ? 1 : ch.ySampling;
      return {
        name: ch.name,
        pixelType: ch.pixelType,
        size: pixelTypeSize(ch.pixelType),
        xSampling,
        ySampling,
        nx: numSamples(xSampling, xMin, xMin + width - 1),
        ny: numSamples(ySampling, y0, y0 + numLines - 1),
        pLinear: ch.pLinear !== 0,
      };
    }),
  };
}

/**
 * Decompress one block (scanline block or tile) into standard EXR scanline layout:
 * for each line, for each channel present on that line, `nx` little-endian samples.
 *
 * Per OpenEXR, a chunk whose packed size is not smaller than its unpacked
 * size is stored uncompressed regardless of the compression attribute.
 */
async function decompressBlock(
  packedData: Uint8Array,
  compression: EXRCompression,
  ctx: BlockContext,
): Promise<Uint8Array> {
  const uncompressedSize = blockByteSize(ctx);
  if (compression === EXRCompression.NONE || packedData.length >= uncompressedSize) {
    return packedData;
  }

  switch (compression) {
    case EXRCompression.ZIPS:
    case EXRCompression.ZIP:
      return await decompressZlib(packedData, uncompressedSize);

    case EXRCompression.RLE:
      return decompressRLE(packedData, uncompressedSize);

    case EXRCompression.PIZ:
      return decompressPIZ(packedData, uncompressedSize, ctx.channels, ctx.y0, ctx.numLines);

    case EXRCompression.PXR24:
      return await decompressPXR24(packedData, uncompressedSize, ctx);

    case EXRCompression.B44:
    case EXRCompression.B44A:
      return decompressB44(packedData, uncompressedSize, ctx);

    case EXRCompression.DWAA:
    case EXRCompression.DWAB:
      return await decompressDWA(packedData, uncompressedSize, ctx);

    case EXRCompression.HTJ2K256:
    case EXRCompression.HTJ2K32:
      return await decompressHT(packedData, uncompressedSize, ctx);

    default:
      throw new DecoderError('EXR', `Unsupported EXR compression: ${compression}`);
  }
}

/**
 * Decompress ZIP/ZIPS data: inflate, then undo the EXR byte predictor and interleave.
 */
async function decompressZlib(compressedData: Uint8Array, uncompressedSize: number): Promise<Uint8Array> {
  const result = await inflateRaw(compressedData);
  if (result.length !== uncompressedSize) {
    throw new DecoderError('EXR', `ZIP: inflated ${result.length} bytes, expected ${uncompressedSize}`);
  }
  return reconstructPredictor(result);
}

/**
 * Decompress PXR24 data (ImfPxr24Compressor.cpp).
 *
 * After zlib inflation, each line stores, for every channel present on that
 * line, its samples split into byte planes (most significant first). Each
 * plane set holds deltas of the (possibly truncated) sample bit patterns:
 *   - HALF:  2 planes (16-bit words)
 *   - FLOAT: 3 planes (upper 24 bits; low 8 bits are lost)
 *   - UINT:  4 planes
 * The running sum restarts at zero for every channel on every line.
 */
async function decompressPXR24(
  compressedData: Uint8Array,
  uncompressedSize: number,
  ctx: BlockContext,
): Promise<Uint8Array> {
  const inflated = await inflateRaw(compressedData);
  const result = new Uint8Array(uncompressedSize);
  const out = new DataView(result.buffer);

  let src = 0;
  let dst = 0;
  for (let line = 0; line < ctx.numLines; line++) {
    const y = ctx.y0 + line;
    for (const ch of ctx.channels) {
      if (modp(y, ch.ySampling) !== 0) continue;
      const n = ch.nx;
      if (ch.pixelType === EXRPixelType.HALF) {
        if (src + n * 2 > inflated.length) throw new DecoderError('EXR', 'PXR24: truncated data');
        const p0 = src;
        const p1 = src + n;
        src += n * 2;
        let pixel = 0;
        for (let j = 0; j < n; j++) {
          const diff = ((inflated[p0 + j] ?? 0) << 8) | (inflated[p1 + j] ?? 0);
          pixel = (pixel + diff) & 0xffff;
          out.setUint16(dst, pixel, true);
          dst += 2;
        }
      } else if (ch.pixelType === EXRPixelType.FLOAT) {
        if (src + n * 3 > inflated.length) throw new DecoderError('EXR', 'PXR24: truncated data');
        const p0 = src;
        const p1 = src + n;
        const p2 = src + n * 2;
        src += n * 3;
        let pixel = 0;
        for (let j = 0; j < n; j++) {
          const diff =
            (((inflated[p0 + j] ?? 0) << 24) | ((inflated[p1 + j] ?? 0) << 16) | ((inflated[p2 + j] ?? 0) << 8)) >>> 0;
          pixel = (pixel + diff) >>> 0;
          out.setUint32(dst, pixel, true);
          dst += 4;
        }
      } else {
        if (src + n * 4 > inflated.length) throw new DecoderError('EXR', 'PXR24: truncated data');
        const p0 = src;
        const p1 = src + n;
        const p2 = src + n * 2;
        const p3 = src + n * 3;
        src += n * 4;
        let pixel = 0;
        for (let j = 0; j < n; j++) {
          const diff =
            (((inflated[p0 + j] ?? 0) << 24) |
              ((inflated[p1 + j] ?? 0) << 16) |
              ((inflated[p2 + j] ?? 0) << 8) |
              (inflated[p3 + j] ?? 0)) >>>
            0;
          pixel = (pixel + diff) >>> 0;
          out.setUint32(dst, pixel, true);
          dst += 4;
        }
      }
    }
  }

  return result;
}

/**
 * Decompress RLE data, then undo the byte predictor/interleave like ZIP.
 */
function decompressRLE(compressedData: Uint8Array, uncompressedSize: number): Uint8Array {
  return reconstructPredictor(expandRLE(compressedData, uncompressedSize));
}

/** Destination for one source channel: `buf[pixelIndex * stride + offset]`. */
interface ChannelTarget {
  buf: Float32Array;
  stride: number;
  offset: number;
}

/** Output buffers and channel routing shared by the scanline decoders. */
interface ScanlineOutput {
  width: number;
  height: number;
  output: Float32Array;
  targets: Map<string, ChannelTarget[]>;
  /** Present when the image is luminance/chroma (Y, RY, BY) and is converted to RGB. */
  chroma?: Float32Array;
  lumaWeights?: [number, number, number];
}

const OUTPUT_CHANNEL_INDEX: Record<string, number> = { R: 0, G: 1, B: 2, A: 3 };

/**
 * Luminance weights (the Y row of the RGB->XYZ matrix) for the given
 * chromaticities, as OpenEXR's `computeYw`. Defaults to Rec.709 primaries.
 */
export function computeLuminanceWeights(chromaticities?: Float32Array): [number, number, number] {
  const c = chromaticities && chromaticities.length >= 8 ? chromaticities : REC709_CHROMATICITIES;
  const rx = c[0] ?? 0;
  const ry = c[1] ?? 0;
  const gx = c[2] ?? 0;
  const gy = c[3] ?? 0;
  const bx = c[4] ?? 0;
  const by = c[5] ?? 0;
  const wx = c[6] ?? 0;
  const wy = c[7] ?? 0;
  const fallback: [number, number, number] = [0.2126, 0.7152, 0.0722];
  if (!ry || !gy || !by || !wy) return fallback;
  // Columns: XYZ of each primary scaled to Y = 1; solve M * s = W (white XYZ, Y = 1)
  type V3 = [number, number, number];
  const col: [V3, V3, V3] = [
    [rx / ry, 1, (1 - rx - ry) / ry],
    [gx / gy, 1, (1 - gx - gy) / gy],
    [bx / by, 1, (1 - bx - by) / by],
  ];
  const w: V3 = [wx / wy, 1, (1 - wx - wy) / wy];
  const det = (a: V3, b: V3, d: V3): number =>
    a[0] * (b[1] * d[2] - b[2] * d[1]) - b[0] * (a[1] * d[2] - a[2] * d[1]) + d[0] * (a[1] * b[2] - a[2] * b[1]);
  const D = det(col[0], col[1], col[2]);
  if (!D) return fallback;
  const s0 = det(w, col[1], col[2]) / D;
  const s1 = det(col[0], w, col[2]) / D;
  const s2 = det(col[0], col[1], w) / D;
  // Y of each primary is s_i (Y row of the matrix is all ones times s)
  const sum = s0 + s1 + s2;
  if (!sum) return fallback;
  return [s0 / sum, s1 / sum, s2 / sum];
}

const REC709_CHROMATICITIES = new Float32Array([0.64, 0.33, 0.3, 0.6, 0.15, 0.06, 0.3127, 0.329]);

function createScanlineOutput(header: EXRHeader, outputMapping: Map<string, string>): ScanlineOutput {
  const dataWindow = header.dataWindow;
  const width = dataWindow.xMax - dataWindow.xMin + 1;
  const height = dataWindow.yMax - dataWindow.yMin + 1;
  const output = new Float32Array(width * height * 4);

  if (!outputMapping.has('A')) {
    for (let i = 3; i < output.length; i += 4) output[i] = 1.0;
  }

  const targets = new Map<string, ChannelTarget[]>();
  const addTarget = (name: string, t: ChannelTarget): void => {
    const list = targets.get(name) ?? [];
    list.push(t);
    targets.set(name, list);
  };
  for (const [outputCh, sourceCh] of outputMapping.entries()) {
    const idx = OUTPUT_CHANNEL_INDEX[outputCh];
    if (idx !== undefined) addTarget(sourceCh, { buf: output, stride: 4, offset: idx });
  }

  const result: ScanlineOutput = { width, height, output, targets };

  // Luminance/chroma: R, G and B all come from the same "<prefix>Y" channel and
  // "<prefix>RY"/"<prefix>BY" exist -> decode chroma too and convert to RGB.
  const rSrc = outputMapping.get('R');
  if (rSrc && rSrc === outputMapping.get('G') && rSrc === outputMapping.get('B') && /(^|\.)Y$/.test(rSrc)) {
    const prefix = rSrc.slice(0, -1);
    const names = new Set(header.channels.map((ch) => ch.name));
    if (names.has(prefix + 'RY') && names.has(prefix + 'BY')) {
      const chroma = new Float32Array(width * height * 2);
      addTarget(prefix + 'RY', { buf: chroma, stride: 2, offset: 0 });
      addTarget(prefix + 'BY', { buf: chroma, stride: 2, offset: 1 });
      result.chroma = chroma;
      result.lumaWeights = computeLuminanceWeights(header.chromaticities);
    }
  }

  return result;
}

/** Convert decoded Y/RY/BY to RGB in place (OpenEXR RgbaYca::YCAtoRGBA). */
function finishScanlineOutput(out: ScanlineOutput): Float32Array {
  const { output, chroma, lumaWeights } = out;
  if (chroma && lumaWeights) {
    const [yr, yg, yb] = lumaWeights;
    const n = out.width * out.height;
    for (let i = 0; i < n; i++) {
      const Y = output[i * 4] ?? 0;
      const ry = chroma[i * 2] ?? 0;
      const by = chroma[i * 2 + 1] ?? 0;
      if (ry === 0 && by === 0) {
        output[i * 4] = Y;
        output[i * 4 + 1] = Y;
        output[i * 4 + 2] = Y;
        continue;
      }
      const r = (ry + 1) * Y;
      const b = (by + 1) * Y;
      const g = (Y - r * yr - b * yb) / yg;
      output[i * 4] = r;
      output[i * 4 + 1] = g;
      output[i * 4 + 2] = b;
    }
  }
  return output;
}

/** Read one sample as a number. UINT values above 2^24 are rounded when stored as float. */
function readSample(view: DataView, at: number, pixelType: EXRPixelType, half: Float32Array): number {
  if (pixelType === EXRPixelType.HALF) return half[view.getUint16(at, true)] ?? 0;
  return pixelType === EXRPixelType.UINT ? view.getUint32(at, true) : view.getFloat32(at, true);
}

/**
 * Write one decompressed scanline block into the output buffers.
 * Subsampled channels are upsampled with nearest-neighbour replication.
 */
function writeScanlineBlock(unpacked: Uint8Array, header: EXRHeader, ctx: BlockContext, out: ScanlineOutput): void {
  const { xMin, yMin, xMax, yMax } = header.dataWindow;
  const width = out.width;
  const view = new DataView(unpacked.buffer, unpacked.byteOffset, unpacked.byteLength);
  const half = getHalfToFloatTable();
  let pos = 0;

  for (let line = 0; line < ctx.numLines; line++) {
    const y = ctx.y0 + line;
    for (let c = 0; c < ctx.channels.length; c++) {
      const ch = ctx.channels[c];
      const name = header.channels[c]?.name;
      if (!ch || modp(y, ch.ySampling) !== 0) continue;
      const lineBytes = ch.nx * ch.size;
      const targets = name !== undefined ? out.targets.get(name) : undefined;

      if (targets && pos + lineBytes <= unpacked.length && y >= yMin && y <= yMax) {
        if (ch.size === 2 && ch.xSampling === 1 && ch.ySampling === 1) {
          // Full-resolution half channel (the usual RGB(A) case): one sample per pixel
          const rowBase = (y - yMin) * width;
          for (const { buf, stride, offset } of targets) {
            let dst = rowBase * stride + offset;
            for (let i = 0; i < ch.nx; i++, dst += stride) {
              buf[dst] = half[view.getUint16(pos + i * 2, true)] ?? 0;
            }
          }
          pos += lineBytes;
          continue;
        }

        // Rows covered by this sample line
        const firstSampleY = divp(yMin + ch.ySampling - 1, ch.ySampling) * ch.ySampling;
        const rowStart = y === firstSampleY ? yMin : y;
        const rowEnd = Math.min(y + ch.ySampling - 1, yMax);
        const firstSampleX = divp(xMin + ch.xSampling - 1, ch.xSampling) * ch.xSampling;

        for (let i = 0; i < ch.nx; i++) {
          const off = pos + i * ch.size;
          const value = readSample(view, off, ch.pixelType, half);
          const sx = firstSampleX + i * ch.xSampling;
          const colStart = i === 0 ? xMin : sx;
          const colEnd = Math.min(sx + ch.xSampling - 1, xMax);
          for (let oy = rowStart; oy <= rowEnd; oy++) {
            const rowBase = (oy - yMin) * width;
            for (let ox = colStart; ox <= colEnd; ox++) {
              const pixel = rowBase + (ox - xMin);
              for (const t of targets) t.buf[pixel * t.stride + t.offset] = value;
            }
          }
        }
      }
      pos += lineBytes;
    }
  }
}

/**
 * Keeps track of which blocks of an image were decoded, so that a damaged or
 * unfinished file still shows the blocks that survived.
 */
class BlockLog {
  private readonly decoded: Uint8Array;
  private firstError: unknown = null;
  private decodedCount = 0;

  constructor(readonly total: number) {
    this.decoded = new Uint8Array(total);
  }

  get done(): boolean {
    return this.decodedCount === this.total;
  }

  markDecoded(index: number): void {
    if (this.decoded[index] !== 0) return; // out of range, or a second copy of a block
    this.decoded[index] = 1;
    this.decodedCount++;
  }

  fail(error: unknown): void {
    this.firstError ??= error;
  }

  /**
   * Call once everything readable has been read. Passes every missing block to
   * `clear` and returns the damage, if any. Throws when not one block was readable.
   */
  finish(clear: (index: number) => void): EXRDamage | undefined {
    if (this.done) return undefined;
    if (this.decodedCount === 0) throw this.firstError ?? new DecoderError('EXR', 'No image data found in EXR file');
    for (let i = 0; i < this.total; i++) {
      if (this.decoded[i] === 0) clear(i);
    }
    const damage = { missingBlocks: this.total - this.decodedCount, totalBlocks: this.total };
    logger.warn(`Damaged EXR: ${damage.missingBlocks} of ${damage.totalBlocks} blocks could not be read`, {
      error: this.firstError,
    });
    return damage;
  }
}

/** Decoded RGBA pixels, and what is missing from them. */
interface DecodedPixels {
  data: Float32Array;
  damage?: EXRDamage;
}

/** Number of scanline blocks in the image. */
function countScanlineBlocks(header: EXRHeader): number {
  const { yMin, yMax } = header.dataWindow;
  return Math.ceil((yMax - yMin + 1) / getLinesPerBlock(header.compression));
}

/** Convert luma/chroma, then clear the lines of scanline blocks that could not be read. */
function finishScanlineBlocks(header: EXRHeader, out: ScanlineOutput, log: BlockLog): DecodedPixels {
  const data = finishScanlineOutput(out);
  const rowsPerBlock = getLinesPerBlock(header.compression);
  const rowSize = out.width * 4;
  const damage = log.finish((i) => data.fill(0, i * rowsPerBlock * rowSize, (i + 1) * rowsPerBlock * rowSize));
  return { data, damage };
}

/**
 * Decode one scanline chunk (y + packed data) into the output.
 */
async function decodeScanlineChunk(
  header: EXRHeader,
  y: number,
  packedData: Uint8Array,
  out: ScanlineOutput,
): Promise<void> {
  const { xMin, xMax, yMin, yMax } = header.dataWindow;
  const linesPerBlock = getLinesPerBlock(header.compression);
  // The chunk's own y coordinate identifies its lines; never assume file order
  // (DECREASING_Y files store the last block first).
  if (y < yMin || y > yMax) {
    throw new DecoderError('EXR', `Scanline chunk y=${y} outside data window [${yMin}, ${yMax}]`);
  }
  const numLines = Math.min(linesPerBlock, yMax - y + 1);
  const ctx = makeBlockContext(header.channels, xMin, xMax - xMin + 1, y, numLines);
  const unpacked = await decompressBlock(packedData, header.compression, ctx);
  writeScanlineBlock(unpacked, header, ctx, out);
}

/**
 * Check that every offset-table entry points inside the file (past `minOffset`).
 * Incomplete files may contain zero entries; callers fall back to sequential reads.
 */
function isOffsetTableUsable(offsets: bigint[], minOffset: number, byteLength: number): boolean {
  return offsets.every((o) => o >= BigInt(minOffset) && o + 8n <= BigInt(byteLength));
}

/**
 * Decode scanline image data with optional channel mapping
 */
async function decodeScanlineImage(
  reader: EXRDataReader,
  header: EXRHeader,
  channelMapping?: Map<string, string>,
): Promise<DecodedPixels> {
  const outputMapping = resolveOutputMapping(header, channelMapping);
  const out = createScanlineOutput(header, outputMapping);
  const log = new BlockLog(countScanlineBlocks(header));

  await forEachScanlineChunk(reader, header, log, (y, packedData) => decodeScanlineChunk(header, y, packedData, out));

  return finishScanlineBlocks(header, out, log);
}

/**
 * Read every chunk of a single-part scanline image, in offset-table order where the table is usable.
 * Chunks that cannot be read or decoded are recorded in `log`.
 */
async function forEachScanlineChunk(
  reader: EXRDataReader,
  header: EXRHeader,
  log: BlockLog,
  decode: (y: number, packedData: Uint8Array) => Promise<void>,
): Promise<void> {
  const offsets: bigint[] = [];
  for (let i = 0; i < log.total; i++) {
    offsets.push(reader.readUint64());
  }

  const useOffsets = isOffsetTableUsable(offsets, reader.position, reader.byteLength);
  for (let blockIdx = 0; blockIdx < log.total; blockIdx++) {
    if (useOffsets) reader.position = Number(offsets[blockIdx] ?? 0n);
    let y: number;
    let packedData: Uint8Array;
    try {
      y = reader.readInt32();
      packedData = reader.readBytes(reader.readInt32());
    } catch (error) {
      log.fail(error);
      if (useOffsets) continue;
      break; // without offsets there is no way to find the next chunk
    }
    await decodeScanlineBlock(header, log, y, () => decode(y, packedData));
  }
}

/** Run `decode` for the scanline block that starts at `y` and record the outcome. */
async function decodeScanlineBlock(
  header: EXRHeader,
  log: BlockLog,
  y: number,
  decode: () => Promise<void>,
): Promise<void> {
  try {
    await decode();
    log.markDecoded((y - header.dataWindow.yMin) / getLinesPerBlock(header.compression));
  } catch (error) {
    log.fail(error);
  }
}

/** Add one half-float scanline to a reduced RGBA row; every output pixel gets the mean of its `factor` samples. */
function addReducedRow(
  view: DataView,
  src: number,
  half: Float32Array,
  fullWidth: number,
  factor: number,
  rowWeight: number,
  out: Float32Array,
  dst: number,
): void {
  const whole = fullWidth - (fullWidth % factor);
  const weight = rowWeight / factor;
  let pos = src;
  if (factor === 2) {
    // The usual case for 4K on a desktop screen, unrolled because it runs for every pixel
    for (let x = 0; x < whole; x += 2, pos += 4, dst += 4) {
      out[dst] =
        (out[dst] ?? 0) +
        ((half[view.getUint16(pos, true)] ?? 0) + (half[view.getUint16(pos + 2, true)] ?? 0)) * weight;
    }
  } else {
    for (let x = 0; x < whole; x += factor, dst += 4) {
      let sum = 0;
      for (let i = 0; i < factor; i++, pos += 2) sum += half[view.getUint16(pos, true)] ?? 0;
      out[dst] = (out[dst] ?? 0) + sum * weight;
    }
  }
  if (whole < fullWidth) {
    let sum = 0;
    for (let x = whole; x < fullWidth; x++, pos += 2) sum += half[view.getUint16(pos, true)] ?? 0;
    out[dst] = (out[dst] ?? 0) + (sum * rowWeight) / (fullWidth - whole);
  }
}

/** `addReducedRow` for a 32-bit float scanline. */
function addReducedFloatRow(
  view: DataView,
  src: number,
  fullWidth: number,
  factor: number,
  rowWeight: number,
  out: Float32Array,
  dst: number,
): void {
  for (let x = 0; x < fullWidth; x += factor, dst += 4) {
    const end = Math.min(x + factor, fullWidth);
    let sum = 0;
    for (let i = x; i < end; i++) sum += view.getFloat32(src + i * 4, true);
    out[dst] = (out[dst] ?? 0) + (sum * rowWeight) / (end - x);
  }
}

/**
 * Decode a scanline image at 1/factor of its size without building the full
 * image first. Returns null for images that need the full-size path: an uncrop
 * (data window differs from the display window), subsampled channels, a shown
 * UINT channel, and luminance/chroma.
 */
async function decodeScanlineImageReduced(
  reader: EXRDataReader,
  header: EXRHeader,
  channelMapping: Map<string, string>,
  factor: number,
): Promise<(DecodedPixels & { width: number; height: number }) | null> {
  const { dataWindow, displayWindow, channels } = header;
  const sameWindow =
    dataWindow.xMin === displayWindow.xMin &&
    dataWindow.yMin === displayWindow.yMin &&
    dataWindow.xMax === displayWindow.xMax &&
    dataWindow.yMax === displayWindow.yMax;
  const mapping = resolveOutputMapping(header, channelMapping);
  const shown = new Set(mapping.values());
  const plain = channels.every(
    (c) => c.xSampling === 1 && c.ySampling === 1 && !(c.pixelType === EXRPixelType.UINT && shown.has(c.name)),
  );
  if (!sameWindow || !plain) return null;

  const offsetsByChannel = new Map<string, number[]>();
  for (const [outputCh, sourceCh] of mapping) {
    const offset = OUTPUT_CHANNEL_INDEX[outputCh];
    if (offset !== undefined) offsetsByChannel.set(sourceCh, [...(offsetsByChannel.get(sourceCh) ?? []), offset]);
  }

  const fullW = dataWindow.xMax - dataWindow.xMin + 1;
  const fullH = dataWindow.yMax - dataWindow.yMin + 1;
  const width = Math.ceil(fullW / factor);
  const height = Math.ceil(fullH / factor);
  const data = new Float32Array(width * height * 4);
  if (!mapping.has('A')) {
    for (let i = 3; i < data.length; i += 4) data[i] = 1.0;
  }
  const half = getHalfToFloatTable();

  const log = new BlockLog(countScanlineBlocks(header));
  await forEachScanlineChunk(reader, header, log, async (y0, packedData) => {
    if (y0 < dataWindow.yMin || y0 > dataWindow.yMax) {
      throw new DecoderError(
        'EXR',
        `Scanline chunk y=${y0} outside data window [${dataWindow.yMin}, ${dataWindow.yMax}]`,
      );
    }
    const numLines = Math.min(getLinesPerBlock(header.compression), dataWindow.yMax - y0 + 1);
    const ctx = makeBlockContext(channels, dataWindow.xMin, fullW, y0, numLines);
    const unpacked = await decompressBlock(packedData, header.compression, ctx);
    const view = new DataView(unpacked.buffer, unpacked.byteOffset, unpacked.byteLength);

    let pos = 0;
    for (let line = 0; line < numLines; line++) {
      const row = y0 - dataWindow.yMin + line;
      const outRow = Math.floor(row / factor);
      const rowsInBlock = Math.min(factor, fullH - outRow * factor);
      for (let c = 0; c < ctx.channels.length; c++) {
        const ch = ctx.channels[c];
        if (!ch) continue;
        const lineBytes = ch.nx * ch.size;
        const outOffsets = offsetsByChannel.get(channels[c]?.name ?? '');
        if (outOffsets && pos + lineBytes <= unpacked.length) {
          const rowStart = outRow * width * 4;
          for (const offset of outOffsets) {
            if (ch.size === 2) {
              addReducedRow(view, pos, half, fullW, factor, 1 / rowsInBlock, data, rowStart + offset);
            } else {
              addReducedFloatRow(view, pos, fullW, factor, 1 / rowsInBlock, data, rowStart + offset);
            }
          }
        }
        pos += lineBytes;
      }
    }
  });

  // A reduced row that lacks some of its lines would be too dark: clear it whole.
  const linesPerBlock = getLinesPerBlock(header.compression);
  const damage = log.finish((i) => {
    const firstRow = Math.floor((i * linesPerBlock) / factor);
    const lastRow = Math.min(height, Math.ceil(((i + 1) * linesPerBlock) / factor));
    data.fill(0, firstRow * width * 4, lastRow * width * 4);
  });

  return { data, width, height, damage };
}

/**
 * Resolve the output RGBA -> source channel mapping (default: the main image of the file).
 */
function resolveOutputMapping(header: EXRHeader, channelMapping?: Map<string, string>): Map<string, string> {
  const outputMapping = channelMapping && channelMapping.size > 0 ? channelMapping : resolveChannelMapping(header);
  if (outputMapping.size === 0) {
    throw new DecoderError('EXR', 'No supported channels found in EXR file');
  }

  if (header.compression === EXRCompression.HTJ2K256 || header.compression === EXRCompression.HTJ2K32) {
    const unreadable = unreadableHTChannels(header.channels, outputMapping.values());
    if (unreadable.length > 0) {
      throw new DecoderError(
        'EXR',
        `Cannot show ${unreadable.join(', ')}: with ${EXRCompression[header.compression]} compression ` +
          'only 16-bit channels can be read, and these are 32-bit',
      );
    }
  }
  return outputMapping;
}

/**
 * Compute the dimension of a mip level, respecting the rounding mode.
 * Per the OpenEXR spec: ROUND_DOWN uses floor, ROUND_UP uses ceil.
 * The minimum dimension at any level is 1.
 */
function levelSize(fullSize: number, level: number, roundingMode: EXRRoundingMode): number {
  if (level === 0) return fullSize;
  let size = fullSize;
  for (let i = 0; i < level; i++) {
    if (roundingMode === EXRRoundingMode.ROUND_UP) {
      size = Math.ceil(size / 2);
    } else {
      size = Math.max(1, Math.floor(size / 2));
    }
  }
  return Math.max(1, size);
}

/**
 * Compute the number of mip levels for a given dimension.
 */
function numMipLevels(size: number, roundingMode: EXRRoundingMode): number {
  let count = 1;
  let s = size;
  while (s > 1) {
    if (roundingMode === EXRRoundingMode.ROUND_UP) {
      s = Math.ceil(s / 2);
    } else {
      s = Math.max(1, Math.floor(s / 2));
    }
    count++;
  }
  return count;
}

/**
 * Validate that a tile grid does not exceed the maximum allowed tile count.
 * Throws a DecoderError if the total number of tiles for a given level
 * would be unreasonably large, indicating a malformed or malicious file.
 *
 * @param numXTiles - Number of tiles along the X axis
 * @param numYTiles - Number of tiles along the Y axis
 * @param context - Description of where this check is happening (for error messages)
 */
function validateTileCount(numXTiles: number, numYTiles: number, context: string): void {
  if (numXTiles <= 0 || numYTiles <= 0) {
    throw new DecoderError('EXR', `Invalid tile grid dimensions: ${numXTiles}x${numYTiles} tiles (${context})`);
  }
  const totalTiles = numXTiles * numYTiles;
  if (totalTiles > MAX_TILES_PER_LEVEL) {
    throw new DecoderError(
      'EXR',
      `Tile count ${numXTiles}x${numYTiles} = ${totalTiles} exceeds maximum of ${MAX_TILES_PER_LEVEL} (${context}). File may be malformed.`,
    );
  }
}

/**
 * Compute total number of offset table entries for a tiled image,
 * accounting for level mode (ONE_LEVEL, MIPMAP_LEVELS, RIPMAP_LEVELS).
 */
function computeTotalTileOffsets(width: number, height: number, tileDesc: EXRTileDesc): number {
  const { xSize, ySize, levelMode, roundingMode } = tileDesc;

  if (levelMode === EXRLevelMode.ONE_LEVEL) {
    const nx = Math.ceil(width / xSize);
    const ny = Math.ceil(height / ySize);
    validateTileCount(nx, ny, 'ONE_LEVEL offset table');
    return nx * ny;
  }

  if (levelMode === EXRLevelMode.MIPMAP_LEVELS) {
    // Validate level 0 (largest level) — smaller levels will always have fewer tiles
    validateTileCount(Math.ceil(width / xSize), Math.ceil(height / ySize), 'MIPMAP_LEVELS level 0 offset table');
    const nLevels = numMipLevels(Math.max(width, height), roundingMode);
    let total = 0;
    for (let l = 0; l < nLevels; l++) {
      const lw = levelSize(width, l, roundingMode);
      const lh = levelSize(height, l, roundingMode);
      total += Math.ceil(lw / xSize) * Math.ceil(lh / ySize);
    }
    return total;
  }

  // RIPMAP_LEVELS
  // Validate level 0 (largest level) — smaller levels will always have fewer tiles
  validateTileCount(Math.ceil(width / xSize), Math.ceil(height / ySize), 'RIPMAP_LEVELS level 0 offset table');
  const nXLevels = numMipLevels(width, roundingMode);
  const nYLevels = numMipLevels(height, roundingMode);
  let total = 0;
  for (let ly = 0; ly < nYLevels; ly++) {
    for (let lx = 0; lx < nXLevels; lx++) {
      const lw = levelSize(width, lx, roundingMode);
      const lh = levelSize(height, ly, roundingMode);
      total += Math.ceil(lw / xSize) * Math.ceil(lh / ySize);
    }
  }
  return total;
}

/**
 * Decode tiled image data. For multi-level images (MIPMAP/RIPMAP) only level 0
 * (full resolution) is decoded.
 *
 * Tiles are read one after another in file order. In a multi-part file
 * (`partIndex` given) every tile starts with its part number, and tiles of
 * other parts are skipped. Reading stops at the end of a truncated file.
 */
async function decodeTiledImage(
  reader: EXRDataReader,
  header: EXRHeader,
  channelMapping?: Map<string, string>,
  partIndex?: number,
): Promise<DecodedPixels> {
  const dataWindow = header.dataWindow;
  const width = dataWindow.xMax - dataWindow.xMin + 1;
  const height = dataWindow.yMax - dataWindow.yMin + 1;
  const tileDesc = header.tileDesc;
  if (!tileDesc) {
    throw new DecoderError('EXR', 'Tiled EXR file missing tiles attribute');
  }
  const tileXSize = tileDesc.xSize;
  const tileYSize = tileDesc.ySize;
  const isMultiPart = partIndex !== undefined;

  // Same output routing as scanline images, including Y/RY/BY -> RGB.
  const out = createScanlineOutput(header, resolveOutputMapping(header, channelMapping));

  // Compute tile grid for level 0 (full resolution)
  const numXTiles = Math.ceil(width / tileXSize);
  const numYTiles = Math.ceil(height / tileYSize);
  validateTileCount(numXTiles, numYTiles, `${isMultiPart ? 'multi-part ' : ''}tiled image level 0`);
  const log = new BlockLog(numXTiles * numYTiles);

  // The offset table covers all levels. Multi-part files have theirs read already.
  if (!isMultiPart) reader.skip(computeTotalTileOffsets(width, height, tileDesc) * 8);

  const MAX_CHUNKS = log.total * 1024 * 2; // generous upper bound for other levels and interleaved parts
  let chunksRead = 0;
  let level0Read = 0;
  while (level0Read < log.total) {
    if (++chunksRead > MAX_CHUNKS) {
      throw new DecoderError('EXR', 'Too many chunks read while seeking target part, file may be corrupt');
    }
    let tileX: number;
    let tileY: number;
    let packedData: Uint8Array;
    try {
      const isOurs = !isMultiPart || reader.readInt32() === partIndex;
      tileX = reader.readInt32();
      tileY = reader.readInt32();
      const levelX = reader.readInt32();
      const levelY = reader.readInt32();
      const packedSize = reader.readInt32();
      // Skip other parts, and the lower resolution levels of a mipmap or ripmap
      if (!isOurs || levelX !== 0 || levelY !== 0) {
        reader.skip(packedSize);
        continue;
      }
      packedData = reader.readBytes(packedSize);
    } catch (error) {
      log.fail(error);
      break;
    }
    level0Read++;
    if (tileX < 0 || tileX >= numXTiles || tileY < 0 || tileY >= numYTiles) continue;

    try {
      await decodeTile(header, tileX, tileY, packedData, out);
      log.markDecoded(tileY * numXTiles + tileX);
    } catch (error) {
      log.fail(error);
    }
  }

  const data = finishScanlineOutput(out);
  const damage = log.finish((i) => {
    const x0 = (i % numXTiles) * tileXSize;
    const y0 = Math.floor(i / numXTiles) * tileYSize;
    for (let y = y0; y < Math.min(y0 + tileYSize, height); y++) {
      data.fill(0, (y * width + x0) * 4, (y * width + Math.min(x0 + tileXSize, width)) * 4);
    }
  });
  return { data, damage };
}

/** Decompress one level 0 tile and write its pixels into the output. */
async function decodeTile(
  header: EXRHeader,
  tileX: number,
  tileY: number,
  packedData: Uint8Array,
  out: ScanlineOutput,
): Promise<void> {
  const tileXSize = header.tileDesc?.xSize ?? 0;
  const tileYSize = header.tileDesc?.ySize ?? 0;
  const left = tileX * tileXSize;
  const top = tileY * tileYSize;
  const tileWidth = Math.min(tileXSize, out.width - left);
  const tileHeight = Math.min(tileYSize, out.height - top);

  // Tiles never use channel subsampling; tile lines are relative to the tile.
  const ctx = makeBlockContext(header.channels, 0, tileWidth, 0, tileHeight, true);
  const unpacked = await decompressBlock(packedData, header.compression, ctx);
  const view = new DataView(unpacked.buffer, unpacked.byteOffset, unpacked.byteLength);

  const half = getHalfToFloatTable();

  let pos = 0;
  for (let line = 0; line < tileHeight; line++) {
    const rowBase = (top + line) * out.width + left;
    for (const ch of ctx.channels) {
      for (const { buf, stride, offset } of out.targets.get(ch.name) ?? []) {
        for (let x = 0; x < tileWidth; x++) {
          const at = pos + x * ch.size;
          buf[(rowBase + x) * stride + offset] = readSample(view, at, ch.pixelType, half);
        }
      }
      pos += tileWidth * ch.size;
    }
  }
}

/**
 * Decode scanline image data from a multi-part EXR file.
 * Multi-part chunks carry a part number before the y coordinate. When the
 * part's offset table is usable, each chunk is read via its offset (so line
 * order does not matter); otherwise chunks are scanned sequentially.
 */
async function decodeMultiPartScanlineImage(
  reader: EXRDataReader,
  header: EXRHeader,
  targetPartIndex: number,
  channelMapping?: Map<string, string>,
  partOffsets?: bigint[],
): Promise<DecodedPixels> {
  const outputMapping = resolveOutputMapping(header, channelMapping);
  const out = createScanlineOutput(header, outputMapping);

  const log = new BlockLog(countScanlineBlocks(header));
  const startPosition = reader.position;

  const useOffsets =
    partOffsets !== undefined &&
    partOffsets.length === log.total &&
    isOffsetTableUsable(partOffsets, 0, reader.byteLength) &&
    partOffsets.every((o) => {
      reader.position = Number(o);
      return reader.readInt32() === targetPartIndex;
    });

  if (!useOffsets) reader.position = startPosition;
  const MAX_CHUNKS = log.total * 1024 * 2; // generous upper bound for interleaved parts
  let totalChunksRead = 0;
  let read = 0;
  while (read < log.total) {
    if (++totalChunksRead > MAX_CHUNKS) {
      throw new DecoderError('EXR', 'Too many chunks read while seeking target part, file may be corrupt');
    }
    if (useOffsets) reader.position = Number(partOffsets[read] ?? 0n);
    let y: number;
    let packedData: Uint8Array;
    try {
      const partNumber = reader.readInt32();
      y = reader.readInt32();
      const packedSize = reader.readInt32();
      if (partNumber !== targetPartIndex) {
        reader.skip(packedSize);
        continue;
      }
      read++;
      packedData = reader.readBytes(packedSize);
    } catch (error) {
      log.fail(error);
      if (useOffsets) continue;
      break; // without offsets there is no way to find the next chunk
    }
    await decodeScanlineBlock(header, log, y, () => decodeScanlineChunk(header, y, packedData, out));
  }

  return finishScanlineBlocks(header, out, log);
}

/**
 * Supported compression types for validation
 */
const SUPPORTED_COMPRESSION = [
  EXRCompression.NONE,
  EXRCompression.RLE,
  EXRCompression.ZIPS,
  EXRCompression.ZIP,
  EXRCompression.PIZ,
  EXRCompression.PXR24,
  EXRCompression.B44,
  EXRCompression.B44A,
  EXRCompression.DWAA,
  EXRCompression.DWAB,
  EXRCompression.HTJ2K256,
  EXRCompression.HTJ2K32,
];

/**
 * Deep data types that we don't yet support (deeptile).
 * deepscanline IS supported via compositeDeepScanline().
 */
const UNSUPPORTED_DEEP_DATA_TYPES = ['deeptile'];

/**
 * Validate compression type is supported
 */
function validateCompression(compression: EXRCompression, partLabel?: string): void {
  if (!SUPPORTED_COMPRESSION.includes(compression)) {
    const compressionName = EXRCompression[compression] || `unknown(${compression})`;
    const prefix = partLabel ? `Part '${partLabel}': ` : '';
    throw new DecoderError(
      'EXR',
      `${prefix}Unsupported EXR compression type: ${compressionName}. Supported types: NONE, RLE, ZIP, ZIPS, PIZ, PXR24, B44, B44A, DWAA, DWAB, HTJ2K256, HTJ2K32`,
    );
  }
}

/**
 * Supported compression types for deep data.
 * Deep images only support NONE, RLE, ZIPS, and ZIP.
 */
const SUPPORTED_DEEP_COMPRESSION = [EXRCompression.NONE, EXRCompression.RLE, EXRCompression.ZIPS, EXRCompression.ZIP];

/**
 * Validate compression type is supported for deep data
 */
function validateDeepCompression(compression: EXRCompression, partLabel?: string): void {
  if (!SUPPORTED_DEEP_COMPRESSION.includes(compression)) {
    const compressionName = EXRCompression[compression] || `unknown(${compression})`;
    const prefix = partLabel ? `Part '${partLabel}': ` : '';
    throw new DecoderError(
      'EXR',
      `${prefix}Unsupported compression for deep data: ${compressionName}. Deep images support: NONE, RLE, ZIP, ZIPS`,
    );
  }
}

/** The part of a deep chunk after its y coordinate. */
interface DeepChunk {
  packedCounts: Uint8Array;
  packedSamples: Uint8Array;
  unpackedSize: number;
}

function readDeepChunk(reader: EXRDataReader): DeepChunk {
  const countsSize = Number(reader.readUint64());
  const samplesSize = Number(reader.readUint64());
  const unpackedSize = Number(reader.readUint64());
  return {
    packedCounts: reader.readBytes(countsSize),
    packedSamples: reader.readBytes(samplesSize),
    unpackedSize,
  };
}

/** Decompress the sample counts or the samples of a deep chunk. */
async function decompressDeepData(
  packed: Uint8Array,
  compression: EXRCompression,
  unpackedSize: number,
): Promise<Uint8Array> {
  if (compression === EXRCompression.NONE || packed.length >= unpackedSize) {
    if (packed.length < unpackedSize) throw new DecoderError('EXR', 'Deep data: truncated chunk');
    return packed;
  }
  if (compression !== EXRCompression.RLE) return await decompressZlib(packed, unpackedSize);
  // Two RLE bytes give at most 128: refuse sizes that cannot be true before allocating
  if (unpackedSize > packed.length * 64) throw new DecoderError('EXR', 'Deep data: invalid chunk size');
  return decompressRLE(packed, unpackedSize);
}

/**
 * Decode a deep scanline EXR image and composite it into a flat RGBA image.
 *
 * Every chunk holds (after the part number of multi-part files):
 *   - y coordinate (int32) and three sizes (uint64): packed sample counts,
 *     packed samples, unpacked samples
 *   - sample counts: one int32 per pixel, cumulative along each line (every
 *     line starts again from zero)
 *   - samples: for each line, for each channel in header order, the values of
 *     all samples of that line from left to right
 *
 * Samples are composited front to back (by Z, then ZBack) with the Over
 * operator; colors are premultiplied:
 *   C_out = C_front + (1 - A_front) * C_back
 *   A_out = A_front + (1 - A_front) * A_back
 * Without an alpha channel every sample is opaque, so the nearest one is shown.
 * Data such as depth or object IDs cannot be mixed: it is taken from the nearest sample.
 */
async function decodeDeepScanlineImage(
  reader: EXRDataReader,
  header: EXRHeader,
  channelMapping: Map<string, string>,
  isData: boolean,
  part?: { index: number; offsets: bigint[] },
): Promise<DecodedPixels> {
  const { xMin, yMin, xMax, yMax } = header.dataWindow;
  const width = xMax - xMin + 1;
  const height = yMax - yMin + 1;
  const linesPerBlock = getLinesPerBlock(header.compression);
  const output = new Float32Array(width * height * 4);
  const log = new BlockLog(countScanlineBlocks(header));

  const mapping = resolveOutputMapping(header, channelMapping);
  const alphaName = mapping.get('A') ?? 'A';
  const bytesPerSample = header.channels.reduce((sum, ch) => sum + pixelTypeSize(ch.pixelType), 0);

  const decodeChunk = async (y: number, chunk: DeepChunk): Promise<void> => {
    if (y < yMin || y > yMax) {
      throw new DecoderError('EXR', `Scanline chunk y=${y} outside data window [${yMin}, ${yMax}]`);
    }
    const lines = Math.min(linesPerBlock, yMax - y + 1);
    const countBytes = await decompressDeepData(chunk.packedCounts, header.compression, lines * width * 4);
    const counts = new DataView(countBytes.buffer, countBytes.byteOffset, countBytes.byteLength);

    let totalSamples = 0;
    for (let line = 0; line < lines; line++) {
      let previous = 0;
      for (let x = 0; x < width; x++) {
        const end = counts.getInt32((line * width + x) * 4, true);
        if (end < previous) throw new DecoderError('EXR', 'Deep data: invalid sample counts');
        previous = end;
      }
      totalSamples += previous;
    }
    if (totalSamples * bytesPerSample !== chunk.unpackedSize) {
      throw new DecoderError('EXR', 'Deep data: sample counts do not match the sample data');
    }

    const sampleBytes = await decompressDeepData(chunk.packedSamples, header.compression, chunk.unpackedSize);
    const samples = new DataView(sampleBytes.buffer, sampleBytes.byteOffset, sampleBytes.byteLength);

    let pos = 0;
    for (let line = 0; line < lines; line++) {
      const lineSamples = counts.getInt32((line * width + width - 1) * 4, true);
      // Values of every channel that is needed, for all samples of the line
      const values = new Map<string, Float32Array>();
      const needed = new Set([...mapping.values(), alphaName, 'Z', 'ZBack']);
      for (const ch of header.channels) {
        if (needed.has(ch.name)) {
          values.set(ch.name, readSampleRow(samples, pos, lineSamples, ch.pixelType));
        }
        pos += lineSamples * pixelTypeSize(ch.pixelType);
      }

      const rowStart = (y - yMin + line) * width * 4;
      compositeDeepLine(
        (x) => counts.getInt32((line * width + x) * 4, true),
        ['R', 'G', 'B'].map((output) => values.get(mapping.get(output) ?? '')),
        values.get(alphaName),
        values.get('Z'),
        values.get('ZBack'),
        isData,
        output.subarray(rowStart, rowStart + width * 4),
      );
    }
  };

  const offsets = part?.offsets ?? [];
  if (!part) {
    for (let i = 0; i < log.total; i++) offsets.push(reader.readUint64());
  }
  const useOffsets = offsets.length === log.total && isOffsetTableUsable(offsets, 0, reader.byteLength);

  const MAX_CHUNKS = log.total * 1024 * 2; // generous upper bound for interleaved parts
  let chunksRead = 0;
  let read = 0;
  while (read < log.total) {
    if (++chunksRead > MAX_CHUNKS) {
      throw new DecoderError('EXR', 'Too many chunks read while seeking target part, file may be corrupt');
    }
    if (useOffsets) reader.position = Number(offsets[read] ?? 0n);
    let y: number;
    let chunk: DeepChunk;
    try {
      const isOurs = !part || reader.readInt32() === part.index;
      y = reader.readInt32();
      if (isOurs || useOffsets) read++;
      chunk = readDeepChunk(reader);
      if (!isOurs) continue;
    } catch (error) {
      log.fail(error);
      if (useOffsets) continue;
      break; // without offsets there is no way to find the next chunk
    }
    await decodeScanlineBlock(header, log, y, () => decodeChunk(y, chunk));
  }

  const blockSize = linesPerBlock * width * 4;
  const damage = log.finish((i) => output.fill(0, i * blockSize, (i + 1) * blockSize));
  return { data: output, damage };
}

/** Read `count` consecutive values. */
function readSampleRow(view: DataView, pos: number, count: number, pixelType: EXRPixelType): Float32Array {
  const row = new Float32Array(count);
  const size = pixelTypeSize(pixelType);
  const half = getHalfToFloatTable();
  for (let i = 0; i < count; i++) row[i] = readSample(view, pos + i * size, pixelType, half);
  return row;
}

/** Composite the samples of one line into RGBA. `sampleEnd(x)` is the end of pixel x's samples. */
function compositeDeepLine(
  sampleEnd: (x: number) => number,
  colors: (Float32Array | undefined)[],
  alpha: Float32Array | undefined,
  z: Float32Array | undefined,
  zBack: Float32Array | undefined,
  isData: boolean,
  out: Float32Array,
): void {
  const order: number[] = [];
  let start = 0;
  for (let x = 0; x * 4 < out.length; x++) {
    const end = sampleEnd(x);
    order.length = 0;
    for (let s = start; s < end; s++) order.push(s);
    start = end;
    if (z && order.length > 1) {
      // Sorting is stable, so samples at the same depth keep their order
      order.sort((a, b) => (z[a] ?? 0) - (z[b] ?? 0) || (zBack ? (zBack[a] ?? 0) - (zBack[b] ?? 0) : 0));
    }

    const at = x * 4;
    let covered = 0;
    for (const s of order) {
      if (covered >= 1) break;
      const visible = 1 - covered;
      if (!isData) {
        for (let c = 0; c < 3; c++) out[at + c] = (out[at + c] ?? 0) + visible * (colors[c]?.[s] ?? 0);
      } else if (s === order[0]) {
        for (let c = 0; c < 3; c++) out[at + c] = colors[c]?.[s] ?? 0;
      }
      // Clamped: an alpha above 1 would make the next samples negative
      covered += visible * (alpha ? Math.max(0, Math.min(1, alpha[s] ?? 0)) : 1);
    }
    out[at + 3] = Math.min(1, covered);
  }
}

/**
 * Apply uncrop: expand pixel buffer from dataWindow to displayWindow dimensions.
 *
 * When the EXR data window is smaller than (or offset from) the display window,
 * the decoded data covers only the data window region.  This function creates a
 * new buffer with the display window dimensions, fills it with transparent black
 * (0,0,0,0), and copies the data window pixels at the correct offset.
 *
 * @param data        Decoded pixel data (Float32Array, 4 channels RGBA)
 * @param dataWindow  The EXR data window box
 * @param displayWindow The EXR display window box
 * @returns           { data, width, height } expanded to display window size,
 *                    or the original data unchanged if no uncrop is needed.
 */
export function applyUncrop(
  data: Float32Array,
  dataWindow: EXRBox2i,
  displayWindow: EXRBox2i,
): { data: Float32Array; width: number; height: number } {
  const dwWidth = dataWindow.xMax - dataWindow.xMin + 1;
  const dwHeight = dataWindow.yMax - dataWindow.yMin + 1;
  const dispWidth = displayWindow.xMax - displayWindow.xMin + 1;
  const dispHeight = displayWindow.yMax - displayWindow.yMin + 1;

  const numChannels = 4;
  const expectedLength = dwWidth * dwHeight * numChannels;
  if (data.length !== expectedLength) {
    throw new DecoderError(
      'EXR',
      `applyUncrop: data length ${data.length} does not match expected ${expectedLength} (${dwWidth}x${dwHeight}x${numChannels})`,
    );
  }

  // No uncrop needed if windows are identical
  if (
    dataWindow.xMin === displayWindow.xMin &&
    dataWindow.yMin === displayWindow.yMin &&
    dataWindow.xMax === displayWindow.xMax &&
    dataWindow.yMax === displayWindow.yMax
  ) {
    return { data, width: dwWidth, height: dwHeight };
  }

  // New buffer initialized to zero (transparent black)
  const output = new Float32Array(dispWidth * dispHeight * numChannels);

  // Compute the offset of the data window inside the display window
  const offsetX = dataWindow.xMin - displayWindow.xMin;
  const offsetY = dataWindow.yMin - displayWindow.yMin;

  // Copy rows from the data window into the correct position
  for (let row = 0; row < dwHeight; row++) {
    const dstY = offsetY + row;
    if (dstY < 0 || dstY >= dispHeight) continue;

    // Compute horizontal clipping
    const srcXStart = Math.max(0, -offsetX);
    const dstXStart = Math.max(0, offsetX);
    const copyWidth = Math.min(dwWidth - srcXStart, dispWidth - dstXStart);
    if (copyWidth <= 0) continue;

    const srcOffset = (row * dwWidth + srcXStart) * numChannels;
    const dstOffset = (dstY * dispWidth + dstXStart) * numChannels;
    const count = copyWidth * numChannels;

    output.set(data.subarray(srcOffset, srcOffset + count), dstOffset);
  }

  return { data: output, width: dispWidth, height: dispHeight };
}

/**
 * Decode a single-part EXR file
 */
async function decodeSinglePart(
  reader: EXRDataReader,
  header: EXRHeader,
  options?: EXRDecodeOptions,
): Promise<EXRDecodeResult> {
  // Check for deep data
  const isDeepScanline = header.type === 'deepscanline' || (header.nonImage && !header.tiled);
  const isDeepTile = header.type === 'deeptile';

  if (isDeepTile) {
    throw new DecoderError(
      'EXR',
      'This file contains deep tiled image data (deeptile) which cannot be decoded. ' +
        'Deep tiled images store per-pixel depth samples that require specialized rendering. ' +
        'Only flat (scanline/tiled) and deep scanline EXR formats are currently supported.',
    );
  }

  if (isDeepScanline) {
    validateDeepCompression(header.compression);

    const { data: rawData, damage } = await decodeDeepScanlineImage(
      reader,
      header,
      resolveChannelMapping(header, options),
      describeLayer(header, options).isData,
    );

    const uncropped = applyUncrop(rawData, header.dataWindow, header.displayWindow);

    const layers = extractLayerInfo(header.channels);

    return {
      width: uncropped.width,
      height: uncropped.height,
      data: uncropped.data,
      channels: 4,
      header,
      layers,
      ...describeLayer(header, options),
      damage,
    };
  }

  if (header.tiled) {
    if (!header.tileDesc) {
      throw new DecoderError('EXR', 'Tiled EXR file missing tiles attribute');
    }

    validateCompression(header.compression);

    const channelMapping = resolveChannelMapping(header, options);
    const { data: rawData, damage } = await decodeTiledImage(reader, header, channelMapping);

    const uncropped = applyUncrop(rawData, header.dataWindow, header.displayWindow);

    const layers = extractLayerInfo(header.channels);

    return {
      width: uncropped.width,
      height: uncropped.height,
      data: uncropped.data,
      channels: 4,
      header,
      layers,
      ...describeLayer(header, options),
      damage,
    };
  }

  validateCompression(header.compression);

  const channelMapping = resolveChannelMapping(header, options);
  const downscale = options?.downscale ?? 1;
  if (downscale > 1) {
    const reduced = await decodeScanlineImageReduced(reader, header, channelMapping, downscale);
    if (reduced) {
      return {
        ...reduced,
        channels: 4,
        header,
        layers: extractLayerInfo(header.channels),
        ...describeLayer(header, options),
        downscale,
      };
    }
  }
  const { data: rawData, damage } = await decodeScanlineImage(reader, header, channelMapping);

  // Apply uncrop: expand data window to display window if they differ
  const uncropped = applyUncrop(rawData, header.dataWindow, header.displayWindow);

  const layers = extractLayerInfo(header.channels);

  return {
    width: uncropped.width,
    height: uncropped.height,
    data: uncropped.data,
    channels: 4,
    header,
    layers,
    ...describeLayer(header, options),
    damage,
  };
}

/**
 * Decode a multi-part EXR file
 */
async function decodeMultiPart(
  reader: EXRDataReader,
  partHeaders: EXRHeader[],
  options?: EXRDecodeOptions,
): Promise<EXRDecodeResult> {
  const partLayers = listPartLayers(partHeaders);
  let partOptions = options;
  let partIndex = options?.partIndex ?? findMainPart(partHeaders);
  if (options?.layer && options.partIndex === undefined) {
    const entry = partLayers.find((layer) => layer.info.name === options.layer);
    if (entry) {
      partIndex = entry.info.partIndex;
      partOptions = { ...options, layer: entry.nameInPart };
    }
  }

  if (typeof partIndex !== 'number' || !Number.isFinite(partIndex) || !Number.isInteger(partIndex)) {
    throw new DecoderError('EXR', `Invalid part index: ${partIndex}. Must be a non-negative integer.`);
  }

  if (partIndex < 0 || partIndex >= partHeaders.length) {
    throw new DecoderError(
      'EXR',
      `Part index ${partIndex} is out of range. File has ${partHeaders.length} part(s) (indices 0-${partHeaders.length - 1}).`,
    );
  }

  const selectedHeader = partHeaders[partIndex];
  if (!selectedHeader) {
    throw new DecoderError('EXR', `Invalid part index ${partIndex}`);
  }
  const partLabel = selectedHeader.name || `part ${partIndex}`;

  // Check for unsupported deep data types
  if (selectedHeader.type && UNSUPPORTED_DEEP_DATA_TYPES.includes(selectedHeader.type)) {
    const decodableParts = partHeaders
      .map((ph, idx) => ({ idx, name: ph.name, type: ph.type }))
      .filter((p) => !p.type || !UNSUPPORTED_DEEP_DATA_TYPES.includes(p.type));

    if (decodableParts.length > 0) {
      const suggestions = decodableParts
        .map((p) => `part ${p.idx}${p.name ? ` ('${p.name}')` : ''} [${p.type || 'unknown'}]`)
        .join(', ');
      throw new DecoderError(
        'EXR',
        `Part '${partLabel}' has type '${selectedHeader.type}' which is deep tiled data and cannot be decoded. ` +
          `Deep tiled images require per-pixel depth samples that are not yet supported. ` +
          `This file has decodable parts: ${suggestions}. ` +
          `Use the partIndex option to select one of them.`,
      );
    }

    throw new DecoderError(
      'EXR',
      `Part '${partLabel}' has type '${selectedHeader.type}' which is deep tiled data and cannot be decoded. ` +
        `Deep tiled images require per-pixel depth samples that are not yet supported. ` +
        `All parts in this file use unsupported deep tile format.`,
    );
  }

  // Check for tiled parts
  const isTiledPart = selectedHeader.type === 'tiledimage' || selectedHeader.tiled;
  if (isTiledPart) {
    if (!selectedHeader.tileDesc) {
      throw new DecoderError('EXR', `Part '${partLabel}': Tiled EXR part missing tiles attribute`);
    }
  }

  validateCompression(selectedHeader.compression, partLabel);

  // Build part info for all parts
  const partsInfo: EXRPartInfo[] = partHeaders.map((ph, idx) => ({
    index: idx,
    name: ph.name,
    type: ph.type,
    view: ph.view,
    channels: ph.channels.map((ch) => ch.name),
    dataWindow: ph.dataWindow,
    compression: EXRCompression[ph.compression] || `unknown(${ph.compression})`,
  }));

  // In multi-part EXR, after all part headers, offset tables come for each part.
  // Each part has its own offset table, and the data for each part follows.
  // We need to read the offset tables for all parts to find where our part's data starts.

  // Read offset tables for all parts
  const partOffsetTables: bigint[][] = [];
  for (const ph of partHeaders) {
    const dw = ph.dataWindow;
    const partHeight = dw.yMax - dw.yMin + 1;

    let numBlocks: number;
    const isTiledPartEntry = ph.type === 'tiledimage' || ph.tiled;
    if (isTiledPartEntry && ph.tileDesc) {
      const partWidth = dw.xMax - dw.xMin + 1;
      numBlocks = computeTotalTileOffsets(partWidth, partHeight, ph.tileDesc);
    } else {
      const linesPerBlock = getLinesPerBlock(ph.compression);
      numBlocks = Math.ceil(partHeight / linesPerBlock);
    }

    const offsets: bigint[] = [];
    for (let i = 0; i < numBlocks; i++) {
      offsets.push(reader.readUint64());
    }
    partOffsetTables.push(offsets);
  }

  // Position reader to the start of the selected part's data using offset table.
  // In multi-part EXR, each chunk starts with: partNumber (int32) + y (int32) + packedSize (int32) + data
  // The offset table entries point to the start of each chunk (at the partNumber field).
  const selectedOffsets = partOffsetTables[partIndex] ?? [];
  // An unfinished file has zeros there: then stay at the first chunk, right after the tables.
  const firstOffset = Number(selectedOffsets[0] ?? 0n);
  if (firstOffset >= reader.position && firstOffset < reader.byteLength) {
    reader.position = firstOffset;
  }

  // Decode data for the selected part
  const channelMapping = resolveChannelMapping(selectedHeader, partOptions);
  const shownLayer = resolveLayer(selectedHeader, partOptions);
  const isData = isDataLayer(selectedHeader.channels, shownLayer);
  const isDeepScanlinePart = selectedHeader.type === 'deepscanline';

  let rawData: Float32Array;
  let damage: EXRDamage | undefined;
  if (isDeepScanlinePart) {
    validateDeepCompression(selectedHeader.compression, partLabel);
    ({ data: rawData, damage } = await decodeDeepScanlineImage(reader, selectedHeader, channelMapping, isData, {
      index: partIndex,
      offsets: selectedOffsets,
    }));
  } else if (isTiledPart) {
    ({ data: rawData, damage } = await decodeTiledImage(reader, selectedHeader, channelMapping, partIndex));
  } else {
    ({ data: rawData, damage } = await decodeMultiPartScanlineImage(
      reader,
      selectedHeader,
      partIndex,
      channelMapping,
      partOffsetTables[partIndex],
    ));
  }

  // Apply uncrop: expand data window to display window if they differ
  const uncropped = applyUncrop(rawData, selectedHeader.dataWindow, selectedHeader.displayWindow);

  const shownName = partLayers.find((l) => l.info.partIndex === partIndex && l.nameInPart === shownLayer)?.info.name;

  return {
    width: uncropped.width,
    height: uncropped.height,
    data: uncropped.data,
    channels: 4,
    header: selectedHeader,
    layers: partLayers.map((layer) => layer.info),
    decodedLayer: options?.layer ?? shownName,
    isData,
    parts: partsInfo,
    decodedPartIndex: partIndex,
    damage,
  };
}

/**
 * Main EXR decode function
 *
 * @param buffer - The EXR file data
 * @param options - Optional decode settings for layer selection, channel remapping, and part selection
 */
export async function decodeEXR(buffer: ArrayBuffer, options?: EXRDecodeOptions): Promise<EXRDecodeResult> {
  const downscale = options?.downscale ?? 1;
  if (!Number.isInteger(downscale) || downscale < 1) {
    throw new DecoderError('EXR', `Invalid downscale: ${downscale}. Must be a positive integer.`);
  }
  const result = await decodeEXRImage(buffer, options);
  if (downscale === 1 || result.downscale === downscale) return result;

  // Tiled, multi-part, deep, uncropped and luma/chroma images: reduce after decoding.
  return {
    ...result,
    ...downsampleFloatImage(result.data, result.width, result.height, result.channels, downscale),
    downscale,
  };
}

async function decodeEXRImage(buffer: ArrayBuffer, options?: EXRDecodeOptions): Promise<EXRDecodeResult> {
  // Validate buffer size
  if (!buffer || buffer.byteLength < 8) {
    throw new DecoderError('EXR', 'Invalid EXR file: buffer too small (minimum 8 bytes for magic + version)');
  }

  const reader = new EXRDataReader(buffer);

  // Peek at the version field to check if this is multi-part
  const magic = reader.readUint32();
  if (magic !== EXR_MAGIC) {
    throw new DecoderError('EXR', 'Invalid EXR file: wrong magic number');
  }
  const versionField = reader.readUint32();
  const isMultiPart = (versionField & 0x1000) !== 0;

  // Reset reader to start for full parsing
  reader.position = 0;

  if (isMultiPart) {
    const { partHeaders } = parseMultiPartHeaders(reader);
    return decodeMultiPart(reader, partHeaders, options);
  } else {
    const header = parseHeader(reader);
    return decodeSinglePart(reader, header, options);
  }
}

/**
 * Detect named color primaries from EXR chromaticities header attribute.
 * Matches against known CIE xy values for BT.709, BT.2020, and Display-P3 (the
 * renderer's named fast paths). Returns undefined for anything else (e.g. ACES
 * AP0/AP1, DCI-P3), which exrToIPImage passes on as raw chromaticities.
 *
 * @param chromaticities - Float32Array of 8 values: [Rx, Ry, Gx, Gy, Bx, By, Wx, Wy]
 * @param tolerance - Maximum deviation per coordinate (default 0.005)
 */
export function detectColorPrimariesFromChromaticities(
  chromaticities: Float32Array,
  tolerance = 0.005,
): ColorPrimaries | undefined {
  return namedPrimariesForChromaticities(chromaticities, tolerance);
}

/**
 * Convert EXR decode result to IPImage
 */
export function exrToIPImage(result: EXRDecodeResult, sourcePath?: string): IPImage {
  const metadata: ImageMetadata = {
    colorSpace: 'linear', // EXR is typically linear
    sourcePath,
    attributes: {
      compression: EXRCompression[result.header.compression],
      pixelAspectRatio: result.header.pixelAspectRatio,
      dataWindow: result.header.dataWindow,
      displayWindow: result.header.displayWindow,
      // Include layer information for UI
      exrLayers: result.layers,
      exrDecodedLayer: result.decodedLayer,
      // Include all available channels
      exrChannels: result.header.channels.map((ch) => ch.name),
      // Multi-part info
      exrParts: result.parts,
      exrDecodedPartIndex: result.decodedPartIndex,
      // Set when part of a damaged file is missing
      exrDamage: result.damage,
    },
  };

  const chroma = result.header.chromaticities;
  // The primaries describe colour channels: normals or motion must keep their values.
  if (chroma && !(result.isData ?? isDataLayer(result.header.channels, result.decodedLayer))) {
    if (metadata.attributes) {
      metadata.attributes.chromaticities = Array.from(chroma);
      const known = identifyChromaticities(chroma);
      if (known) metadata.attributes.primaries = CHROMATICITIES_LABELS[known];
    }
    const detected = detectColorPrimariesFromChromaticities(chroma);
    if (detected) {
      if (detected !== 'bt709') metadata.colorPrimaries = detected;
    } else if (isValidChromaticities(chroma)) {
      // Any other primaries (ACES AP0/AP1, DCI-P3, custom): the renderer
      // derives the matrix to BT.709/D65 from the chromaticities.
      metadata.chromaticities = Array.from(chroma);
    }
  }

  return new IPImage({
    width: result.width,
    height: result.height,
    channels: result.channels,
    dataType: 'float32',
    data: result.data.buffer as ArrayBuffer,
    metadata,
  });
}

/**
 * Check if a file is an EXR file by checking magic number
 */
export function isEXRFile(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 4) {
    return false;
  }
  const view = new DataView(buffer);
  return view.getUint32(0, true) === EXR_MAGIC;
}

/**
 * Get basic info from EXR header without fully decoding
 */
export function getEXRInfo(buffer: ArrayBuffer): {
  width: number;
  height: number;
  channels: string[];
  /** Aggregated channels from all parts (for multi-part files). Equals channels for single-part. */
  allChannels?: string[];
  compression: string;
  layers: EXRLayerInfo[];
  /** Number of parts (1 for single-part, >1 for multi-part) */
  partCount?: number;
  /** Part info for multi-part files */
  parts?: EXRPartInfo[];
  /** Multi-view attribute (e.g., ["left", "right"]) */
  multiView?: string[];
} | null {
  try {
    const reader = new EXRDataReader(buffer);

    // Peek at multi-part flag
    reader.readUint32(); // magic
    const versionField = reader.readUint32();
    const isMultiPart = (versionField & 0x1000) !== 0;
    reader.position = 0;

    if (isMultiPart) {
      const { partHeaders } = parseMultiPartHeaders(reader);
      const firstHeader = partHeaders[0];
      if (!firstHeader) return null;
      const dataWindow = firstHeader.dataWindow;
      const layers = listPartLayers(partHeaders).map((layer) => layer.info);

      const parts: EXRPartInfo[] = partHeaders.map((ph, idx) => ({
        index: idx,
        name: ph.name,
        type: ph.type,
        view: ph.view,
        channels: ph.channels.map((ch) => ch.name),
        dataWindow: ph.dataWindow,
        compression: EXRCompression[ph.compression] || 'UNKNOWN',
      }));

      // Aggregate channels from ALL parts for multi-part files.
      // Each part may have its own set of channels; for multi-view files
      // different parts may hold different views' channels.
      const allChannelSet = new Set<string>();
      for (const ph of partHeaders) {
        for (const ch of ph.channels) {
          allChannelSet.add(ch.name);
        }
      }
      const allChannels = Array.from(allChannelSet);

      return {
        width: dataWindow.xMax - dataWindow.xMin + 1,
        height: dataWindow.yMax - dataWindow.yMin + 1,
        channels: firstHeader.channels.map((ch) => ch.name),
        allChannels,
        compression: EXRCompression[firstHeader.compression] || 'UNKNOWN',
        layers,
        partCount: partHeaders.length,
        parts,
        multiView: firstHeader.multiView,
      };
    } else {
      const header = parseHeader(reader);
      const dataWindow = header.dataWindow;
      const layers = extractLayerInfo(header.channels);
      return {
        width: dataWindow.xMax - dataWindow.xMin + 1,
        height: dataWindow.yMax - dataWindow.yMin + 1,
        channels: header.channels.map((ch) => ch.name),
        compression: EXRCompression[header.compression] || 'UNKNOWN',
        layers,
        partCount: 1,
        multiView: header.multiView,
      };
    }
  } catch {
    return null;
  }
}

/** Channels without a layer name that make up the main image. */
const MAIN_CHANNELS = new Set(['R', 'G', 'B', 'A', 'Y', 'RY', 'BY']);

/** Name of the layer that holds the main channels. */
const MAIN_LAYER = 'RGBA';

/** Layer names that renderers use for the finished image, as the last part of the name. */
const MAIN_LAYER_NAMES = /(^|\.)(beauty|rgba|rgb|combined|composite|image|final|main)$/i;

/** Channels that make a named layer a colour image, and those shown together with them. */
const COLOR_SUFFIXES = new Set(['R', 'G', 'B', 'RED', 'GREEN', 'BLUE']);
const COLOR_COMPANIONS = new Set(['A', 'ALPHA', 'Y', 'LUMINANCE', 'RY', 'BY']);

/** Layer part of a "layer.channel" name, empty when there is none. */
function layerPrefix(channelName: string): string {
  return channelName.substring(0, Math.max(0, channelName.lastIndexOf('.')));
}

function channelSuffix(channelName: string): string {
  return channelName.substring(channelName.lastIndexOf('.') + 1).toUpperCase();
}

/**
 * Get the function that tells which layer a channel belongs to. It needs all
 * channels of the file, because "left.Z" is part of the layer "left" when that
 * is a vector (X, Y, Z), and a layer of its own next to "left.R", "left.G" and
 * "left.B": depth or an ID cannot be shown together with the colours.
 */
function createLayerLookup(channels: EXRChannel[]): (channelName: string) => string {
  const colorLayers = new Set<string>();
  for (const { name } of channels) {
    const prefix = layerPrefix(name);
    if (prefix && COLOR_SUFFIXES.has(channelSuffix(name))) colorLayers.add(prefix);
  }
  return (channelName) => {
    const prefix = layerPrefix(channelName);
    if (!prefix) return MAIN_CHANNELS.has(channelName) ? MAIN_LAYER : channelName;
    if (!colorLayers.has(prefix)) return prefix;
    const suffix = channelSuffix(channelName);
    return COLOR_SUFFIXES.has(suffix) || COLOR_COMPANIONS.has(suffix) ? prefix : channelName;
  };
}

/** How well a layer stands for the whole file, 0 is best. */
function mainImageRank(layer: EXRLayerInfo): number {
  const suffixes = new Set(layer.channels.map((name) => name.toUpperCase()));
  const isColor = ['R', 'G', 'B', 'RED', 'GREEN', 'BLUE'].some((name) => suffixes.has(name));
  const isLuminance = suffixes.has('Y') && !suffixes.has('X') && !suffixes.has('Z');
  if (layer.name === MAIN_LAYER && (isColor || isLuminance)) return 0;
  if (/crypto/i.test(layer.name)) return 5; // object IDs stored in R, G, B, A
  if (isColor) return MAIN_LAYER_NAMES.test(layer.name) ? 1 : 2;
  if (isLuminance) return 3;
  return layer.name === MAIN_LAYER ? 4 : 5;
}

/**
 * Extract layer information from EXR channels
 *
 * EXR files can have layered channels in the format "layer.channel"
 * e.g., "diffuse.R", "diffuse.G", "diffuse.B", "specular.R", etc.
 *
 * R, G, B, A and luminance/chroma channels without a layer name are the "RGBA"
 * layer. Any other channel without a layer name (Z, an object ID...) is a layer
 * of its own, because it cannot be shown together with the colours. The same
 * goes for other channels of a named colour layer ("left.Z" next to "left.R").
 *
 * The first layer is the one that is shown when none is asked for. The others
 * follow in alphabetical order.
 */
export function extractLayerInfo(channels: EXRChannel[]): EXRLayerInfo[] {
  const layerMap = new Map<string, EXRLayerInfo>();
  const layerOfChannel = createLayerLookup(channels);

  for (const { name } of channels) {
    const layerName = layerOfChannel(name);
    let layerInfo = layerMap.get(layerName);
    if (!layerInfo) {
      layerInfo = { name: layerName, channels: [], fullChannelNames: [] };
      layerMap.set(layerName, layerInfo);
    }
    layerInfo.channels.push(name.substring(name.lastIndexOf('.') + 1));
    layerInfo.fullChannelNames.push(name);
  }

  const layers = Array.from(layerMap.values()).sort((a, b) => a.name.localeCompare(b.name));
  const best = layers.reduce<EXRLayerInfo | undefined>(
    (found, layer) => (!found || mainImageRank(layer) < mainImageRank(found) ? layer : found),
    undefined,
  );
  return best ? [best, ...layers.filter((layer) => layer !== best)] : layers;
}

/** A layer of a multi-part file, with its name inside its part. */
interface PartLayer {
  info: EXRLayerInfo & { partIndex: number };
  nameInPart: string;
}

function isDecodablePart(header: EXRHeader): boolean {
  return !header.type || !UNSUPPORTED_DEEP_DATA_TYPES.includes(header.type);
}

/** The part that is shown when none is asked for: the first one with a colour image. */
function findMainPart(partHeaders: EXRHeader[]): number {
  const decodable = partHeaders.flatMap((header, index) => (isDecodablePart(header) ? [index] : []));
  const withImage = decodable.find((index) => {
    const main = extractLayerInfo(partHeaders[index]?.channels ?? [])[0];
    return main !== undefined && mainImageRank(main) <= 3;
  });
  return withImage ?? decodable[0] ?? 0;
}

/**
 * List the layers of all parts, the main part first. They are named after the
 * part, with the layer name added where the part holds several.
 */
function listPartLayers(partHeaders: EXRHeader[]): PartLayer[] {
  const mainPart = findMainPart(partHeaders);
  const result: PartLayer[] = [];
  const used = new Set<string>();

  const order = [mainPart, ...partHeaders.keys()].filter((part, i) => i === 0 || part !== mainPart);
  for (const partIndex of order) {
    const header = partHeaders[partIndex];
    if (!header || !isDecodablePart(header)) continue;
    const partName = header.name || `part ${partIndex}`;
    const layers = extractLayerInfo(header.channels);
    for (const layer of layers) {
      let name = layer.name;
      if (name !== partName && !name.startsWith(partName + '.')) {
        name = name === MAIN_LAYER || layers.length === 1 ? partName : `${partName}.${name}`;
      }
      if (used.has(name)) name = `${name} (part ${partIndex})`;
      used.add(name);
      result.push({ info: { ...layer, name, partIndex }, nameInPart: layer.name });
    }
  }
  return result;
}

/**
 * Get channels for a specific layer
 */
export function getChannelsForLayer(allChannels: EXRChannel[], layerName: string): EXRChannel[] {
  const layerOfChannel = createLayerLookup(allChannels);
  const channels = allChannels.filter((ch) => layerOfChannel(ch.name) === layerName);
  if (layerName === MAIN_LAYER) {
    // A file can have both "R" and "RGBA.R"
    const main = channels.filter((ch) => !ch.name.includes('.'));
    return main.length > 0 ? main : channels;
  }
  if (channels.length > 0) return channels;

  // The name of a group of layers: all channels below it
  return allChannels.filter((ch) => ch.name.startsWith(layerName + '.'));
}

/** Order of the components of a vector layer (normals, positions, motion, UVs). */
const VECTOR_COMPONENTS = ['X', 'Y', 'Z', 'W', 'U', 'V'];

/**
 * Map the channels of one layer to the R/G/B/A outputs.
 *
 * - Colour layers (any of R, G, B): by name.
 * - Luminance (Y without X or Z): Y in all three outputs.
 * - Everything else is data: vector components in X, Y, Z / U, V order, then
 *   other channels in file order, the first three as R, G, B. A single channel
 *   is shown as grey.
 *
 * @param names - Full channel names of the layer, e.g. ['N.X', 'N.Y', 'N.Z']
 */
function mapLayerChannels(names: string[]): { channels: Map<string, string>; isData: boolean } {
  const channels = new Map<string, string>();
  const bySuffix = new Map<string, string>();
  for (const name of names) bySuffix.set(channelSuffix(name), name);
  const find = (...suffixes: string[]): string | undefined => {
    for (const suffix of suffixes) {
      const name = bySuffix.get(suffix);
      if (name !== undefined) return name;
    }
    return undefined;
  };
  const setGrey = (name: string): void => {
    for (const output of ['R', 'G', 'B']) channels.set(output, name);
  };

  const r = find('R', 'RED');
  const g = find('G', 'GREEN');
  const b = find('B', 'BLUE');
  const a = find('A', 'ALPHA');
  const luminance = find('Y', 'LUMINANCE');

  let isData = false;
  if (r !== undefined || g !== undefined || b !== undefined) {
    if (r !== undefined) channels.set('R', r);
    if (g !== undefined) channels.set('G', g);
    if (b !== undefined) channels.set('B', b);
  } else if (luminance !== undefined && !bySuffix.has('X') && !bySuffix.has('Z')) {
    setGrey(luminance);
  } else {
    const components = VECTOR_COMPONENTS.map((c) => bySuffix.get(c)).filter((name) => name !== undefined);
    const rest = names.filter((name) => name !== a && !components.includes(name));
    const data = [...components, ...rest];
    isData = data.length > 0;
    const first = data[0];
    if (data.length === 1 && first !== undefined) {
      setGrey(first);
    } else {
      for (const [i, output] of ['R', 'G', 'B'].entries()) {
        const name = data[i];
        if (name !== undefined) channels.set(output, name);
      }
    }
  }
  if (a !== undefined) {
    // A matte on its own is the picture, not the transparency of an empty one
    if (channels.size === 0) setGrey(a);
    else channels.set('A', a);
  }
  return { channels, isData };
}

/** The layer that `options` asks for, or the main one. Undefined when the channels are chosen one by one. */
function resolveLayer(header: EXRHeader, options?: EXRDecodeOptions): string | undefined {
  if (options?.channelRemapping && !options.layer) return undefined;
  const layers = extractLayerInfo(header.channels);
  const asked = options?.layer;
  if (asked && (asked !== MAIN_LAYER || layers.some((layer) => layer.name === asked))) return asked;
  return layers[0]?.name;
}

/** How `options` name the decoded layer in the result (`decodedLayer`, `isData`). */
function describeLayer(header: EXRHeader, options?: EXRDecodeOptions): { decodedLayer?: string; isData: boolean } {
  const layer = resolveLayer(header, options);
  return {
    decodedLayer: options?.layer ?? (layer === MAIN_LAYER ? undefined : layer),
    isData: isDataLayer(header.channels, layer),
  };
}

/**
 * Whether a layer holds data (normals, motion, depth...) and not colour, going
 * by its channel names. Data must not go through a colour primaries conversion.
 */
export function isDataLayer(channels: EXRChannel[], layerName: string | undefined): boolean {
  if (!layerName || layerName === MAIN_LAYER) return false;
  return mapLayerChannels(getChannelsForLayer(channels, layerName).map((ch) => ch.name)).isData;
}

/**
 * Parse channel remapping or layer selection to get the channels to extract
 * Returns a mapping of output channel (R/G/B/A) to input channel name
 */
export function resolveChannelMapping(header: EXRHeader, options?: EXRDecodeOptions): Map<string, string> {
  if (options?.channelRemapping) {
    // Custom channel remapping
    const mapping = new Map<string, string>();
    const names = new Set(header.channels.map((ch) => ch.name));
    const remap = options.channelRemapping;
    if (remap.red && names.has(remap.red)) mapping.set('R', remap.red);
    if (remap.green && names.has(remap.green)) mapping.set('G', remap.green);
    if (remap.blue && names.has(remap.blue)) mapping.set('B', remap.blue);
    if (remap.alpha && names.has(remap.alpha)) mapping.set('A', remap.alpha);
    return mapping;
  }

  const layer = resolveLayer(header, options);
  const layerChannels = layer === undefined ? [] : getChannelsForLayer(header.channels, layer);
  const mapping = mapLayerChannels(layerChannels.map((ch) => ch.name)).channels;
  if (mapping.size === 0 && options?.layer) {
    // Never fall back to the main image: that would show the beauty pass
    // under the name of the requested layer.
    throw new DecoderError('EXR', `Layer '${options.layer}' has no channels that can be displayed`);
  }
  return mapping;
}
