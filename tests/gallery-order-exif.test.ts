import assert from "node:assert/strict";
import test from "node:test";
import { extractExifTakenAt, parseExifDateString } from "../src/lib/exif";
import {
  compareFilenamesNatural,
  computeReorderedSceneIds,
  moveSceneId,
  parseGallerySortMode,
  sortGalleryPhotos,
} from "../src/lib/gallery-order";
import { resolveNotice } from "../src/lib/notices";
import { resolveGallerySectionLabel } from "../src/lib/studio";

type IfdTagSpec =
  | { tag: number; kind: "ascii"; value: string }
  | { tag: number; kind: "long"; value: number };

function buildTiffBuffer(options: {
  littleEndian: boolean;
  ifd0Tags: IfdTagSpec[];
  exifTags?: IfdTagSpec[];
}): Uint8Array {
  const le = options.littleEndian;
  const enc = new TextEncoder();

  const ifd0: IfdTagSpec[] = [...options.ifd0Tags];
  const hasExif = Boolean(options.exifTags && options.exifTags.length > 0);

  // Reserve space for header (8), IFD0, optional ExifIFD, and string payloads.
  const buf = new Uint8Array(2048);
  const view = new DataView(buf.buffer);

  // Byte order + magic 42 + IFD0 offset (8)
  buf[0] = le ? 0x49 : 0x4d;
  buf[1] = le ? 0x49 : 0x4d;
  view.setUint16(2, 42, le);
  view.setUint32(4, 8, le);

  const ifd0EntriesCount = ifd0.length + (hasExif ? 1 : 0);
  const ifd0Start = 8;
  const ifd0Size = 2 + ifd0EntriesCount * 12 + 4;
  const exifStart = ifd0Start + ifd0Size;
  const exifEntriesCount = options.exifTags?.length ?? 0;
  const exifSize = hasExif ? 2 + exifEntriesCount * 12 + 4 : 0;

  let dataCursor = exifStart + exifSize;

  function writeIfd(start: number, tags: IfdTagSpec[]): void {
    view.setUint16(start, tags.length, le);
    tags.forEach((entry, idx) => {
      const entryOffset = start + 2 + idx * 12;
      view.setUint16(entryOffset, entry.tag, le);
      if (entry.kind === "long") {
        view.setUint16(entryOffset + 2, 4, le); // LONG
        view.setUint32(entryOffset + 4, 1, le);
        view.setUint32(entryOffset + 8, entry.value, le);
      } else {
        const bytes = enc.encode(`${entry.value}\0`);
        view.setUint16(entryOffset + 2, 2, le); // ASCII
        view.setUint32(entryOffset + 4, bytes.length, le);
        if (bytes.length <= 4) {
          buf.set(bytes, entryOffset + 8);
        } else {
          view.setUint32(entryOffset + 8, dataCursor, le);
          buf.set(bytes, dataCursor);
          dataCursor += bytes.length;
        }
      }
    });
    // Next IFD offset = 0
    view.setUint32(start + 2 + tags.length * 12, 0, le);
  }

  const finalIfd0: IfdTagSpec[] = hasExif
    ? [...ifd0, { tag: 0x8769, kind: "long", value: exifStart }]
    : ifd0;
  writeIfd(ifd0Start, finalIfd0);
  if (hasExif && options.exifTags) {
    writeIfd(exifStart, options.exifTags);
  }

  return buf.slice(0, dataCursor);
}

function wrapInJpegApp1(tiff: Uint8Array): Uint8Array {
  const exifHeader = new Uint8Array([0x45, 0x78, 0x69, 0x66, 0x00, 0x00]);
  const app1PayloadLen = exifHeader.length + tiff.length;
  const segmentLen = app1PayloadLen + 2;
  const out = new Uint8Array(2 + 2 + segmentLen + 2);
  // SOI
  out[0] = 0xff;
  out[1] = 0xd8;
  // APP1 marker + length
  out[2] = 0xff;
  out[3] = 0xe1;
  out[4] = (segmentLen >> 8) & 0xff;
  out[5] = segmentLen & 0xff;
  out.set(exifHeader, 6);
  out.set(tiff, 6 + exifHeader.length);
  // EOI
  out[out.length - 2] = 0xff;
  out[out.length - 1] = 0xd9;
  return out;
}

function wrapInWebpExif(tiff: Uint8Array, includeExifPrefix: boolean): Uint8Array {
  const enc = new TextEncoder();
  const payload = includeExifPrefix
    ? new Uint8Array([0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...tiff])
    : tiff;
  const paddedLen = payload.length + (payload.length % 2);
  const riffSize = 4 + 8 + paddedLen;
  const out = new Uint8Array(8 + riffSize);
  const view = new DataView(out.buffer);
  out.set(enc.encode("RIFF"), 0);
  view.setUint32(4, riffSize, true);
  out.set(enc.encode("WEBP"), 8);
  out.set(enc.encode("EXIF"), 12);
  view.setUint32(16, payload.length, true);
  out.set(payload, 20);
  return out;
}

test("parseExifDateString handles offsets, subseconds, and rejects invalid dates", () => {
  assert.equal(
    parseExifDateString("2026:06:14 15:30:45", "5", "-06:00"),
    "2026-06-14T21:30:45.500Z",
  );
  assert.equal(
    parseExifDateString("2026:06:14 15:30:45", "07", null),
    "2026-06-14T15:30:45.070Z",
  );
  assert.equal(parseExifDateString("0000:00:00 00:00:00"), null);
  assert.equal(parseExifDateString("2026:02:30 12:00:00"), null);
  assert.equal(parseExifDateString("not-a-date"), null);
});

