import assert from "node:assert/strict";
import test from "node:test";
import {
  type BundlePhotoRecord,
  buildPortableStoryBundleEntries,
} from "../src/lib/blog-bundle";
import {
  type BlogExportPhoto,
  type BlogExportStory,
  assignBlogBundlePhotoFilenames,
  generateAstroMdx,
  generateStandaloneHtml,
  resolveAstroAssetPath,
  resolveCustomMediaBaseUrl,
} from "../src/lib/blog-export";
import { crc32Hex } from "../src/lib/crc32";
import { createStoreZipStream } from "../src/lib/zip";

function sampleStory(): BlogExportStory {
  return {
    id: "st_bundle_1",
    slug: "mccall-lakeside-wedding",
    title: "McCall Lakeside Wedding",
    description: "Summer celebration by Payette Lake.",
    pubDate: new Date("2026-07-18T12:00:00.000Z"),
    published: false, // Drafts must still export cleanly in portable modes!
    publishedAt: null,
    createdAt: new Date("2026-07-18T12:00:00.000Z"),
    updatedAt: new Date("2026-07-19T12:00:00.000Z"),
    coverPhotoId: "p_cover",
    categories: ["Weddings"],
    tags: ["McCall", "Idaho"],
    blocks: [
      { id: "h1", type: "heading", level: 2, text: "Lakefront Ceremony" },
      { id: "t1", type: "text", markdown: "Pine trees and **golden** light." },
      {
        id: "r1",
        type: "row",
        layout: "2-up",
        photoIds: ["p_a", "p_b"],
        caption: "Walking down the dock",
      },
      {
        id: "r2",
        type: "row",
        layout: "1-up",
        photoIds: ["p_hidden"],
      },
    ],
  };
}

function samplePhotos(): Map<string, BlogExportPhoto> {
  return new Map<string, BlogExportPhoto>([
    [
      "p_cover",
      {
        id: "p_cover",
        filename: "Hero Shot (Final).PNG",
        width: 4500,
        height: 3000,
        altText: "Lakeside hero portrait",
      },
    ],
    [
      "p_a",
      {
        id: "p_a",
        filename: "IMG_001.jpg",
        width: 2400,
        height: 3600,
        altText: "Bride walking",
      },
    ],
    [
      "p_b",
      {
        id: "p_b",
        filename: "IMG_001.JPG",
        width: 1000,
        height: 667,
        altText: "Groom reaction",
      },
    ],
    [
      "p_hidden",
      {
        id: "p_hidden",
        filename: "Secret.jpg",
        width: 3000,
        height: 2000,
        altText: "Hidden",
        hiddenByPhotographer: true,
      },
    ],
  ]);
}

test("assignBlogBundlePhotoFilenames orders cover first, creates URL-safe .jpg names, and skips hidden photos", () => {
  const map = assignBlogBundlePhotoFilenames(sampleStory(), samplePhotos());

  assert.deepEqual([...map.entries()], [
    ["p_cover", "01-hero-shot-final.jpg"],
    ["p_a", "02-img-001.jpg"],
    ["p_b", "03-img-001.jpg"],
  ]);
  assert.equal(map.has("p_hidden"), false);

  assert.equal(
    resolveCustomMediaBaseUrl("https://media.dylanmhowell.com/blog/", "mccall-wedding"),
    "https://media.dylanmhowell.com/blog/mccall-wedding",
  );
  assert.equal(
    resolveCustomMediaBaseUrl("https://media.dylanmhowell.com/posts/{slug}/photos/", "mccall-wedding"),
    "https://media.dylanmhowell.com/posts/mccall-wedding/photos",
  );
  assert.equal(
    resolveAstroAssetPath("../../assets/blog/{slug}/", "mccall-wedding"),
    "../../assets/blog/mccall-wedding",
  );
  assert.equal(
    resolveAstroAssetPath('../../assets/"bad";\n/{slug}', "mccall-wedding"),
    "../../assets/bad/mccall-wedding",
  );
});

