import assert from "node:assert/strict";
import test from "node:test";
import {
  buildPhotoR2DeleteBatches,
  bulkPhotoActionSchema,
  deduplicateIds,
} from "../src/lib/bulk-photos";
import { crc32Hex } from "../src/lib/crc32";
import {
  buildCrmWebhookPayload,
  deliverGalleryToCrm,
} from "../src/lib/crm-webhook";
import {
  formatBytes,
  normalizeSceneNameFromFolder,
} from "../src/lib/galleries";
import {
  buildPhotoKeyPrefix,
  createR2PresignedPutUrl,
  maxUploadBytesForObjectKey,
  normalizeOriginalImageContentType,
  photoObjectKey,
  photoVariantContentType,
  signWorkerUploadToken,
  verifyWorkerUploadToken,
} from "../src/lib/r2";

test("crc32Hex matches IEEE 802.3 ZIP standard vectors", () => {
  assert.equal(crc32Hex(new Uint8Array()), "00000000");
  assert.equal(
    crc32Hex(new TextEncoder().encode("123456789")),
    "cbf43926",
  );
});

test("createR2PresignedPutUrl builds valid SigV4 URLs for Cloudflare R2", async () => {
  const prefix = buildPhotoKeyPrefix("stu_1", "gal_2", "pho_3");
  const key = photoObjectKey(prefix, "full");
  assert.equal(key, "studios/stu_1/galleries/gal_2/pho_3/full.jpg");
  assert.equal(normalizeOriginalImageContentType("image/png"), "image/png");
  assert.equal(normalizeOriginalImageContentType("", "shot.webp"), "image/webp");
  assert.equal(photoVariantContentType("full", "image/png"), "image/png");
  assert.equal(maxUploadBytesForObjectKey(`${prefix}/thumb.webp`), 10_000_000);
  assert.equal(maxUploadBytesForObjectKey(`${prefix}/full.jpg`), 200_000_000);

  const url = await createR2PresignedPutUrl({
    accountId: "abc123account",
    accessKeyId: "AKIAEXAMPLE",
    secretAccessKey: "secret-key-example",
    bucketName: "photographer-galleries",
    key,
    contentType: "image/jpeg",
    expiresInSeconds: 600,
    now: new Date("2026-12-30T18:00:00.000Z"),
  });

  const parsed = new URL(url);
  assert.equal(parsed.hostname, "abc123account.r2.cloudflarestorage.com");
  assert.equal(
    parsed.pathname,
    "/photographer-galleries/studios/stu_1/galleries/gal_2/pho_3/full.jpg",
  );
  assert.equal(parsed.searchParams.get("X-Amz-Algorithm"), "AWS4-HMAC-SHA256");
  assert.equal(
    parsed.searchParams.get("X-Amz-Credential"),
    "AKIAEXAMPLE/20261230/auto/s3/aws4_request",
  );
  assert.equal(parsed.searchParams.get("X-Amz-Date"), "20261230T180000Z");
  assert.equal(parsed.searchParams.get("X-Amz-Expires"), "600");
  assert.equal(parsed.searchParams.get("X-Amz-SignedHeaders"), "content-type;host");
  assert.match(parsed.searchParams.get("X-Amz-Signature") ?? "", /^[0-9a-f]{64}$/);
});

test("worker upload tokens verify key/gallery binding and reject tampering or expiry", async () => {
  const secret = "test-secret-with-at-least-thirty-two-characters";
  const futureExp = Math.floor(Date.now() / 1000) + 600;
  const sig = await signWorkerUploadToken({
    galleryId: "gal_1",
    key: "studios/s/galleries/gal_1/p/web.jpg",
    contentType: "image/jpeg",
    exp: futureExp,
    secret,
  });

  assert.equal(
    await verifyWorkerUploadToken({
      galleryId: "gal_1",
      key: "studios/s/galleries/gal_1/p/web.jpg",
      contentType: "image/jpeg",
      exp: futureExp,
      sig,
      secret,
    }),
    true,
  );

  // Wrong key fails
  assert.equal(
    await verifyWorkerUploadToken({
      galleryId: "gal_1",
      key: "studios/s/galleries/gal_1/p/full.jpg",
      contentType: "image/jpeg",
      exp: futureExp,
      sig,
      secret,
    }),
    false,
  );

  // Expired token fails
  assert.equal(
    await verifyWorkerUploadToken({
      galleryId: "gal_1",
      key: "studios/s/galleries/gal_1/p/web.jpg",
      contentType: "image/jpeg",
      exp: Math.floor(Date.now() / 1000) - 10,
      sig,
      secret,
    }),
    false,
  );
});

