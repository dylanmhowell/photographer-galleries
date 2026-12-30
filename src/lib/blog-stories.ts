import { z } from "zod";
import type { BlogStoryBlock, BlogStoryRowLayout } from "../db/schema";

export const BLOG_STORY_ROW_LAYOUTS = [
  "1-up",
  "2-up",
  "3-up",
  "1-left-2-right",
  "2-left-1-right",
] as const;

export const ROW_LAYOUT_SLOT_COUNT: Record<BlogStoryRowLayout, number> = {
  "1-up": 1,
  "2-up": 2,
  "3-up": 3,
  "1-left-2-right": 3,
  "2-left-1-right": 3,
};

export const ROW_LAYOUT_LABELS: Record<BlogStoryRowLayout, string> = {
  "1-up": "1-up (Full width)",
  "2-up": "2-up (Side by side)",
  "3-up": "3-up (Trio)",
  "1-left-2-right": "1 Left + 2 Right",
  "2-left-1-right": "2 Left + 1 Right",
};

export const BLOG_MEDIA_VARIANTS = ["thumb", "web"] as const;
export type BlogMediaVariant = (typeof BLOG_MEDIA_VARIANTS)[number];

const rowLayoutSchema = z.enum(BLOG_STORY_ROW_LAYOUTS);

const rowBlockSchema = z.object({
  id: z.string().trim().min(1).max(64),
  type: z.literal("row"),
  layout: rowLayoutSchema,
  photoIds: z.array(z.string().trim().min(1).max(64)).max(3),
  caption: z.string().max(500).optional(),
});

const headingBlockSchema = z.object({
  id: z.string().trim().min(1).max(64),
  type: z.literal("heading"),
  level: z.union([z.literal(2), z.literal(3)]),
  text: z.string().max(240),
});

const textBlockSchema = z.object({
  id: z.string().trim().min(1).max(64),
  type: z.literal("text"),
  markdown: z.string().max(20000),
});

export const blogStoryBlockSchema = z.discriminatedUnion("type", [
  rowBlockSchema,
  headingBlockSchema,
  textBlockSchema,
]);

export const blogStoryBlocksSchema = z.array(blogStoryBlockSchema).max(200);

export function isBlogMediaVariant(value: string | undefined): value is BlogMediaVariant {
  return value === "thumb" || value === "web";
}

export function isBlogStoryRowLayout(value: unknown): value is BlogStoryRowLayout {
  return (
    typeof value === "string" &&
    (BLOG_STORY_ROW_LAYOUTS as readonly string[]).includes(value)
  );
}

export function normalizeStorySlug(input: string, maxLength = 80): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength);
}

export function normalizeTagList(
  input: string | readonly string[] | null | undefined,
  maxItems = 20,
  maxItemLength = 48,
): string[] {
  const rawItems =
    typeof input === "string"
      ? input.split(",")
      : Array.isArray(input)
        ? input
        : [];
  const seen = new Set<string>();
  const result: string[] = [];

  for (const raw of rawItems) {
    if (typeof raw !== "string") continue;
    const cleaned = raw.trim().replace(/\s+/g, " ").slice(0, maxItemLength);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (result.length >= maxItems) break;
  }

  return result;
}

/**
 * Validates and normalizes untrusted BlogStoryBlock[] input.
 * - Ensures unique block IDs
 * - Enforces layout slot limits and trims photo IDs
 * - Strips empty captions, trims headings, and caps total block count
 */
