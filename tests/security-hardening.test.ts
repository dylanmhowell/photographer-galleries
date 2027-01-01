import assert from "node:assert/strict";
import test from "node:test";
import {
  deliverGalleryToCrm,
  dispatchCrmActivityWebhook,
} from "../src/lib/crm-webhook";
import { triggerBlogDeployHook } from "../src/lib/deploy-hook";
import {
  isEmailReservedForClient,
  isVisitorAccessibleToRole,
} from "../src/lib/gallery-access";
import {
  computeGalleryCredentialVersions,
  createGallerySessionToken,
  validateGallerySessionForPolicy,
  verifyGallerySessionToken,
} from "../src/lib/gallery-session";
import {
  encryptAtRest,
  fetchWithTimeout,
  sanitizePublicHttpsUrl,
} from "../src/lib/security";

const SESSION_SECRET = "test-session-secret-0123456789abcdef0123456789";

test("gallery session revocation invalidates client sessions on Client Link rotation or password change", async () => {
  const initialVersions = await computeGalleryCredentialVersions(
    {
      clientAccessTokenHash: "hash_client_link_v1",
      galleryPasswordHash: "pbkdf2:100000:salt1:pw1",
      downloadPinHash: "pbkdf2:100000:salt2:pin1",
    },
    SESSION_SECRET,
  );

  const clientToken = await createGallerySessionToken(
    {
      gid: "gal_1",
      role: "client",
      vid: "vis_client",
      pinVerified: true,
      cv: initialVersions.clientVersion,
      pv: initialVersions.passwordVersion ?? undefined,
      dv: initialVersions.pinVersion ?? undefined,
    },
    SESSION_SECRET,
  );

  const parsed = await verifyGallerySessionToken(
    clientToken,
    "gal_1",
    SESSION_SECRET,
  );
  assert.ok(parsed);

  // Valid under matching credentials
  assert.ok(
    validateGallerySessionForPolicy(parsed, {
      privacyMode: "private",
      ...initialVersions,
    }),
  );

  // Revoked immediately after Client Link rotation
  const rotatedVersions = await computeGalleryCredentialVersions(
    {
      clientAccessTokenHash: "hash_client_link_v2",
      galleryPasswordHash: "pbkdf2:100000:salt1:pw1",
      downloadPinHash: "pbkdf2:100000:salt2:pin1",
    },
    SESSION_SECRET,
  );
  assert.equal(
    validateGallerySessionForPolicy(parsed, {
      privacyMode: "private",
      ...rotatedVersions,
    }),
    null,
  );

  // Revoked immediately after gallery password changes
  const newPasswordVersions = await computeGalleryCredentialVersions(
    {
      clientAccessTokenHash: "hash_client_link_v1",
      galleryPasswordHash: "pbkdf2:100000:salt1:pw2",
      downloadPinHash: "pbkdf2:100000:salt2:pin1",
    },
    SESSION_SECRET,
  );
  assert.equal(
    validateGallerySessionForPolicy(parsed, {
      privacyMode: "private",
      ...newPasswordVersions,
    }),
    null,
  );
});