test("CRM delivery webhook builds photographer-crm compatible payload and authenticates via Bearer", async () => {
  const payload = buildCrmWebhookPayload({
    gallery: {
      slug: "hannah-and-devon",
      crmJobId: "job_99",
      clientEmail: "hannah@example.com",
      expiresAt: new Date("2027-10-14T23:59:59.000Z"),
    },
    appUrl: "https://galleries.dylanmhowell.com",
    downloadPin: "4821",
    message: "Your gallery is ready!",
    requireFullPayment: true,
    notify: true,
    markCompleted: true,
  });

  assert.equal(
    payload.galleryUrl,
    "https://galleries.dylanmhowell.com/g/hannah-and-devon",
  );
  assert.equal(payload.jobId, "job_99");
  assert.equal(payload.clientEmail, "hannah@example.com");
  assert.equal(payload.expiresAt, "2027-10-14");
  assert.equal(payload.downloadPin, "4821");
  assert.equal(payload.requireFullPayment, true);
  assert.equal(payload.notify, true);
  assert.equal(payload.markCompleted, true);
  assert.equal(payload.clientUrl, undefined);

  // Second payload with clientUrl (Client Link)
  const payloadWithClientUrl = buildCrmWebhookPayload({
    gallery: {
      slug: "hannah-and-devon",
      crmJobId: "job_99",
      clientEmail: "hannah@example.com",
      expiresAt: new Date("2027-10-14T23:59:59.000Z"),
    },
    appUrl: "https://galleries.dylanmhowell.com",
    clientUrl: "https://galleries.dylanmhowell.com/g/hannah-and-devon/client/secret-token",
    downloadPin: "4821",
    message: "Your gallery is ready!",
    requireFullPayment: true,
    notify: true,
    markCompleted: true,
  });

  assert.equal(
    payloadWithClientUrl.galleryUrl,
    "https://galleries.dylanmhowell.com/g/hannah-and-devon",
  );
  assert.equal(
    payloadWithClientUrl.clientUrl,
    "https://galleries.dylanmhowell.com/g/hannah-and-devon/client/secret-token",
  );

  let capturedAuth = "";
  let capturedBody = "";
  const mockFetch = (async (_input: unknown, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    capturedAuth = headers.get("authorization") ?? "";
    capturedBody = String(init?.body ?? "");
    return new Response(
      JSON.stringify({
        ok: true,
        jobId: "job_99",
        portalUrl: "https://crm.example.com/c/tok#gallery",
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as unknown as typeof fetch;

  const res = await deliverGalleryToCrm({
    url: "https://crm.example.com/api/webhooks/gallery",
    secret: "crm_secret_xyz",
    payload,
    fetchImpl: mockFetch,
  });

  assert.equal(res.ok, true);
  assert.equal(capturedAuth, "Bearer crm_secret_xyz");
  assert.match(capturedBody, /"galleryUrl":"https:\/\/galleries\.dylanmhowell\.com\/g\/hannah-and-devon"/);
});

test("folder-to-scene normalization and byte formatting behave cleanly", () => {
  assert.equal(normalizeSceneNameFromFolder("01_Getting_Ready"), "Getting Ready");
  assert.equal(normalizeSceneNameFromFolder("02 - Ceremony"), "Ceremony");
  assert.equal(normalizeSceneNameFromFolder("Portraits"), "Portraits");
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(1536), "2 KB");
  assert.equal(formatBytes(5 * 1024 * 1024), "5.0 MB");
  assert.equal(formatBytes(2.5 * 1024 * 1024 * 1024), "2.5 GB");
});

test("bulk photo action schema, ID deduplication, and R2 delete batching enforce limits", () => {
  assert.deepEqual(deduplicateIds(["p1", " p2 ", "p1", "", "p3"]), ["p1", "p2", "p3"]);

  const move = bulkPhotoActionSchema.safeParse({
    action: "move_scene",
    photoIds: ["p1", "p2"],
    sceneId: "scn_1",
  });
  assert.equal(move.success, true);

  const fav = bulkPhotoActionSchema.safeParse({
    action: "favorite",
    photoIds: ["p1"],
    listId: null,
  });
  assert.equal(fav.success, true);

  const empty = bulkPhotoActionSchema.safeParse({
    action: "delete",
    photoIds: [],
  });
  assert.equal(empty.success, false);

  const batches = buildPhotoR2DeleteBatches(
    ["studios/s/galleries/g/p1", "studios/s/galleries/g/p2", "studios/s/galleries/g/p3"],
    4,
  );
  assert.equal(batches.length, 3);
  assert.deepEqual(batches[0], [
    "studios/s/galleries/g/p1/thumb.webp",
    "studios/s/galleries/g/p1/web.jpg",
    "studios/s/galleries/g/p1/full.jpg",
    "studios/s/galleries/g/p2/thumb.webp",
  ]);
  assert.equal(batches.flat().length, 9);
});
