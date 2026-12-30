import assert from "node:assert/strict";
import test from "node:test";
import {
  collectExpiryReminderRecipients,
  computeRenewedExpiry,
  evaluateGalleryLifecycle,
  renewalWebhookPayloadSchema,
  verifyBearerSecret,
} from "../src/lib/archival";
import { crc32Hex, crc32Uint32 } from "../src/lib/crc32";
import { sendGalleryExpiryReminderEmail } from "../src/lib/email";
import {
  createR2CopyStorageClassRequest,
  transitionGalleryR2StorageClass,
} from "../src/lib/r2";
import {
  assignZipEntryPaths,
  buildDownloadArchiveFilename,
  calculateZipSize,
  createStoreZipStream,
  parseCrc32Hex,
  sanitizeZipSegment,
  splitZipEntriesIntoParts,
  type ZipSourceEntry,
} from "../src/lib/zip";

async function collectStream(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function makeChunkedStream(bytes: Uint8Array, chunkSize: number): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      const next = bytes.subarray(offset, Math.min(bytes.byteLength, offset + chunkSize));
      offset += next.byteLength;
      controller.enqueue(next);
    },
  });
}

type ParsedZipEntry = {
  path: string;
  method: number;
  flags: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  data: Uint8Array;
};

/** Independent minimal ZIP binary parser to verify LFH, CDFH, and EOCD structure. */
function parseStoreZip(buf: Uint8Array): {
  entries: ParsedZipEntry[];
  eocdEntryCount: number;
  cdSize: number;
  cdOffset: number;
} {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const decoder = new TextDecoder();

  // Locate EOCD at end of buffer (no archive comment)
  const eocdPos = buf.byteLength - 22;
  assert.equal(view.getUint32(eocdPos, true), 0x06054b50, "EOCD signature");
  const diskEntries = view.getUint16(eocdPos + 8, true);
  const totalEntries = view.getUint16(eocdPos + 10, true);
  assert.equal(diskEntries, totalEntries);
  const cdSize = view.getUint32(eocdPos + 12, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);
  assert.equal(cdOffset + cdSize, eocdPos, "CD ends exactly where EOCD begins");

  const entries: ParsedZipEntry[] = [];
  let cdPos = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    assert.equal(view.getUint32(cdPos, true), 0x02014b50, "CDFH signature");
    const flags = view.getUint16(cdPos + 8, true);
    const method = view.getUint16(cdPos + 10, true);
    const crc32 = view.getUint32(cdPos + 16, true);
    const compressedSize = view.getUint32(cdPos + 20, true);
    const uncompressedSize = view.getUint32(cdPos + 24, true);
    const nameLen = view.getUint16(cdPos + 28, true);
    const extraLen = view.getUint16(cdPos + 30, true);
    const commentLen = view.getUint16(cdPos + 32, true);
    const localHeaderOffset = view.getUint32(cdPos + 42, true);
    const cdPath = decoder.decode(buf.subarray(cdPos + 46, cdPos + 46 + nameLen));

    // Verify corresponding Local File Header
    assert.equal(
      view.getUint32(localHeaderOffset, true),
      0x04034b50,
      "LFH signature",
    );
    assert.equal(view.getUint16(localHeaderOffset + 6, true), flags, "LFH flags");
    assert.equal(view.getUint16(localHeaderOffset + 8, true), method, "LFH method");
    assert.equal(view.getUint32(localHeaderOffset + 14, true), crc32, "LFH crc32");
    assert.equal(
      view.getUint32(localHeaderOffset + 18, true),
      compressedSize,
      "LFH compressedSize",
    );
    assert.equal(
      view.getUint32(localHeaderOffset + 22, true),
      uncompressedSize,
      "LFH uncompressedSize",
    );
    const lfhNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lfhExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const lfhPath = decoder.decode(
      buf.subarray(localHeaderOffset + 30, localHeaderOffset + 30 + lfhNameLen),
    );
    assert.equal(lfhPath, cdPath, "LFH path matches CDFH path");

    const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
    const data = buf.subarray(dataStart, dataStart + compressedSize);

    entries.push({
      path: cdPath,
      method,
      flags,
      crc32,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      data,
    });

    cdPos += 46 + nameLen + extraLen + commentLen;
  }

  assert.equal(cdPos, eocdPos, "Parsed full central directory");
  return { entries, eocdEntryCount: totalEntries, cdSize, cdOffset };
}

