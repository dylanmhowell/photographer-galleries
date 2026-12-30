import assert from "node:assert/strict";
import test from "node:test";
import type { BlogStoryBlock } from "../src/db/schema";
import {
  type BlogExportPhoto,
  type BlogExportStory,
  buildBlogMediaUrl,
  buildPublicStoryDetail,
  buildPublicStorySummary,
  computeVariantDimensions,
  escapeYamlString,
  generateAstroMdx,
  generateStandaloneHtml,
  renderSimpleMarkdownToHtml,
} from "../src/lib/blog-export";
import {
  canServeBlogMedia,
  extractStoryPhotoIds,
  normalizeBlogStoryBlocks,
  normalizeStorySlug,
  normalizeTagList,
} from "../src/lib/blog-stories";

test("normalizeBlogStoryBlocks validates layouts, enforces slot limits, deduplicates IDs, and filters allowed photos", () => {
  const allowed = new Set(["p1", "p2", "p3", "p4"]);
  const normalized = normalizeBlogStoryBlocks(
    [
      {
        id: "dup",
        type: "row",
        layout: "1-up",
        photoIds: ["p1", "p2", "p3"],
        caption: "  Ceremony overlook  ",
      },
      {
        id: "dup",
        type: "row",
        layout: "2-up",
        photoIds: ["p1", "foreign_photo", "p2", "p3"],
        caption: "   ",
      },
      {
        id: "collage",
        type: "row",
        layout: "1-left-2-right",
        photoIds: ["p1", "p2", "p3", "p4"],
      },
      {
        id: "h1",
        type: "heading",
        level: 3,
        text: "Golden Hour\nPortraits",
      },
      {
        id: "t1",
        type: "text",
        markdown: "Line one\r\nLine two",
      },
      {
        id: "bad",
        type: "embed-script",
        html: "<script>alert(1)</script>",
      },
    ],
    allowed,
  );

  assert.equal(normalized.length, 5);

  const row1 = normalized[0]!;
  assert.equal(row1.type, "row");
  if (row1.type === "row") {
    assert.equal(row1.id, "dup");
    assert.equal(row1.layout, "1-up");
    assert.deepEqual(row1.photoIds, ["p1"]);
    assert.equal(row1.caption, "Ceremony overlook");
  }

  const row2 = normalized[1]!;
  assert.equal(row2.type, "row");
  if (row2.type === "row") {
    assert.notEqual(row2.id, "dup");
    assert.equal(row2.layout, "2-up");
    // foreign_photo stripped; capped at 2 slots
    assert.deepEqual(row2.photoIds, ["p1", "p2"]);
    assert.equal("caption" in row2, false);
  }

  const collage = normalized[2]!;
  assert.equal(collage.type, "row");
  if (collage.type === "row") {
    assert.equal(collage.layout, "1-left-2-right");
    assert.deepEqual(collage.photoIds, ["p1", "p2", "p3"]);
  }

  const heading = normalized[3]!;
  assert.equal(heading.type, "heading");
  if (heading.type === "heading") {
    assert.equal(heading.level, 3);
    assert.equal(heading.text, "Golden Hour Portraits");
  }

  const text = normalized[4]!;
  assert.equal(text.type, "text");
  if (text.type === "text") {
    assert.equal(text.markdown, "Line one\nLine two");
  }

  assert.equal(normalizeStorySlug("  Payette Lake: Summer '26! "), "payette-lake-summer-26");
  assert.deepEqual(
    normalizeTagList("McCall, Idaho, mccall,  Lakeside , "),
    ["McCall", "Idaho", "Lakeside"],
  );
});

