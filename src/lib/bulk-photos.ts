import { z } from "zod";
import { photoObjectKey } from "./r2";

export const MAX_BULK_PHOTO_IDS = 1000;
export const R2_DELETE_BATCH_SIZE = 900;

const photoIdsSchema = z
  .array(z.string().trim().min(1).max(64))
  .min(1)
  .max(MAX_BULK_PHOTO_IDS);

export const bulkPhotoActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("move_scene"),
    photoIds: photoIdsSchema,
    sceneId: z.string().trim().max(64).nullable().optional(),
  }),
  z.object({
    action: z.literal("delete"),
    photoIds: photoIdsSchema,
  }),
  z.object({
    action: z.literal("favorite"),
    photoIds: photoIdsSchema,
    listId: z.string().trim().max(64).nullable().optional(),
  }),
  z.object({
    action: z.literal("unfavorite"),
    photoIds: photoIdsSchema,
    listId: z.string().trim().max(64).nullable().optional(),
  }),
]);

export type BulkPhotoActionPayload = z.infer<typeof bulkPhotoActionSchema>;

export function deduplicateIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const raw of ids) {
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    unique.push(id);
  }
  return unique;
}

export function buildPhotoR2DeleteBatches(
  r2KeyPrefixes: readonly string[],
  maxKeysPerBatch = R2_DELETE_BATCH_SIZE,
): string[][] {
  const keys: string[] = [];
  for (const prefix of r2KeyPrefixes) {
    if (!prefix) continue;
    keys.push(
      photoObjectKey(prefix, "thumb"),
      photoObjectKey(prefix, "web"),
      photoObjectKey(prefix, "full"),
    );
  }

  const chunkSize = Math.max(1, maxKeysPerBatch);
  const batches: string[][] = [];
  for (let i = 0; i < keys.length; i += chunkSize) {
    batches.push(keys.slice(i, i + chunkSize));
  }
  return batches;
}
