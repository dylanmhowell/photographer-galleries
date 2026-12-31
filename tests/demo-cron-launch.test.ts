import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  buildSecretsUpload,
  DEMO_ONLY_KEYS,
  LOCAL_ONLY_KEYS,
} from "../scripts/push-secrets.mjs";
import {
  classifyGalleryPhotosForDemoSeed,
  parseDemoSeedArgs,
  resolveSeededBlogStoryMedia,
  validateDemoSeedConfig,
} from "../scripts/seed-demo.mjs";
import { crc32Hex } from "../src/lib/crc32";
import {
  DEMO_GALLERIES_SPEC,
  DEMO_PASSWORD_GALLERY_PASSWORD,
  DEMO_PASSWORD_GALLERY_PIN,
} from "../src/lib/demo";
import {
  encodeRgbToJpeg,
  encodeRgbToWebp,
  generateDemoPhotoVariants,
  renderDemoPhotoRgb,
} from "../src/lib/demo-images";
import { isDemoLoginEnabled } from "../src/lib/env";
import { runScheduledArchival } from "../src/lib/scheduled";

test("seed-demo safety guards refuse missing --demo, protected branches, and production DB/bucket collisions", () => {
  const validDemoVars = {
    DATABASE_URL: "postgres://demo-user@demo-branch.neon.tech/neondb",
    NEON_BRANCH: "demo",
    DEMO_LOGIN_ENABLED: "true",
    DEMO_EMAIL: "demo@example.com",
    DEMO_PASSWORD: "demo-password-123",
    DEMO_STUDIO_NAME: "Cedar & Light Photography",
    CF_DEMO_R2_BUCKET: "photographer-galleries-demo",
    APP_URL: "https://demo.example.com",
  };
  const prodVars = {
    DATABASE_URL: "postgres://prod-user@prod-branch.neon.tech/neondb",
    CF_R2_BUCKET: "photographer-galleries",
  };

  assert.deepEqual(parseDemoSeedArgs(["--demo", "--skip-r2"]), {
    demo: true,
    envFile: ".env.demo",
    skipR2: true,
    forceR2: false,
  });

  // Missing --demo flag
  assert.throws(
    () =>
      validateDemoSeedConfig({
        args: parseDemoSeedArgs([]),
        demoVars: validDemoVars,
        prodVars,
      }),
    /--demo/,
  );

  // Disabled DEMO_LOGIN_ENABLED
  assert.throws(
    () =>
      validateDemoSeedConfig({
        args: parseDemoSeedArgs(["--demo"]),
        demoVars: { ...validDemoVars, DEMO_LOGIN_ENABLED: "false" },
        prodVars,
      }),
    /DEMO_LOGIN_ENABLED/,
  );

  // Protected production/main branch name
  for (const branch of ["production", "main", "master", "PROD"]) {
    assert.throws(
      () =>
        validateDemoSeedConfig({
          args: parseDemoSeedArgs(["--demo"]),
          demoVars: { ...validDemoVars, NEON_BRANCH: branch },
          prodVars,
        }),
      /protected NEON_BRANCH/,
    );
  }

  // Matches .env.local DATABASE_URL
  assert.throws(
    () =>
      validateDemoSeedConfig({
        args: parseDemoSeedArgs(["--demo"]),
        demoVars: { ...validDemoVars, DATABASE_URL: prodVars.DATABASE_URL },
        prodVars,
      }),
    /matches \.env\.local DATABASE_URL/,
  );

  // Matches .env.local R2 bucket
  assert.throws(
    () =>
      validateDemoSeedConfig({
        args: parseDemoSeedArgs(["--demo"]),
        demoVars: { ...validDemoVars, CF_DEMO_R2_BUCKET: prodVars.CF_R2_BUCKET },
        prodVars,
      }),
    /matches production R2 bucket/,
  );

  // Valid isolated demo target succeeds
  const validated = validateDemoSeedConfig({
    args: parseDemoSeedArgs(["--demo"]),
    demoVars: validDemoVars,
    prodVars,
  });
  assert.equal(validated.demoEmail, "demo@example.com");
  assert.equal(validated.r2Bucket, "photographer-galleries-demo");
  assert.equal(validated.appUrl, "https://demo.example.com");
});