test("canServeBlogMedia strictly enforces published status, photo membership, studio ownership, and variant limits", () => {
  const blocks: BlogStoryBlock[] = [
    { id: "r1", type: "row", layout: "2-up", photoIds: ["photo_in_row"] },
  ];

  const base = {
    storyPublished: true,
    storyStudioId: "studio_a",
    storyCoverPhotoId: "photo_cover",
    storyBlocks: blocks,
    photoId: "photo_in_row",
    photoStudioId: "studio_a",
    photoHiddenByPhotographer: false,
    variant: "web",
    isAdminForStoryStudio: false,
  };

  // Published story + referenced photo + thumb/web -> public allowed
  assert.deepEqual(canServeBlogMedia(base), { allowed: true, mode: "public" });
  assert.deepEqual(
    canServeBlogMedia({ ...base, variant: "thumb", photoId: "photo_cover" }),
    { allowed: true, mode: "public" },
  );

  // Raw full-res originals are NEVER served on /blog-media/
  assert.deepEqual(canServeBlogMedia({ ...base, variant: "full" }), {
    allowed: false,
    mode: "denied",
    reason: "invalid_variant",
  });

  // Unreferenced private/boudoir photo from same studio MUST be rejected
  assert.deepEqual(
    canServeBlogMedia({ ...base, photoId: "private_boudoir_unreferenced" }),
    { allowed: false, mode: "denied", reason: "photo_not_in_story" },
  );

  // Hidden-by-photographer photo MUST be rejected even if referenced
  assert.deepEqual(
    canServeBlogMedia({ ...base, photoHiddenByPhotographer: true }),
    { allowed: false, mode: "denied", reason: "photo_hidden" },
  );

  // Cross-studio photo MUST be rejected
  assert.deepEqual(
    canServeBlogMedia({ ...base, photoStudioId: "studio_other" }),
    { allowed: false, mode: "denied", reason: "studio_mismatch" },
  );

  // Draft story rejects public visitors
  assert.deepEqual(
    canServeBlogMedia({ ...base, storyPublished: false }),
    { allowed: false, mode: "denied", reason: "story_unpublished" },
  );

  // Draft story allows authenticated admin of that studio for preview (still enforcing membership)
  assert.deepEqual(
    canServeBlogMedia({
      ...base,
      storyPublished: false,
      isAdminForStoryStudio: true,
    }),
    { allowed: true, mode: "admin_preview" },
  );
  assert.deepEqual(
    canServeBlogMedia({
      ...base,
      storyPublished: false,
      isAdminForStoryStudio: true,
      photoId: "unreferenced_even_for_admin",
    }),
    { allowed: false, mode: "denied", reason: "photo_not_in_story" },
  );

  const extracted = extractStoryPhotoIds({
    coverPhotoId: "photo_cover",
    blocks,
  });
  assert.deepEqual([...extracted].sort(), ["photo_cover", "photo_in_row"]);
});

