import { z } from "zod";
import type { BlogStoryBlock, BlogStoryRowLayout } from "../db/schema";

export const BLOG_STORY_ROW_LAYOUTS = [
  "1-up",
  "2-up",
  "3-up",
  "1-left-2-right",
  "2-left-1-right",
] as const;

export const BLOG_LAYOUT_PRESETS = [
  "single",
  "organized",
  "editorial",
  "full",
] as const;

export type BlogLayoutPreset = (typeof BLOG_LAYOUT_PRESETS)[number];

export const DEFAULT_BLOG_LAYOUT_PRESET: BlogLayoutPreset = "single";

export const BLOG_LAYOUT_PRESET_META: Record<
  BlogLayoutPreset,
  { label: string; description: string }
> = {
  single: {
    label: "Single",
    description: "Full-width landscapes with balanced 2-up portrait pairs.",
  },
  organized: {
    label: "Organized",
    description: "Clean uniform 2-up and 3-up grids with hero openers.",
  },
  editorial: {
    label: "Editorial",
    description: "Magazine rhythm mixing full-width heroes, pairs, and collages.",
  },
  full: {
    label: "Full",
    description: "Dense edge-to-edge mosaic of collages, pairs, and trios.",
  },
};

export function isBlogLayoutPreset(value: unknown): value is BlogLayoutPreset {
  return (
    typeof value === "string" &&
    (BLOG_LAYOUT_PRESETS as readonly string[]).includes(value)
  );
}

export type AutoLayoutPhotoInput = {
  id: string;
  width: number;
  height: number;
};

function isPortraitPhoto(photo: AutoLayoutPhotoInput): boolean {
  const w = Math.max(1, photo.width || 1);
  const h = Math.max(1, photo.height || 1);
  return h > w * 1.05;
}

function isLandscapePhoto(photo: AutoLayoutPhotoInput): boolean {
  const w = Math.max(1, photo.width || 1);
  const h = Math.max(1, photo.height || 1);
  return w >= h * 1.05;
}

function makeDefaultRowBlockId(index: number): string {
  return `blk_auto_${index + 1}`;
}

/**
 * Automatically arranges an ordered sequence of photos into crisp,
 * caption-free `row` blocks matching the chosen layout preset.
 *
 * Guarantees:
 * - Preserves exact chronological input order (every photo appears once)
 * - Omits row captions by default
 * - Respects portrait vs. landscape orientation so photos pair naturally
 */
