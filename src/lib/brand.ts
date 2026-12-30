import { sanitizePublicHttpsUrl } from "./security";

/**
 * Curated studio brand fonts & CSS tokens.
 * Mirrors photographer-crm's brand catalog so a studio's CRM client portal
 * and client galleries share one cohesive brand identity.
 */

export type BrandFont = {
  id: string;
  label: string;
  family: string;
  googleFamily: string;
};

export const HEADING_FONTS: BrandFont[] = [
  {
    id: "fraunces",
    label: "Fraunces",
    family: '"Fraunces", Georgia, serif',
    googleFamily: "Fraunces:opsz,wght@9..144,500;9..144,650",
  },
  {
    id: "playfair",
    label: "Playfair Display",
    family: '"Playfair Display", Georgia, serif',
    googleFamily: "Playfair+Display:wght@500;700",
  },
  {
    id: "cormorant",
    label: "Cormorant Garamond",
    family: '"Cormorant Garamond", Georgia, serif',
    googleFamily: "Cormorant+Garamond:wght@500;600;700",
  },
  {
    id: "libre-baskerville",
    label: "Libre Baskerville",
    family: '"Libre Baskerville", Georgia, serif',
    googleFamily: "Libre+Baskerville:wght@400;700",
  },
  {
    id: "lora",
    label: "Lora",
    family: '"Lora", Georgia, serif',
    googleFamily: "Lora:wght@500;600;700",
  },
  {
    id: "dm-serif",
    label: "DM Serif Display",
    family: '"DM Serif Display", Georgia, serif',
    googleFamily: "DM+Serif+Display",
  },
];

export const BODY_FONTS: BrandFont[] = [
  {
    id: "source-sans-3",
    label: "Source Sans 3",
    family: '"Source Sans 3", "Segoe UI", sans-serif',
    googleFamily: "Source+Sans+3:wght@400;550;600;700",
  },
  {
    id: "dm-sans",
    label: "DM Sans",
    family: '"DM Sans", "Segoe UI", sans-serif',
    googleFamily: "DM+Sans:wght@400;500;600;700",
  },
  {
    id: "nunito-sans",
    label: "Nunito Sans",
    family: '"Nunito Sans", "Segoe UI", sans-serif',
    googleFamily: "Nunito+Sans:wght@400;600;700",
  },
  {
    id: "lato",
    label: "Lato",
    family: '"Lato", "Segoe UI", sans-serif',
    googleFamily: "Lato:wght@400;700",
  },
  {
    id: "karla",
    label: "Karla",
    family: '"Karla", "Segoe UI", sans-serif',
    googleFamily: "Karla:wght@400;500;600;700",
  },
  {
    id: "work-sans",
    label: "Work Sans",
    family: '"Work Sans", "Segoe UI", sans-serif',
    googleFamily: "Work+Sans:wght@400;500;600;700",
  },
];

const DEFAULT_ACCENT = "#0f766e";
const DEFAULT_BACKGROUND = "#f7f4ef";
const DEFAULT_HEADING = HEADING_FONTS[0]!;
const DEFAULT_BODY = BODY_FONTS[0]!;

const HEX_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export type StudioBrandFields = {
  brandLogoUrl: string | null;
  brandAccentColor: string | null;
  brandBackgroundColor: string | null;
  brandHeadingFont: string | null;
  brandBodyFont: string | null;
};

export type ResolvedBrand = {
  logoUrl: string | null;
  accentColor: string;
  backgroundColor: string;
  headingFont: BrandFont;
  bodyFont: BrandFont;
};

export function normalizeHexColor(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!HEX_RE.test(trimmed)) return null;
  if (trimmed.length === 4) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return trimmed.toLowerCase();
}

export function findHeadingFont(id: string | null | undefined): BrandFont {
  return HEADING_FONTS.find((f) => f.id === id) ?? DEFAULT_HEADING;
}

export function findBodyFont(id: string | null | undefined): BrandFont {
  return BODY_FONTS.find((f) => f.id === id) ?? DEFAULT_BODY;
}

export function resolveBrand(studio: StudioBrandFields): ResolvedBrand {
  return {
    logoUrl: sanitizePublicHttpsUrl(studio.brandLogoUrl),
    accentColor: normalizeHexColor(studio.brandAccentColor) ?? DEFAULT_ACCENT,
    backgroundColor:
      normalizeHexColor(studio.brandBackgroundColor) ?? DEFAULT_BACKGROUND,
    headingFont: findHeadingFont(studio.brandHeadingFont),
    bodyFont: findBodyFont(studio.brandBodyFont),
  };
}

export function googleFontsHref(brand: ResolvedBrand): string {
  const families = [brand.headingFont.googleFamily, brand.bodyFont.googleFamily];
  return `https://fonts.googleapis.com/css2?${families
    .map((f) => `family=${f}`)
    .join("&")}&display=swap`;
}

export function brandCssVariables(brand: ResolvedBrand): string {
  return `
    --font-sans: ${brand.bodyFont.family};
    --font-display: ${brand.headingFont.family};
    --color-accent: ${brand.accentColor};
    --color-accent-hover: color-mix(in oklab, ${brand.accentColor} 82%, white);
    --color-paper: ${brand.backgroundColor};
    --color-paper-elevated: color-mix(in oklab, ${brand.backgroundColor} 70%, white);
  `.trim();
}