test("Store-mode ZIP produces valid LFH/CDFH/EOCD structure, exact Content-Length, and matching CRC-32", async () => {
  const fileA = new TextEncoder().encode("Hello wedding photo A — 123456789");
  const fileB = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
  const fileEmpty = new Uint8Array(0);

  const payloads = new Map<string, Uint8Array>([
    ["ceremony/IMG_001.jpg", fileA],
    ["portraits/café-shot.jpg", fileB],
    ["empty.jpg", fileEmpty],
  ]);

  const entries: ZipSourceEntry[] = [...payloads.entries()].map(([path, bytes]) => ({
    path,
    size: bytes.byteLength,
    crc32Hex: crc32Hex(bytes),
    lastModified: new Date("2026-06-15T18:30:00.000Z"),
  }));

  const expectedLength = calculateZipSize(entries);
  const { stream, contentLength } = createStoreZipStream(entries, async (entry) => {
    const bytes = payloads.get(entry.path)!;
    // Stream in tiny chunks to exercise pull-based streaming across chunk boundaries.
    return makeChunkedStream(bytes, 5);
  });

  assert.equal(contentLength, expectedLength);

  const zipBytes = await collectStream(stream);
  assert.equal(zipBytes.byteLength, contentLength, "Streamed bytes match Content-Length exactly");

  const parsed = parseStoreZip(zipBytes);
  assert.equal(parsed.eocdEntryCount, 3);

  for (const item of parsed.entries) {
    assert.equal(item.method, 0, "Compression method must be 0 (Store)");
    assert.equal(item.flags, 0x0800, "UTF-8 filename flag must be set");
    const original = payloads.get(item.path)!;
    assert.deepEqual(item.data, original);
    assert.equal(item.crc32, crc32Uint32(original), `CRC-32 matches for ${item.path}`);
    assert.equal(item.compressedSize, original.byteLength);
    assert.equal(item.uncompressedSize, original.byteLength);
  }
});

test("ZIP stream rejects invalid CRC-32 hex and errors cleanly on R2 size mismatch", async () => {
  assert.equal(parseCrc32Hex("cbf43926"), 0xcbf43926);
  assert.throws(() => parseCrc32Hex("not-hex!"), /Invalid CRC-32/);
  assert.throws(() => parseCrc32Hex("1234"), /Invalid CRC-32/);

  const goodBytes = new TextEncoder().encode("123456789");
  const { stream } = createStoreZipStream(
    [
      {
        path: "photo.jpg",
        size: goodBytes.byteLength,
        crc32Hex: crc32Hex(goodBytes),
      },
    ],
    async () => makeChunkedStream(new Uint8Array([1, 2, 3]), 2), // wrong size!
  );

  await assert.rejects(() => collectStream(stream), /size mismatch/i);
});