export function autoBuildStoryRows(
  photos: readonly AutoLayoutPhotoInput[],
  preset: BlogLayoutPreset = DEFAULT_BLOG_LAYOUT_PRESET,
  createIdFn: (index: number) => string = makeDefaultRowBlockId,
): Extract<BlogStoryBlock, { type: "row" }>[] {
  if (photos.length === 0) return [];

  const rows: Extract<BlogStoryBlock, { type: "row" }>[] = [];
  const pushRow = (
    layout: BlogStoryRowLayout,
    slice: readonly AutoLayoutPhotoInput[],
  ) => {
    if (slice.length === 0) return;
    rows.push({
      id: createIdFn(rows.length),
      type: "row",
      layout,
      photoIds: slice.map((p) => p.id),
    });
  };

  if (preset === "single") {
    // Full-width 1-up for landscapes; pair portraits (with another portrait or
    // adjacent landscape) into aspect-ratio-balanced 2-up rows with zero crop.
    let i = 0;
    while (i < photos.length) {
      const current = photos[i]!;
      const remaining = photos.length - i;
      if (isLandscapePhoto(current) || remaining === 1) {
        pushRow("1-up", [current]);
        i += 1;
      } else {
        pushRow("2-up", [current, photos[i + 1]!]);
        i += 2;
      }
    }
    return rows;
  }

  if (preset === "organized") {
    // Structured uniform grids: full-width landscape opener, 3-up portrait
    // groupings (avoiding 4 -> 3+1 orphans), crisp 2-up pairs, occasional breather.
    let i = 0;
    let sinceSingle = 0;
    while (i < photos.length) {
      const remaining = photos.length - i;
      const p0 = photos[i]!;

      if (i === 0 && isLandscapePhoto(p0)) {
        pushRow("1-up", [p0]);
        i += 1;
        sinceSingle = 0;
        continue;
      }

      if (remaining === 1) {
        pushRow("1-up", [p0]);
        i += 1;
        break;
      }

      // Count consecutive portraits starting at i
      let portraitRun = 0;
      while (
        i + portraitRun < photos.length &&
        isPortraitPhoto(photos[i + portraitRun]!)
      ) {
        portraitRun += 1;
      }

      if (portraitRun >= 3 && portraitRun !== 4) {
        pushRow("3-up", photos.slice(i, i + 3));
        i += 3;
        sinceSingle += 1;
        continue;
      }

      if (sinceSingle >= 3 && isLandscapePhoto(p0) && remaining >= 3) {
        pushRow("1-up", [p0]);
        i += 1;
        sinceSingle = 0;
        continue;
      }

      if (remaining === 3 && !isLandscapePhoto(p0)) {
        pushRow("3-up", photos.slice(i, i + 3));
        i += 3;
        sinceSingle += 1;
        continue;
      }

      pushRow("2-up", photos.slice(i, i + 2));
      i += 2;
      sinceSingle += 1;
    }
    return rows;
  }

  if (preset === "editorial") {
    // Magazine cadence: hero 1-up, 2-up pair, asymmetric collage (portrait in
    // primary slot when naturally positioned at index 0 or 2), then breather.
    let i = 0;
    let beat = 0;
    let flipCollage = false;

    while (i < photos.length) {
      const remaining = photos.length - i;
      const p0 = photos[i]!;

      if (remaining === 1) {
        pushRow("1-up", [p0]);
        i += 1;
        break;
      }

      if (i === 0) {
        if (isLandscapePhoto(p0)) {
          pushRow("1-up", [p0]);
          i += 1;
        } else {
          pushRow("2-up", photos.slice(i, i + 2));
          i += 2;
        }
        beat = 1;
        continue;
      }

      const phase = beat % 4;
      if (phase === 1) {
        pushRow("2-up", photos.slice(i, i + 2));
        i += 2;
      } else if (phase === 2) {
        if (isLandscapePhoto(p0)) {
          pushRow("1-up", [p0]);
          i += 1;
        } else {
          pushRow("2-up", photos.slice(i, i + 2));
          i += 2;
        }
      } else if (phase === 3) {
        if (remaining >= 3) {
          const trio = photos.slice(i, i + 3);
          let layout: BlogStoryRowLayout;
          if (isPortraitPhoto(trio[0]!) && !isPortraitPhoto(trio[2]!)) {
            layout = "1-left-2-right";
          } else if (isPortraitPhoto(trio[2]!) && !isPortraitPhoto(trio[0]!)) {
            layout = "2-left-1-right";
          } else {
            layout = flipCollage ? "2-left-1-right" : "1-left-2-right";
          }
          flipCollage = !flipCollage;
          pushRow(layout, trio);
          i += 3;
        } else {
          pushRow("2-up", photos.slice(i, i + 2));
          i += 2;
        }
      } else {
        if (isLandscapePhoto(p0)) {
          pushRow("1-up", [p0]);
          i += 1;
        } else {
          pushRow("2-up", photos.slice(i, i + 2));
          i += 2;
        }
      }
      beat += 1;
    }
    return rows;
  }

  // preset === "full": dense mosaic of collages, pairs, and trios after hero opener.
  let i = 0;
  let step = 0;
  const fullCycle: readonly BlogStoryRowLayout[] = [
    "1-left-2-right",
    "2-up",
    "2-left-1-right",
    "3-up",
    "2-up",
  ];

  while (i < photos.length) {
    const remaining = photos.length - i;
    const p0 = photos[i]!;

    if (remaining === 1) {
      pushRow("1-up", [p0]);
      i += 1;
      break;
    }

    if (i === 0 && isLandscapePhoto(p0)) {
      pushRow("1-up", [p0]);
      i += 1;
      continue;
    }

    if (remaining === 2) {
      pushRow("2-up", photos.slice(i, i + 2));
      i += 2;
      break;
    }

    const desired = fullCycle[step % fullCycle.length]!;
    if (desired === "2-up") {
      pushRow("2-up", photos.slice(i, i + 2));
      i += 2;
    } else if (desired === "3-up") {
      pushRow("3-up", photos.slice(i, i + 3));
      i += 3;
    } else {
      const trio = photos.slice(i, i + 3);
      let layout = desired;
      if (isPortraitPhoto(trio[0]!) && !isPortraitPhoto(trio[2]!)) {
        layout = "1-left-2-right";
      } else if (isPortraitPhoto(trio[2]!) && !isPortraitPhoto(trio[0]!)) {
        layout = "2-left-1-right";
      }
      pushRow(layout, trio);
      i += 3;
    }
    step += 1;
  }

  return rows;
}

function toAutoLayoutPhoto(
  id: string,
  photosById: ReadonlyMap<string, Pick<AutoLayoutPhotoInput, "width" | "height">>,
): AutoLayoutPhotoInput {
  const found = photosById.get(id);
  return {
    id,
    width: found?.width ?? 1500,
    height: found?.height ?? 1000,
  };
}