test("gallery session revocation handles guest password escalation/change and PIN rotation", async () => {
  const initialVersions = await computeGalleryCredentialVersions(
    {
      clientAccessTokenHash: "hash_client_v1",
      galleryPasswordHash: "pbkdf2:100000:salt1:pw1",
      downloadPinHash: "pbkdf2:100000:salt2:pin1",
    },
    SESSION_SECRET,
  );

  // Standard-mode guest cookie (no `pv`)
  const standardGuest = await verifyGallerySessionToken(
    await createGallerySessionToken(
      {
        gid: "gal_1",
        role: "guest",
        vid: "vis_guest",
        pinVerified: true,
        dv: initialVersions.pinVersion ?? undefined,
      },
      SESSION_SECRET,
    ),
    "gal_1",
    SESSION_SECRET,
  );
  assert.ok(standardGuest);

  // Valid while gallery is standard with same PIN
  const validStandard = validateGallerySessionForPolicy(standardGuest, {
    privacyMode: "standard",
    ...initialVersions,
  });
  assert.equal(validStandard?.pinVerified, true);

  // Escalating gallery from standard -> password immediately revokes guest cookie
  assert.equal(
    validateGallerySessionForPolicy(standardGuest, {
      privacyMode: "password",
      ...initialVersions,
    }),
    null,
  );

  // Changing download PIN strips `pinVerified` while keeping basic standard viewing session
  const rotatedPinVersions = await computeGalleryCredentialVersions(
    {
      clientAccessTokenHash: "hash_client_v1",
      galleryPasswordHash: "pbkdf2:100000:salt1:pw1",
      downloadPinHash: "pbkdf2:100000:salt2:pin2",
    },
    SESSION_SECRET,
  );
  const afterPinChange = validateGallerySessionForPolicy(standardGuest, {
    privacyMode: "standard",
    ...rotatedPinVersions,
  });
  assert.ok(afterPinChange);
  assert.equal(afterPinChange.pinVerified, false);

  // Password-unlocked guest cookie revoked when password changes
  const pwGuest = await verifyGallerySessionToken(
    await createGallerySessionToken(
      {
        gid: "gal_1",
        role: "guest",
        pv: initialVersions.passwordVersion ?? undefined,
      },
      SESSION_SECRET,
    ),
    "gal_1",
    SESSION_SECRET,
  );
  assert.ok(
    validateGallerySessionForPolicy(pwGuest, {
      privacyMode: "password",
      ...initialVersions,
    }),
  );

  const rotatedPwVersions = await computeGalleryCredentialVersions(
    {
      clientAccessTokenHash: "hash_client_v1",
      galleryPasswordHash: "pbkdf2:100000:salt1:pw2",
      downloadPinHash: null,
    },
    SESSION_SECRET,
  );
  assert.equal(
    validateGallerySessionForPolicy(pwGuest, {
      privacyMode: "password",
      ...rotatedPwVersions,
    }),
    null,
  );
});

test("visitor isolation blocks guests from claiming client emails or client visitor rows", () => {
  assert.equal(
    isEmailReservedForClient({
      submittedEmail: "Hannah@Example.com",
      galleryClientEmail: "hannah@example.com",
      existingVisitorRole: null,
    }),
    true,
  );
  assert.equal(
    isEmailReservedForClient({
      submittedEmail: "other@example.com",
      galleryClientEmail: "hannah@example.com",
      existingVisitorRole: "client",
    }),
    true,
  );
  assert.equal(
    isEmailReservedForClient({
      submittedEmail: "guest@example.com",
      galleryClientEmail: "hannah@example.com",
      existingVisitorRole: "guest",
    }),
    false,
  );

  assert.equal(isVisitorAccessibleToRole("client", "guest"), false);
  assert.equal(isVisitorAccessibleToRole("guest", "guest"), true);
  assert.equal(isVisitorAccessibleToRole("client", "client"), true);
  assert.equal(isVisitorAccessibleToRole("client", "admin"), true);
  assert.equal(isVisitorAccessibleToRole("guest", null), false);
});

test("sanitizePublicHttpsUrl blocks expanded IPv6, IPv4-compatible/mapped, NAT64, internal, and reserved hosts", () => {
  const blockedUrls = [
    "https://[::1]/",
    "https://[0000:0000:0000:0000:0000:0000:0000:0001]/",
    "https://[::127.0.0.1]/",
    "https://[::7f00:1]/",
    "https://[::ffff:127.0.0.1]/",
    "https://[::ffff:169.254.169.254]/",
    "https://[64:ff9b::127.0.0.1]/",
    "https://[100::1]/",
    "https://[2001:db8::1]/",
    "https://[fc00::1]/",
    "https://[fd12:3456::1]/",
    "https://[fe80::1]/",
    "https://[ff02::1]/",
    "https://100.64.0.1/",
    "https://198.18.0.1/",
    "https://224.0.0.1/",
    "https://240.0.0.1/",
    "https://metadata/",
    "https://metadata.google.internal/",
    "https://printer.home.arpa/",
    "https://user:pass@example.com/hook",
  ];

  for (const url of blockedUrls) {
    assert.equal(
      sanitizePublicHttpsUrl(url),
      null,
      `Expected ${url} to be rejected`,
    );
  }

  assert.equal(
    sanitizePublicHttpsUrl("https://hooks.example.com/deploy"),
    "https://hooks.example.com/deploy",
  );
  assert.equal(
    sanitizePublicHttpsUrl("https://[2606:4700:4700::1111]/hook"),
    "https://[2606:4700:4700::1111]/hook",
  );
});