test("filename sanitization, case-insensitive deduplication, and multi-part splitting", () => {
  assert.equal(sanitizeZipSegment("../../evil/IMG:01?.jpg"), "IMG_01_.jpg");
  assert.equal(sanitizeZipSegment("...hidden.jpg"), "hidden.jpg");

  const withScenes = assignZipEntryPaths(
    [
      { filename: "IMG_001.jpg", sceneFolder: "ceremony" },
      { filename: "img_001.JPG", sceneFolder: "ceremony" },
      { filename: "IMG_001.jpg", sceneFolder: "ceremony" },
      { filename: "IMG_001.jpg", sceneFolder: "reception" },
      { filename: "loose.jpg", sceneFolder: null },
    ],
    { useSceneFolders: true },
  );

  assert.deepEqual(
    withScenes.map((x) => x.path),
    [
      "ceremony/IMG_001.jpg",
      "ceremony/img_001 (2).JPG",
      "ceremony/IMG_001 (3).jpg",
      "reception/IMG_001.jpg",
      "loose.jpg",
    ],
  );

  const flat = assignZipEntryPaths(
    [
      { filename: "DSC_100.jpg", sceneFolder: "ceremony" },
      { filename: "DSC_100.jpg", sceneFolder: "reception" },
    ],
    { useSceneFolders: false },
  );
  assert.deepEqual(
    flat.map((x) => x.path),
    ["DSC_100.jpg", "DSC_100 (2).jpg"],
  );

  // Split 5 entries of 600 bytes each into ~1,500-byte parts
  const entries: ZipSourceEntry[] = Array.from({ length: 5 }, (_, i) => ({
    path: `photo-${i + 1}.jpg`,
    size: 600,
    crc32Hex: "00000000",
  }));

  const parts = splitZipEntriesIntoParts(entries, 1_500);
  assert.equal(parts.length, 3);
  assert.equal(parts[0]!.partNumber, 1);
  assert.equal(parts[0]!.totalParts, 3);
  assert.equal(parts[0]!.photoCount, 2);
  assert.equal(parts[1]!.photoCount, 2);
  assert.equal(parts[2]!.photoCount, 1);

  for (const part of parts) {
    assert.equal(part.zipBytes, calculateZipSize(part.entries));
  }

  assert.equal(
    buildDownloadArchiveFilename({
      gallerySlug: "hannah-devon",
      size: "full",
      partNumber: 1,
      totalParts: 1,
    }),
    "hannah-devon-full.zip",
  );
  assert.equal(
    buildDownloadArchiveFilename({
      gallerySlug: "hannah-devon",
      scopeSlug: "album-selects",
      size: "web",
      partNumber: 2,
      totalParts: 3,
    }),
    "hannah-devon-album-selects-web-part-2-of-3.zip",
  );
});

test("R2 SigV4 CopyObject storage-class helper signs requests and gracefully skips when unconfigured", async () => {
  const req = await createR2CopyStorageClassRequest({
    accountId: "acct123",
    accessKeyId: "AKIA_TEST",
    secretAccessKey: "secret_test_key",
    bucketName: "my-galleries",
    key: "studios/s1/galleries/g1/p1/full.jpg",
    storageClass: "STANDARD_IA",
    now: new Date("2026-12-30T12:00:00.000Z"),
  });

  assert.equal(req.method, "PUT");
  assert.equal(
    req.url,
    "https://acct123.r2.cloudflarestorage.com/my-galleries/studios/s1/galleries/g1/p1/full.jpg",
  );
  assert.equal(req.headers["x-amz-storage-class"], "STANDARD_IA");
  assert.equal(
    req.headers["x-amz-copy-source"],
    "/my-galleries/studios/s1/galleries/g1/p1/full.jpg",
  );
  assert.equal(req.headers["x-amz-metadata-directive"], "COPY");
  assert.match(
    req.headers.Authorization ?? "",
    /^AWS4-HMAC-SHA256 Credential=AKIA_TEST\/20261230\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-copy-source;x-amz-date;x-amz-metadata-directive;x-amz-storage-class, Signature=[0-9a-f]{64}$/,
  );

  // Gracefully skipped when S3 credentials are absent
  const skipped = await transitionGalleryR2StorageClass({
    env: {},
    photoKeyPrefixes: ["studios/s1/galleries/g1/p1", "studios/s1/galleries/g1/p2"],
    targetClass: "infrequent_access",
  });
  assert.deepEqual(skipped, {
    configured: false,
    targetClass: "infrequent_access",
    attempted: 0,
    succeeded: 0,
    failed: 0,
    skipped: 6,
  });

  // Transitions thumb, web, and full variants when configured
  const seenUrls: string[] = [];
  const seenStorageClasses: string[] = [];
  const mockFetch = (async (input: unknown, init?: RequestInit) => {
    seenUrls.push(String(input));
    const headers = new Headers(init?.headers);
    seenStorageClasses.push(headers.get("x-amz-storage-class") ?? "");
    return new Response("", { status: 200 });
  }) as unknown as typeof fetch;

  const transitioned = await transitionGalleryR2StorageClass({
    env: {
      R2_ACCOUNT_ID: "acct123",
      R2_ACCESS_KEY_ID: "AKIA_TEST",
      R2_SECRET_ACCESS_KEY: "secret_test_key",
      R2_BUCKET_NAME: "my-galleries",
    },
    photoKeyPrefixes: ["studios/s1/galleries/g1/p1"],
    targetClass: "standard",
    fetchImpl: mockFetch,
  });

  assert.deepEqual(transitioned, {
    configured: true,
    targetClass: "standard",
    attempted: 3,
    succeeded: 3,
    failed: 0,
    skipped: 0,
  });
  assert.deepEqual(seenStorageClasses, ["STANDARD", "STANDARD", "STANDARD"]);
  assert.equal(seenUrls.some((u) => u.endsWith("/thumb.webp")), true);
  assert.equal(seenUrls.some((u) => u.endsWith("/web.jpg")), true);
  assert.equal(seenUrls.some((u) => u.endsWith("/full.jpg")), true);
});

