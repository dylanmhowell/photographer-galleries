import { createSecretToken } from "./id";
import { sha256Hex, encryptAtRest, decryptAtRest } from "./security";

/** Build a Client Link URL from app URL, gallery slug, and raw token. */
export function buildClientAccessUrl({
  appUrl,
  slug,
  rawToken,
}: {
  appUrl: string;
  slug: string;
  rawToken: string;
}): string {
  return new URL(
    `/g/${encodeURIComponent(slug)}/client/${encodeURIComponent(rawToken)}`,
    appUrl,
  ).toString();
}

/** Encrypt a raw client access token at rest. */
export async function encryptClientAccessToken(
  rawToken: string,
  masterSecret: string,
): Promise<string> {
  return encryptAtRest(rawToken, masterSecret);
}

/** Decrypt an encrypted client access token; returns null if missing or decryption fails. */
export async function decryptClientAccessToken(
  encoded: string | null | undefined,
  masterSecret: string,
): Promise<string | null> {
  const plaintext = await decryptAtRest(encoded, masterSecret);
  if (!plaintext) return null;
  const trimmed = plaintext.trim();
  return trimmed ? trimmed : null;
}

/** Reconstruct the full Client Link URL by decrypting the stored token. Returns null when encrypted token is absent. */
export async function recoverClientAccessUrl({
  slug,
  clientAccessTokenEnc,
  appUrl,
  masterSecret,
}: {
  slug: string;
  clientAccessTokenEnc: string | null | undefined;
  appUrl: string;
  masterSecret: string;
}): Promise<string | null> {
  if (!clientAccessTokenEnc) return null;
  const rawToken = await decryptClientAccessToken(clientAccessTokenEnc, masterSecret);
  if (!rawToken) return null;
  return buildClientAccessUrl({ appUrl, slug, rawToken });
}

/** Generate a fresh client access credential set: raw token, SHA-256 hash, and encrypted token. */
export async function mintClientAccessCredentials(
  masterSecret: string,
): Promise<{ rawToken: string; tokenHash: string; tokenEnc: string }> {
  const rawToken = createSecretToken();
  const tokenHash = await sha256Hex(rawToken);
  const tokenEnc = await encryptClientAccessToken(rawToken, masterSecret);
  return { rawToken, tokenHash, tokenEnc };
}
