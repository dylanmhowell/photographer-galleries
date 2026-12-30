import type { BlogStoryBlock, BlogStoryRowLayout } from "../db/schema";
import { type BlogMediaVariant, ROW_LAYOUT_SLOT_COUNT } from "./blog-stories";

export const BLOG_THUMB_MAX_EDGE = 600;
export const BLOG_WEB_MAX_EDGE = 2048;

export const BLOG_EXPORT_IMAGE_MODES = [
  "hosted",
  "custom-cdn",
  "astro-local",
] as const;

export type BlogExportImageMode = (typeof BLOG_EXPORT_IMAGE_MODES)[number];

export const DEFAULT_ASTRO_ASSET_PATH = "../../assets/blog/{slug}";

export function isBlogExportImageMode(
  value: string | null | undefined,
): value is BlogExportImageMode {
  return (
    value === "hosted" || value === "custom-cdn" || value === "astro-local"
  );
}

/**
 * Self-contained responsive CSS for `.pg-story-*` rows.
 * Sharp edges (zero border-radius), uniform tight grid gaps vertically and
 * horizontally, and zero-crop aspect-ratio-matched photo rows.
 * Safe to embed inline in a WordPress/Showit/Squarespace HTML block or drop
 * once into an Astro / WordPress / Squarespace global stylesheet.
 */
export const BLOG_STORY_LAYOUT_CSS = `/* Photographer Galleries — Responsive Static Blog Row Layouts */
.pg-story-row { margin: var(--pg-story-gap, 0.625rem) 0; padding: 0; }
.pg-story-grid, .pg-story-grid * { box-sizing: border-box; }
.pg-story-grid { display: flex; gap: var(--pg-story-gap, 0.625rem); align-items: stretch; }
.pg-story-cell { flex: var(--pg-ar, 1.5) 1 0%; min-width: 0; overflow: hidden; border-radius: 0; }
.pg-story-cell img { display: block; width: 100%; height: 100%; margin: 0; border-radius: 0; object-fit: cover; aspect-ratio: var(--pg-ar, 1.5); }
.pg-layout-1-up .pg-story-cell { flex: 1 1 100%; }
.pg-story-collage-1-2 { display: grid; grid-template-columns: 1fr 1fr; gap: var(--pg-story-gap, 0.625rem); align-items: stretch; }
.pg-story-collage-2-1 { display: grid; grid-template-columns: 1fr 1fr; gap: var(--pg-story-gap, 0.625rem); align-items: stretch; }
.pg-story-stack { display: grid; grid-template-rows: 1fr 1fr; gap: var(--pg-story-gap, 0.625rem); min-width: 0; }
.pg-story-primary { height: 100%; }
.pg-story-primary img { aspect-ratio: auto; height: 100%; }
.pg-story-stack .pg-story-cell img { aspect-ratio: 3 / 2; height: 100%; }
.pg-story-caption { margin-top: 0.5rem; text-align: center; font-size: 0.875rem; opacity: 0.75; }
@media (max-width: 639px) {
  .pg-story-row { --pg-story-gap: 0.375rem; }
  .pg-layout-3-up .pg-story-grid,
  .pg-story-collage-1-2,
  .pg-story-collage-2-1 { display: grid; grid-template-columns: 1fr; }
  .pg-story-primary img { aspect-ratio: var(--pg-ar, 1.5); }
}`;

export type BlogExportPhoto = {
  id: string;
  filename: string;
  width: number;
  height: number;
  altText: string | null;
  hiddenByPhotographer?: boolean;
};

export type BlogExportStory = {
  id: string;
  slug: string;
  title: string;
  description: string;
  pubDate: Date | string | null;
  published: boolean;
  publishedAt: Date | string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
  coverPhotoId: string | null;
  categories: readonly string[];
  tags: readonly string[];
  blocks: readonly BlogStoryBlock[];
};

export type ResolvedBlogPhoto = {
  id: string;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  thumbWidth: number;
  thumbHeight: number;
  aspectRatio: number;
  alt: string;
  urls: {
    thumb: string;
    web: string;
  };
};