test("generateAstroMdx escapes YAML/HTML/MDX safely and emits responsive static layouts with zero JS", () => {
  const photosById = new Map<string, BlogExportPhoto>([
    [
      "p_hero",
      {
        id: "p_hero",
        filename: "001_Payette_Lake_Hero.jpg",
        width: 4500,
        height: 3000,
        altText: 'Bride & groom by "Payette Lake" <golden hour>',
      },
    ],
    [
      "p_port",
      {
        id: "p_port",
        filename: "002_Portrait.jpg",
        width: 2400,
        height: 3600,
        altText: null,
      },
    ],
    [
      "p_land1",
      {
        id: "p_land1",
        filename: "003_Details.jpg",
        width: 3000,
        height: 2000,
        altText: "Table details",
      },
    ],
    [
      "p_land2",
      {
        id: "p_land2",
        filename: "004_Toast.jpg",
        width: 3000,
        height: 2000,
        altText: "Champagne toast",
      },
    ],
    [
      "p_hidden",
      {
        id: "p_hidden",
        filename: "005_Hidden.jpg",
        width: 3000,
        height: 2000,
        altText: "Secret",
        hiddenByPhotographer: true,
      },
    ],
  ]);

  const story: BlogExportStory = {
    id: "st_1",
    slug: "payette-lake-wedding",
    title: 'Hannah & Devon: "Payette Lake" Wedding',
    description: "Line 1:\nSunset portraits in McCall, ID",
    pubDate: new Date("2026-07-18T12:00:00.000Z"),
    published: true,
    publishedAt: new Date("2026-07-20T12:00:00.000Z"),
    createdAt: new Date("2026-07-19T12:00:00.000Z"),
    updatedAt: new Date("2026-07-20T12:00:00.000Z"),
    coverPhotoId: "p_hero",
    categories: ["Idaho Weddings"],
    tags: ["McCall", 'Summer "26"'],
    blocks: [
      { id: "b1", type: "heading", level: 2, text: "Lakeside Vows" },
      { id: "b2", type: "text", markdown: "The afternoon breeze cleared right before the ceremony." },
      {
        id: "b3",
        type: "row",
        layout: "1-left-2-right",
        photoIds: ["p_port", "p_land1", "p_land2"],
        caption: "Portraits & {details} <3",
      },
      {
        id: "b4",
        type: "row",
        layout: "2-left-1-right",
        photoIds: ["p_land1", "p_land2", "p_port"],
      },
      {
        id: "b5",
        type: "row",
        layout: "1-up",
        photoIds: ["p_hidden"],
      },
    ],
  };

  const mdx = generateAstroMdx({
    story,
    photosById,
    baseUrl: "https://galleries.studio.com/",
  });

  // YAML frontmatter escaping
  assert.match(mdx, /^---\n/);
  assert.match(mdx, /title: "Hannah & Devon: \\"Payette Lake\\" Wedding"/);
  assert.match(mdx, /description: "Line 1:\\nSunset portraits in McCall, ID"/);
  assert.match(mdx, /pubDate: "2026-07-18"/);
  assert.match(
    mdx,
    /heroImage: "https:\/\/galleries\.studio\.com\/blog-media\/payette-lake-wedding\/p_hero\/web"/,
  );
  assert.match(mdx, /tags: \["McCall", "Summer \\"26\\""\]/);
  assert.match(mdx, /slug: "payette-lake-wedding"/);

  // Semantic layouts, responsive srcset, dimensions, and MDX-safe escaping
  assert.match(mdx, /## Lakeside Vows/);
  assert.match(mdx, /class="pg-story-row pg-layout-1-left-2-right"/);
  assert.match(mdx, /class="pg-story-grid pg-story-collage-1-2"/);
  assert.match(mdx, /class="pg-story-row pg-layout-2-left-1-right"/);
  assert.match(mdx, /class="pg-story-grid pg-story-collage-2-1"/);
  assert.match(
    mdx,
    /src="https:\/\/galleries\.studio\.com\/blog-media\/payette-lake-wedding\/p_port\/web"/,
  );
  assert.match(
    mdx,
    /srcset="https:\/\/galleries\.studio\.com\/blog-media\/payette-lake-wedding\/p_port\/thumb 400w, https:\/\/galleries\.studio\.com\/blog-media\/payette-lake-wedding\/p_port\/web 1365w"/,
  );
  assert.match(mdx, /width="1365" height="2048"/);
  assert.match(mdx, /alt="002 Portrait"/);
  assert.match(mdx, /loading="lazy"/);
  assert.match(
    mdx,
    /<figcaption class="pg-story-caption">Portraits &amp; &#123;details&#125; &lt;3<\/figcaption>/,
  );

  // Hidden photo excluded & zero third-party script embeds
  assert.doesNotMatch(mdx, /p_hidden/);
  assert.doesNotMatch(mdx, /<script/i);

  assert.equal(escapeYamlString('a\\b"c'), '"a\\\\b\\"c"');
  assert.deepEqual(computeVariantDimensions(4500, 3000, 2048), {
    width: 2048,
    height: 1365,
  });
  assert.equal(
    buildBlogMediaUrl("https://galleries.studio.com/", "my-story", "ph_1", "web"),
    "https://galleries.studio.com/blog-media/my-story/ph_1/web",
  );
});

test("buildPublicStorySummary and buildPublicStoryDetail produce clean build-time JSON payloads", () => {
  const photosById = new Map<string, BlogExportPhoto>([
    [
      "p1",
      {
        id: "p1",
        filename: "IMG_1001.jpg",
        width: 4000,
        height: 2667,
        altText: "First look",
      },
    ],
    [
      "p2",
      {
        id: "p2",
        filename: "IMG_1002.jpg",
        width: 2667,
        height: 4000,
        altText: "Bouquet",
      },
    ],
  ]);

  const story: BlogExportStory = {
    id: "st_2",
    slug: "boise-foothills-elopement",
    title: "Boise Foothills Elopement",
    description: "Intimate sunrise vows above Boise.",
    pubDate: new Date("2026-09-12T12:00:00.000Z"),
    published: true,
    publishedAt: new Date("2026-09-13T08:00:00.000Z"),
    createdAt: new Date("2026-09-12T12:00:00.000Z"),
    updatedAt: new Date("2026-09-13T08:00:00.000Z"),
    coverPhotoId: "p1",
    categories: ["Elopements"],
    tags: ["Boise", "Sunrise"],
    blocks: [
      { id: "h1", type: "heading", level: 2, text: "Morning Light" },
      {
        id: "r1",
        type: "row",
        layout: "2-up",
        photoIds: ["p1", "p2"],
        caption: "Foothills sunrise",
      },
    ],
  };

  const summary = buildPublicStorySummary({
    story,
    studio: { slug: "cedar-light", name: "Cedar & Light" },
    coverPhoto: photosById.get("p1")!,
    baseUrl: "https://galleries.cedarlight.co",
  });

  assert.equal(summary.slug, "boise-foothills-elopement");
  assert.equal(summary.studio.slug, "cedar-light");
  assert.equal(
    summary.apiUrl,
    "https://galleries.cedarlight.co/api/public/stories/boise-foothills-elopement",
  );
  assert.equal(summary.heroImage?.width, 2048);
  assert.equal(summary.heroImage?.height, 1366);
  assert.equal(
    summary.heroImage?.urls.web,
    "https://galleries.cedarlight.co/blog-media/boise-foothills-elopement/p1/web",
  );

  const detail = buildPublicStoryDetail({
    story,
    studio: { slug: "cedar-light", name: "Cedar & Light" },
    photosById,
    baseUrl: "https://galleries.cedarlight.co",
  });

  assert.equal(detail.blocks.length, 2);
  const row = detail.blocks[1]!;
  assert.equal(row.type, "row");
  if (row.type === "row") {
    assert.equal(row.layout, "2-up");
    assert.equal(row.caption, "Foothills sunrise");
    assert.equal(row.photos.length, 2);
    assert.equal(row.photos[0]!.alt, "First look");
    assert.equal(row.photos[1]!.width, 1366);
    assert.equal(row.photos[1]!.height, 2048);
    assert.equal(row.photos[1]!.thumbWidth, 400);
    assert.equal(row.photos[1]!.thumbHeight, 600);
  }
});

test("generateStandaloneHtml outputs zero-JS WordPress/Showit/Squarespace HTML with safe markdown and style/hero toggles", () => {
  const photosById = new Map<string, BlogExportPhoto>([
    [
      "p_hero",
      {
        id: "p_hero",
        filename: "Hero.jpg",
        width: 3000,
        height: 2000,
        altText: "Lakeside hero",
      },
    ],
    [
      "p1",
      {
        id: "p1",
        filename: "Ceremony.jpg",
        width: 3000,
        height: 2000,
        altText: "Ceremony aisle",
      },
    ],
    [
      "p_hidden",
      {
        id: "p_hidden",
        filename: "Hidden.jpg",
        width: 3000,
        height: 2000,
        altText: "Private",
        hiddenByPhotographer: true,
      },
    ],
  ]);

  const story: BlogExportStory = {
    id: "st_html",
    slug: "sun-valley-elopement",
    title: "Sun Valley Elopement",
    description: "Alpine vows",
    pubDate: new Date("2026-08-01T12:00:00.000Z"),
    published: true,
    publishedAt: new Date("2026-08-02T12:00:00.000Z"),
    createdAt: new Date("2026-08-01T12:00:00.000Z"),
    updatedAt: new Date("2026-08-02T12:00:00.000Z"),
    coverPhotoId: "p_hero",
    categories: ["Elopements"],
    tags: ["Sun Valley"],
    blocks: [
      { id: "h1", type: "heading", level: 2, text: "Morning <Light> & Vows" },
      {
        id: "t1",
        type: "text",
        markdown:
          'We started at **sunrise** with *warm* coffee and [venue](https://example.com/venue) plus [bad](javascript:alert(1)).\n\n- First look\n- Mountain portraits\n\n<script>alert("xss")</script>',
      },
      {
        id: "r1",
        type: "row",
        layout: "1-up",
        photoIds: ["p1"],
        caption: "Ceremony {moment} & vows",
      },
      {
        id: "r2",
        type: "row",
        layout: "1-up",
        photoIds: ["p_hidden"],
      },
    ],
  };

  const withStyles = generateStandaloneHtml({
    story,
    photosById,
    baseUrl: "https://galleries.studio.com",
    includeStyles: true,
    includeHero: false,
  });

  // No YAML frontmatter, includes inline CSS, excludes hero when includeHero=false
  assert.doesNotMatch(withStyles, /^---/);
  assert.match(withStyles, /^<style>\n/);
  assert.match(withStyles, /\.pg-story-row/);
  assert.doesNotMatch(withStyles, /p_hero/);
  assert.doesNotMatch(withStyles, /p_hidden/);

  // Headings, safe Markdown HTML, XSS & javascript: neutralized, captions keep literal braces in HTML
  assert.match(withStyles, /<h2>Morning &lt;Light&gt; &amp; Vows<\/h2>/);
  assert.match(withStyles, /<strong>sunrise<\/strong>/);
  assert.match(withStyles, /<em>warm<\/em>/);
  assert.match(
    withStyles,
    /<a href="https:\/\/example\.com\/venue" rel="noopener noreferrer">venue<\/a>/,
  );
  assert.doesNotMatch(withStyles, /javascript:/i);
  assert.doesNotMatch(withStyles, /<script>/i);
  assert.match(withStyles, /&lt;script&gt;alert\("xss"\)&lt;\/script&gt;/);
  assert.match(withStyles, /<ul>\n  <li>First look<\/li>\n  <li>Mountain portraits<\/li>\n<\/ul>/);
  assert.match(
    withStyles,
    /<figcaption class="pg-story-caption">Ceremony \{moment\} &amp; vows<\/figcaption>/,
  );

  // Clean HTML without <style> and with hero included
  const cleanWithHero = generateStandaloneHtml({
    story,
    photosById,
    baseUrl: "https://galleries.studio.com",
    includeStyles: false,
    includeHero: true,
  });
  assert.doesNotMatch(cleanWithHero, /<style>/);
  assert.match(
    cleanWithHero,
    /https:\/\/galleries\.studio\.com\/blog-media\/sun-valley-elopement\/p_hero\/web/,
  );

  assert.equal(renderSimpleMarkdownToHtml("Line 1\nLine 2"), "<p>Line 1<br />\nLine 2</p>");
});
