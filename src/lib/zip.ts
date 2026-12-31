/**
 * Zero-CPU pure-JS Store-mode (method 0) streaming ZIP archive generator.
 *
 * Uses precomputed IEEE 802.3 CRC-32 hashes and exact byte sizes stored on `photos`
 * to compute the exact `Content-Length` up front (so browsers display real download
 * progress bars) and stream photo bytes directly from R2 with backpressure.
 */

const LFH_SIGNATURE = 0x04034b50;
const CDFH_SIGNATURE = 0x02014b50;
const EOCD_SIGNATURE = 0x06054b50;
const ZIP_VERSION_20 = 20;
const FLAG_UTF8 = 0x0800;
const METHOD_STORE = 0;

export const LFH_FIXED_BYTES = 30;
export const CDFH_FIXED_BYTES = 46;
export const EOCD_BYTES = 22;

/** ~1.6 GB default target per ZIP part so large weddings split cleanly under 2 GB. */
export const DEFAULT_MAX_ZIP_PART_BYTES = 1_600_000_000;

/** Standard 32-bit ZIP maximum size/offset guard (4 GiB - 1). */
export const MAX_STANDARD_ZIP_BYTES = 0xffffffff;

const UTF8_ENCODER = new TextEncoder();

export type ZipSourceEntry = {
  /** Path inside the ZIP archive (e.g. `ceremony/IMG_001.jpg` or `IMG_001.jpg`). */
  path: string;
  /** Exact uncompressed byte length of the stored R2 object. */
  size: number;
  /** 8-character hex IEEE 802.3 CRC-32 checksum. */
  crc32Hex: string;
  /** Optional last-modified timestamp for DOS header fields. */
  lastModified?: Date;
};

export type ZipEntryWithSource<T> = ZipSourceEntry & {
  source: T;
};

export type ZipPart<T extends ZipSourceEntry = ZipSourceEntry> = {
  partNumber: number;
  totalParts: number;
  entries: T[];
  photoCount: number;
  /** Sum of raw file payload bytes in this part. */
  contentBytes: number;
  /** Exact total ZIP archive byte length (`Content-Length`) for this part. */
  zipBytes: number;
};

type PreparedZipEntry<T extends ZipSourceEntry> = {
  entry: T;
  nameBytes: Uint8Array;
  crc32: number;
  size: number;
  dosTime: number;
  dosDate: number;
  localHeaderOffset: number;
};

export function parseCrc32Hex(hex: string): number {
  const trimmed = hex.trim();
  if (!/^[0-9a-fA-F]{8}$/.test(trimmed)) {
    throw new Error(`Invalid CRC-32 hex value: "${hex}"`);
  }
  return Number.parseInt(trimmed, 16) >>> 0;
}

/**
 * Encode a JS Date into MS-DOS time/date 16-bit fields used by ZIP headers.
 * Clamped to 1980–2107 per PKWARE APPNOTE.
 */
export function toDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.min(2107, Math.max(1980, date.getUTCFullYear()));
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = Math.floor(date.getUTCSeconds() / 2);

  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