test("cron lifecycle evaluation enforces 30d/7d reminder windows, idempotency, and archival transition", async () => {
  const now = new Date("2026-12-30T12:00:00.000Z");
  const daysFromNow = (days: number) =>
    new Date(now.getTime() + days * 24 * 60 * 60 * 1000);

  // Outside 30-day window -> none
  assert.deepEqual(
    evaluateGalleryLifecycle(
      {
        status: "active",
        expiresAt: daysFromNow(45),
        expiryReminder30SentAt: null,
        expiryReminder7SentAt: null,
      },
      now,
    ),
    { action: "none" },
  );

  // Inside 30-day window (25 days left), not yet sent -> remind_30d
  assert.deepEqual(
    evaluateGalleryLifecycle(
      {
        status: "active",
        expiresAt: daysFromNow(25),
        expiryReminder30SentAt: null,
        expiryReminder7SentAt: null,
      },
      now,
    ),
    { action: "remind_30d" },
  );

  // Inside 30-day window, already sent -> idempotent none
  assert.deepEqual(
    evaluateGalleryLifecycle(
      {
        status: "active",
        expiresAt: daysFromNow(20),
        expiryReminder30SentAt: daysFromNow(-5),
        expiryReminder7SentAt: null,
      },
      now,
    ),
    { action: "none" },
  );

  // Inside 7-day window (5 days left), 7d not sent -> remind_7d (even if 30d was null)
  assert.deepEqual(
    evaluateGalleryLifecycle(
      {
        status: "active",
        expiresAt: daysFromNow(5),
        expiryReminder30SentAt: null,
        expiryReminder7SentAt: null,
      },
      now,
    ),
    { action: "remind_7d" },
  );

  // Inside 7-day window, 7d already sent -> idempotent none
  assert.deepEqual(
    evaluateGalleryLifecycle(
      {
        status: "active",
        expiresAt: daysFromNow(2),
        expiryReminder30SentAt: daysFromNow(-25),
        expiryReminder7SentAt: daysFromNow(-3),
      },
      now,
    ),
    { action: "none" },
  );

  // Expired -> archive
  assert.deepEqual(
    evaluateGalleryLifecycle(
      {
        status: "active",
        expiresAt: daysFromNow(0),
        expiryReminder30SentAt: daysFromNow(-30),
        expiryReminder7SentAt: daysFromNow(-7),
      },
      now,
    ),
    { action: "archive" },
  );

  // Draft or already archived -> none
  assert.deepEqual(
    evaluateGalleryLifecycle(
      {
        status: "archived",
        expiresAt: daysFromNow(-10),
        expiryReminder30SentAt: null,
        expiryReminder7SentAt: null,
      },
      now,
    ),
    { action: "none" },
  );

  // Recipient deduplication & opt-in filtering
  const recipients = collectExpiryReminderRecipients({
    clientEmail: "Couple@Example.com",
    clientName: "Hannah & Devon",
    visitors: [
      { email: "couple@example.com", name: "Duplicate", notifyOnExpiry: true },
      { email: "mom@example.com", name: "Mom", notifyOnExpiry: true },
      { email: "optedout@example.com", name: "Guest", notifyOnExpiry: false },
      { email: "client+gal_1@client.local", name: "Synthetic", notifyOnExpiry: true },
    ],
  });
  assert.deepEqual(recipients, [
    { email: "couple@example.com", name: "Hannah & Devon" },
    { email: "mom@example.com", name: "Mom" },
  ]);

  // Expiry reminder email console fallback when RESEND_API_KEY is unset
  const emailRes = await sendGalleryExpiryReminderEmail({
    env: {},
    to: "couple@example.com",
    recipientName: "Hannah",
    daysRemaining: 30,
    galleryTitle: "Hannah & Devon Wedding",
    galleryUrl: "https://galleries.example.com/g/hannah-devon",
    expiresAt: daysFromNow(30),
    studioName: "Cedar & Light",
    renewalPriceLabel: "$35/year",
  });
  assert.deepEqual(emailRes, { delivered: true, mode: "console" });
});

