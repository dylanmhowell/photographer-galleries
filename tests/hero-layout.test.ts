import assert from "node:assert/strict";
import test from "node:test";
import { DEMO_GALLERIES_SPEC } from "../src/lib/demo";
import {
  DEFAULT_GALLERY_HERO_LAYOUT,
  findGalleryHeroLayoutOption,
  GALLERY_HERO_LAYOUT_OPTIONS,
  GALLERY_HERO_LAYOUTS,
  isGalleryHeroLayout,
  normalizeGalleryHeroLayout,
  resolveGalleryHeroCopy,
} from "../src/lib/hero-layout";

test("gallery hero layout options define the three Pic-Time-style presets", () => {
  assert.deepEqual([...GALLERY_HERO_LAYOUTS], ["split", "above", "overlay"]);
  assert.equal(DEFAULT_GALLERY_HERO_LAYOUT, "split");
  assert.equal(GALLERY_HERO_LAYOUT_OPTIONS.length, 3);
  assert.deepEqual(
    GALLERY_HERO_LAYOUT_OPTIONS.map((opt) => opt.value),
    ["split", "above", "overlay"],
  );
  for (const opt of GALLERY_HERO_LAYOUT_OPTIONS) {
    assert.ok(opt.label.trim().length > 0);
    assert.ok(opt.description.trim().length > 0);
  }
});

test("hero layout validation and normalization handle valid, mixed-case, and invalid values", () => {
  assert.equal(isGalleryHeroLayout("split"), true);
  assert.equal(isGalleryHeroLayout("above"), true);
  assert.equal(isGalleryHeroLayout("overlay"), true);
  assert.equal(isGalleryHeroLayout("classic"), false);
  assert.equal(isGalleryHeroLayout(null), false);
  assert.equal(isGalleryHeroLayout(undefined), false);

  assert.equal(normalizeGalleryHeroLayout("  ABOVE  "), "above");
  assert.equal(normalizeGalleryHeroLayout("Overlay"), "overlay");
  assert.equal(normalizeGalleryHeroLayout("unknown"), "split");
  assert.equal(normalizeGalleryHeroLayout("", "above"), "above");
  assert.equal(normalizeGalleryHeroLayout(null, "overlay"), "overlay");

  assert.equal(findGalleryHeroLayoutOption("above").value, "above");
  assert.equal(findGalleryHeroLayoutOption("invalid").value, "split");
});

test("resolveGalleryHeroCopy prefers clientName, falls back to title, and omits blank locations", () => {
  assert.deepEqual(
    resolveGalleryHeroCopy({
      title: "Hannah & Devon — Payette Lake Wedding",
      clientName: "  Hannah & Devon  ",
      location: "  McCall, ID ",
    }),
    {
      heading: "Hannah & Devon",
      location: "McCall, ID",
    },
  );

  assert.deepEqual(
    resolveGalleryHeroCopy({
      title: "  Autumn Foothills Session  ",
      clientName: "   ",
      location: "Boise, ID",
    }),
    {
      heading: "Autumn Foothills Session",
      location: "Boise, ID",
    },
  );

  assert.deepEqual(
    resolveGalleryHeroCopy({
      title: "Elena — Studio Session",
      clientName: null,
      location: "   ",
    }),
    {
      heading: "Elena — Studio Session",
      location: null,
    },
  );
});

test("demo galleries showcase all three hero cover layouts", () => {
  const demoLayouts = new Set(DEMO_GALLERIES_SPEC.map((g) => g.heroLayout));
  assert.deepEqual(demoLayouts, new Set(["split", "above", "overlay"]));
});
