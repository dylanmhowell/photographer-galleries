import type { BlogStoryBlock, BlogStoryRowLayout } from "../db/schema";
import { type BlogMediaVariant, ROW_LAYOUT_SLOT_COUNT } from "./blog-stories";

export const BLOG_THUMB_MAX_EDGE = 600;
export const BLOG_WEB_MAX_EDGE = 2048;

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

export function escapeMdxText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\{/g, "&#123;")
    .replace(/\}/g, "&#125;");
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

function renderMdxImgTag(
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

function renderMdxPhotoCell(
  photo: ResolvedBlogPhoto,
  layout: BlogStoryRowLayout,
  slotIndex: number,
  extraClass = "",
  eager = false,
): string {
  const cls = extraClass ? `pg-story-cell ${extraClass}` : "pg-story-cell";
  const img = renderMdxImgTag(
    photo,
    resolveSizesForLayout(layout, slotIndex),
    eager,
  );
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

/**
 * Generates zero-JS static Astro MDX with clean YAML frontmatter and
 * semantic responsive photo layout blocks referencing `/blog-media/<slug>/<photoId>/web`.
 */
export function generateAstroMdx(opts: {
  story: BlogExportStory;
  photosById: ReadonlyMap<string, BlogExportPhoto>;
  baseUrl: string;
}): string {
  const { story, photosById, baseUrl } = opts;
  const pubDateDay = resolveStoryPubDateIso(story).slice(0, 10);
  const coverPhotoRaw = story.coverPhotoId
    ? photosById.get(story.coverPhotoId)
    : undefined;
  const heroImageUrl =
    coverPhotoRaw && !coverPhotoRaw.hiddenByPhotographer
      ? buildBlogMediaUrl(baseUrl, story.slug, coverPhotoRaw.id, "web")
      : "";

  const frontmatterLines: string[] = [
    "---",
    `title: ${escapeYamlString(story.title)}`,
    `description: ${escapeYamlString(story.description)}`,
    `pubDate: ${escapeYamlString(pubDateDay)}`,
  ];

  if (heroImageUrl) {
    frontmatterLines.push(`heroImage: ${escapeYamlString(heroImageUrl)}`);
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
  const bodyChunks: string[] = [];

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

    const lines: string[] = [
      `<figure class="pg-story-row pg-layout-${block.layout}" data-layout="${block.layout}">`,
    ];

    if (block.layout === "1-left-2-right" && block.photos.length >= 2) {
      lines.push('  <div class="pg-story-grid pg-story-collage-1-2">');
      lines.push(
        `    ${renderMdxPhotoCell(block.photos[0]!, block.layout, 0, "pg-story-primary")}`,
      );
      lines.push('    <div class="pg-story-stack">');
      for (let idx = 1; idx < block.photos.length; idx += 1) {
        lines.push(
          `      ${renderMdxPhotoCell(block.photos[idx]!, block.layout, idx)}`,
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
        lines.push(`      ${renderMdxPhotoCell(photo, block.layout, idx)}`);
      });
      lines.push("    </div>");
      lines.push(
        `    ${renderMdxPhotoCell(primaryPhoto, block.layout, primaryIndex, "pg-story-primary")}`,
      );
      lines.push("  </div>");
    } else {
      lines.push('  <div class="pg-story-grid">');
      block.photos.forEach((photo, idx) => {
        lines.push(`    ${renderMdxPhotoCell(photo, block.layout, idx)}`);
      });
      lines.push("  </div>");
    }

    if (block.caption) {
      lines.push(
        `  <figcaption class="pg-story-caption">${escapeMdxText(block.caption)}</figcaption>`,
      );
    }

    lines.push("</figure>");
    bodyChunks.push(lines.join("\n"));
  }

  if (bodyChunks.length === 0) {
    return `${frontmatterLines.join("\n")}\n`;
  }
  return `${frontmatterLines.join("\n")}\n\n${bodyChunks.join("\n\n")}\n`;
}
