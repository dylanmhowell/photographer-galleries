import assert from "node:assert/strict";
import test from "node:test";
import {
  sendGalleryDeliveryEmail,
  sendGalleryOtpEmail,
} from "../src/lib/email";
import {
  canRoleViewPhoto,
  createClientPreAuthToken,
  evaluateOtpAttempt,
  filterPhotosForRole,
  formatCentsAsAnnualPrice,
  formatLightroomFilenames,
  generateOtpCode,
  hashOtpCode,
  normalizeEmail,
  OTP_MAX_ATTEMPTS,
  verifyClientAccessToken,
  verifyClientPreAuthToken,
} from "../src/lib/gallery-access";
import { createSecretToken } from "../src/lib/id";
import { sha256Hex } from "../src/lib/security";
import {
  buildClientAccessUrl,
  mintClientAccessCredentials,
  recoverClientAccessUrl,
} from "../src/lib/client-link";

test("client access link verification matches SHA-256 hash and rejects tampered or malformed tokens", async () => {
  const rawToken = createSecretToken();
  const storedHash = await sha256Hex(rawToken);

  assert.equal(await verifyClientAccessToken(rawToken, storedHash), true);
  assert.equal(await verifyClientAccessToken(`  ${rawToken}  `, storedHash), true);
  assert.equal(await verifyClientAccessToken(`${rawToken}x`, storedHash), false);
  assert.equal(await verifyClientAccessToken("short", storedHash), false);
  assert.equal(await verifyClientAccessToken("", storedHash), false);
  assert.equal(await verifyClientAccessToken(rawToken, null), false);
});

test("client pre-auth tokens enforce gallery binding and expiry", async () => {
  const secret = "test-secret-for-private-client-preauth-32-chars";
  const token = await createClientPreAuthToken("gal_boudoir_1", secret, 600);

  assert.equal(
    await verifyClientPreAuthToken(token, "gal_boudoir_1", secret),
    true,
  );
  assert.equal(
    await verifyClientPreAuthToken(token, "gal_other", secret),
    false,
  );
  assert.equal(
    await verifyClientPreAuthToken(`${token}tamper`, "gal_boudoir_1", secret),
    false,
  );

  const expired = await createClientPreAuthToken("gal_boudoir_1", secret, -5);
  assert.equal(
    await verifyClientPreAuthToken(expired, "gal_boudoir_1", secret),
    false,
  );
});

test("encrypted Client Link tokens can be recovered and still verify against the stored hash", async () => {
  const masterSecret = "a-super-secret-master-key-that-is-at-least-32-chars!";
  const { rawToken, tokenHash, tokenEnc } = await mintClientAccessCredentials(
    masterSecret,
  );

  assert.equal(
    await verifyClientAccessToken(rawToken, tokenHash),
    true,
  );

  const recoveredUrl = await recoverClientAccessUrl({
    slug: "private-session",
    clientAccessTokenEnc: tokenEnc,
    appUrl: "https://galleries.example.com",
    masterSecret,
  });

  assert.equal(recoveredUrl, buildClientAccessUrl({
    appUrl: "https://galleries.example.com",
    slug: "private-session",
    rawToken,
  }));

  assert.equal(
    await recoverClientAccessUrl({
      slug: "private-session",
      clientAccessTokenEnc: null,
      appUrl: "https://galleries.example.com",
      masterSecret,
    }),
    null,
  );
});