export type ResolvedBlogStoryBlock =
  | {
      id: string;
      type: "row";
      layout: BlogStoryRowLayout;
      caption: string | null;
      photos: ResolvedBlogPhoto[];
    }
  | {
      id: string;
      type: "heading";
      level: 2 | 3;
      text: string;
    }
  | {
      id: string;
      type: "text";
      markdown: string;
    };

export type PublicBlogStorySummary = {
  id: string;
  slug: string;
  title: string;
  description: string;
  pubDate: string;
  publishedAt: string | null;
  updatedAt: string;
  categories: string[];
  tags: string[];
  studio: {
    slug: string;
    name: string;
  };
  heroImage: ResolvedBlogPhoto | null;
  apiUrl: string;
};

export type PublicBlogStoryDetail = PublicBlogStorySummary & {
  blocks: ResolvedBlogStoryBlock[];
};

export function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

/**
 * Resolves a custom R2/CDN media base URL template for a story slug.
 * - If `{slug}` is present in `template`, substitutes the encoded story slug.
 * - Otherwise appends `/${encodeURIComponent(storySlug)}` automatically.
 */
export function resolveCustomMediaBaseUrl(
  template: string | null | undefined,
  storySlug: string,
): string {
  const cleaned = normalizeBaseUrl(template ?? "");
  if (!cleaned) return "";
  const encodedSlug = encodeURIComponent(storySlug);
  if (cleaned.includes("{slug}")) {
    return cleaned.replaceAll("{slug}", encodedSlug).replace(/\/+$/, "");
  }
  return `${cleaned}/${encodedSlug}`;
}

/**
 * Resolves a relative Astro assets path template (e.g. `../../assets/blog/{slug}`)
 * for local `<Image />` ES imports. Strips characters unsafe for ES import strings.
 */
export function resolveAstroAssetPath(
  template: string | null | undefined,
  storySlug: string,
): string {
  const raw = (template?.trim() || DEFAULT_ASTRO_ASSET_PATH)
    .replaceAll("\\", "/")
    .replace(/["'\r\n;`]/g, "");
  const safeSlug = storySlug.replace(/[^a-z0-9-_]+/gi, "-").replace(/^-+|-+$/g, "") || "story";
  const resolved = raw.includes("{slug}")
    ? raw.replaceAll("{slug}", safeSlug)
    : raw;
  const trimmed = resolved.replace(/\/+$/, "");
  return trimmed || `./images`;
}

function slugifyPhotoStem(filename: string, fallbackIndex: number): string {
  const withoutExt = filename.replace(/\.[^/.]+$/, "");
  const slug = withoutExt
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug || `photo-${fallbackIndex}`;
}

/**
 * Assigns deterministic, story-ordered, URL-safe `.jpg` filenames for every
 * unique visible photo referenced in a story (`coverPhotoId` first, then row
 * blocks in reading order). Always ends in `.jpg` to match R2 `web.jpg`.
 */
export function assignBlogBundlePhotoFilenames(
  story: Pick<BlogExportStory, "coverPhotoId" | "blocks">,
  photosById: ReadonlyMap<string, BlogExportPhoto>,
): Map<string, string> {
  const orderedPhotos: BlogExportPhoto[] = [];
  const seen = new Set<string>();

  const pushIfVisible = (photoId: string | null | undefined) => {
    const id = photoId?.trim();
    if (!id || seen.has(id)) return;
    const photo = photosById.get(id);
    if (!photo || photo.hiddenByPhotographer) return;
    seen.add(id);
    orderedPhotos.push(photo);
  };

  pushIfVisible(story.coverPhotoId);
  for (const block of story.blocks) {
    if (block.type !== "row") continue;
    const maxSlots = ROW_LAYOUT_SLOT_COUNT[block.layout];
    let count = 0;
    for (const photoId of block.photoIds) {
      const photo = photosById.get(photoId);
      if (!photo || photo.hiddenByPhotographer) continue;
      pushIfVisible(photoId);
      count += 1;
      if (count >= maxSlots) break;
    }
  }

  const padWidth = Math.max(2, String(orderedPhotos.length).length);
  const usedLower = new Set<string>();
  const map = new Map<string, string>();

  orderedPhotos.forEach((photo, idx) => {
    const prefix = String(idx + 1).padStart(padWidth, "0");
    const stem = slugifyPhotoStem(photo.filename, idx + 1);
    let candidate = `${prefix}-${stem}.jpg`;
    let suffix = 2;
    while (usedLower.has(candidate.toLowerCase())) {
      candidate = `${prefix}-${stem}-${suffix}.jpg`;
      suffix += 1;
    }
    usedLower.add(candidate.toLowerCase());
    map.set(photo.id, candidate);
  });

  return map;
}

export function buildBlogMediaUrl(
  baseUrl: string,
  storySlug: string,
  photoId: string,
  variant: BlogMediaVariant,
): string {
  const origin = normalizeBaseUrl(baseUrl);
  const path = `/blog-media/${encodeURIComponent(storySlug)}/${encodeURIComponent(photoId)}/${variant}`;
  return origin ? `${origin}${path}` : path;
}

export function buildPublicStoryApiUrl(baseUrl: string, storySlug: string): string {
  const origin = normalizeBaseUrl(baseUrl);
  const path = `/api/public/stories/${encodeURIComponent(storySlug)}`;
  return origin ? `${origin}${path}` : path;
}

export function computeVariantDimensions(
  width: number,
  height: number,
  maxEdge: number,
): { width: number; height: number } {
  const safeW = Math.max(1, Math.round(Number.isFinite(width) ? width : 1));
  const safeH = Math.max(1, Math.round(Number.isFinite(height) ? height : 1));
  const longest = Math.max(safeW, safeH);
  if (longest <= maxEdge) {
    return { width: safeW, height: safeH };
  }
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(safeW * scale)),
    height: Math.max(1, Math.round(safeH * scale)),
  };
}