test("outbound webhooks set redirect: 'manual' and reject 3xx redirect responses", async () => {
  const seenRedirects: Array<RequestRedirect | undefined> = [];
  const redirectFetch = (async (_input: unknown, init?: RequestInit) => {
    seenRedirects.push(init?.redirect);
    return new Response(null, {
      status: 307,
      headers: { Location: "https://evil.example.com/steal" },
    });
  }) as unknown as typeof fetch;

  const crmRes = await deliverGalleryToCrm({
    url: "https://crm.example.com/api/webhooks/gallery",
    secret: "secret_token",
    payload: {
      galleryUrl: "https://galleries.example.com/g/test",
      provider: "other",
      share: true,
      notify: false,
      markCompleted: false,
    },
    fetchImpl: redirectFetch,
  });
  assert.equal(crmRes.ok, false);
  assert.equal(crmRes.status, 307);

  const encrypted = await encryptAtRest("secret_token", SESSION_SECRET);
  const activityRes = await dispatchCrmActivityWebhook({
    studio: {
      crmActivityWebhookUrl: "https://crm.example.com/api/webhooks/activity",
      crmWebhookSecretEnc: encrypted,
    },
    env: {
      CRM_ACTIVITY_WEBHOOK_URL: "",
      CRM_WEBHOOK_SECRET: "",
      GALLERY_SESSION_SECRET: SESSION_SECRET,
      APP_URL: "https://galleries.example.com",
    },
    event: "gallery.visitor_accessed",
    gallery: {
      id: "gal_1",
      slug: "test",
      title: "Test",
      crmJobId: null,
      clientEmail: null,
    },
    fetchImpl: redirectFetch,
  });
  assert.equal(activityRes.sent, true);
  assert.equal(activityRes.ok, false);
  assert.equal(activityRes.status, 307);

  const deployRes = await triggerBlogDeployHook({
    url: "https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/abc",
    event: "story.published",
    fetchImpl: redirectFetch,
  });
  assert.equal(deployRes.triggered, true);
  assert.equal(deployRes.ok, false);
  assert.equal(deployRes.status, 307);

  assert.deepEqual(seenRedirects, ["manual", "manual", "manual"]);
});

test("fetchWithTimeout resolves with an AbortSignal, aborts on timeout, and respects caller signal", async () => {
  let seenSignal: AbortSignal | null | undefined;
  const okFetch = (async (_input: unknown, init?: RequestInit) => {
    seenSignal = init?.signal;
    return new Response("ok", { status: 200 });
  }) as unknown as typeof fetch;

  const okRes = await fetchWithTimeout("https://example.com/ok", {}, 500, okFetch);
  assert.equal(okRes.status, 200);
  assert.ok(seenSignal instanceof AbortSignal);
  assert.equal(seenSignal.aborted, false);

  const hangingFetch = (async (_input: unknown, init?: RequestInit) => {
    await new Promise<void>((_resolve, reject) => {
      const sig = init?.signal;
      if (sig?.aborted) {
        reject(sig.reason ?? new DOMException("Aborted", "AbortError"));
        return;
      }
      sig?.addEventListener("abort", () => {
        reject(sig.reason ?? new DOMException("Aborted", "AbortError"));
      });
    });
    return new Response("never", { status: 200 });
  }) as unknown as typeof fetch;

  await assert.rejects(
    () => fetchWithTimeout("https://example.com/slow", {}, 25, hangingFetch),
    (err: unknown) => err instanceof Error && err.name === "TimeoutError",
  );

  const caller = new AbortController();
  setTimeout(() => caller.abort(new Error("caller-aborted")), 15);
  await assert.rejects(
    () =>
      fetchWithTimeout(
        "https://example.com/cancelled",
        { signal: caller.signal },
        5_000,
        hangingFetch,
      ),
    /caller-aborted/,
  );
});