test("seed-demo preserves existing real uploaded photos and avoids re-inserting synthetic placeholders", () => {
  const weddingSpecPhotos = DEMO_GALLERIES_SPEC[0]!.photos;

  // Empty gallery -> seed synthetic placeholders
  const empty = classifyGalleryPhotosForDemoSeed([], weddingSpecPhotos);
  assert.equal(empty.hasRealPhotos, false);
  assert.equal(empty.shouldSeedSyntheticPhotos, true);
  assert.equal(empty.realPhotos.length, 0);

  // Gallery containing only synthetic CL_* photos -> still synthetic
  const syntheticOnly = classifyGalleryPhotosForDemoSeed(
    [
      { id: "p1", filename: "CL_0101_Payette_Lake_Hero.jpg" },
      { id: "p2", filename: "cl_0108_morning_light_cabin.jpg" },
    ],
    weddingSpecPhotos,
  );
  assert.equal(syntheticOnly.hasRealPhotos, false);
  assert.equal(syntheticOnly.shouldSeedSyntheticPhotos, true);
  assert.equal(syntheticOnly.syntheticPhotos.length, 2);

  // Gallery where real photos replaced synthetic ones -> preserve real photos
  const realOnly = classifyGalleryPhotosForDemoSeed(
    [
      { id: "r1", filename: "megan-french-elopement-1.jpg" },
      { id: "r2", filename: "megan-french-elopement-3.jpg" },
    ],
    weddingSpecPhotos,
  );
  assert.equal(realOnly.hasRealPhotos, true);
  assert.equal(realOnly.shouldSeedSyntheticPhotos, false);
  assert.deepEqual(
    realOnly.realPhotos.map((p) => p.id),
    ["r1", "r2"],
  );

  // Mixed gallery (real + leftover synthetic) -> still preserves real photos
  const mixed = classifyGalleryPhotosForDemoSeed(
    [
      { id: "p1", filename: "CL_0101_Payette_Lake_Hero.jpg" },
      { id: "r1", filename: "sneak-peek-52.jpg" },
    ],
    weddingSpecPhotos,
  );
  assert.equal(mixed.hasRealPhotos, true);
  assert.equal(mixed.shouldSeedSyntheticPhotos, false);
  assert.deepEqual(
    mixed.realPhotos.map((p) => p.id),
    ["r1"],
  );
});

test("seed-demo preserves existing blog story media when gallery has real photos and populates new stories from real photos", () => {
  const syntheticBlocks = [
    { id: "h1", type: "heading", level: 2, text: "Heading" },
    { id: "r1", type: "row", layout: "2-up", photoIds: ["syn1", "syn2"] },
    { id: "r2", type: "row", layout: "1-up", photoIds: ["syn3"] },
  ];
  const existingRealBlocks = [
    { id: "h1", type: "heading", level: 2, text: "Heading" },
    { id: "r1", type: "row", layout: "2-up", photoIds: ["realA", "realB"] },
  ];

  // Existing story on a gallery with real photos: preserve cover + blocks untouched
  const preserved = resolveSeededBlogStoryMedia({
    existingStory: { coverPhotoId: "realCover", blocks: existingRealBlocks },
    galleryHasRealPhotos: true,
    realPhotos: [{ id: "real1" }, { id: "real2" }, { id: "real3" }],
    syntheticCoverPhotoId: null,
    syntheticBlocks,
  });
  assert.equal(preserved.preserved, true);
  assert.equal(preserved.coverPhotoId, "realCover");
  assert.deepEqual(preserved.blocks, existingRealBlocks);

  // Brand-new story on a gallery that already has real photos (even when synthetic photoIds are empty):
  // populate row slots by layout from real photos
  const createdFromReal = resolveSeededBlogStoryMedia({
    existingStory: null,
    galleryHasRealPhotos: true,
    realPhotos: [
      { id: "real1" },
      { id: "real2" },
      { id: "real3" },
      { id: "real4" },
      { id: "real5" },
    ],
    syntheticCoverPhotoId: null,
    syntheticBlocks: [
      { id: "h1", type: "heading", level: 2, text: "Heading" },
      { id: "r1", type: "row", layout: "2-up", photoIds: [] },
      { id: "r2", type: "row", layout: "1-left-2-right", photoIds: [] },
    ],
  });
  assert.equal(createdFromReal.preserved, false);
  assert.equal(createdFromReal.coverPhotoId, "real1");
  assert.deepEqual(createdFromReal.blocks, [
    { id: "h1", type: "heading", level: 2, text: "Heading" },
    { id: "r1", type: "row", layout: "2-up", photoIds: ["real1", "real2"] },
    {
      id: "r2",
      type: "row",
      layout: "1-left-2-right",
      photoIds: ["real3", "real4", "real5"],
    },
  ]);

  // Synthetic gallery: use synthetic cover + blocks
  const syntheticStory = resolveSeededBlogStoryMedia({
    existingStory: { coverPhotoId: "old", blocks: [] },
    galleryHasRealPhotos: false,
    realPhotos: [],
    syntheticCoverPhotoId: "synCover",
    syntheticBlocks,
  });
  assert.equal(syntheticStory.preserved, false);
  assert.equal(syntheticStory.coverPhotoId, "synCover");
  assert.deepEqual(syntheticStory.blocks, syntheticBlocks);
});

