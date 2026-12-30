import { nanoid } from "nanoid";

export function createId(size = 21): string {
  return nanoid(size);
}

/** Generate a high-entropy URL-safe secret token (256 bits) for client gallery links. */
export function createSecretToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString("base64url");
}

export function slugify(input: string, maxLength = 64): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength);
}
