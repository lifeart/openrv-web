/**
 * RAW Image Preview Decoder
 *
 * Extracts embedded JPEG previews from camera RAW formats that use TIFF/IFD
 * as their container. These formats embed full-resolution JPEG previews in
 * IFD entries. We extract the largest embedded JPEG without decoding RAW sensor data.
 * CR2 and DNG also store the sensor data itself as JPEG, but lossless or with more
 * than 8 bits, which browsers cannot show. Those streams are skipped.
 *
 * Supported TIFF-based RAW formats:
 *   CR2  — Canon (TIFF/IFD container)
 *   NEF  — Nikon (TIFF/IFD container)
 *   ARW  — Sony (TIFF/IFD container)
 *   DNG  — Adobe Digital Negative (TIFF/IFD container)
 *   ORF  — Olympus/OM System (TIFF/IFD container)
 *   PEF  — Pentax (TIFF/IFD container)
 *   SRW  — Samsung (TIFF/IFD container)
 *
 * NOT supported (non-TIFF containers):
 *   CR3  — Canon (ISO BMFF/HEIF container, not TIFF)
 *   RAF  — Fujifilm (proprietary header, not TIFF)
 *   RW2  — Panasonic (proprietary header, not TIFF)
 */

import { isTIFFFile, isFloatTIFF } from './TIFFFloatDecoder';

// TIFF byte order marks
const TIFF_LE = 0x4949; // "II" - Intel byte order (little-endian)
const TIFF_BE = 0x4d4d; // "MM" - Motorola byte order (big-endian)

// TIFF Tag IDs used for RAW preview extraction
const TAG_IMAGE_WIDTH = 256;
const TAG_IMAGE_LENGTH = 257;
const TAG_COMPRESSION = 259;
const TAG_MAKE = 271;
const TAG_MODEL = 272;
const TAG_STRIP_OFFSETS = 273;
const TAG_ORIENTATION = 274;
const TAG_STRIP_BYTE_COUNTS = 279;
const TAG_SUB_IFDS = 330;
const TAG_DATE_TIME = 306;
const TAG_EXPOSURE_TIME = 33434;
const TAG_FNUMBER = 33437;
const TAG_ISO = 34855;
const TAG_EXIF_IFD = 34665;
const TAG_FOCAL_LENGTH = 37386;
const TAG_JPEG_INTERCHANGE_FORMAT = 513;
const TAG_JPEG_INTERCHANGE_FORMAT_LENGTH = 514;

// JPEG compression values in TIFF
const COMPRESSION_JPEG_OLD = 6;
const COMPRESSION_JPEG = 7;

// JPEG SOI marker
const JPEG_SOI = 0xffd8;

// Maximum IFDs to visit (cycle/runaway guard)
const MAX_IFDS = 100;

// RAW file extensions — only TIFF/IFD-based formats whose embedded JPEG previews
// our TIFF parser can actually extract. Non-TIFF containers (CR3 = ISO BMFF,
// RAF = Fuji proprietary, RW2 = Panasonic proprietary) are intentionally excluded.
const RAW_EXTENSIONS = new Set(['cr2', 'nef', 'arw', 'dng', 'orf', 'pef', 'srw']);

/**
 * EXIF metadata extracted from RAW file IFD0
 */
export interface RAWExifMetadata {
  make: string | null;
  model: string | null;
  iso: number | null;
  exposureTime: number | null;
  fNumber: number | null;
  focalLength: number | null;
  dateTime: string | null;
  orientation: number | null;
}

/**
 * Result of RAW preview extraction
 */
export interface RAWPreviewResult {
  jpegBlob: Blob;
  exif: RAWExifMetadata;
  previewWidth: number;
  previewHeight: number;
}

interface TIFFTag {
  id: number;
  type: number;
  count: number;
  valueOffset: number;
}

interface JPEGCandidate {
  offset: number;
  length: number;
  width: number;
  height: number;
  /** False when the JPEG has no frame header, so its size comes from the TIFF tags */
  hasFrame: boolean;
}

interface JPEGInfo {
  /** Marker of the frame header (SOF), 0xc0 to 0xcf */
  sof: number;
  precision: number;
  width: number;
  height: number;
  hasExif: boolean;
}