export function humanizePhotoFilename(filename: string): string {
  const withoutExt = filename.replace(/\.[^/.]+$/, "");
  const cleaned = withoutExt
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || filename.trim() || "Gallery photograph";
}

export function resolvePhotoAlt(
  photo: Pick<BlogExportPhoto, "altText" | "filename">,
  fallbackTitle?: string,
): string {
  const custom = photo.altText?.trim();
  if (custom) return custom;
  const humanized = humanizePhotoFilename(photo.filename);
  if (humanized) return humanized;
  return fallbackTitle?.trim() || "Photograph";
}

export function resolveBlogPhoto(
  photo: BlogExportPhoto,
  storySlug: string,
  baseUrl: string,
  fallbackTitle?: string,
): ResolvedBlogPhoto {
  const originalWidth = Math.max(1, Math.round(photo.width || 1));
  const originalHeight = Math.max(1, Math.round(photo.height || 1));
  const web = computeVariantDimensions(originalWidth, originalHeight, BLOG_WEB_MAX_EDGE);
  const thumb = computeVariantDimensions(originalWidth, originalHeight, BLOG_THUMB_MAX_EDGE);
  const aspectRatio = Number((originalWidth / originalHeight).toFixed(4));

  return {
    id: photo.id,
    width: web.width,
    height: web.height,
    originalWidth,
    originalHeight,
    thumbWidth: thumb.width,
    thumbHeight: thumb.height,
    aspectRatio,
    alt: resolvePhotoAlt(photo, fallbackTitle),
    urls: {
      thumb: buildBlogMediaUrl(baseUrl, storySlug, photo.id, "thumb"),
      web: buildBlogMediaUrl(baseUrl, storySlug, photo.id, "web"),
    },
  };
}