test("demo galleries cover all 3 privacy modes and generate valid JPEG/WebP assets with CRC-32s", () => {
  const modes = new Set(DEMO_GALLERIES_SPEC.map((g) => g.privacyMode));
  assert.deepEqual(modes, new Set(["standard", "password", "private"]));

  const passwordGallery = DEMO_GALLERIES_SPEC.find(
    (g) => g.privacyMode === "password",
  );
  assert.equal(passwordGallery?.password, DEMO_PASSWORD_GALLERY_PASSWORD);
  assert.equal(passwordGallery?.downloadPin, DEMO_PASSWORD_GALLERY_PIN);

  // Verify small RGB encode for both JPEG and WebP headers
  const tinyRgb = renderDemoPhotoRgb(DEMO_GALLERIES_SPEC[0]!.photos[0]!.art, 32, 24);
  const jpg = encodeRgbToJpeg(tinyRgb, 32, 24, 80);
  assert.equal(jpg[0], 0xff);
  assert.equal(jpg[1], 0xd8);
  assert.equal(jpg[jpg.length - 2], 0xff);
  assert.equal(jpg[jpg.length - 1], 0xd9);

  const webp = encodeRgbToWebp(tinyRgb, 32, 24);
  assert.equal(new TextDecoder().decode(webp.subarray(0, 4)), "RIFF");
  assert.equal(new TextDecoder().decode(webp.subarray(8, 16)), "WEBPVP8L");
  assert.equal(webp[20], 0x2f);

  // Verify full variant helper produces matching byte lengths and IEEE CRC-32s
  const landscape = generateDemoPhotoVariants(DEMO_GALLERIES_SPEC[0]!.photos[0]!.art);
  assert.equal(landscape.width, 1500);
  assert.equal(landscape.height, 1000);
  assert.equal(landscape.webBytes, landscape.webBuffer.byteLength);
  assert.equal(landscape.fullBytes, landscape.fullBuffer.byteLength);
  assert.equal(landscape.thumbBytes, landscape.thumbBuffer.byteLength);
  assert.equal(landscape.webCrc32, crc32Hex(landscape.webBuffer));
  assert.equal(landscape.fullCrc32, crc32Hex(landscape.fullBuffer));

  const portrait = generateDemoPhotoVariants(DEMO_GALLERIES_SPEC[2]!.photos[0]!.art);
  assert.equal(portrait.width, 1000);
  assert.equal(portrait.height, 1500);
});