/** Read the frame header of a JPEG. Returns null when there is none. */
function readJPEGInfo(view: DataView, offset: number, length: number): JPEGInfo | null {
  const end = offset + length;
  let hasExif = false;
  let pos = offset + 2; // after SOI
  while (pos + 4 <= end) {
    if (view.getUint8(pos) !== 0xff) return null;
    const marker = view.getUint8(pos + 1);
    if (marker === 0xff) {
      pos++; // padding
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null; // image data before a frame header
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) {
      if (pos + 9 > end) return null;
      return {
        sof: marker,
        precision: view.getUint8(pos + 4),
        height: view.getUint16(pos + 5, false),
        width: view.getUint16(pos + 7, false),
        hasExif,
      };
    }
    if (marker === 0xe1 && pos + 8 <= end && view.getUint32(pos + 4, false) === 0x45786966) hasExif = true; // "Exif"
    pos += 2 + view.getUint16(pos + 2, false);
  }
  return null;
}

/** Baseline, extended and progressive JPEG with 8 bits: what browsers can show. */
function isDisplayableJPEG(info: JPEGInfo): boolean {
  return info.sof >= 0xc0 && info.sof <= 0xc2 && info.precision === 8;
}

/**
 * An EXIF segment that holds only the orientation. The preview usually has no
 * EXIF data of its own, and browsers turn an image only by what its EXIF says.
 */
function orientationSegment(orientation: number): Uint8Array<ArrayBuffer> {
  return new Uint8Array([
    ...[0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0], // APP1, size, "Exif"
    ...[0x4d, 0x4d, 0, 42, 0, 0, 0, 8], // big-endian TIFF, IFD at 8
    ...[0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0], // one SHORT: orientation
    ...[0, 0, 0, 0], // no next IFD
  ]);
}

/**
 * Get the byte size of a TIFF data type
 */
function getTypeSize(type: number): number {
  switch (type) {
    case 1:
      return 1; // BYTE
    case 2:
      return 1; // ASCII
    case 3:
      return 2; // SHORT
    case 4:
      return 4; // LONG
    case 5:
      return 8; // RATIONAL (two LONGs)
    case 7:
      return 1; // UNDEFINED
    default:
      return 1;
  }
}

/**
 * Parse IFD tags from a TIFF DataView at the given offset
 */
function parseIFDTags(
  view: DataView,
  ifdOffset: number,
  le: boolean,
): { tags: Map<number, TIFFTag>; nextIFDOffset: number } {
  const tags = new Map<number, TIFFTag>();

  if (ifdOffset + 2 > view.byteLength) {
    return { tags, nextIFDOffset: 0 };
  }

  const numEntries = view.getUint16(ifdOffset, le);
  let pos = ifdOffset + 2;

  for (let i = 0; i < numEntries; i++) {
    if (pos + 12 > view.byteLength) break;

    const id = view.getUint16(pos, le);
    const type = view.getUint16(pos + 2, le);
    const count = view.getUint32(pos + 4, le);

    const typeSize = getTypeSize(type);
    const totalSize = typeSize * count;

    // If value fits in 4 bytes, it's stored inline at pos+8
    // Otherwise, pos+8 contains a pointer to the data
    const valueOffset = totalSize <= 4 ? pos + 8 : view.getUint32(pos + 8, le);

    tags.set(id, { id, type, count, valueOffset });
    pos += 12;
  }

  // Next IFD offset follows the tag entries
  const nextOffset = pos;
  const nextIFDOffset = nextOffset + 4 <= view.byteLength ? view.getUint32(nextOffset, le) : 0;

  return { tags, nextIFDOffset };
}

/**
 * Read a single numeric value from a tag
 */
function getTagValue(
  view: DataView,
  tags: Map<number, TIFFTag>,
  tagId: number,
  le: boolean,
  defaultValue: number,
): number {
  const tag = tags.get(tagId);
  if (!tag) return defaultValue;

  if (tag.valueOffset + 2 > view.byteLength) return defaultValue;

  if (tag.type === 3) {
    // SHORT
    return view.getUint16(tag.valueOffset, le);
  }
  if (tag.type === 4) {
    // LONG
    if (tag.valueOffset + 4 > view.byteLength) return defaultValue;
    return view.getUint32(tag.valueOffset, le);
  }
  if (tag.type === 1) {
    // BYTE
    return view.getUint8(tag.valueOffset);
  }
  return defaultValue;
}

/**
 * Read multiple LONG/SHORT values from a tag
 */
function getTagValues(view: DataView, tag: TIFFTag, le: boolean): number[] {
  const values: number[] = [];

  // valueOffset is already resolved by parseIFDTags (inline or dereferenced)
  const dataOffset = tag.valueOffset;

  for (let i = 0; i < tag.count; i++) {
    if (tag.type === 3) {
      // SHORT
      const off = dataOffset + i * 2;
      if (off + 2 > view.byteLength) break;
      values.push(view.getUint16(off, le));
    } else if (tag.type === 4) {
      // LONG
      const off = dataOffset + i * 4;
      if (off + 4 > view.byteLength) break;
      values.push(view.getUint32(off, le));
    }
  }

  return values;
}