function toIsoDateTime(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

export function resolveStoryPubDateIso(
  story: Pick<BlogExportStory, "pubDate" | "publishedAt" | "createdAt">,
): string {
  return (
    toIsoDateTime(story.pubDate) ??
    toIsoDateTime(story.publishedAt) ??
    toIsoDateTime(story.createdAt) ??
    new Date().toISOString()
  );
}

export function escapeYamlString(value: string): string {
  return `"${value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t")}"`;
}

export function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function escapeMdxText(value: string): string {
  return escapeHtmlText(value)
    .replace(/\{/g, "&#123;")
    .replace(/\}/g, "&#125;");
}

function sanitizeInlineLinkHref(rawHref: string): string | null {
  const trimmed = rawHref.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function renderInlineMarkdown(raw: string): string {
  // Replace Markdown links with placeholders first so URLs aren't altered by emphasis rules.
  const linkTokens: string[] = [];
  const withPlaceholders = raw.replace(
    /\[([^\]\n]+)\]\(([^)\s]+)\)/g,
    (_fullMatch, label: string, href: string) => {
      const safeHref = sanitizeInlineLinkHref(href);
      if (!safeHref) return escapeHtmlText(label);
      const token = `\u0000LINK${linkTokens.length}\u0000`;
      linkTokens.push(
        `<a href="${escapeHtmlAttribute(safeHref)}" rel="noopener noreferrer">${escapeHtmlText(label)}</a>`,
      );
      return token;
    },
  );

  let html = escapeHtmlText(withPlaceholders);
  html = html.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");
  html = html.replace(/\u0000LINK(\d+)\u0000/g, (_m, idx: string) => {
    return linkTokens[Number(idx)] ?? "";
  });
  return html;
}

/**
 * Safely converts simple story Markdown (paragraphs, line breaks, bold, italic,
 * links, and bullet lists) into clean HTML with all raw HTML escaped.
 */
export function renderSimpleMarkdownToHtml(markdown: string): string {
  const normalized = markdown.replace(/\r\n/g, "\n").trim();
  if (!normalized) return "";

  const chunks = normalized
    .split(/\n{2,}/)
    .map((chunk) => chunk.trim())
    .filter(Boolean);

  const htmlChunks: string[] = [];

  for (const chunk of chunks) {
    const lines = chunk.split("\n");
    const isBulletList = lines.every((line) => /^\s*[-*]\s+/.test(line));
    if (isBulletList) {
      const items = lines
        .map((line) => line.replace(/^\s*[-*]\s+/, ""))
        .map((item) => `  <li>${renderInlineMarkdown(item)}</li>`)
        .join("\n");
      htmlChunks.push(`<ul>\n${items}\n</ul>`);
      continue;
    }

    const paragraphBody = lines
      .map((line) => renderInlineMarkdown(line))
      .join("<br />\n");
    htmlChunks.push(`<p>${paragraphBody}</p>`);
  }

  return htmlChunks.join("\n\n");
}

function resolveSizesForLayout(
  layout: BlogStoryRowLayout,
  slotIndex: number,
): string {
  switch (layout) {
    case "1-up":
      return "(max-width: 768px) 100vw, 1200px";
    case "2-up":
      return "(max-width: 768px) 100vw, 600px";
    case "3-up":
      return "(max-width: 768px) 100vw, 400px";
    case "1-left-2-right":
      return slotIndex === 0
        ? "(max-width: 768px) 100vw, 720px"
        : "(max-width: 768px) 100vw, 480px";
    case "2-left-1-right":
      return slotIndex === 2
        ? "(max-width: 768px) 100vw, 720px"
        : "(max-width: 768px) 100vw, 480px";
  }
}

function renderHostedImgTag(
  photo: ResolvedBlogPhoto,
  sizes: string,
  eager = false,
): string {
  const srcset =
    photo.thumbWidth < photo.width
      ? `${photo.urls.thumb} ${photo.thumbWidth}w, ${photo.urls.web} ${photo.width}w`
      : `${photo.urls.web} ${photo.width}w`;

  return `<img src="${escapeHtmlAttribute(photo.urls.web)}" srcset="${escapeHtmlAttribute(srcset)}" sizes="${escapeHtmlAttribute(sizes)}" width="${photo.width}" height="${photo.height}" alt="${escapeHtmlAttribute(photo.alt)}" loading="${eager ? "eager" : "lazy"}" decoding="async" />`;
}

