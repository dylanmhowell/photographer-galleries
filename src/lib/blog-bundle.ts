import {
  BLOG_STORY_LAYOUT_CSS,
  type BlogExportImageMode,
  type BlogExportPhoto,
  type BlogExportStory,
  assignBlogBundlePhotoFilenames,
  buildPublicStoryDetail,
  generateAstroMdx,
  generateStandaloneHtml,
  resolveAstroAssetPath,
  resolveCustomMediaBaseUrl,
} from "./blog-export";
import { crc32Hex } from "./crc32";
import { photoObjectKey } from "./r2";
import { sanitizeZipSegment, type ZipSourceEntry } from "./zip";

const UTF8_ENCODER = new TextEncoder();

export type BundlePhotoRecord = BlogExportPhoto & {
  r2KeyPrefix: string;
  webBytes: number;
  webCrc32: string;
};

export type BlogBundleZipEntry = ZipSourceEntry &
  (
    | {
        kind: "memory";
        bytes: Uint8Array;
      }
    | {
        kind: "r2";
        r2Key: string;
        photoId: string;
      }
  );

export type PortableStoryBundleOptions = {
  story: BlogExportStory;
  studio: { slug: string; name: string };
  photosById: ReadonlyMap<string, BundlePhotoRecord>;
  appBaseUrl: string;
  imageMode?: BlogExportImageMode;
  customMediaBaseUrl?: string;
  astroAssetPath?: string;
  includeStyles?: boolean;
  includeHero?: boolean;
  now?: Date;
};

function makeMemoryEntry(
  path: string,
  content: string,
  lastModified: Date,
): BlogBundleZipEntry {
  const bytes = UTF8_ENCODER.encode(content);
  return {
    kind: "memory",
    path,
    bytes,
    size: bytes.byteLength,
    crc32Hex: crc32Hex(bytes),
    lastModified,
  };
}

export function buildPortableBundleArchiveFilename(storySlug: string): string {
  const safe = sanitizeZipSegment(
    storySlug.replace(/[^a-z0-9-_]+/gi, "-").replace(/^-+|-+$/g, ""),
    "blog-story",
  );
  return `${safe}-blog-bundle.zip`;
}

/**
 * Builds the deterministic entry manifest for a self-contained portable blog
 * bundle `.zip`:
 * - `<slug>/<slug>.mdx`
 * - `<slug>/<slug>.html`
 * - `<slug>/blog-story.css`
 * - `<slug>/story.json` (portable manifest mapping photo IDs -> `images/*.jpg` + target URLs)
 * - `<slug>/README.txt`
 * - `<slug>/images/<01-name>.jpg` (2048px web JPEGs streamed directly from R2)
 */