test("push-secrets strips local deploy vars and DEMO_* on studio, while preserving DEMO_* on --demo", () => {
  const sampleEnv = [
    "DATABASE_URL=postgres://pooled",
    "DATABASE_URL_UNPOOLED=postgres://owner",
    "NEON_BRANCH=production",
    "NEON_BRANCH_ID=br_123",
    "NEON_AUTH_BASE_URL=https://auth.example.com",
    "NEON_AUTH_JWKS_URL=https://auth.example.com/jwks",
    "NEON_AUTH_COOKIE_SECRET=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "GALLERY_SESSION_SECRET=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "APP_URL=https://galleries.example.com",
    "APP_APPLE_TOUCH_ICON_URL=https://galleries.example.com/apple-touch-icon.png",
    "R2_ACCOUNT_ID=acct123",
    "RESEND_API_KEY=re_123",
    "CRON_SECRET=cron_secret_123",
    "RENEWAL_WEBHOOK_SECRET=renewal_secret_123",
    "CF_WORKER_NAME=studio-galleries",
    "CF_DOMAIN=galleries.example.com",
    "CF_R2_BUCKET=studio-bucket",
    "CF_CRON_SCHEDULE=0 7 * * *",
    "CF_DEMO_WORKER_NAME=studio-galleries-demo",
    "DEMO_LOGIN_ENABLED=true",
    "DEMO_EMAIL=demo@example.com",
    "DEMO_PASSWORD=demo-password-123",
    "DEMO_STUDIO_NAME=Demo Studio",
  ].join("\n");

  const studioUpload = buildSecretsUpload(sampleEnv, { demo: false, env: {} });
  assert.equal(studioUpload.workerName, "studio-galleries");
  for (const key of [...LOCAL_ONLY_KEYS, ...DEMO_ONLY_KEYS]) {
    assert.doesNotMatch(studioUpload.input, new RegExp(`^${key}=`, "m"));
  }
  assert.match(studioUpload.input, /^DATABASE_URL=postgres:\/\/pooled/m);
  assert.match(studioUpload.input, /^R2_ACCOUNT_ID=acct123/m);
  assert.match(studioUpload.input, /^CRON_SECRET=cron_secret_123/m);
  assert.match(studioUpload.input, /^APP_APPLE_TOUCH_ICON_URL=/m);

  const demoUpload = buildSecretsUpload(sampleEnv, { demo: true, env: {} });
  assert.equal(demoUpload.workerName, "studio-galleries-demo");
  for (const key of LOCAL_ONLY_KEYS) {
    assert.doesNotMatch(demoUpload.input, new RegExp(`^${key}=`, "m"));
  }
  for (const key of DEMO_ONLY_KEYS) {
    assert.match(demoUpload.input, new RegExp(`^${key}=`, "m"));
  }
});

