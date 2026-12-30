/**
 * Zero-dependency EXIF capture timestamp extractor for JPEG and WebP images.
 * Works identically in browser (ArrayBuffer/Uint8Array) and Node.js (Buffer/Uint8Array).
 *
 * Reads EXIF tags in priority order:
 *   1. DateTimeOriginal (0x9003) + SubSecTimeOriginal (0x9291) + OffsetTimeOriginal (0x9011)
 *   2. DateTimeDigitized (0x9004) + SubSecTimeDigitized (0x9292) + OffsetTimeDigitized (0x9012)
 *   3. DateTime (0x0132) + SubSecTime (0x9290) + OffsetTime (0x9010)
 */

const EXIF_HEADER = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00]; // "Exif\0\0"

const TAG_DATE_TIME = 0x0132;
const TAG_EXIF_IFD_POINTER = 0x8769;
const TAG_DATE_TIME_ORIGINAL = 0x9003;
const TAG_DATE_TIME_DIGITIZED = 0x9004;
const TAG_OFFSET_TIME = 0x9010;
const TAG_OFFSET_TIME_ORIGINAL = 0x9011;
const TAG_OFFSET_TIME_DIGITIZED = 0x9012;
const TAG_SUBSEC_TIME = 0x9290;
const TAG_SUBSEC_TIME_ORIGINAL = 0x9291;
const TAG_SUBSEC_TIME_DIGITIZED = 0x9292;

const EXIF_DATE_RE =
  /^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/;