export function buildPortableStoryBundleEntries(
  opts: PortableStoryBundleOptions,
): {
  archiveFilename: string;
  rootFolder: string;
  entries: BlogBundleZipEntry[];
  photoCount: number;
} {
  const imageMode: BlogExportImageMode = opts.imageMode ?? "custom-cdn";
  const now = opts.now ?? new Date();
  const safeSlug =
    opts.story.slug
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, "-")
      .replace(/^-+|-+$/g, "") || "story";

  const bundleFilenames = assignBlogBundlePhotoFilenames(
    opts.story,
    opts.photosById,
  );
  const resolvedCustomBase = resolveCustomMediaBaseUrl(
    opts.customMediaBaseUrl,
    opts.story.slug,
  );
  const resolvedAssetDir = resolveAstroAssetPath(
    opts.astroAssetPath,
    opts.story.slug,
  );

  const mdxContent = generateAstroMdx({
    story: opts.story,
    photosById: opts.photosById,
    baseUrl: opts.appBaseUrl,
    imageMode,
    customMediaBaseUrl: opts.customMediaBaseUrl,
    astroAssetPath: opts.astroAssetPath,
  });

  const htmlContent = generateStandaloneHtml({
    story: opts.story,
    photosById: opts.photosById,
    baseUrl: opts.appBaseUrl,
    imageMode,
    customMediaBaseUrl: opts.customMediaBaseUrl,
    includeStyles: opts.includeStyles ?? true,
    includeHero: opts.includeHero ?? false,
  });

  const baseDetail = buildPublicStoryDetail({
    story: opts.story,
    studio: opts.studio,
    photosById: opts.photosById,
    baseUrl: opts.appBaseUrl,
  });

  const portableAssets = [...bundleFilenames.entries()].map(
    ([photoId, bundleFilename]) => {
      const photo = opts.photosById.get(photoId)!;
      const targetUrl =
        imageMode === "custom-cdn" && resolvedCustomBase
          ? `${resolvedCustomBase}/${encodeURIComponent(bundleFilename)}`
          : imageMode === "astro-local"
            ? `${resolvedAssetDir}/${bundleFilename}`
            : `./images/${bundleFilename}`;

      return {
        photoId,
        bundlePath: `images/${bundleFilename}`,
        filename: bundleFilename,
        originalFilename: photo.filename,
        width: photo.width,
        height: photo.height,
        altText: photo.altText,
        targetUrl,
      };
    },
  );

  const portableManifestJson = `${JSON.stringify(
    {
      ...baseDetail,
      export: {
        imageMode,
        customMediaBaseUrl: resolvedCustomBase || null,
        astroAssetPath: imageMode === "astro-local" ? resolvedAssetDir : null,
        exportedAt: now.toISOString(),
        assets: portableAssets,
      },
    },
    null,
    2,
  )}\n`;

  const readmeLines = [
    `Portable Blog Bundle: ${opts.story.title}`,
    `Slug: ${opts.story.slug}`,
    `Export Mode: ${imageMode}`,
    `Photos Included: ${portableAssets.length} (2048px web JPEGs in ./images/)`,
    "",
    "Files:",
    `  - ${safeSlug}.mdx        Static Astro MDX post (zero third-party JS)`,
    `  - ${safeSlug}.html       Standalone HTML for WordPress / Showit / Squarespace / Ghost`,
    "  - blog-story.css         Responsive 1-up / 2-up / 3-up / collage CSS (~18 lines)",
    "  - story.json             Structured metadata + photo filename mapping",
    "  - images/*.jpg           Self-contained web-resolution JPEGs for this post",
    "",
    imageMode === "astro-local"
      ? `Astro Local Assets Setup:\n  1. Copy ./images/*.jpg to ${resolvedAssetDir}/\n  2. Copy ${safeSlug}.mdx into your Astro content collection.\n  3. Add blog-story.css once to your site's global stylesheet.`
      : imageMode === "custom-cdn" && resolvedCustomBase
        ? `Website R2 / Custom CDN Setup:\n  1. Upload ./images/*.jpg to ${resolvedCustomBase}/\n  2. Copy ${safeSlug}.mdx (or ${safeSlug}.html) into your website.\n  3. Add blog-story.css once to your site's global stylesheet (optional if inline <style> is included in HTML).`
        : `Self-Hosted Setup:\n  1. Upload ./images/*.jpg to your website's media bucket or CMS.\n  2. Paste ${safeSlug}.mdx or ${safeSlug}.html into your blog.`,
    "",
    "Once uploaded to your website, this blog post has zero runtime dependency on photographer-galleries.",
    "",
  ];

  const entries: BlogBundleZipEntry[] = [
    makeMemoryEntry(`${safeSlug}/${safeSlug}.mdx`, mdxContent, now),
    makeMemoryEntry(`${safeSlug}/${safeSlug}.html`, htmlContent, now),
    makeMemoryEntry(`${safeSlug}/blog-story.css`, `${BLOG_STORY_LAYOUT_CSS}\n`, now),
    makeMemoryEntry(`${safeSlug}/story.json`, portableManifestJson, now),
    makeMemoryEntry(`${safeSlug}/README.txt`, readmeLines.join("\n"), now),
  ];

  for (const [photoId, bundleFilename] of bundleFilenames.entries()) {
    const photo = opts.photosById.get(photoId);
    if (!photo || photo.hiddenByPhotographer) continue;
    entries.push({
      kind: "r2",
      path: `${safeSlug}/images/${bundleFilename}`,
      size: photo.webBytes,
      crc32Hex: photo.webCrc32,
      r2Key: photoObjectKey(photo.r2KeyPrefix, "web"),
      photoId: photo.id,
      lastModified: now,
    });
  }

  return {
    archiveFilename: buildPortableBundleArchiveFilename(opts.story.slug),
    rootFolder: safeSlug,
    entries,
    photoCount: portableAssets.length,
  };
}