test("extractExifTakenAt parses little-endian and big-endian JPEG and WebP EXIF timestamps", () => {
  // Little-endian JPEG with DateTimeOriginal + OffsetTimeOriginal + SubSecTimeOriginal
  const leTiff = buildTiffBuffer({
    littleEndian: true,
    ifd0Tags: [{ tag: 0x0132, kind: "ascii", value: "2026:06:15 09:00:00" }],
    exifTags: [
      { tag: 0x9003, kind: "ascii", value: "2026:06:14 16:45:12" },
      { tag: 0x9011, kind: "ascii", value: "-06:00" },
      { tag: 0x9291, kind: "ascii", value: "25" },
    ],
  });
  assert.equal(
    extractExifTakenAt(wrapInJpegApp1(leTiff)),
    "2026-06-14T22:45:12.250Z",
  );

  // Big-endian JPEG with DateTimeOriginal only (no offset -> UTC wall clock)
  const beTiff = buildTiffBuffer({
    littleEndian: false,
    ifd0Tags: [],
    exifTags: [{ tag: 0x9003, kind: "ascii", value: "2026:08:22 14:05:09" }],
  });
  assert.equal(
    extractExifTakenAt(wrapInJpegApp1(beTiff)),
    "2026-08-22T14:05:09.000Z",
  );

  // Fallback to IFD0 DateTime when ExifIFD is absent
  const fallbackTiff = buildTiffBuffer({
    littleEndian: true,
    ifd0Tags: [{ tag: 0x0132, kind: "ascii", value: "2026:09:01 11:22:33" }],
  });
  assert.equal(
    extractExifTakenAt(wrapInJpegApp1(fallbackTiff)),
    "2026-09-01T11:22:33.000Z",
  );

  // WebP EXIF chunk (both raw TIFF and Exif\0\0 prefixed)
  assert.equal(
    extractExifTakenAt(wrapInWebpExif(beTiff, false)),
    "2026-08-22T14:05:09.000Z",
  );
  assert.equal(
    extractExifTakenAt(wrapInWebpExif(leTiff, true)),
    "2026-06-14T22:45:12.250Z",
  );

  // Non-EXIF or truncated buffers return null cleanly
  assert.equal(extractExifTakenAt(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])), null);
  assert.equal(extractExifTakenAt(new Uint8Array([1, 2, 3])), null);
});

test("sortGalleryPhotos sorts by default order, natural filename, and shoot time", () => {
  const sample = [
    {
      id: "p1",
      filename: "IMG_10.jpg",
      sortOrder: 0,
      takenAt: "2026-06-14T15:00:00.000Z",
      createdAt: "2026-06-15T01:00:00.000Z",
    },
    {
      id: "p2",
      filename: "IMG_2.jpg",
      sortOrder: 1,
      takenAt: "2026-06-14T14:30:00.000Z",
      createdAt: "2026-06-15T01:01:00.000Z",
    },
    {
      id: "p3",
      filename: "IMG_1.jpg",
      sortOrder: 2,
      takenAt: null,
      createdAt: "2026-06-15T01:02:00.000Z",
    },
    {
      id: "p4",
      filename: "IMG_20.jpg",
      sortOrder: 3,
      takenAt: "2026-06-14T14:30:00.000Z",
      createdAt: "2026-06-15T01:03:00.000Z",
    },
  ];

  assert.equal(parseGallerySortMode("filename_asc"), "filename_asc");
  assert.equal(parseGallerySortMode("invalid"), "default");
  assert.ok(compareFilenamesNatural("IMG_2.jpg", "IMG_10.jpg") < 0);

  assert.deepEqual(
    sortGalleryPhotos(sample, "default").map((p) => p.id),
    ["p1", "p2", "p3", "p4"],
  );
  assert.deepEqual(
    sortGalleryPhotos(sample, "filename_asc").map((p) => p.id),
    ["p3", "p2", "p1", "p4"],
  );
  assert.deepEqual(
    sortGalleryPhotos(sample, "filename_desc").map((p) => p.id),
    ["p4", "p1", "p2", "p3"],
  );
  // Shoot time puts photos with takenAt first, breaking burst ties by filename, and missing takenAt last.
  assert.deepEqual(
    sortGalleryPhotos(sample, "taken_asc").map((p) => p.id),
    ["p2", "p4", "p1", "p3"],
  );
  assert.deepEqual(
    sortGalleryPhotos(sample, "taken_desc").map((p) => p.id),
    ["p1", "p4", "p2", "p3"],
  );
});

test("folder reorder and move helpers keep all existing scenes safely ordered", () => {
  const existing = ["s1", "s2", "s3", "s4"];

  assert.deepEqual(
    computeReorderedSceneIds(existing, ["s3", "s1", "unknown", "s3"]),
    ["s3", "s1", "s2", "s4"],
  );
  assert.deepEqual(moveSceneId(existing, "s2", "up"), ["s2", "s1", "s3", "s4"]);
  assert.deepEqual(moveSceneId(existing, "s2", "down"), ["s1", "s3", "s2", "s4"]);
  assert.deepEqual(moveSceneId(existing, "s1", "up"), ["s1", "s2", "s3", "s4"]);
  assert.deepEqual(moveSceneId(existing, "s4", "down"), ["s1", "s2", "s3", "s4"]);
  assert.deepEqual(moveSceneId(existing, "missing", "up"), ["s1", "s2", "s3", "s4"]);

  assert.equal(resolveNotice("scene_reordered"), "Folders reordered.");
  assert.equal(
    resolveNotice(
      "scene_reordered",
      resolveGallerySectionLabel({ gallerySectionLabel: "Chapter" }),
    ),
    "Chapters reordered.",
  );
  assert.equal(resolveNotice("photos_sorted"), "Gallery photo order saved.");
});