const EXIF_OFFSET_RE = /^(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

function hasPrefix(
  bytes: Uint8Array,
  offset: number,
  expected: readonly number[],
): boolean {
  if (offset + expected.length > bytes.length) return false;
  for (let i = 0; i < expected.length; i += 1) {
    if (bytes[offset + i] !== expected[i]) return false;
  }
  return true;
}

function readAscii(bytes: Uint8Array, start: number, length: number): string {
  const end = Math.min(bytes.length, start + length);
  let out = "";
  for (let i = start; i < end; i += 1) {
    const ch = bytes[i]!;
    if (ch === 0) break;
    out += String.fromCharCode(ch);
  }
  return out.trim();
}

function readIfdAsciiValue(
  tiff: Uint8Array,
  view: DataView,
  entryOffset: number,
  littleEndian: boolean,
): string | null {
  const type = view.getUint16(entryOffset + 2, littleEndian);
  const count = view.getUint32(entryOffset + 4, littleEndian);
  // Type 2 = ASCII string. Cap count to avoid malformed huge reads.
  if (type !== 2 || count === 0 || count > 64) return null;

  const valueStart =
    count <= 4
      ? entryOffset + 8
      : view.getUint32(entryOffset + 8, littleEndian);
  if (valueStart + count > tiff.length) return null;

  const text = readAscii(tiff, valueStart, count);
  return text || null;
}

/**
 * Parse an EXIF timestamp string (`YYYY:MM:DD HH:MM:SS`) with optional
 * subseconds and timezone offset into a normalized UTC ISO-8601 string.
 */
export function parseExifDateString(
  rawDate: string | null | undefined,
  rawSubSec?: string | null,
  rawOffset?: string | null,
): string | null {
  if (!rawDate) return null;
  const match = EXIF_DATE_RE.exec(rawDate.trim());
  if (!match) return null;

  const year = Number.parseInt(match[1]!, 10);
  const month = Number.parseInt(match[2]!, 10);
  const day = Number.parseInt(match[3]!, 10);
  const hour = Number.parseInt(match[4]!, 10);
  const minute = Number.parseInt(match[5]!, 10);
  const second = Number.parseInt(match[6]!, 10);

  if (
    year < 1970 ||
    year > 2100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return null;
  }

  // Verify calendar date doesn't roll over (e.g. Feb 30 -> Mar 2).
  const checkUtc = new Date(
    Date.UTC(year, month - 1, day, hour, minute, second),
  );
  if (
    Number.isNaN(checkUtc.getTime()) ||
    checkUtc.getUTCFullYear() !== year ||
    checkUtc.getUTCMonth() !== month - 1 ||
    checkUtc.getUTCDate() !== day
  ) {
    return null;
  }

  let msSuffix = "";
  if (rawSubSec) {
    const digits = rawSubSec.trim().replace(/\D+/g, "");
    if (digits.length > 0) {
      msSuffix = `.${digits.slice(0, 3).padEnd(3, "0")}`;
    }
  }

  const trimmedOffset = rawOffset?.trim() ?? "";
  const tz = EXIF_OFFSET_RE.test(trimmedOffset) ? trimmedOffset : "Z";

  const isoCandidate = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}${msSuffix}${tz}`;
  const parsed = new Date(isoCandidate);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

function parseTiffTakenAt(tiff: Uint8Array): string | null {
  if (tiff.length < 8) return null;

  let littleEndian: boolean;
  if (tiff[0] === 0x49 && tiff[1] === 0x49) {
    littleEndian = true; // "II" Intel
  } else if (tiff[0] === 0x4d && tiff[1] === 0x4d) {
    littleEndian = false; // "MM" Motorola
  } else {
    return null;
  }

  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  if (view.getUint16(2, littleEndian) !== 0x002a) return null;

  const ifd0Offset = view.getUint32(4, littleEndian);
  if (ifd0Offset < 8 || ifd0Offset + 2 > tiff.length) return null;

  let dateTime: string | null = null;
  let exifIfdOffset: number | null = null;

  const ifd0Count = view.getUint16(ifd0Offset, littleEndian);
  for (let i = 0; i < ifd0Count; i += 1) {
    const entryOffset = ifd0Offset + 2 + i * 12;
    if (entryOffset + 12 > tiff.length) break;
    const tag = view.getUint16(entryOffset, littleEndian);
    if (tag === TAG_DATE_TIME) {
      dateTime = readIfdAsciiValue(tiff, view, entryOffset, littleEndian);
    } else if (tag === TAG_EXIF_IFD_POINTER) {
      const type = view.getUint16(entryOffset + 2, littleEndian);
      const count = view.getUint32(entryOffset + 4, littleEndian);
      if ((type === 4 || type === 13) && count === 1) {
        exifIfdOffset = view.getUint32(entryOffset + 8, littleEndian);
      }
    }
  }

  let dateTimeOriginal: string | null = null;
  let dateTimeDigitized: string | null = null;
  let offsetTime: string | null = null;
  let offsetTimeOriginal: string | null = null;
  let offsetTimeDigitized: string | null = null;
  let subSecTime: string | null = null;
  let subSecTimeOriginal: string | null = null;
  let subSecTimeDigitized: string | null = null;

  if (
    exifIfdOffset !== null &&
    exifIfdOffset >= 8 &&
    exifIfdOffset + 2 <= tiff.length
  ) {
    const exifCount = view.getUint16(exifIfdOffset, littleEndian);
    for (let i = 0; i < exifCount; i += 1) {
      const entryOffset = exifIfdOffset + 2 + i * 12;
      if (entryOffset + 12 > tiff.length) break;
      const tag = view.getUint16(entryOffset, littleEndian);
      switch (tag) {
        case TAG_DATE_TIME_ORIGINAL:
          dateTimeOriginal = readIfdAsciiValue(tiff, view, entryOffset, littleEndian);
          break;
        case TAG_DATE_TIME_DIGITIZED:
          dateTimeDigitized = readIfdAsciiValue(tiff, view, entryOffset, littleEndian);
          break;
        case TAG_OFFSET_TIME:
          offsetTime = readIfdAsciiValue(tiff, view, entryOffset, littleEndian);
          break;
        case TAG_OFFSET_TIME_ORIGINAL:
          offsetTimeOriginal = readIfdAsciiValue(tiff, view, entryOffset, littleEndian);
          break;
        case TAG_OFFSET_TIME_DIGITIZED:
          offsetTimeDigitized = readIfdAsciiValue(tiff, view, entryOffset, littleEndian);
          break;
        case TAG_SUBSEC_TIME:
          subSecTime = readIfdAsciiValue(tiff, view, entryOffset, littleEndian);
          break;
        case TAG_SUBSEC_TIME_ORIGINAL:
          subSecTimeOriginal = readIfdAsciiValue(tiff, view, entryOffset, littleEndian);
          break;
        case TAG_SUBSEC_TIME_DIGITIZED:
          subSecTimeDigitized = readIfdAsciiValue(tiff, view, entryOffset, littleEndian);
          break;
      }
    }
  }

  return (
    parseExifDateString(
      dateTimeOriginal,
      subSecTimeOriginal,
      offsetTimeOriginal ?? offsetTime,
    ) ??
    parseExifDateString(
      dateTimeDigitized,
      subSecTimeDigitized,
      offsetTimeDigitized ?? offsetTime,
    ) ??
    parseExifDateString(dateTime, subSecTime, offsetTime)
  );
}

function extractJpegExifTakenAt(bytes: Uint8Array): string | null {
  let offset = 2; // Skip SOI (FF D8)
  while (offset + 1 < bytes.length) {
    if (bytes[offset] !== 0xff) break;
    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= bytes.length) break;
    const marker = bytes[offset]!;
    offset += 1;

    // EOI (D9) or Start of Scan (DA): no more metadata segments follow.
    if (marker === 0xd9 || marker === 0xda) break;
    // Standalone markers without length.
    if ((marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) continue;

    if (offset + 2 > bytes.length) break;
    const segmentLength = (bytes[offset]! << 8) | bytes[offset + 1]!;
    if (segmentLength < 2) break;

    const payloadStart = offset + 2;
    const payloadEnd = Math.min(bytes.length, offset + segmentLength);

    if (marker === 0xe1 && hasPrefix(bytes, payloadStart, EXIF_HEADER)) {
      const tiff = bytes.subarray(payloadStart + EXIF_HEADER.length, payloadEnd);
      const parsed = parseTiffTakenAt(tiff);
      if (parsed) return parsed;
    }

    offset = payloadEnd;
  }
  return null;
}

function extractWebpExifTakenAt(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null;
  let offset = 12; // Skip RIFF <size> WEBP
  while (offset + 8 <= bytes.length) {
    const fourcc = readAscii(bytes, offset, 4);
    const chunkSize =
      (bytes[offset + 4]! |
        (bytes[offset + 5]! << 8) |
        (bytes[offset + 6]! << 16) |
        (bytes[offset + 7]! << 24)) >>>
      0;
    const payloadStart = offset + 8;
    const payloadEnd = Math.min(bytes.length, payloadStart + chunkSize);

    if (fourcc === "EXIF") {
      const tiffStart = hasPrefix(bytes, payloadStart, EXIF_HEADER)
        ? payloadStart + EXIF_HEADER.length
        : payloadStart;
      const parsed = parseTiffTakenAt(bytes.subarray(tiffStart, payloadEnd));
      if (parsed) return parsed;
    }

    offset = payloadStart + chunkSize + (chunkSize % 2);
  }
  return null;
}

/**
 * Extract the EXIF shoot timestamp as a UTC ISO-8601 string from JPEG or WebP
 * image bytes. Returns `null` if the file has no valid EXIF timestamp.
 */
export function extractExifTakenAt(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null;

  // JPEG (FF D8)
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    return extractJpegExifTakenAt(bytes);
  }

  // WebP (RIFF....WEBP)
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return extractWebpExifTakenAt(bytes);
  }

  return null;
}