test("6-digit OTP generation, hashing, expiry, consumption, and attempt caps", async () => {
  for (let i = 0; i < 25; i++) {
    const code = generateOtpCode();
    assert.match(code, /^\d{6}$/);
  }

  const galleryId = "gal_private_42";
  const email = "Client@Example.com";
  const code = "048291";
  const storedHash = await hashOtpCode(galleryId, email, code);
  const matchingHash = await hashOtpCode(galleryId, "client@example.com", " 048291 ");
  const wrongCodeHash = await hashOtpCode(galleryId, email, "999999");
  const wrongGalleryHash = await hashOtpCode("gal_other", email, code);
  const wrongEmailHash = await hashOtpCode(galleryId, "other@example.com", code);

  assert.equal(storedHash, matchingHash);
  assert.notEqual(storedHash, wrongCodeHash);
  assert.notEqual(storedHash, wrongGalleryHash);
  assert.notEqual(storedHash, wrongEmailHash);

  const now = new Date("2026-05-01T12:00:00Z");
  const future = new Date("2026-05-01T12:10:00Z");
  const past = new Date("2026-05-01T11:59:59Z");

  // Valid fresh code
  assert.deepEqual(
    await evaluateOtpAttempt({
      storedHash,
      providedHash: matchingHash,
      attempts: 0,
      expiresAt: future,
      consumedAt: null,
      now,
    }),
    { ok: true },
  );

  // Wrong code under attempt cap
  assert.deepEqual(
    await evaluateOtpAttempt({
      storedHash,
      providedHash: wrongCodeHash,
      attempts: OTP_MAX_ATTEMPTS - 1,
      expiresAt: future,
      consumedAt: null,
      now,
    }),
    { ok: false, reason: "mismatch" },
  );

  // Attempt cap reached blocks even the right code
  assert.deepEqual(
    await evaluateOtpAttempt({
      storedHash,
      providedHash: matchingHash,
      attempts: OTP_MAX_ATTEMPTS,
      expiresAt: future,
      consumedAt: null,
      now,
    }),
    { ok: false, reason: "too_many_attempts" },
  );

  // Expired code fails even if matching
  assert.deepEqual(
    await evaluateOtpAttempt({
      storedHash,
      providedHash: matchingHash,
      attempts: 0,
      expiresAt: past,
      consumedAt: null,
      now,
    }),
    { ok: false, reason: "expired" },
  );

  // Already consumed code cannot be replayed
  assert.deepEqual(
    await evaluateOtpAttempt({
      storedHash,
      providedHash: matchingHash,
      attempts: 0,
      expiresAt: future,
      consumedAt: new Date("2026-05-01T11:55:00Z"),
      now,
    }),
    { ok: false, reason: "consumed" },
  );
});

test("role-based photo visibility filtering enforces hiddenByPhotographer and hiddenByClient", () => {
  const samplePhotos = [
    { id: "p_visible", hiddenByPhotographer: false, hiddenByClient: false },
    { id: "p_client_hidden", hiddenByPhotographer: false, hiddenByClient: true },
    { id: "p_admin_hidden", hiddenByPhotographer: true, hiddenByClient: false },
    { id: "p_both_hidden", hiddenByPhotographer: true, hiddenByClient: true },
  ];

  // Guest sees only photos hidden by neither photographer nor client
  assert.deepEqual(
    filterPhotosForRole(samplePhotos, "guest").map((p) => p.id),
    ["p_visible"],
  );

  // Client sees visible photos + client-hidden photos (so they can unhide), never photographer-hidden
  assert.deepEqual(
    filterPhotosForRole(samplePhotos, "client").map((p) => p.id),
    ["p_visible", "p_client_hidden"],
  );

  // Admin sees everything
  assert.deepEqual(
    filterPhotosForRole(samplePhotos, "admin").map((p) => p.id),
    ["p_visible", "p_client_hidden", "p_admin_hidden", "p_both_hidden"],
  );

  assert.equal(canRoleViewPhoto(samplePhotos[1]!, "guest"), false);
  assert.equal(canRoleViewPhoto(samplePhotos[1]!, "client"), true);
  assert.equal(canRoleViewPhoto(samplePhotos[2]!, "client"), false);
  assert.equal(canRoleViewPhoto(samplePhotos[2]!, "admin"), true);
});

test("Lightroom filename export strips extensions, deduplicates, and preserves order", () => {
  assert.equal(
    formatLightroomFilenames([
      "IMG_001.jpg",
      "IMG_002.JPEG",
      "folder/DSC_0451.webp",
      "IMG_001.JPG",
      "  Wedding-009.png  ",
      "",
      "RAW_012.CR3",
    ]),
    "IMG_001, IMG_002, DSC_0451, Wedding-009, RAW_012",
  );
  assert.equal(formatLightroomFilenames([]), "");
});

test("email normalization, archive price formatting, and dev OTP console fallback", async () => {
  assert.equal(normalizeEmail("  Couple@Example.COM "), "couple@example.com");
  assert.equal(normalizeEmail("not-an-email"), null);
  assert.equal(normalizeEmail(""), null);

  assert.equal(formatCentsAsAnnualPrice(3500), "$35/year");
  assert.equal(formatCentsAsAnnualPrice(4950), "$49.50/year");
  assert.equal(formatCentsAsAnnualPrice(0), null);
  assert.equal(formatCentsAsAnnualPrice(null), null);

  const otpResult = await sendGalleryOtpEmail({
    env: {},
    to: "client@example.com",
    code: "123456",
    galleryTitle: "Private Session",
    gallerySlug: "private-session",
    studioName: "Test Studio",
  });
  assert.deepEqual(otpResult, { delivered: true, mode: "console" });

  const deliveryResult = await sendGalleryDeliveryEmail({
    env: {},
    to: "client@example.com",
    galleryTitle: "Private Session",
    guestUrl: "https://galleries.example.com/g/private-session",
    studioName: "Test Studio",
  });
  assert.deepEqual(deliveryResult, { delivered: true, mode: "console" });
});