export function normalizeBlogStoryBlocks(
  input: unknown,
  allowedPhotoIds?: ReadonlySet<string>,
): BlogStoryBlock[] {
  if (!Array.isArray(input)) return [];

  const result: BlogStoryBlock[] = [];
  const usedBlockIds = new Set<string>();

  for (let i = 0; i < input.length && result.length < 200; i += 1) {
    const raw = input[i];
    if (!raw || typeof raw !== "object") continue;

    const record = raw as Record<string, unknown>;
    const rawId = typeof record.id === "string" ? record.id.trim().slice(0, 64) : "";
    let id = rawId || `blk_${i + 1}`;
    while (usedBlockIds.has(id)) {
      id = `${id}_${result.length + 1}`;
    }

    if (record.type === "row") {
      const layout: BlogStoryRowLayout = isBlogStoryRowLayout(record.layout)
        ? record.layout
        : "1-up";
      const maxSlots = ROW_LAYOUT_SLOT_COUNT[layout];
      const rawPhotos = Array.isArray(record.photoIds) ? record.photoIds : [];
      const photoIds: string[] = [];

      for (const item of rawPhotos) {
        if (typeof item !== "string") continue;
        const trimmed = item.trim().slice(0, 64);
        if (!trimmed) continue;
        if (allowedPhotoIds && !allowedPhotoIds.has(trimmed)) continue;
        photoIds.push(trimmed);
        if (photoIds.length >= maxSlots) break;
      }

      const caption =
        typeof record.caption === "string"
          ? record.caption.trim().slice(0, 500)
          : "";

      usedBlockIds.add(id);
      result.push(
        caption
          ? { id, type: "row", layout, photoIds, caption }
          : { id, type: "row", layout, photoIds },
      );
      continue;
    }

    if (record.type === "heading") {
      const level: 2 | 3 = record.level === 3 ? 3 : 2;
      const text =
        typeof record.text === "string"
          ? record.text.replace(/[\r\n]+/g, " ").trim().slice(0, 240)
          : "";
      usedBlockIds.add(id);
      result.push({ id, type: "heading", level, text });
      continue;
    }

    if (record.type === "text") {
      const markdown =
        typeof record.markdown === "string"
          ? record.markdown.replace(/\r\n/g, "\n").slice(0, 20000)
          : "";
      usedBlockIds.add(id);
      result.push({ id, type: "text", markdown });
    }
  }

  return result;
}

export function extractStoryPhotoIds(story: {
  coverPhotoId: string | null | undefined;
  blocks: readonly BlogStoryBlock[];
}): Set<string> {
  const ids = new Set<string>();
  const coverId = story.coverPhotoId?.trim();
  if (coverId) {
    ids.add(coverId);
  }
  for (const block of story.blocks) {
    if (block.type !== "row") continue;
    for (const photoId of block.photoIds) {
      const trimmed = photoId.trim();
      if (trimmed) ids.add(trimmed);
    }
  }
  return ids;
}

export function isPhotoReferencedInStory(
  story: {
    coverPhotoId: string | null | undefined;
    blocks: readonly BlogStoryBlock[];
  },
  photoId: string,
): boolean {
  const target = photoId.trim();
  if (!target) return false;
  return extractStoryPhotoIds(story).has(target);
}

export type BlogMediaAuthInput = {
  storyPublished: boolean;
  storyStudioId: string;
  storyCoverPhotoId: string | null | undefined;
  storyBlocks: readonly BlogStoryBlock[];
  photoId: string;
  photoStudioId: string;
  photoHiddenByPhotographer: boolean;
  variant: string;
  isAdminForStoryStudio: boolean;
};

export type BlogMediaAuthDecision =
  | { allowed: true; mode: "public" }
  | { allowed: true; mode: "admin_preview" }
  | {
      allowed: false;
      mode: "denied";
      reason:
        | "invalid_variant"
        | "studio_mismatch"
        | "photo_hidden"
        | "photo_not_in_story"
        | "story_unpublished";
    };

/**
 * Pure authorization decision for `/blog-media/[storySlug]/[photoId]/[variant]`.
 * Ensures private/boudoir photos or unreferenced gallery images can NEVER leak.
 */
export function canServeBlogMedia(
  input: BlogMediaAuthInput,
): BlogMediaAuthDecision {
  if (!isBlogMediaVariant(input.variant)) {
    return { allowed: false, mode: "denied", reason: "invalid_variant" };
  }
  if (!input.storyStudioId || input.photoStudioId !== input.storyStudioId) {
    return { allowed: false, mode: "denied", reason: "studio_mismatch" };
  }
  if (input.photoHiddenByPhotographer) {
    return { allowed: false, mode: "denied", reason: "photo_hidden" };
  }
  if (
    !isPhotoReferencedInStory(
      {
        coverPhotoId: input.storyCoverPhotoId,
        blocks: input.storyBlocks,
      },
      input.photoId,
    )
  ) {
    return { allowed: false, mode: "denied", reason: "photo_not_in_story" };
  }
  if (input.storyPublished) {
    return { allowed: true, mode: "public" };
  }
  if (input.isAdminForStoryStudio) {
    return { allowed: true, mode: "admin_preview" };
  }
  return { allowed: false, mode: "denied", reason: "story_unpublished" };
}