test("generateAstroMdx supports custom-cdn and astro-local decoupled modes without leaking /blog-media/ URLs", () => {
  const story = sampleStory();
  const photosById = samplePhotos();

  // Custom website R2 / CDN mode
  const customMdx = generateAstroMdx({
    story,
    photosById,
    baseUrl: "https://galleries.studio.com",
    imageMode: "custom-cdn",
    customMediaBaseUrl: "https://media.dylanmhowell.com/blog",
  });

  assert.doesNotMatch(customMdx, /\/blog-media\//);
  assert.match(
    customMdx,
    /heroImage: "https:\/\/media\.dylanmhowell\.com\/blog\/mccall-lakeside-wedding\/01-hero-shot-final\.jpg"/,
  );
  assert.match(
    customMdx,
    /<img src="https:\/\/media\.dylanmhowell\.com\/blog\/mccall-lakeside-wedding\/02-img-001\.jpg" width="1365" height="2048" alt="Bride walking" loading="lazy" decoding="async" \/>/,
  );
  assert.doesNotMatch(customMdx, /p_hidden/);

  // Astro Local Assets (<Image />) mode
  const astroLocalMdx = generateAstroMdx({
    story,
    photosById,
    baseUrl: "https://galleries.studio.com",
    imageMode: "astro-local",
    astroAssetPath: "../../assets/blog/{slug}",
  });

  assert.doesNotMatch(astroLocalMdx, /\/blog-media\//);
  assert.match(
    astroLocalMdx,
    /heroImage: "\.\.\/\.\.\/assets\/blog\/mccall-lakeside-wedding\/01-hero-shot-final\.jpg"/,
  );
  assert.match(astroLocalMdx, /import \{ Image \} from "astro:assets";/);
  assert.match(
    astroLocalMdx,
    /import photo01 from "\.\.\/\.\.\/assets\/blog\/mccall-lakeside-wedding\/02-img-001\.jpg";/,
  );
  assert.match(
    astroLocalMdx,
    /import photo02 from "\.\.\/\.\.\/assets\/blog\/mccall-lakeside-wedding\/03-img-001\.jpg";/,
  );
  // photo01 (1365px web width) caps widths at [600, 1200, 1365]; photo02 (1000px) caps at [600, 1000]
  assert.match(
    astroLocalMdx,
    /<Image src=\{photo01\} widths=\{\[600, 1200, 1365\]\} sizes="\(max-width: 768px\) 100vw, 600px" alt="Bride walking" loading="lazy" decoding="async" \/>/,
  );
  assert.match(
    astroLocalMdx,
    /<Image src=\{photo02\} widths=\{\[600, 1000\]\} sizes="\(max-width: 768px\) 100vw, 600px" alt="Groom reaction" loading="lazy" decoding="async" \/>/,
  );

  // Story with zero photo rows should not emit unused `import { Image }`
  const textOnlyMdx = generateAstroMdx({
    story: { ...story, coverPhotoId: null, blocks: [{ id: "h1", type: "heading", level: 2, text: "Notes" }] },
    photosById,
    baseUrl: "https://galleries.studio.com",
    imageMode: "astro-local",
  });
  assert.doesNotMatch(textOnlyMdx, /import \{ Image \}/);
});

test("generateStandaloneHtml supports custom-cdn and relative ./images/ paths", () => {
  const story = sampleStory();
  const photosById = samplePhotos();

  const cdnHtml = generateStandaloneHtml({
    story,
    photosById,
    baseUrl: "https://galleries.studio.com",
    imageMode: "custom-cdn",
    customMediaBaseUrl: "https://media.dylanmhowell.com/blog",
    includeStyles: false,
    includeHero: true,
  });
  assert.doesNotMatch(cdnHtml, /\/blog-media\//);
  assert.match(
    cdnHtml,
    /src="https:\/\/media\.dylanmhowell\.com\/blog\/mccall-lakeside-wedding\/01-hero-shot-final\.jpg"/,
  );
  assert.match(
    cdnHtml,
    /src="https:\/\/media\.dylanmhowell\.com\/blog\/mccall-lakeside-wedding\/02-img-001\.jpg"/,
  );

  const localHtml = generateStandaloneHtml({
    story,
    photosById,
    baseUrl: "https://galleries.studio.com",
    imageMode: "astro-local",
    includeStyles: true,
    includeHero: false,
  });
  assert.doesNotMatch(localHtml, /\/blog-media\//);
  assert.match(localHtml, /src="\.\/images\/02-img-001\.jpg"/);
});

test("buildPortableStoryBundleEntries streams a valid Store-mode ZIP containing MDX, HTML, CSS, JSON, README, and web JPEGs", async () => {
  const img1Bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
  const img2Bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 9, 8, 7, 6, 5]);
  const img3Bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe2, 42, 43, 44]);

  const fakeR2 = new Map<string, Uint8Array>([
    ["studios/s1/galleries/g1/p_cover/web.jpg", img1Bytes],
    ["studios/s1/galleries/g1/p_a/web.jpg", img2Bytes],
    ["studios/s1/galleries/g1/p_b/web.jpg", img3Bytes],
  ]);

  const photosById = new Map<string, BundlePhotoRecord>([
    [
      "p_cover",
      {
        ...samplePhotos().get("p_cover")!,
        r2KeyPrefix: "studios/s1/galleries/g1/p_cover",
        webBytes: img1Bytes.byteLength,
        webCrc32: crc32Hex(img1Bytes),
      },
    ],
    [
      "p_a",
      {
        ...samplePhotos().get("p_a")!,
        r2KeyPrefix: "studios/s1/galleries/g1/p_a",
        webBytes: img2Bytes.byteLength,
        webCrc32: crc32Hex(img2Bytes),
      },
    ],
    [
      "p_b",
      {
        ...samplePhotos().get("p_b")!,
        r2KeyPrefix: "studios/s1/galleries/g1/p_b",
        webBytes: img3Bytes.byteLength,
        webCrc32: crc32Hex(img3Bytes),
      },
    ],
    [
      "p_hidden",
      {
        ...samplePhotos().get("p_hidden")!,
        r2KeyPrefix: "studios/s1/galleries/g1/p_hidden",
        webBytes: 10,
        webCrc32: "00000000",
      },
    ],
  ]);

  const plan = buildPortableStoryBundleEntries({
    story: sampleStory(),
    studio: { slug: "dylan-m-howell", name: "Dylan M Howell Photography" },
    photosById,
    appBaseUrl: "https://galleries.dylanmhowell.com",
    imageMode: "custom-cdn",
    customMediaBaseUrl: "https://media.dylanmhowell.com/blog",
    includeStyles: true,
    includeHero: false,
    now: new Date("2026-07-20T12:00:00.000Z"),
  });

  assert.equal(plan.archiveFilename, "mccall-lakeside-wedding-blog-bundle.zip");
  assert.equal(plan.photoCount, 3);
  assert.deepEqual(
    plan.entries.map((e) => e.path),
    [
      "mccall-lakeside-wedding/mccall-lakeside-wedding.mdx",
      "mccall-lakeside-wedding/mccall-lakeside-wedding.html",
      "mccall-lakeside-wedding/blog-story.css",
      "mccall-lakeside-wedding/story.json",
      "mccall-lakeside-wedding/README.txt",
      "mccall-lakeside-wedding/images/01-hero-shot-final.jpg",
      "mccall-lakeside-wedding/images/02-img-001.jpg",
      "mccall-lakeside-wedding/images/03-img-001.jpg",
    ],
  );

  const { stream, contentLength } = createStoreZipStream(
    plan.entries,
    async (entry) => {
      if (entry.kind === "memory") return entry.bytes;
      const bytes = fakeR2.get(entry.r2Key);
      if (!bytes) return null;
      return new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      });
    },
  );

  const chunks: Uint8Array[] = [];
  const reader = stream.getReader();
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value) chunks.push(value);
  }
  const totalBytes = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  assert.equal(totalBytes, contentLength);

  const zip = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    zip.set(chunk, offset);
    offset += chunk.byteLength;
  }

  // Verify ZIP EOCD signature & entry count (8 files)
  const view = new DataView(zip.buffer);
  const eocdOffset = zip.byteLength - 22;
  assert.equal(view.getUint32(eocdOffset, true), 0x06054b50);
  assert.equal(view.getUint16(eocdOffset + 10, true), 8);

  // Verify story.json manifest inside the bundle contains exact portable asset mapping
  const storyJsonEntry = plan.entries.find((e) => e.path.endsWith("/story.json"));
  assert.ok(storyJsonEntry && storyJsonEntry.kind === "memory");
  const parsedManifest = JSON.parse(
    new TextDecoder().decode(storyJsonEntry.bytes),
  ) as {
    export: {
      imageMode: string;
      customMediaBaseUrl: string;
      assets: Array<{ filename: string; targetUrl: string }>;
    };
  };
  assert.equal(parsedManifest.export.imageMode, "custom-cdn");
  assert.equal(
    parsedManifest.export.customMediaBaseUrl,
    "https://media.dylanmhowell.com/blog/mccall-lakeside-wedding",
  );
  assert.equal(parsedManifest.export.assets.length, 3);
  assert.equal(
    parsedManifest.export.assets[0]!.targetUrl,
    "https://media.dylanmhowell.com/blog/mccall-lakeside-wedding/01-hero-shot-final.jpg",
  );
});