/**
 * Read a RATIONAL value (two LONGs: numerator/denominator)
 */
function getTagRational(view: DataView, tags: Map<number, TIFFTag>, tagId: number, le: boolean): number | null {
  const tag = tags.get(tagId);
  if (!tag || tag.type !== 5) return null; // RATIONAL type = 5

  const offset = tag.valueOffset;
  if (offset + 8 > view.byteLength) return null;

  const numerator = view.getUint32(offset, le);
  const denominator = view.getUint32(offset + 4, le);
  if (denominator === 0) return null;
  return numerator / denominator;
}

/**
 * Read an ASCII string from a tag
 */
function getTagString(view: DataView, tags: Map<number, TIFFTag>, tagId: number): string | null {
  const tag = tags.get(tagId);
  if (!tag || tag.type !== 2) return null; // ASCII type = 2

  // valueOffset is already resolved by parseIFDTags (inline or dereferenced)
  const dataOffset = tag.valueOffset;

  const chars: string[] = [];
  for (let i = 0; i < tag.count; i++) {
    const off = dataOffset + i;
    if (off >= view.byteLength) break;
    const c = view.getUint8(off);
    if (c === 0) break; // null terminator
    chars.push(String.fromCharCode(c));
  }

  return chars.length > 0 ? chars.join('') : null;
}

/**
 * Check if a filename or extension indicates a camera RAW format.
 * Accepts full filenames ("IMG_1234.CR2"), dotted extensions (".cr2"), or bare extensions ("cr2").
 */
export function isRAWExtension(filenameOrExt: string): boolean {
  const ext = filenameOrExt.split('.').pop()?.toLowerCase() ?? '';
  return RAW_EXTENSIONS.has(ext);
}

/**
 * Check if a buffer contains a RAW file (TIFF-based but not float TIFF)
 */
export function isRAWFile(buffer: ArrayBuffer): boolean {
  return isTIFFFile(buffer) && !isFloatTIFF(buffer);
}

/**
 * Extract the largest embedded JPEG preview from a camera RAW file.
 *
 * Walks the TIFF IFD chain and SubIFD pointers, collecting all JPEG-compressed
 * images, and returns the largest one along with EXIF metadata from IFD0.
 *
 * Returns null if no valid JPEG preview is found.
 */
