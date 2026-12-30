import type { BlogStoryBlock, BlogStoryRowLayout } from "../db/schema";
import { type BlogMediaVariant, ROW_LAYOUT_SLOT_COUNT } from "./blog-stories";

export const BLOG_THUMB_MAX_EDGE = 600;
export const BLOG_WEB_MAX_EDGE = 2048;

/**
 * Self-contained responsive CSS for `.pg-story-*` rows.
 * Safe to embed inline in a WordPress/Showit/Squarespace HTML block or drop
 * once into an Astro / WordPress / Squarespace global stylesheet.
 */
export const BLOG_STORY_LAYOUT_CSS = `/* Photographer Galleries — Responsive Static Blog Row Layouts */
.pg-story-row { margin: 1.5rem 0; }
.pg-story-grid, .pg-story-grid * { box-sizing: border-box; }
.pg-story-grid { display: flex; gap: 0.5rem; align-items: stretch; }
.pg-story-cell { flex: var(--pg-ar, 1.5) 1 0%; min-width: 0; overflow: hidden; }
.pg-story-cell img { display: block; width: 100%; height: 100%; margin: 0; object-fit: cover; aspect-ratio: var(--pg-ar, 1.5); }
.pg-layout-1-up .pg-story-cell { flex: 1 1 100%; }
.pg-story-collage-1-2 { display: grid; grid-template-columns: 1.35fr 1fr; gap: 0.5rem; align-items: stretch; }
.pg-story-collage-2-1 { display: grid; grid-template-columns: 1fr 1.35fr; gap: 0.5rem; align-items: stretch; }
.pg-story-stack { display: grid; grid-template-rows: 1fr 1fr; gap: 0.5rem; min-width: 0; }
.pg-story-primary { height: 100%; }
.pg-story-primary img { aspect-ratio: auto; height: 100%; }
.pg-story-stack .pg-story-cell img { aspect-ratio: 4 / 3; height: 100%; }
.pg-story-caption { margin-top: 0.5rem; text-align: center; font-size: 0.875rem; opacity: 0.75; }
@media (max-width: 639px) {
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

function renderPhotoRowFigure(
  block: Extract<ResolvedBlogStoryBlock, { type: "row" }>,
  mode: "mdx" | "html",
): string {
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
    const safeCaption =
      mode === "mdx"
        ? escapeMdxText(block.caption)
        : escapeHtmlText(block.caption);
    lines.push(`  <figcaption class="pg-story-caption">${safeCaption}</figcaption>`);
  }

  lines.push("</figure>");
  return lines.join("\n");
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

    bodyChunks.push(renderPhotoRowFigure(block, "mdx"));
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
export function generateStandaloneHtml(opts: {
  story: BlogExportStory;
  photosById: ReadonlyMap<string, BlogExportPhoto>;
  baseUrl: string;
  includeStyles?: boolean;
  includeHero?: boolean;
}): string {
  const {
    story,
    photosById,
    baseUrl,
    includeStyles = true,
    includeHero = false,
  } = opts;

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

    chunks.push(renderPhotoRowFigure(block, "html"));
  }

  if (chunks.length === 0) return "";
  return `${chunks.join("\n\n")}\n`;
}
