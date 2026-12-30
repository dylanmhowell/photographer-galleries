import assert from "node:assert/strict";
import test from "node:test";
import type { BlogStoryBlock } from "../src/db/schema";
import {
  BLOG_STORY_LAYOUT_CSS,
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
  type AutoLayoutPhotoInput,
  BLOG_LAYOUT_PRESETS,
  appendPhotosWithAutoLayout,
  autoBuildStoryRows,
  canServeBlogMedia,
  extractStoryPhotoIds,
  isBlogLayoutPreset,
  normalizeBlogStoryBlocks,
  normalizeStorySlug,
  normalizeTagList,
  reflowStoryBlocksWithPreset,
  removePhotoAndReflow,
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

test("autoBuildStoryRows builds Pic-Time-style Single, Organized, Editorial, and Full layouts in order with zero captions", () => {
  const land = (id: string): AutoLayoutPhotoInput => ({ id, width: 3000, height: 2000 });
  const port = (id: string): AutoLayoutPhotoInput => ({ id, width: 2000, height: 3000 });

  // Representative wedding sequence: landscapes, portrait pairs, portrait+landscape, trailing landscape
  const sequence: AutoLayoutPhotoInput[] = [
    land("l1"),
    land("l2"),
    port("p1"),
    port("p2"),
    land("l3"),
    port("p3"),
    land("l4"),
    port("p4"),
    port("p5"),
    land("l5"),
  ];

  // Single preset: full-width 1-up for landscapes; balanced 2-up for portrait+portrait and portrait+landscape
  const singleRows = autoBuildStoryRows(sequence, "single");
  assert.deepEqual(
    singleRows.map((r) => [r.layout, r.photoIds]),
    [
      ["1-up", ["l1"]],
      ["1-up", ["l2"]],
      ["2-up", ["p1", "p2"]],
      ["1-up", ["l3"]],
      ["2-up", ["p3", "l4"]],
      ["2-up", ["p4", "p5"]],
      ["1-up", ["l5"]],
    ],
  );

  // Organized preset avoids 4 -> 3+1 portrait orphans (4 consecutive portraits -> 2-up + 2-up)
  const fourPortraits = [port("a"), port("b"), port("c"), port("d")];
  const orgFour = autoBuildStoryRows(fourPortraits, "organized");
  assert.deepEqual(
    orgFour.map((r) => [r.layout, r.photoIds]),
    [
      ["2-up", ["a", "b"]],
      ["2-up", ["c", "d"]],
    ],
  );

  // Organized preset groups 3 portraits into 3-up after a landscape hero opener
  const orgTrio = autoBuildStoryRows([land("hero"), port("p1"), port("p2"), port("p3")], "organized");
  assert.deepEqual(
    orgTrio.map((r) => [r.layout, r.photoIds]),
    [
      ["1-up", ["hero"]],
      ["3-up", ["p1", "p2", "p3"]],
    ],
  );

  // Every preset preserves exact photo order, drops zero photos, and omits captions by default
  for (const preset of BLOG_LAYOUT_PRESETS) {
    assert.equal(isBlogLayoutPreset(preset), true);
    const built = autoBuildStoryRows(sequence, preset);
    const flattened = built.flatMap((r) => r.photoIds);
    assert.deepEqual(
      flattened,
      sequence.map((p) => p.id),
      `Preset ${preset} must preserve exact photo order`,
    );
    for (const row of built) {
      assert.equal("caption" in row, false, `Preset ${preset} must omit captions by default`);
    }
  }

  assert.equal(isBlogLayoutPreset("unknown"), false);
});

test("reflowStoryBlocksWithPreset, appendPhotosWithAutoLayout, and removePhotoAndReflow preserve headings/text and self-build cleanly", () => {
  const photosById = new Map<string, { width: number; height: number }>([
    ["l1", { width: 3000, height: 2000 }],
    ["l2", { width: 3000, height: 2000 }],
    ["p1", { width: 2000, height: 3000 }],
    ["p2", { width: 2000, height: 3000 }],
    ["l3", { width: 3000, height: 2000 }],
  ]);

  // Self-build one photo at a time in Single mode:
  // 1. Click landscape -> 1-up
  let blocks: BlogStoryBlock[] = appendPhotosWithAutoLayout([], ["l1"], photosById, "single");
  assert.deepEqual(
    blocks.map((b) => (b.type === "row" ? [b.layout, b.photoIds] : [b.type])),
    [["1-up", ["l1"]]],
  );

  // 2. Click first portrait -> 1-up (waiting for partner)
  blocks = appendPhotosWithAutoLayout(blocks, ["p1"], photosById, "single");
  assert.deepEqual(
    blocks.map((b) => (b.type === "row" ? [b.layout, b.photoIds] : [b.type])),
    [
      ["1-up", ["l1"]],
      ["1-up", ["p1"]],
    ],
  );

  // 3. Click second portrait -> automatically pairs [p1, p2] into 2-up!
  blocks = appendPhotosWithAutoLayout(blocks, ["p2"], photosById, "single");
  assert.deepEqual(
    blocks.map((b) => (b.type === "row" ? [b.layout, b.photoIds] : [b.type])),
    [
      ["1-up", ["l1"]],
      ["2-up", ["p1", "p2"]],
    ],
  );

  // Insert a heading + text block, then append more photos -> earlier rows stay untouched
  blocks.push(
    { id: "h_mid", type: "heading", level: 2, text: "Ceremony" },
    { id: "t_mid", type: "text", markdown: "Under the pines." },
  );
  blocks = appendPhotosWithAutoLayout(blocks, ["l2", "l3"], photosById, "single");
  assert.equal(blocks[2]!.type, "heading");
  assert.equal(blocks[3]!.type, "text");
  assert.deepEqual(
    blocks.slice(4).map((b) => (b.type === "row" ? [b.layout, b.photoIds] : [b.type])),
    [
      ["1-up", ["l2"]],
      ["1-up", ["l3"]],
    ],
  );

  // Reflow entire story into Organized preset: headings & text stay in place
  const organized = reflowStoryBlocksWithPreset(blocks, photosById, "organized");
  assert.equal(organized[2]!.type, "heading");
  assert.equal(organized[3]!.type, "text");
  assert.deepEqual(
    organized.slice(4).map((b) => (b.type === "row" ? [b.layout, b.photoIds] : [b.type])),
    [
      ["1-up", ["l2"]],
      ["1-up", ["l3"]],
    ],
  );

  // Remove p1 -> p2 gracefully becomes 1-up without touching rows after the heading
  const afterRemove = removePhotoAndReflow(blocks, "p1", photosById, "single");
  assert.deepEqual(
    afterRemove.slice(0, 2).map((b) => (b.type === "row" ? [b.layout, b.photoIds] : [b.type])),
    [
      ["1-up", ["l1"]],
      ["1-up", ["p2"]],
    ],
  );
  assert.equal(afterRemove[2]!.type, "heading");
});

test("BLOG_STORY_LAYOUT_CSS enforces sharp edges (zero border-radius) and uniform grid spacing", () => {
  const radiusValues = [
    ...BLOG_STORY_LAYOUT_CSS.matchAll(/border-radius:\s*([^;]+);/g),
  ].map((m) => m[1]!.trim());
  assert.ok(radiusValues.length >= 2);
  assert.ok(radiusValues.every((v) => v === "0"));
  assert.match(BLOG_STORY_LAYOUT_CSS, /--pg-story-gap/);
});