export function extractRAWPreview(buffer: ArrayBuffer): RAWPreviewResult | null {
  try {
    if (buffer.byteLength < 8) return null;

    const view = new DataView(buffer);
    const byteOrder = view.getUint16(0, false);

    let le: boolean;
    if (byteOrder === TIFF_LE) {
      le = true;
    } else if (byteOrder === TIFF_BE) {
      le = false;
    } else {
      return null;
    }

    const magic = view.getUint16(2, le);
    if (magic !== 42) return null;

    const firstIFDOffset = view.getUint32(4, le);
    if (firstIFDOffset === 0 || firstIFDOffset >= buffer.byteLength) return null;

    // Collect all JPEG candidates across all IFDs
    const jpegCandidates: JPEGCandidate[] = [];
    const visitedOffsets = new Set<number>();
    let exif: RAWExifMetadata | null = null;

    const addCandidate = (offset: number, length: number, tags: Map<number, TIFFTag>): void => {
      if (offset <= 0 || length < 2 || offset + length > buffer.byteLength) return;
      if (view.getUint16(offset, false) !== JPEG_SOI) return;
      const info = readJPEGInfo(view, offset, length);
      if (info && !isDisplayableJPEG(info)) return; // sensor data
      jpegCandidates.push({
        offset,
        length,
        width: info?.width ?? getTagValue(view, tags, TAG_IMAGE_WIDTH, le, 0),
        height: info?.height ?? getTagValue(view, tags, TAG_IMAGE_LENGTH, le, 0),
        hasFrame: info !== null,
      });
    };

    // Queue of IFD offsets to visit
    const ifdQueue: number[] = [firstIFDOffset];

    while (ifdQueue.length > 0 && visitedOffsets.size < MAX_IFDS) {
      const ifdOffset = ifdQueue.shift()!;

      // Cycle guard
      if (visitedOffsets.has(ifdOffset)) continue;
      if (ifdOffset === 0 || ifdOffset >= buffer.byteLength) continue;
      visitedOffsets.add(ifdOffset);

      const { tags, nextIFDOffset } = parseIFDTags(view, ifdOffset, le);

      // Extract EXIF from IFD0 (first IFD visited)
      if (exif === null) {
        // Exposure, aperture and ISO usually live in the EXIF IFD that IFD0 points to
        const exifIFD = getTagValue(view, tags, TAG_EXIF_IFD, le, 0);
        const exifTags = exifIFD > 0 ? parseIFDTags(view, exifIFD, le).tags : [];
        exif = extractExifFromTags(view, new Map([...exifTags, ...tags]), le);
      }

      // Check for SubIFDs (tag 330)
      const subIFDTag = tags.get(TAG_SUB_IFDS);
      if (subIFDTag) {
        const subIFDOffsets = getTagValues(view, subIFDTag, le);
        for (const subOffset of subIFDOffsets) {
          if (subOffset > 0 && subOffset < buffer.byteLength) {
            ifdQueue.push(subOffset);
          }
        }
      }

      // Check if this IFD has JPEG compression
      const compression = getTagValue(view, tags, TAG_COMPRESSION, le, 0);
      const isJPEG = compression === COMPRESSION_JPEG_OLD || compression === COMPRESSION_JPEG;

      if (isJPEG) {
        // Try JPEGInterchangeFormat first (tags 513/514)
        const jpegOffset = getTagValue(view, tags, TAG_JPEG_INTERCHANGE_FORMAT, le, 0);
        const jpegLength = getTagValue(view, tags, TAG_JPEG_INTERCHANGE_FORMAT_LENGTH, le, 0);

        if (jpegOffset > 0 && jpegLength > 0 && jpegOffset + jpegLength <= buffer.byteLength) {
          addCandidate(jpegOffset, jpegLength, tags);
        } else {
          // Fallback: try StripOffsets/StripByteCounts (tags 273/279)
          const stripOffsetTag = tags.get(TAG_STRIP_OFFSETS);
          const stripByteCountTag = tags.get(TAG_STRIP_BYTE_COUNTS);

          if (stripOffsetTag && stripByteCountTag) {
            const offsets = getTagValues(view, stripOffsetTag, le);
            const counts = getTagValues(view, stripByteCountTag, le);

            if (offsets.length > 0 && counts.length > 0) {
              // Sum all strip byte counts for total JPEG length
              addCandidate(
                offsets[0] ?? 0,
                counts.reduce((sum, c) => sum + c, 0),
                tags,
              );
            }
          }
        }
      }

      // Follow IFD chain
      if (nextIFDOffset > 0 && nextIFDOffset < buffer.byteLength) {
        ifdQueue.push(nextIFDOffset);
      }
    }

    if (jpegCandidates.length === 0) return null;

    // Pick the JPEG with the most pixels, then the one with the most bytes.
    // One without a readable frame header is only a last resort.
    const [best] = jpegCandidates.sort(
      (a, b) =>
        Number(b.hasFrame) - Number(a.hasFrame) || b.width * b.height - a.width * a.height || b.length - a.length,
    );
    if (!best) return null;

    const jpegData = new Uint8Array(buffer, best.offset, best.length);
    const orientation = exif?.orientation ?? 1;
    const needsOrientation =
      orientation > 1 && orientation <= 8 && !readJPEGInfo(view, best.offset, best.length)?.hasExif;
    const jpegBlob = new Blob(
      needsOrientation ? [jpegData.subarray(0, 2), orientationSegment(orientation), jpegData.subarray(2)] : [jpegData],
      { type: 'image/jpeg' },
    );

    return {
      jpegBlob,
      exif: exif ?? {
        make: null,
        model: null,
        iso: null,
        exposureTime: null,
        fNumber: null,
        focalLength: null,
        dateTime: null,
        orientation: null,
      },
      previewWidth: best.width,
      previewHeight: best.height,
    };
  } catch {
    return null;
  }
}

/**
 * Extract EXIF metadata from IFD0 tags
 */
function extractExifFromTags(view: DataView, tags: Map<number, TIFFTag>, le: boolean): RAWExifMetadata {
  return {
    make: getTagString(view, tags, TAG_MAKE),
    model: getTagString(view, tags, TAG_MODEL),
    orientation: tags.has(TAG_ORIENTATION) ? getTagValue(view, tags, TAG_ORIENTATION, le, 0) || null : null,
    dateTime: getTagString(view, tags, TAG_DATE_TIME),
    exposureTime: getTagRational(view, tags, TAG_EXPOSURE_TIME, le),
    fNumber: getTagRational(view, tags, TAG_FNUMBER, le),
    iso: tags.has(TAG_ISO) ? getTagValue(view, tags, TAG_ISO, le, 0) || null : null,
    focalLength: getTagRational(view, tags, TAG_FOCAL_LENGTH, le),
  };
}