function renderExternalImgTag(
  src: string,
  photo: ResolvedBlogPhoto,
  eager = false,
): string {
  return `<img src="${escapeHtmlAttribute(src)}" width="${photo.width}" height="${photo.height}" alt="${escapeHtmlAttribute(photo.alt)}" loading="${eager ? "eager" : "lazy"}" decoding="async" />`;
}

function renderAstroLocalImageTag(
  importIdent: string,
  photo: ResolvedBlogPhoto,
  sizes: string,
  eager = false,
): string {
  const targetWidths = [600, 1200, 2048].filter((w) => w < photo.width);
  targetWidths.push(photo.width);
  const widthsExpr = `[${[...new Set(targetWidths)].join(", ")}]`;

  return `<Image src={${importIdent}} widths={${widthsExpr}} sizes="${escapeHtmlAttribute(sizes)}" alt="${escapeHtmlAttribute(photo.alt)}" loading="${eager ? "eager" : "lazy"}" decoding="async" />`;
}

type CellImgRenderer = (
  photo: ResolvedBlogPhoto,
  layout: BlogStoryRowLayout,
  slotIndex: number,
  eager: boolean,
) => string;

function renderPhotoCell(
  photo: ResolvedBlogPhoto,
  layout: BlogStoryRowLayout,
  slotIndex: number,
  renderImg: CellImgRenderer,
  extraClass = "",
  eager = false,
): string {
  const cls = extraClass ? `pg-story-cell ${extraClass}` : "pg-story-cell";
  const img = renderImg(photo, layout, slotIndex, eager);
  return `<div class="${cls}" data-aspect-ratio="${photo.aspectRatio}" style="--pg-ar: ${photo.aspectRatio};">${img}</div>`;
}

export function resolveStoryBlocks(
  story: Pick<BlogExportStory, "slug" | "title" | "blocks">,
  photosById: ReadonlyMap<string, BlogExportPhoto>,
  baseUrl: string,
): ResolvedBlogStoryBlock[] {
  const resolved: ResolvedBlogStoryBlock[] = [];

  for (const block of story.blocks) {
    if (block.type === "heading") {
      const text = block.text.replace(/[\r\n]+/g, " ").trim();
      if (!text) continue;
      resolved.push({
        id: block.id,
        type: "heading",
        level: block.level === 3 ? 3 : 2,
        text,
      });
      continue;
    }

    if (block.type === "text") {
      const markdown = block.markdown.trim();
      if (!markdown) continue;
      resolved.push({
        id: block.id,
        type: "text",
        markdown,
      });
      continue;
    }

    const maxSlots = ROW_LAYOUT_SLOT_COUNT[block.layout];
    const rowPhotos: ResolvedBlogPhoto[] = [];
    for (const photoId of block.photoIds) {
      const raw = photosById.get(photoId);
      if (!raw || raw.hiddenByPhotographer) continue;
      rowPhotos.push(resolveBlogPhoto(raw, story.slug, baseUrl, story.title));
      if (rowPhotos.length >= maxSlots) break;
    }
    if (rowPhotos.length === 0) continue;

    resolved.push({
      id: block.id,
      type: "row",
      layout: block.layout,
      caption: block.caption?.trim() || null,
      photos: rowPhotos,
    });
  }

  return resolved;
}

export function buildPublicStorySummary(opts: {
  story: BlogExportStory;
  studio: { slug: string; name: string };
  coverPhoto: BlogExportPhoto | null;
  baseUrl: string;
}): PublicBlogStorySummary {
  const { story, studio, coverPhoto, baseUrl } = opts;
  const heroImage =
    coverPhoto && !coverPhoto.hiddenByPhotographer
      ? resolveBlogPhoto(coverPhoto, story.slug, baseUrl, story.title)
      : null;

  return {
    id: story.id,
    slug: story.slug,
    title: story.title,
    description: story.description,
    pubDate: resolveStoryPubDateIso(story),
    publishedAt: toIsoDateTime(story.publishedAt),
    updatedAt: toIsoDateTime(story.updatedAt) ?? new Date().toISOString(),
    categories: [...story.categories],
    tags: [...story.tags],
    studio: {
      slug: studio.slug,
      name: studio.name,
    },
    heroImage,
    apiUrl: buildPublicStoryApiUrl(baseUrl, story.slug),
  };
}

