export const GALLERY_HERO_LAYOUTS = ["split", "above", "overlay"] as const;

export type GalleryHeroLayout = (typeof GALLERY_HERO_LAYOUTS)[number];

export const DEFAULT_GALLERY_HERO_LAYOUT: GalleryHeroLayout = "split";

export type GalleryHeroLayoutOption = {
  value: GalleryHeroLayout;
  label: string;
  description: string;
};

export const GALLERY_HERO_LAYOUT_OPTIONS: readonly GalleryHeroLayoutOption[] = [
  {
    value: "split",
    label: "Side by side",
    description:
      "Clean photo with branding, client name, and location offset to the side.",
  },
  {
    value: "above",
    label: "Header above photo",
    description:
      "Studio branding, client name, and location centered above a clean photo.",
  },
  {
    value: "overlay",
    label: "Title on photo",
    description:
      "Studio branding above the photo with client name and location overlaid.",
  },
] as const;

export function isGalleryHeroLayout(
  value: unknown,
): value is GalleryHeroLayout {
  return (
    typeof value === "string" &&
    (GALLERY_HERO_LAYOUTS as readonly string[]).includes(value)
  );
}

export function normalizeGalleryHeroLayout(
  raw: string | null | undefined,
  fallback: GalleryHeroLayout = DEFAULT_GALLERY_HERO_LAYOUT,
): GalleryHeroLayout {
  const trimmed = raw?.trim().toLowerCase();
  return isGalleryHeroLayout(trimmed) ? trimmed : fallback;
}

export function findGalleryHeroLayoutOption(
  layout: string | null | undefined,
): GalleryHeroLayoutOption {
  const normalized = normalizeGalleryHeroLayout(layout);
  return (
    GALLERY_HERO_LAYOUT_OPTIONS.find((opt) => opt.value === normalized) ??
    GALLERY_HERO_LAYOUT_OPTIONS[0]!
  );
}

/**
 * Resolve the clean hero heading and optional location line for a client gallery.
 * Prefers the client name when set so the hero reads cleanly (e.g. "Hannah & Devon")
 * and falls back to the gallery title when client name is empty.
 */
export function resolveGalleryHeroCopy(gallery: {
  title: string;
  clientName?: string | null;
  location?: string | null;
}): { heading: string; location: string | null } {
  const clientName = gallery.clientName?.trim() || "";
  const title = gallery.title.trim();
  const location = gallery.location?.trim() || null;
  return {
    heading: clientName || title,
    location,
  };
}