test(".env.example documents every runtime and deploy env var", () => {
  const exampleText = fs.readFileSync(path.resolve(".env.example"), "utf8");
  const documentedKeys = new Set<string>();
  for (const line of exampleText.split(/\r?\n/)) {
    const match = line.match(/^\s*#?\s*([A-Z][A-Z0-9_]+)\s*=/);
    if (match?.[1]) documentedKeys.add(match[1]);
  }

  const requiredDocumented = [
    "DATABASE_URL",
    "DATABASE_URL_UNPOOLED",
    "NEON_AUTH_BASE_URL",
    "NEON_AUTH_COOKIE_SECRET",
    "GALLERY_SESSION_SECRET",
    "APP_URL",
    "PUBLIC_APP_URL",
    "ALLOW_SIGNUP",
    "APP_NAME",
    "APP_LOGO_URL",
    "APP_FAVICON_URL",
    "APP_FAVICON_ICO_URL",
    "APP_APPLE_TOUCH_ICON_URL",
    "DEMO_LOGIN_ENABLED",
    "DEMO_EMAIL",
    "DEMO_PASSWORD",
    "DEMO_STUDIO_NAME",
    "R2_ACCOUNT_ID",
    "R2_ACCESS_KEY_ID",
    "R2_SECRET_ACCESS_KEY",
    "R2_BUCKET_NAME",
    "RESEND_API_KEY",
    "EMAIL_FROM",
    "EMAIL_REPLY_TO",
    "CRM_WEBHOOK_URL",
    "CRM_WEBHOOK_SECRET",
    "CRON_SECRET",
    "RENEWAL_WEBHOOK_SECRET",
    "CF_WORKER_NAME",
    "CF_DOMAIN",
    "CF_SESSION_KV_ID",
    "CF_R2_BUCKET",
    "CF_CRON_SCHEDULE",
    "CF_DEMO_WORKER_NAME",
    "CF_DEMO_DOMAIN",
    "CF_DEMO_SESSION_KV_ID",
    "CF_DEMO_R2_BUCKET",
  ];

  for (const key of requiredDocumented) {
    assert.ok(documentedKeys.has(key), `Missing ${key} in .env.example`);
  }
});

test("Cloudflare scheduled Worker hook skips demo deployments and invokes archival runner on studio", async () => {
  const baseEnv = {
    DATABASE_URL: "postgres://pooled@example.neon.tech/neondb",
    NEON_AUTH_BASE_URL: "https://auth.example.com",
    NEON_AUTH_COOKIE_SECRET: "12345678901234567890123456789012",
    APP_URL: "https://galleries.example.com",
  };

  let called = 0;
  const fakeDb = {} as never;

  const skipped = await runScheduledArchival(
    { cron: "0 7 * * *", scheduledTime: Date.UTC(2026, 11, 30, 7, 0, 0) },
    {
      ...baseEnv,
      DEMO_LOGIN_ENABLED: "true",
      DEMO_EMAIL: "demo@example.com",
      DEMO_PASSWORD: "demo-password-123",
    },
    {
      createDatabase: () => fakeDb,
      runCron: async () => {
        called += 1;
        return {
          ranAt: new Date().toISOString(),
          checkedGalleries: 0,
          reminders30d: { galleries: 0, emailsSent: 0, emailsFailed: 0 },
          reminders7d: { galleries: 0, emailsSent: 0, emailsFailed: 0 },
          archived: [],
        };
      },
    },
  );
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.reason, "demo_deployment");
  assert.equal(called, 0);

  let seenNowIso = "";
  const ran = await runScheduledArchival(
    { cron: "0 7 * * *", scheduledTime: Date.UTC(2026, 11, 30, 7, 0, 0) },
    baseEnv,
    {
      createDatabase: () => fakeDb,
      runCron: async (_db, _env, opts) => {
        called += 1;
        seenNowIso = opts?.now?.toISOString() ?? "";
        return {
          ranAt: seenNowIso,
          checkedGalleries: 2,
          reminders30d: { galleries: 1, emailsSent: 2, emailsFailed: 0 },
          reminders7d: { galleries: 0, emailsSent: 0, emailsFailed: 0 },
          archived: [],
        };
      },
    },
  );
  assert.equal(ran.skipped, false);
  assert.equal(called, 1);
  assert.equal(seenNowIso, "2026-12-30T07:00:00.000Z");
  assert.equal(ran.summary?.checkedGalleries, 2);
});

test("demo login flag fails closed unless DEMO_LOGIN_ENABLED is explicitly enabled", () => {
  assert.equal(
    isDemoLoginEnabled({
      DEMO_LOGIN_ENABLED: "true",
      DEMO_EMAIL: "demo@example.com",
      DEMO_PASSWORD: "demo-password-123",
    }),
    true,
  );
  assert.equal(
    isDemoLoginEnabled({
      DEMO_LOGIN_ENABLED: "1",
      DEMO_EMAIL: "demo@example.com",
      DEMO_PASSWORD: "demo-password-123",
    }),
    true,
  );
  assert.equal(
    isDemoLoginEnabled({
      DEMO_EMAIL: "demo@example.com",
      DEMO_PASSWORD: "demo-password-123",
    }),
    false,
  );
  assert.equal(
    isDemoLoginEnabled({
      DEMO_LOGIN_ENABLED: "no",
      DEMO_EMAIL: "demo@example.com",
      DEMO_PASSWORD: "demo-password-123",
    }),
    false,
  );
  assert.equal(isDemoLoginEnabled({}), false);
});