export function buildPublicStoryDetail(opts: {
  story: BlogExportStory;
  studio: { slug: string; name: string };
  photosById: ReadonlyMap<string, BlogExportPhoto>;
  baseUrl: string;
}): PublicBlogStoryDetail {
  const coverPhoto = opts.story.coverPhotoId
    ? (opts.photosById.get(opts.story.coverPhotoId) ?? null)
    : null;
  const summary = buildPublicStorySummary({
    story: opts.story,
    studio: opts.studio,
    coverPhoto,
    baseUrl: opts.baseUrl,
  });

  return {
    ...summary,
    blocks: resolveStoryBlocks(opts.story, opts.photosById, opts.baseUrl),
  };
}

function renderPhotoRowFigure(
  block: Extract<ResolvedBlogStoryBlock, { type: "row" }>,
  mode: "mdx" | "html",
  renderImg: CellImgRenderer,
): string {
  const lines: string[] = [
    `<figure class="pg-story-row pg-layout-${block.layout}" data-layout="${block.layout}">`,
  ];

  if (block.layout === "1-left-2-right" && block.photos.length >= 2) {
    lines.push('  <div class="pg-story-grid pg-story-collage-1-2">');
    lines.push(
      `    ${renderPhotoCell(block.photos[0]!, block.layout, 0, renderImg, "pg-story-primary")}`,
    );
    lines.push('    <div class="pg-story-stack">');
    for (let idx = 1; idx < block.photos.length; idx += 1) {
      lines.push(
        `      ${renderPhotoCell(block.photos[idx]!, block.layout, idx, renderImg)}`,
      );
    }
    lines.push("    </div>");
    lines.push("  </div>");
  } else if (block.layout === "2-left-1-right" && block.photos.length >= 2) {
    const stackPhotos =
      block.photos.length >= 3
        ? block.photos.slice(0, 2)
        : block.photos.slice(0, 1);
    const primaryPhoto = block.photos[block.photos.length - 1]!;
    const primaryIndex = block.photos.length - 1;
    lines.push('  <div class="pg-story-grid pg-story-collage-2-1">');
    lines.push('    <div class="pg-story-stack">');
    stackPhotos.forEach((photo, idx) => {
      lines.push(`      ${renderPhotoCell(photo, block.layout, idx, renderImg)}`);
    });
    lines.push("    </div>");
    lines.push(
      `    ${renderPhotoCell(primaryPhoto, block.layout, primaryIndex, renderImg, "pg-story-primary")}`,
    );
    lines.push("  </div>");
  } else {
    lines.push('  <div class="pg-story-grid">');
    block.photos.forEach((photo, idx) => {
      lines.push(`    ${renderPhotoCell(photo, block.layout, idx, renderImg)}`);
    });
    lines.push("  </div>");
  }

  if (block.caption) {
    const safeCaption =
      mode === "mdx"
        ? escapeMdxText(block.caption)
        : escapeHtmlText(block.caption);
    lines.push(`  <figcaption class="pg-story-caption">${safeCaption}</figcaption>`);
  }

  lines.push("</figure>");
  return lines.join("\n");
}

export type BlogExportImageOptions = {
  imageMode?: BlogExportImageMode;
  customMediaBaseUrl?: string;
  astroAssetPath?: string;
};

/**
 * Generates zero-JS static Astro MDX with clean YAML frontmatter and
 * semantic responsive photo layout blocks.
 *
 * Supports three image hosting modes:
 * - `"hosted"` (default): absolute `/blog-media/<slug>/<photoId>/web` URLs with `srcset`.
 * - `"custom-cdn"`: rewrites URLs to your website's own R2/CDN bucket + portable filenames.
 * - `"astro-local"`: emits `import { Image } from "astro:assets"` + static ES image imports.
 */