/**
 * Reflows every contiguous run of photo rows in `blocks` using `preset`,
 * preserving all `heading` and `text` blocks in their original positions.
 */
export function reflowStoryBlocksWithPreset(
  blocks: readonly BlogStoryBlock[],
  photosById: ReadonlyMap<string, Pick<AutoLayoutPhotoInput, "width" | "height">>,
  preset: BlogLayoutPreset,
  createIdFn: (index: number) => string = makeDefaultRowBlockId,
): BlogStoryBlock[] {
  const result: BlogStoryBlock[] = [];
  let runPhotoIds: string[] = [];
  let idCounter = 0;
  const nextId = () => createIdFn(idCounter++);

  const flushRun = () => {
    if (runPhotoIds.length === 0) return;
    const photoInputs = runPhotoIds.map((id) => toAutoLayoutPhoto(id, photosById));
    const built = autoBuildStoryRows(photoInputs, preset, nextId);
    result.push(...built);
    runPhotoIds = [];
  };

  for (const block of blocks) {
    if (block.type === "row") {
      runPhotoIds.push(...block.photoIds);
    } else {
      flushRun();
      result.push({ ...block });
    }
  }
  flushRun();

  return result;
}

/**
 * Appends `newPhotoIds` to the trailing photo section of `blocks` and
 * self-builds that trailing photo section using `preset` (preserving earlier
 * blocks before the last heading/text block).
 */
export function appendPhotosWithAutoLayout(
  blocks: readonly BlogStoryBlock[],
  newPhotoIds: readonly string[],
  photosById: ReadonlyMap<string, Pick<AutoLayoutPhotoInput, "width" | "height">>,
  preset: BlogLayoutPreset,
  createIdFn: (index: number) => string = makeDefaultRowBlockId,
): BlogStoryBlock[] {
  const cleanedNew = newPhotoIds.map((id) => id.trim()).filter(Boolean);
  if (cleanedNew.length === 0) {
    return blocks.map((b) =>
      b.type === "row" ? { ...b, photoIds: [...b.photoIds] } : { ...b },
    );
  }

  // Find the index after the last non-row block (heading or text).
  let splitIdx = blocks.length;
  while (splitIdx > 0 && blocks[splitIdx - 1]!.type === "row") {
    splitIdx -= 1;
  }

  const prefix = blocks
    .slice(0, splitIdx)
    .map((b) => (b.type === "row" ? { ...b, photoIds: [...b.photoIds] } : { ...b }));
  const trailingIds: string[] = [];
  for (let i = splitIdx; i < blocks.length; i += 1) {
    const blk = blocks[i]!;
    if (blk.type === "row") {
      trailingIds.push(...blk.photoIds);
    }
  }
  trailingIds.push(...cleanedNew);

  const built = autoBuildStoryRows(
    trailingIds.map((id) => toAutoLayoutPhoto(id, photosById)),
    preset,
    createIdFn,
  );
  return [...prefix, ...built];
}

/**
 * Removes all occurrences of `photoId` from photo rows and reflows only the
 * contiguous photo section(s) that were affected, keeping all other sections
 * and headings/text intact.
 */
export function removePhotoAndReflow(
  blocks: readonly BlogStoryBlock[],
  photoId: string,
  photosById: ReadonlyMap<string, Pick<AutoLayoutPhotoInput, "width" | "height">>,
  preset: BlogLayoutPreset,
  createIdFn: (index: number) => string = makeDefaultRowBlockId,
): BlogStoryBlock[] {
  const result: BlogStoryBlock[] = [];
  let runBlocks: Extract<BlogStoryBlock, { type: "row" }>[] = [];
  let idCounter = 0;
  const nextId = () => createIdFn(idCounter++);

  const flushRun = () => {
    if (runBlocks.length === 0) return;
    const touched = runBlocks.some((b) => b.photoIds.includes(photoId));
    if (!touched) {
      result.push(...runBlocks.map((b) => ({ ...b, photoIds: [...b.photoIds] })));
    } else {
      const remainingIds = runBlocks
        .flatMap((b) => b.photoIds)
        .filter((id) => id !== photoId);
      if (remainingIds.length > 0) {
        const built = autoBuildStoryRows(
          remainingIds.map((id) => toAutoLayoutPhoto(id, photosById)),
          preset,
          nextId,
        );
        result.push(...built);
      }
    }
    runBlocks = [];
  };

  for (const block of blocks) {
    if (block.type === "row") {
      runBlocks.push(block);
    } else {
      flushRun();
      result.push({ ...block });
    }
  }
  flushRun();

  return result;
}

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
