/** Shared cryptographic, URL, password/PIN hashing, AES-GCM, and rate-limiting helpers. */

const RATE_LIMIT_MAX_BUCKETS = 2_000;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export type RateLimitKvLike = {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
};

export function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number,
): { allowed: boolean; retryAfterSeconds: number } {
  const now = Date.now();
  const existing = rateBuckets.get(key);

  if (!existing || existing.resetAt <= now) {
    if (rateBuckets.size >= RATE_LIMIT_MAX_BUCKETS) {
      for (const [k, v] of rateBuckets) {
        if (v.resetAt <= now) rateBuckets.delete(k);
      }
      if (rateBuckets.size >= RATE_LIMIT_MAX_BUCKETS) {
        const oldestKey = rateBuckets.keys().next().value;
        if (oldestKey) rateBuckets.delete(oldestKey);
      }
    }

    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSeconds: 0 };
  }

  if (existing.count >= limit) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }

  existing.count += 1;
  return { allowed: true, retryAfterSeconds: 0 };
}

export async function checkEdgeRateLimit(
  kv: RateLimitKvLike | null | undefined,
  key: string,
  limit: number,
  windowMs: number,
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const local = checkRateLimit(key, limit, windowMs);
  if (!local.allowed || !kv) return local;

  const windowSec = Math.max(60, Math.ceil(windowMs / 1000));
  const bucketIndex = Math.floor(Date.now() / windowMs);
  const kvKey = `rl:v1:${key}:${bucketIndex}`;

  try {
    const raw = await kv.get(kvKey);
    const current = raw ? Number.parseInt(raw, 10) : 0;
    const safeCount = Number.isFinite(current) && current > 0 ? current : 0;
    if (safeCount >= limit) {
      const nextBucketMs = (bucketIndex + 1) * windowMs;
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((nextBucketMs - Date.now()) / 1000)),
      };
    }
    await kv.put(kvKey, String(safeCount + 1), {
      expirationTtl: windowSec + 60,
    });
  } catch (err) {
    console.error("KV rate limit check failed; falling back to local limiter", err);
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

export function getClientIp(request: Request): string {
  const cfIp = request.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp.slice(0, 64);

  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first.slice(0, 64);
  }

  return "unknown";
}

export async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const bytesA = new Uint8Array(hashA);
  const bytesB = new Uint8Array(hashB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= bytesA[i]! ^ bytesB[i]!;
  }
  return diff === 0;
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Hash a gallery password or download PIN using Web Crypto PBKDF2-SHA256.
 * Stored as `pbkdf2:100000:<base64url-salt>:<base64url-hash>`.
 */
export async function hashSecret(secret: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const iterations = 100_000;
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const derived = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    keyMaterial,
    256,
  );
  const saltB64 = Buffer.from(salt).toString("base64url");
  const hashB64 = Buffer.from(new Uint8Array(derived)).toString("base64url");
  return `pbkdf2:${iterations}:${saltB64}:${hashB64}`;
}

export async function verifySecret(
  secret: string,
  encoded: string | null | undefined,
): Promise<boolean> {
  if (!encoded) return false;
  const parts = encoded.split(":");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = Number.parseInt(parts[1]!, 10);
  if (!Number.isFinite(iterations) || iterations < 10_000 || iterations > 500_000) {
    return false;
  }
  const salt = new Uint8Array(Buffer.from(parts[2]!, "base64url"));
  const expected = parts[3]!;
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const derived = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    keyMaterial,
    256,
  );
  const actual = Buffer.from(new Uint8Array(derived)).toString("base64url");
  return timingSafeEqual(actual, expected);
}

async function deriveAesKey(masterSecret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(masterSecret),
  );
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

/** Encrypt sensitive studio integration secrets (e.g. CRM webhook secret) at rest. */
export async function encryptAtRest(
  plaintext: string,
  masterSecret: string,
): Promise<string> {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const key = await deriveAesKey(masterSecret);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(plaintext),
  );
  const ivB64 = Buffer.from(iv).toString("base64url");
  const ctB64 = Buffer.from(new Uint8Array(ciphertext)).toString("base64url");
  return `v1:${ivB64}:${ctB64}`;
}

export async function decryptAtRest(
  encoded: string | null | undefined,
  masterSecret: string,
): Promise<string | null> {
  if (!encoded) return null;
  const parts = encoded.split(":");
  if (parts.length !== 3 || parts[0] !== "v1") return null;
  try {
    const iv = new Uint8Array(Buffer.from(parts[1]!, "base64url"));
    const ciphertext = new Uint8Array(Buffer.from(parts[2]!, "base64url"));
    const key = await deriveAesKey(masterSecret);
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      key,
      ciphertext,
    );
    return new TextDecoder().decode(plaintext);
  } catch {
    return null;
  }
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function isPrivateOrLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host === "::" ||
    host === "::1" ||
    host === "0:0:0:0:0:0:0:0" ||
    host === "0:0:0:0:0:0:0:1" ||
    /^fe[89ab][0-9a-f]:/.test(host) ||
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    host.startsWith("::ffff:") ||
    host.startsWith("0:0:0:0:0:ffff:")
  ) {
    return true;
  }

  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return true;
    }
  }

  return false;
}

export function sanitizePublicHttpsUrl(
  raw: string | null | undefined,
): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    if (isPrivateOrLocalHost(parsed.hostname)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

const validTimeZoneCache = new Map<string, boolean>();

export function isValidTimeZone(tz: string): boolean {
  const trimmed = tz.trim();
  if (!trimmed || trimmed.length > 100) return false;
  const cached = validTimeZoneCache.get(trimmed);
  if (cached !== undefined) return cached;
  let valid = false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: trimmed });
    valid = true;
  } catch {
    valid = false;
  }
  if (validTimeZoneCache.size >= 256) validTimeZoneCache.clear();
  validTimeZoneCache.set(trimmed, valid);
  return valid;
}