export function generateAstroMdx(
  opts: {
    story: BlogExportStory;
    photosById: ReadonlyMap<string, BlogExportPhoto>;
    baseUrl: string;
  } & BlogExportImageOptions,
): string {
  const {
    story,
    photosById,
    baseUrl,
    imageMode = "hosted",
    customMediaBaseUrl,
    astroAssetPath,
  } = opts;
  const pubDateDay = resolveStoryPubDateIso(story).slice(0, 10);
  const bundleFilenames = assignBlogBundlePhotoFilenames(story, photosById);
  const resolvedCustomBase = resolveCustomMediaBaseUrl(
    customMediaBaseUrl,
    story.slug,
  );
  const resolvedAssetDir = resolveAstroAssetPath(astroAssetPath, story.slug);

  const coverPhotoRaw = story.coverPhotoId
    ? photosById.get(story.coverPhotoId)
    : undefined;
  let heroImageValue = "";
  if (coverPhotoRaw && !coverPhotoRaw.hiddenByPhotographer) {
    const bundleFile = bundleFilenames.get(coverPhotoRaw.id);
    if (imageMode === "astro-local" && bundleFile) {
      heroImageValue = `${resolvedAssetDir}/${bundleFile}`;
    } else if (imageMode === "custom-cdn" && bundleFile) {
      heroImageValue = resolvedCustomBase
        ? `${resolvedCustomBase}/${encodeURIComponent(bundleFile)}`
        : `./images/${bundleFile}`;
    } else {
      heroImageValue = buildBlogMediaUrl(
        baseUrl,
        story.slug,
        coverPhotoRaw.id,
        "web",
      );
    }
  }

  const frontmatterLines: string[] = [
    "---",
    `title: ${escapeYamlString(story.title)}`,
    `description: ${escapeYamlString(story.description)}`,
    `pubDate: ${escapeYamlString(pubDateDay)}`,
  ];

  if (heroImageValue) {
    frontmatterLines.push(`heroImage: ${escapeYamlString(heroImageValue)}`);
  }

  frontmatterLines.push(
    `categories: [${story.categories.map((c) => escapeYamlString(c)).join(", ")}]`,
  );
  frontmatterLines.push(
    `tags: [${story.tags.map((t) => escapeYamlString(t)).join(", ")}]`,
  );
  frontmatterLines.push(`slug: ${escapeYamlString(story.slug)}`);
  frontmatterLines.push("---");

  const resolvedBlocks = resolveStoryBlocks(story, photosById, baseUrl);

  // Collect static ES imports for `astro-local` mode (only photos actually rendered in blocks).
  const astroImportIdentByPhotoId = new Map<string, string>();
  const astroImportLines: string[] = [];
  if (imageMode === "astro-local") {
    let importSeq = 0;
    for (const block of resolvedBlocks) {
      if (block.type !== "row") continue;
      for (const photo of block.photos) {
        if (astroImportIdentByPhotoId.has(photo.id)) continue;
        const bundleFile = bundleFilenames.get(photo.id);
        if (!bundleFile) continue;
        importSeq += 1;
        const ident = `photo${String(importSeq).padStart(2, "0")}`;
        astroImportIdentByPhotoId.set(photo.id, ident);
        astroImportLines.push(
          `import ${ident} from "${resolvedAssetDir}/${bundleFile}";`,
        );
      }
    }
  }

  const renderImg: CellImgRenderer = (photo, layout, slotIndex, eager) => {
    const sizes = resolveSizesForLayout(layout, slotIndex);
    if (imageMode === "astro-local") {
      const ident = astroImportIdentByPhotoId.get(photo.id);
      if (ident) {
        return renderAstroLocalImageTag(ident, photo, sizes, eager);
      }
    }
    if (imageMode === "custom-cdn") {
      const bundleFile = bundleFilenames.get(photo.id);
      if (bundleFile) {
        const src = resolvedCustomBase
          ? `${resolvedCustomBase}/${encodeURIComponent(bundleFile)}`
          : `./images/${bundleFile}`;
        return renderExternalImgTag(src, photo, eager);
      }
    }
    return renderHostedImgTag(photo, sizes, eager);
  };

  const bodyChunks: string[] = [];

  if (imageMode === "astro-local" && astroImportLines.length > 0) {
    bodyChunks.push(
      ['import { Image } from "astro:assets";', ...astroImportLines].join("\n"),
    );
  }

  for (const block of resolvedBlocks) {
    if (block.type === "heading") {
      const prefix = block.level === 3 ? "###" : "##";
      bodyChunks.push(`${prefix} ${block.text}`);
      continue;
    }

    if (block.type === "text") {
      bodyChunks.push(block.markdown);
      continue;
    }

    bodyChunks.push(renderPhotoRowFigure(block, "mdx", renderImg));
  }

  if (bodyChunks.length === 0) {
    return `${frontmatterLines.join("\n")}\n`;
  }
  return `${frontmatterLines.join("\n")}\n\n${bodyChunks.join("\n\n")}\n`;
}