test("Bearer secret auth returns 503 when unset, 401 on mismatch, and ok on exact match", async () => {
  const reqWithToken = new Request("https://example.com/api/cron/daily", {
    method: "POST",
    headers: { Authorization: "Bearer super-secret-cron-token" },
  });
  const reqWrongToken = new Request("https://example.com/api/cron/daily", {
    method: "POST",
    headers: { Authorization: "Bearer wrong-token" },
  });
  const reqNoAuth = new Request("https://example.com/api/cron/daily", {
    method: "POST",
  });

  assert.deepEqual(await verifyBearerSecret(reqWithToken, undefined), {
    ok: false,
    status: 503,
    error: "not_configured",
  });
  assert.deepEqual(
    await verifyBearerSecret(reqNoAuth, "super-secret-cron-token"),
    { ok: false, status: 401, error: "unauthorized" },
  );
  assert.deepEqual(
    await verifyBearerSecret(reqWrongToken, "super-secret-cron-token"),
    { ok: false, status: 401, error: "unauthorized" },
  );
  assert.deepEqual(
    await verifyBearerSecret(reqWithToken, "super-secret-cron-token"),
    { ok: true },
  );
});

test("renewal webhook schema validation and max(existing, now) date extension", () => {
  // Missing lookup keys rejected
  assert.equal(renewalWebhookPayloadSchema.safeParse({}).success, false);
  assert.equal(
    renewalWebhookPayloadSchema.safeParse({ extendMonths: 12 }).success,
    false,
  );

  // Valid payloads with defaults
  const bySlug = renewalWebhookPayloadSchema.parse({ slug: "hannah-devon" });
  assert.equal(bySlug.slug, "hannah-devon");
  assert.equal(bySlug.extendMonths, 12);
  assert.equal(bySlug.restoreStorage, true);

  const byJob = renewalWebhookPayloadSchema.parse({
    crmJobId: "job_42",
    extendMonths: 24,
    restoreStorage: false,
  });
  assert.equal(byJob.crmJobId, "job_42");
  assert.equal(byJob.extendMonths, 24);
  assert.equal(byJob.restoreStorage, false);

  // Date extension uses max(existing.expiresAt, now)
  const now = new Date("2026-12-30T12:00:00.000Z");

  // Already expired -> extends 12 months from `now`
  const fromExpired = computeRenewedExpiry({
    existingExpiresAt: new Date("2026-01-15T00:00:00.000Z"),
    extendMonths: 12,
    now,
  });
  assert.equal(fromExpired.getUTCFullYear(), 2027);
  assert.equal(fromExpired.getUTCMonth(), 11); // December (0-indexed)
  assert.equal(fromExpired.getUTCDate(), 30);

  // Active with remaining time -> extends 12 months from existing `expiresAt`
  const futureExpiry = new Date("2027-06-15T23:59:59.000Z");
  const fromActive = computeRenewedExpiry({
    existingExpiresAt: futureExpiry,
    extendMonths: 12,
    now,
  });
  assert.equal(fromActive.getUTCFullYear(), 2028);
  assert.equal(fromActive.getUTCMonth(), 5); // June
  assert.equal(fromActive.getUTCDate(), 15);

  // Null expiry -> extends from `now`
  const fromNull = computeRenewedExpiry({
    existingExpiresAt: null,
    extendMonths: 6,
    now,
  });
  assert.equal(fromNull.getUTCFullYear(), 2027);
  assert.equal(fromNull.getUTCMonth(), 5); // June
});