/** Sanitize a single filename or folder segment for safe cross-platform ZIP extraction. */
export function sanitizeZipSegment(raw: string, fallback = "file"): string {
  const cleaned = raw
    .replaceAll("\\", "/")
    .split("/")
    .filter((part) => part && part !== "." && part !== "..")
    .pop()
    ?.replace(/[\x00-\x1f\x7f<>:"|?*]/g, "_")
    .replace(/\s+/g, " ")
    .replace(/^\.+/, "")
    .trim();

  if (!cleaned) return fallback;
  return cleaned.slice(0, 180);
}

/**
 * Assign deduplicated, cross-platform-safe archive paths for a list of photos.
 * Deduplication is case-insensitive so extraction on Windows and macOS never collides.
 */
export function assignZipEntryPaths<
  T extends {
    filename: string;
    sceneFolder?: string | null;
  },
>(
  items: T[],
  options?: { useSceneFolders?: boolean },
): Array<{ item: T; path: string }> {
  const useSceneFolders = options?.useSceneFolders ?? false;
  const usedLower = new Set<string>();

  return items.map((item, idx) => {
    const safeFile = sanitizeZipSegment(item.filename, `photo-${idx + 1}.jpg`);
    const safeFolder =
      useSceneFolders && item.sceneFolder?.trim()
        ? sanitizeZipSegment(item.sceneFolder, "")
        : "";

    const dotIndex = safeFile.lastIndexOf(".");
    const hasExt = dotIndex > 0 && dotIndex < safeFile.length - 1;
    const stem = hasExt ? safeFile.slice(0, dotIndex) : safeFile;
    const ext = hasExt ? safeFile.slice(dotIndex) : "";

    let candidate = safeFolder ? `${safeFolder}/${safeFile}` : safeFile;
    let suffix = 2;
    while (usedLower.has(candidate.toLowerCase())) {
      const numbered = `${stem} (${suffix})${ext}`;
      candidate = safeFolder ? `${safeFolder}/${numbered}` : numbered;
      suffix += 1;
    }

    usedLower.add(candidate.toLowerCase());
    return { item, path: candidate };
  });
}

/** Exact ZIP overhead + data bytes contributed by a single entry (LFH + data + CDFH). */
export function entryZipFootprint(entry: Pick<ZipSourceEntry, "path" | "size">): number {
  const nameLen = UTF8_ENCODER.encode(entry.path).byteLength;
  return LFH_FIXED_BYTES + nameLen + entry.size + CDFH_FIXED_BYTES + nameLen;
}

/** Exact total byte length of a Store-mode ZIP containing `entries`. */
export function calculateZipSize(
  entries: ReadonlyArray<Pick<ZipSourceEntry, "path" | "size">>,
): number {
  let total = EOCD_BYTES;
  for (const entry of entries) {
    total += entryZipFootprint(entry);
  }
  return total;
}

/**
 * Partition entries sequentially into one or more ZIP parts targeting `maxPartBytes`
 * per part so large wedding galleries stay reliably downloadable without hitting
 * Worker or browser limits.
 */
export function splitZipEntriesIntoParts<T extends ZipSourceEntry>(
  entries: readonly T[],
  maxPartBytes = DEFAULT_MAX_ZIP_PART_BYTES,
  maxEntriesPerPart?: number,
): ZipPart<T>[] {
  if (entries.length === 0) return [];

  const limit = Math.max(1024, Math.min(maxPartBytes, MAX_STANDARD_ZIP_BYTES));
  const entryLimit =
    typeof maxEntriesPerPart === "number" &&
    Number.isFinite(maxEntriesPerPart) &&
    maxEntriesPerPart >= 1
      ? Math.min(65_535, Math.floor(maxEntriesPerPart))
      : 65_535;
  const rawParts: Array<{ entries: T[]; contentBytes: number; zipBytes: number }> = [];

  let currentEntries: T[] = [];
  let currentContentBytes = 0;
  let currentZipBytes = EOCD_BYTES;

  for (const entry of entries) {
    const footprint = entryZipFootprint(entry);
    if (
      currentEntries.length > 0 &&
      (currentZipBytes + footprint > limit || currentEntries.length >= entryLimit)
    ) {
      rawParts.push({
        entries: currentEntries,
        contentBytes: currentContentBytes,
        zipBytes: currentZipBytes,
      });
      currentEntries = [];
      currentContentBytes = 0;
      currentZipBytes = EOCD_BYTES;
    }

    currentEntries.push(entry);
    currentContentBytes += entry.size;
    currentZipBytes += footprint;
  }

  if (currentEntries.length > 0) {
    rawParts.push({
      entries: currentEntries,
      contentBytes: currentContentBytes,
      zipBytes: currentZipBytes,
    });
  }

  const totalParts = rawParts.length;
  return rawParts.map((part, idx) => ({
    partNumber: idx + 1,
    totalParts,
    entries: part.entries,
    photoCount: part.entries.length,
    contentBytes: part.contentBytes,
    zipBytes: part.zipBytes,
  }));
}

function buildLocalFileHeader<T extends ZipSourceEntry>(
  prepared: PreparedZipEntry<T>,
): Uint8Array {
  const buf = new Uint8Array(LFH_FIXED_BYTES + prepared.nameBytes.byteLength);
  const view = new DataView(buf.buffer);

  view.setUint32(0, LFH_SIGNATURE, true);
  view.setUint16(4, ZIP_VERSION_20, true);
  view.setUint16(6, FLAG_UTF8, true);
  view.setUint16(8, METHOD_STORE, true);
  view.setUint16(10, prepared.dosTime, true);
  view.setUint16(12, prepared.dosDate, true);
  view.setUint32(14, prepared.crc32, true);
  view.setUint32(18, prepared.size, true);
  view.setUint32(22, prepared.size, true);
  view.setUint16(26, prepared.nameBytes.byteLength, true);
  view.setUint16(28, 0, true); // extra field length
  buf.set(prepared.nameBytes, LFH_FIXED_BYTES);

  return buf;
}

function buildCentralDirectoryAndEocd<T extends ZipSourceEntry>(
  preparedEntries: PreparedZipEntry<T>[],
  centralDirOffset: number,
): Uint8Array {
  let cdSize = 0;
  for (const item of preparedEntries) {
    cdSize += CDFH_FIXED_BYTES + item.nameBytes.byteLength;
  }

  const buf = new Uint8Array(cdSize + EOCD_BYTES);
  const view = new DataView(buf.buffer);
  let pos = 0;

  for (const item of preparedEntries) {
    view.setUint32(pos + 0, CDFH_SIGNATURE, true);
    view.setUint16(pos + 4, ZIP_VERSION_20, true); // version made by
    view.setUint16(pos + 6, ZIP_VERSION_20, true); // version needed
    view.setUint16(pos + 8, FLAG_UTF8, true);
    view.setUint16(pos + 10, METHOD_STORE, true);
    view.setUint16(pos + 12, item.dosTime, true);
    view.setUint16(pos + 14, item.dosDate, true);
    view.setUint32(pos + 16, item.crc32, true);
    view.setUint32(pos + 20, item.size, true);
    view.setUint32(pos + 24, item.size, true);
    view.setUint16(pos + 28, item.nameBytes.byteLength, true);
    view.setUint16(pos + 30, 0, true); // extra length
    view.setUint16(pos + 32, 0, true); // comment length
    view.setUint16(pos + 34, 0, true); // disk start
    view.setUint16(pos + 36, 0, true); // internal attrs
    view.setUint32(pos + 38, 0, true); // external attrs
    view.setUint32(pos + 42, item.localHeaderOffset, true);
    buf.set(item.nameBytes, pos + CDFH_FIXED_BYTES);
    pos += CDFH_FIXED_BYTES + item.nameBytes.byteLength;
  }

  // End of Central Directory (EOCD)
  view.setUint32(pos + 0, EOCD_SIGNATURE, true);
  view.setUint16(pos + 4, 0, true); // disk number
  view.setUint16(pos + 6, 0, true); // cd start disk
  view.setUint16(pos + 8, preparedEntries.length, true);
  view.setUint16(pos + 10, preparedEntries.length, true);
  view.setUint32(pos + 12, cdSize, true);
  view.setUint32(pos + 16, centralDirOffset, true);
  view.setUint16(pos + 20, 0, true); // comment length

  return buf;
}

export type ZipEntryStreamLoader<T extends ZipSourceEntry> = (
  entry: T,
) => Promise<ReadableStream<Uint8Array> | Uint8Array | null>;

/**
 * Prepare a Store-mode ZIP stream and its exact `contentLength`.
 * Pull-based streaming reads one R2 object at a time with full backpressure.
 */
export function createStoreZipStream<T extends ZipSourceEntry>(
  entries: readonly T[],
  loadEntry: ZipEntryStreamLoader<T>,
  options?: { now?: Date },
): {
  stream: ReadableStream<Uint8Array>;
  contentLength: number;
} {
  if (entries.length > 65_535) {
    throw new Error("Standard ZIP part cannot exceed 65,535 entries");
  }

  const defaultDate = options?.now ?? new Date();
  const prepared: PreparedZipEntry<T>[] = [];
  let offset = 0;

  for (const entry of entries) {
    if (!Number.isInteger(entry.size) || entry.size < 0) {
      throw new Error(`Invalid entry size for "${entry.path}": ${entry.size}`);
    }
    const nameBytes = UTF8_ENCODER.encode(entry.path);
    const crc32 = parseCrc32Hex(entry.crc32Hex);
    const { dosTime, dosDate } = toDosDateTime(entry.lastModified ?? defaultDate);

    if (offset > MAX_STANDARD_ZIP_BYTES) {
      throw new Error("ZIP part offset exceeds 4 GiB standard ZIP limit");
    }

    prepared.push({
      entry,
      nameBytes,
      crc32,
      size: entry.size,
      dosTime,
      dosDate,
      localHeaderOffset: offset,
    });

    offset += LFH_FIXED_BYTES + nameBytes.byteLength + entry.size;
  }

  const centralDirOffset = offset;
  const trailer = buildCentralDirectoryAndEocd(prepared, centralDirOffset);
  const contentLength = centralDirOffset + trailer.byteLength;

  if (contentLength > MAX_STANDARD_ZIP_BYTES) {
    throw new Error("ZIP part total size exceeds 4 GiB standard ZIP limit");
  }

  let entryIndex = 0;
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let activeBytesRead = 0;
  let finished = false;

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (finished) return;

      try {
        while (true) {
          if (activeReader) {
            const current = prepared[entryIndex]!;
            const { value, done } = await activeReader.read();
            if (!done) {
              if (value && value.byteLength > 0) {
                activeBytesRead += value.byteLength;
                if (activeBytesRead > current.size) {
                  await activeReader.cancel().catch(() => {});
                  activeReader = null;
                  controller.error(
                    new Error(
                      `ZIP entry "${current.entry.path}" exceeded expected size (${current.size} bytes)`,
                    ),
                  );
                  return;
                }
                controller.enqueue(value);
                return;
              }
              continue;
            }

            activeReader = null;
            if (activeBytesRead !== current.size) {
              controller.error(
                new Error(
                  `ZIP entry "${current.entry.path}" size mismatch: expected ${current.size}, got ${activeBytesRead}`,
                ),
              );
              return;
            }
            activeBytesRead = 0;
            entryIndex += 1;
          }

          if (entryIndex >= prepared.length) {
            controller.enqueue(trailer);
            finished = true;
            controller.close();
            return;
          }

          const current = prepared[entryIndex]!;
          const header = buildLocalFileHeader(current);

          if (current.size === 0) {
            controller.enqueue(header);
            entryIndex += 1;
            return;
          }

          const body = await loadEntry(current.entry);
          if (!body) {
            controller.error(
              new Error(`Missing R2 object for ZIP entry "${current.entry.path}"`),
            );
            return;
          }

          if (body instanceof Uint8Array) {
            if (body.byteLength !== current.size) {
              controller.error(
                new Error(
                  `ZIP entry "${current.entry.path}" size mismatch: expected ${current.size}, got ${body.byteLength}`,
                ),
              );
              return;
            }
            const combined = new Uint8Array(header.byteLength + body.byteLength);
            combined.set(header, 0);
            combined.set(body, header.byteLength);
            controller.enqueue(combined);
            entryIndex += 1;
            return;
          }

          activeReader = body.getReader();
          activeBytesRead = 0;
          controller.enqueue(header);
          return;
        }
      } catch (err) {
        if (activeReader) {
          await activeReader.cancel().catch(() => {});
          activeReader = null;
        }
        controller.error(err);
      }
    },
    async cancel() {
      finished = true;
      if (activeReader) {
        await activeReader.cancel().catch(() => {});
        activeReader = null;
      }
    },
  });

  return { stream, contentLength };
}

export function buildDownloadArchiveFilename(opts: {
  gallerySlug: string;
  scopeSlug?: string | null;
  size: "web" | "full";
  partNumber: number;
  totalParts: number;
}): string {
  const safeGallery = opts.gallerySlug.replace(/[^a-z0-9-_]+/gi, "-").replace(/^-+|-+$/g, "") || "gallery";
  const safeScope = opts.scopeSlug
    ? opts.scopeSlug.replace(/[^a-z0-9-_]+/gi, "-").replace(/^-+|-+$/g, "")
    : "";
  const base = safeScope ? `${safeGallery}-${safeScope}-${opts.size}` : `${safeGallery}-${opts.size}`;
  if (opts.totalParts > 1) {
    return `${base}-part-${opts.partNumber}-of-${opts.totalParts}.zip`;
  }
  return `${base}.zip`;
}