/**
 * Generates pure, zero-JS standalone HTML ready to paste into WordPress
 * (Gutenberg Custom HTML / Classic / Showit), Squarespace (Code Block),
 * Ghost, or Webflow.
 */
export function generateStandaloneHtml(
  opts: {
    story: BlogExportStory;
    photosById: ReadonlyMap<string, BlogExportPhoto>;
    baseUrl: string;
    includeStyles?: boolean;
    includeHero?: boolean;
  } & Pick<BlogExportImageOptions, "imageMode" | "customMediaBaseUrl">,
): string {
  const {
    story,
    photosById,
    baseUrl,
    includeStyles = true,
    includeHero = false,
    imageMode = "hosted",
    customMediaBaseUrl,
  } = opts;

  const bundleFilenames = assignBlogBundlePhotoFilenames(story, photosById);
  const resolvedCustomBase = resolveCustomMediaBaseUrl(
    customMediaBaseUrl,
    story.slug,
  );

  const renderImg: CellImgRenderer = (photo, layout, slotIndex, eager) => {
    const sizes = resolveSizesForLayout(layout, slotIndex);
    if (imageMode === "custom-cdn") {
      const bundleFile = bundleFilenames.get(photo.id);
      if (bundleFile) {
        const src = resolvedCustomBase
          ? `${resolvedCustomBase}/${encodeURIComponent(bundleFile)}`
          : `./images/${bundleFile}`;
        return renderExternalImgTag(src, photo, eager);
      }
    }
    if (imageMode === "astro-local") {
      const bundleFile = bundleFilenames.get(photo.id);
      if (bundleFile) {
        return renderExternalImgTag(`./images/${bundleFile}`, photo, eager);
      }
    }
    return renderHostedImgTag(photo, sizes, eager);
  };

  const chunks: string[] = [];

  if (includeStyles) {
    chunks.push(`<style>\n${BLOG_STORY_LAYOUT_CSS}\n</style>`);
  }

  if (includeHero && story.coverPhotoId) {
    const coverRaw = photosById.get(story.coverPhotoId);
    if (coverRaw && !coverRaw.hiddenByPhotographer) {
      const resolvedCover = resolveBlogPhoto(
        coverRaw,
        story.slug,
        baseUrl,
        story.title,
      );
      chunks.push(
        renderPhotoRowFigure(
          {
            id: "hero",
            type: "row",
            layout: "1-up",
            caption: null,
            photos: [resolvedCover],
          },
          "html",
          renderImg,
        ),
      );
    }
  }

  const resolvedBlocks = resolveStoryBlocks(story, photosById, baseUrl);
  for (const block of resolvedBlocks) {
    if (block.type === "heading") {
      const tag = block.level === 3 ? "h3" : "h2";
      chunks.push(`<${tag}>${escapeHtmlText(block.text)}</${tag}>`);
      continue;
    }

    if (block.type === "text") {
      const rendered = renderSimpleMarkdownToHtml(block.markdown);
      if (rendered) chunks.push(rendered);
      continue;
    }

    chunks.push(renderPhotoRowFigure(block, "html", renderImg));
  }

  if (chunks.length === 0) return "";
  return `${chunks.join("\n\n")}\n`;
}
