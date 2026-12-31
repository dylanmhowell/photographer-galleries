import type { BlogStoryBlock, BlogStoryRowLayout } from "../db/schema";
import {
  BLOG_STORY_LAYOUT_CSS,
  type BlogExportImageMode,
  DEFAULT_ASTRO_ASSET_PATH,
  buildPublicStoryApiUrl,
  generateAstroMdx,
  generateStandaloneHtml,
  normalizeBaseUrl,
  resolveAstroAssetPath,
  resolveCustomMediaBaseUrl,
} from "../lib/blog-export";
import {
  BLOG_LAYOUT_PRESET_META,
  BLOG_STORY_ROW_LAYOUTS,
  type BlogLayoutPreset,
  DEFAULT_BLOG_LAYOUT_PRESET,
  ROW_LAYOUT_LABELS,
  ROW_LAYOUT_SLOT_COUNT,
  appendPhotosWithAutoLayout,
  isBlogLayoutPreset,
  normalizeStorySlug,
  normalizeTagList,
  reflowStoryBlocksWithPreset,
  removePhotoAndReflow,
} from "../lib/blog-stories";
import {
  countPhotosByOrientation,
  formatOrientationLabel,
  getPhotoOrientation,
  normalizeThumbnailFitMode,
  THUMB_FIT_STORAGE_KEY,
  type PhotoOrientation,
  type PhotoOrientationFilter,
  type ThumbnailFitMode,
} from "../lib/photo-orientation";

type BuilderPhoto = {
  id: string;
  galleryId: string;
  sceneId: string | null;
  filename: string;
  width: number;
  height: number;
  altText: string | null;
  thumbUrl?: string;
  webUrl?: string;
};

type BuilderScene = {
  id: string;
  name: string;
};

type BuilderGallerySummary = {
  id: string;
  title: string;
  slug: string;
  privacyMode: "standard" | "password" | "private";
  photoCount: number;
};

type BuilderStory = {
  id: string;
  title: string;
  slug: string;
  description: string;
  pubDate: string;
  coverPhotoId: string | null;
  galleryId: string | null;
  categories: string[];
  tags: string[];
  blocks: BlogStoryBlock[];
  published: boolean;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

type StoryBuilderInitState = {
  isDemo: boolean;
  appUrl: string;
  studioSlug: string;
  defaultBlogMediaBaseUrl: string;
  initialPreset: BlogLayoutPreset | null;
  story: BuilderStory;
  galleries: BuilderGallerySummary[];
  initialPickerGalleryId: string | null;
  initialPickerScenes: BuilderScene[];
  initialPickerPhotos: BuilderPhoto[];
  referencedPhotos: BuilderPhoto[];
};

type PickerTarget =
  | { kind: "auto" }
  | { kind: "cover" }
  | { kind: "slot"; blockId: string; slotIndex: number };

function createBlockId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `blk_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `blk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function appendChildren(parent: Node, ...children: Node[]): void {
  for (const child of children) {
    parent.appendChild(child);
  }
}

function adminThumbUrl(photo: BuilderPhoto): string {
  return (
    photo.thumbUrl ||
    `/media/${encodeURIComponent(photo.galleryId)}/${encodeURIComponent(photo.id)}/thumb`
  );
}

function adminWebUrl(photo: BuilderPhoto): string {
  return (
    photo.webUrl ||
    `/media/${encodeURIComponent(photo.galleryId)}/${encodeURIComponent(photo.id)}/web`
  );
}

function flashButtonLabel(button: HTMLButtonElement, message: string): void {
  const prev = button.dataset.origLabel ?? button.textContent ?? "";
  button.dataset.origLabel = prev;
  button.textContent = message;
  window.setTimeout(() => {
    button.textContent = prev;
  }, 1800);
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function downloadTextFile(
  filename: string,
  content: string,
  mimeType = "text/mdx;charset=utf-8",
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function initStoryBuilder(): void {
  const root = document.querySelector<HTMLElement>("[data-story-builder]");
  const stateEl = document.getElementById("story-builder-state");
  const rawState = stateEl?.dataset.state;
  if (!root || !rawState) return;

  let init: StoryBuilderInitState;
  try {
    init = JSON.parse(rawState) as StoryBuilderInitState;
  } catch {
    return;
  }

  const story: BuilderStory = {
    ...init.story,
    categories: [...init.story.categories],
    tags: [...init.story.tags],
    blocks: init.story.blocks.map((b) =>
      b.type === "row" ? { ...b, photoIds: [...b.photoIds] } : { ...b },
    ),
  };

  const photoById = new Map<string, BuilderPhoto>();
  for (const p of init.referencedPhotos) photoById.set(p.id, p);
  for (const p of init.initialPickerPhotos) photoById.set(p.id, p);

  const galleryCache = new Map<
    string,
    { scenes: BuilderScene[]; photos: BuilderPhoto[] }
  >();
  if (init.initialPickerGalleryId) {
    galleryCache.set(init.initialPickerGalleryId, {
      scenes: init.initialPickerScenes,
      photos: init.initialPickerPhotos,
    });
  }

  function cloneBlocks(blocks: readonly BlogStoryBlock[]): BlogStoryBlock[] {
    return blocks.map((b) =>
      b.type === "row" ? { ...b, photoIds: [...b.photoIds] } : { ...b },
    );
  }

  const presetStorageKey = `pg-story-preset:${story.id}`;
  function loadInitialPreset(): BlogLayoutPreset {
    if (init.initialPreset && isBlogLayoutPreset(init.initialPreset)) {
      try {
        window.localStorage.setItem(presetStorageKey, init.initialPreset);
      } catch {
        // Ignore storage errors in private browsing.
      }
      return init.initialPreset;
    }
    try {
      const saved = window.localStorage.getItem(presetStorageKey);
      if (isBlogLayoutPreset(saved)) return saved;
    } catch {
      // Ignore storage errors.
    }
    return DEFAULT_BLOG_LAYOUT_PRESET;
  }

  let activeTab: "compose" | "preview" | "export" = "compose";
  let activePreset: BlogLayoutPreset = loadInitialPreset();
  let lastBlocksSnapshot: BlogStoryBlock[] | null = null;
  const expandedCaptionBlockIds = new Set<string>(
    story.blocks
      .filter((b): b is Extract<BlogStoryBlock, { type: "row" }> => b.type === "row" && Boolean(b.caption?.trim()))
      .map((b) => b.id),
  );
  let pickerGalleryId: string | null = init.initialPickerGalleryId;
  let pickerSceneFilter = "all";
  let pickerOrientationFilter: PhotoOrientationFilter = "all";
  let pickerSearch = "";
  let pickerLoading = false;
  let pickerError: string | null = null;
  let pickerTarget: PickerTarget = { kind: "auto" };
  let exportImageMode: BlogExportImageMode = init.defaultBlogMediaBaseUrl
    ? "custom-cdn"
    : "hosted";
  let customMediaBaseUrl = init.defaultBlogMediaBaseUrl ?? "";
  let astroAssetPath = DEFAULT_ASTRO_ASSET_PATH;
  let dirty = false;
  let saving = false;

  // Header & View controls
  const headerTitleEl = root.querySelector<HTMLElement>("[data-header-title]");
  const statusBadgeEl = root.querySelector<HTMLElement>("[data-status-badge]");
  const dirtyBadgeEl = root.querySelector<HTMLElement>("[data-dirty-badge]");
  const saveBtn = root.querySelector<HTMLButtonElement>("[data-save-btn]");
  const feedbackEl = root.querySelector<HTMLElement>("[data-builder-feedback]");
  const tabButtons = Array.from(
    root.querySelectorAll<HTMLButtonElement>("[data-builder-tab]"),
  );
  const composePanel = root.querySelector<HTMLElement>("[data-panel-compose]");
  const previewPanel = root.querySelector<HTMLElement>("[data-panel-preview]");
  const exportPanel = root.querySelector<HTMLElement>("[data-panel-export]");

  // Metadata inputs
  const titleInput = root.querySelector<HTMLInputElement>("[data-field-title]");
  const slugInput = root.querySelector<HTMLInputElement>("[data-field-slug]");
  const slugAutoBtn = root.querySelector<HTMLButtonElement>("[data-slug-auto]");
  const slugHintEl = root.querySelector<HTMLElement>("[data-slug-hint]");
  const pubDateInput = root.querySelector<HTMLInputElement>("[data-field-pubdate]");
  const gallerySelect = root.querySelector(
    "[data-field-gallery]",
  ) as HTMLSelectElement | null;
  const descInput = root.querySelector<HTMLTextAreaElement>("[data-field-description]");
  const categoriesInput = root.querySelector<HTMLInputElement>("[data-field-categories]");
  const tagsInput = root.querySelector<HTMLInputElement>("[data-field-tags]");
  const publishedCheckbox = root.querySelector<HTMLInputElement>("[data-field-published]");
  const publishHelpEl = root.querySelector<HTMLElement>("[data-publish-help]");

  // Cover preview
  const coverBoxEl = root.querySelector<HTMLElement>("[data-cover-box]");
  const pickCoverBtn = root.querySelector<HTMLButtonElement>("[data-pick-cover-btn]");
  const clearCoverBtn = root.querySelector<HTMLButtonElement>("[data-clear-cover-btn]");

  // Blocks canvas & layout presets
  const blocksContainer = root.querySelector<HTMLElement>("[data-blocks-list]");
  const blockCountEl = root.querySelector<HTMLElement>("[data-block-count]");
  const photoCountEl = root.querySelector<HTMLElement>("[data-photo-count]");
  const presetButtons = Array.from(
    root.querySelectorAll<HTMLButtonElement>("[data-layout-preset]"),
  );
  const undoLayoutBtn = root.querySelector<HTMLButtonElement>("[data-undo-layout-btn]");

  // Preview & Export containers
  const previewCanvas = root.querySelector<HTMLElement>("[data-preview-canvas]");
  const exportMdxCode = root.querySelector<HTMLElement>("[data-export-mdx-code]");
  const exportHtmlCode = root.querySelector<HTMLElement>("[data-export-html-code]");
  const htmlIncludeStylesInput = root.querySelector<HTMLInputElement>(
    "[data-html-include-styles]",
  );
  const htmlIncludeHeroInput = root.querySelector<HTMLInputElement>(
    "[data-html-include-hero]",
  );
  const exportJsonUrlEl = root.querySelector<HTMLElement>("[data-export-json-url]");
  const exportFeedUrlEl = root.querySelector<HTMLElement>("[data-export-feed-url]");
  const exportDraftWarning = root.querySelector<HTMLElement>("[data-export-draft-warning]");
  const exportPortableNote = root.querySelector<HTMLElement>("[data-export-portable-note]");
  const exportModeRadios = Array.from(
    root.querySelectorAll<HTMLInputElement>("[data-export-mode]"),
  );
  const customCdnConfigEl = root.querySelector<HTMLElement>("[data-custom-cdn-config]");
  const astroLocalConfigEl = root.querySelector<HTMLElement>("[data-astro-local-config]");
  const exportMediaBaseInput = root.querySelector<HTMLInputElement>("[data-export-media-base]");
  const exportMediaPreviewEl = root.querySelector<HTMLElement>("[data-export-media-preview]");
  const exportAstroPathInput = root.querySelector<HTMLInputElement>("[data-export-astro-path]");
  const exportAstroPreviewEl = root.querySelector<HTMLElement>("[data-export-astro-preview]");
  const downloadBundleBtn = root.querySelector<HTMLButtonElement>("[data-download-bundle]");

  // Picker drawer elements
  const pickerTargetBanner = root.querySelector<HTMLElement>("[data-picker-target]");
  const pickerGallerySelect = root.querySelector(
    "[data-picker-gallery-select]",
  ) as HTMLSelectElement | null;
  const pickerAddAllBtn = root.querySelector<HTMLButtonElement>("[data-picker-add-all]");
  const pickerClearRowsBtn = root.querySelector<HTMLButtonElement>("[data-picker-clear-rows]");
  const pickerScenePills = root.querySelector<HTMLElement>("[data-picker-scenes]");
  const pickerOrientationPills = root.querySelector<HTMLElement>(
    "[data-picker-orientations]",
  );
  const pickerFitButtons = Array.from(
    root.querySelectorAll<HTMLButtonElement>("[data-picker-fit-btn]"),
  );
  const pickerSearchInput = root.querySelector<HTMLInputElement>("[data-picker-search]");
  const pickerGrid = root.querySelector<HTMLElement>("[data-picker-grid]");
  const pickerCountEl = root.querySelector<HTMLElement>("[data-picker-count]");

  function createOrientationGlyph(
    orientation: PhotoOrientation,
    className = "size-3",
  ): SVGSVGElement {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.9");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", className);

    const rect = document.createElementNS(ns, "rect");
    if (orientation === "portrait") {
      rect.setAttribute("x", "6");
      rect.setAttribute("y", "3");
      rect.setAttribute("width", "12");
      rect.setAttribute("height", "18");
      rect.setAttribute("rx", "2");
    } else if (orientation === "landscape") {
      rect.setAttribute("x", "3");
      rect.setAttribute("y", "6");
      rect.setAttribute("width", "18");
      rect.setAttribute("height", "12");
      rect.setAttribute("rx", "2");
    } else {
      rect.setAttribute("x", "4");
      rect.setAttribute("y", "4");
      rect.setAttribute("width", "16");
      rect.setAttribute("height", "16");
      rect.setAttribute("rx", "2");
    }
    svg.appendChild(rect);
    return svg;
  }

  function applyPickerThumbFit(mode: ThumbnailFitMode, persist = true): void {
    if (pickerGrid) {
      pickerGrid.dataset.thumbFit = mode;
    }
    for (const btn of pickerFitButtons) {
      const active = btn.dataset.pickerFitBtn === mode;
      btn.setAttribute("aria-pressed", active ? "true" : "false");
      btn.classList.toggle("bg-[var(--color-ink)]", active);
      btn.classList.toggle("text-[var(--color-paper)]", active);
      btn.classList.toggle("text-[var(--color-ink-muted)]", !active);
      btn.classList.toggle("hover:text-[var(--color-ink)]", !active);
    }
    if (persist) {
      try {
        window.localStorage.setItem(THUMB_FIT_STORAGE_KEY, mode);
      } catch {
        // Ignore storage restrictions.
      }
    }
  }

  function showFeedback(message: string, tone: "ok" | "error"): void {
    if (!feedbackEl) return;
    feedbackEl.hidden = false;
    feedbackEl.textContent = message;
    feedbackEl.className =
      tone === "ok"
        ? "mt-4 rounded-lg bg-teal-50 px-4 py-2.5 text-sm text-teal-900"
        : "mt-4 rounded-lg bg-rose-50 px-4 py-2.5 text-sm text-rose-800";
  }

  function clearFeedback(): void {
    if (!feedbackEl) return;
    feedbackEl.hidden = true;
    feedbackEl.textContent = "";
  }

  function markDirty(): void {
    dirty = true;
    updateHeaderIndicators();
  }

  function countUsageByPhotoId(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const block of story.blocks) {
      if (block.type !== "row") continue;
      for (const id of block.photoIds) {
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    return counts;
  }

  function currentExportSlug(): string {
    return (
      normalizeStorySlug(story.slug) ||
      normalizeStorySlug(story.title) ||
      story.id
    );
  }

  function buildCurrentMdx(): string {
    return generateAstroMdx({
      story: {
        ...story,
        slug: currentExportSlug(),
        pubDate: story.pubDate ? `${story.pubDate}T12:00:00.000Z` : null,
      },
      photosById: photoById,
      baseUrl: init.appUrl,
      imageMode: exportImageMode,
      customMediaBaseUrl,
      astroAssetPath,
    });
  }

  function buildCurrentHtml(): string {
    return generateStandaloneHtml({
      story: {
        ...story,
        slug: currentExportSlug(),
        pubDate: story.pubDate ? `${story.pubDate}T12:00:00.000Z` : null,
      },
      photosById: photoById,
      baseUrl: init.appUrl,
      imageMode: exportImageMode,
      customMediaBaseUrl,
      includeStyles: htmlIncludeStylesInput ? htmlIncludeStylesInput.checked : true,
      includeHero: htmlIncludeHeroInput ? htmlIncludeHeroInput.checked : false,
    });
  }

  function buildBundleDownloadUrl(): string {
    const params = new URLSearchParams();
    params.set("mode", exportImageMode);
    if (exportImageMode === "custom-cdn" && customMediaBaseUrl.trim()) {
      params.set("mediaBaseUrl", customMediaBaseUrl.trim());
    }
    if (exportImageMode === "astro-local" && astroAssetPath.trim()) {
      params.set("astroAssetPath", astroAssetPath.trim());
    }
    params.set(
      "includeStyles",
      htmlIncludeStylesInput && !htmlIncludeStylesInput.checked ? "0" : "1",
    );
    params.set(
      "includeHero",
      htmlIncludeHeroInput && htmlIncludeHeroInput.checked ? "1" : "0",
    );
    return `/api/stories/${encodeURIComponent(story.id)}/bundle?${params.toString()}`;
  }

  function buildCurrentJsonUrl(): string {
    return buildPublicStoryApiUrl(init.appUrl, currentExportSlug());
  }

  function updateHeaderIndicators(): void {
    if (headerTitleEl) {
      headerTitleEl.textContent = story.title.trim() || "Untitled Story";
    }
    if (statusBadgeEl) {
      statusBadgeEl.textContent = story.published ? "Published" : "Draft";
      statusBadgeEl.className = story.published
        ? "status-pill bg-teal-100 text-teal-900"
        : "status-pill bg-amber-100 text-amber-900";
    }
    if (dirtyBadgeEl) {
      if (saving) {
        dirtyBadgeEl.textContent = "Saving…";
        dirtyBadgeEl.className = "text-xs font-medium text-[var(--color-accent)]";
      } else if (dirty) {
        dirtyBadgeEl.textContent = "Unsaved changes";
        dirtyBadgeEl.className = "text-xs font-semibold text-amber-700";
      } else {
        dirtyBadgeEl.textContent = "Saved";
        dirtyBadgeEl.className = "text-xs text-[var(--color-ink-muted)]";
      }
    }
    if (slugHintEl) {
      slugHintEl.textContent = `/blog-media/${currentExportSlug()}/<photoId>/web`;
    }
    if (publishHelpEl) {
      publishHelpEl.textContent = story.published
        ? `Published — only photos placed in this story are edge-cached at /blog-media/${currentExportSlug()}/... and listed on /api/public/stories/${currentExportSlug()}.`
        : "Private draft — /blog-media/ and /api/public/stories/ return 404 to everyone except your admin session.";
    }

    const usage = countUsageByPhotoId();
    const totalUniquePhotos = new Set([
      ...usage.keys(),
      ...(story.coverPhotoId ? [story.coverPhotoId] : []),
    ]).size;
    if (blockCountEl) {
      blockCountEl.textContent = `${story.blocks.length} ${story.blocks.length === 1 ? "block" : "blocks"}`;
    }
    if (photoCountEl) {
      photoCountEl.textContent = `${totalUniquePhotos} ${totalUniquePhotos === 1 ? "photo" : "photos"}`;
    }
  }

  function renderCoverPreview(): void {
    if (!coverBoxEl) return;
    coverBoxEl.replaceChildren();

    const coverPhoto = story.coverPhotoId
      ? photoById.get(story.coverPhotoId) ?? null
      : null;

    if (coverPhoto) {
      const img = el("img", "h-full w-full object-cover");
      img.src = adminThumbUrl(coverPhoto);
      img.alt = coverPhoto.altText ?? coverPhoto.filename;
      coverBoxEl.appendChild(img);
      if (clearCoverBtn) clearCoverBtn.hidden = false;
    } else {
      const empty = el(
        "span",
        "px-2 text-center text-xs text-[var(--color-ink-muted)]",
        "No cover photo",
      );
      coverBoxEl.appendChild(empty);
      if (clearCoverBtn) clearCoverBtn.hidden = true;
    }

    if (pickCoverBtn) {
      const active = pickerTarget.kind === "cover";
      pickCoverBtn.textContent = active ? "Picking cover… (cancel)" : "Pick cover";
      pickCoverBtn.className = active
        ? "btn btn-primary py-1.5 text-xs"
        : "btn btn-secondary py-1.5 text-xs";
    }
  }

  function renderLayoutPresets(): void {
    presetButtons.forEach((btn) => {
      const preset = btn.dataset.layoutPreset;
      const isSelected = preset === activePreset;
      btn.setAttribute("aria-checked", isSelected ? "true" : "false");
      btn.className = isSelected
        ? "grid cursor-pointer gap-1.5 border border-[var(--color-ink)] bg-stone-100/80 p-2 text-left ring-1 ring-[var(--color-ink)] transition"
        : "grid cursor-pointer gap-1.5 border border-[var(--color-line)] bg-white p-2 text-left transition hover:border-[var(--color-ink)]/60";
    });
    if (undoLayoutBtn) {
      undoLayoutBtn.hidden = !lastBlocksSnapshot;
    }
  }

  function applyLayoutPreset(nextPreset: BlogLayoutPreset): void {
    activePreset = nextPreset;
    try {
      window.localStorage.setItem(presetStorageKey, nextPreset);
    } catch {
      // Ignore storage errors.
    }

    const hasPhotos = story.blocks.some(
      (b) => b.type === "row" && b.photoIds.length > 0,
    );
    if (hasPhotos) {
      lastBlocksSnapshot = cloneBlocks(story.blocks);
      story.blocks = reflowStoryBlocksWithPreset(
        story.blocks,
        photoById,
        activePreset,
        () => createBlockId(),
      );
      expandedCaptionBlockIds.clear();
      pickerTarget = { kind: "auto" };
      markDirty();
      showFeedback(
        `Applied ${BLOG_LAYOUT_PRESET_META[activePreset].label} layout. You can undo or edit any row anytime.`,
        "ok",
      );
    }
    renderAll();
  }

  function getSceneFilteredPickerPhotos(): BuilderPhoto[] {
    if (!pickerGalleryId) return [];
    const cached = galleryCache.get(pickerGalleryId);
    if (!cached) return [];

    return cached.photos.filter((p) => {
      if (pickerSceneFilter === "unassigned" && p.sceneId) return false;
      if (
        pickerSceneFilter !== "all" &&
        pickerSceneFilter !== "unassigned" &&
        p.sceneId !== pickerSceneFilter
      ) {
        return false;
      }
      return true;
    });
  }

  function getFilteredPickerPhotos(): BuilderPhoto[] {
    const needle = pickerSearch.trim().toLowerCase();
    return getSceneFilteredPickerPhotos().filter((p) => {
      if (
        pickerOrientationFilter !== "all" &&
        getPhotoOrientation(p.width, p.height) !== pickerOrientationFilter
      ) {
        return false;
      }
      if (needle) {
        const hay = `${p.filename} ${p.altText ?? ""}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
  }

  function renderPickerTargetBanner(): void {
    if (!pickerTargetBanner) return;
    pickerTargetBanner.replaceChildren();

    if (pickerTarget.kind === "cover") {
      const row = el("div", "flex items-center justify-between gap-2");
      const msg = el(
        "span",
        "text-xs font-semibold text-teal-900",
        "Target: Cover Photo — click any photo below",
      );
      const cancelBtn = el(
        "button",
        "border border-teal-700/30 bg-white px-2 py-0.5 text-[11px] font-semibold text-teal-900 hover:bg-teal-50",
        "Cancel",
      );
      cancelBtn.type = "button";
      cancelBtn.addEventListener("click", () => {
        pickerTarget = { kind: "auto" };
        renderCoverPreview();
        renderPickerTargetBanner();
        renderBlocks();
      });
      appendChildren(row, msg, cancelBtn);
      pickerTargetBanner.className =
        "border border-teal-700/30 bg-teal-50/80 px-3 py-2";
      pickerTargetBanner.appendChild(row);
      return;
    }

    if (pickerTarget.kind === "slot") {
      const slotTarget = pickerTarget;
      const blockIdx = story.blocks.findIndex((b) => b.id === slotTarget.blockId);
      const block = blockIdx >= 0 ? story.blocks[blockIdx] : null;
      if (!block || block.type !== "row") {
        pickerTarget = { kind: "auto" };
      } else {
        const row = el("div", "flex items-center justify-between gap-2");
        const msg = el(
          "span",
          "text-xs font-semibold text-teal-900",
          `Target: Row #${blockIdx + 1} (${block.layout}) · Slot ${slotTarget.slotIndex + 1}`,
        );
        const doneBtn = el(
          "button",
          "border border-teal-700/30 bg-white px-2 py-0.5 text-[11px] font-semibold text-teal-900 hover:bg-teal-50",
          "Done",
        );
        doneBtn.type = "button";
        doneBtn.addEventListener("click", () => {
          pickerTarget = { kind: "auto" };
          renderPickerTargetBanner();
          renderBlocks();
        });
        appendChildren(row, msg, doneBtn);
        pickerTargetBanner.className =
          "border border-teal-700/30 bg-teal-50/80 px-3 py-2";
        pickerTargetBanner.appendChild(row);
        return;
      }
    }

    const presetLabel = BLOG_LAYOUT_PRESET_META[activePreset].label;
    pickerTargetBanner.className =
      "border border-[var(--color-line)] bg-stone-50 px-3 py-2 text-xs text-[var(--color-ink-muted)]";
    pickerTargetBanner.textContent = `Auto-build (${presetLabel}): click photos below to add or remove them — your layout builds automatically.`;
  }

  function renderBlocks(): void {
    if (!blocksContainer) return;
    blocksContainer.replaceChildren();

    if (story.blocks.length === 0) {
      const empty = el(
        "div",
        "border border-dashed border-[var(--color-line)] bg-white px-6 py-12 text-center",
      );
      appendChildren(
        empty,
        el("p", "font-display text-base font-semibold", "Pick photos to build your blog"),
        el(
          "p",
          "mt-1 text-sm text-[var(--color-ink-muted)]",
          `Click photos in the gallery drawer (or click "Add all in view") and rows will arrange themselves in the ${BLOG_LAYOUT_PRESET_META[activePreset].label} layout.`,
        ),
      );
      blocksContainer.appendChild(empty);
      return;
    }

    story.blocks.forEach((block, index) => {
      const isRow = block.type === "row";
      const card = el(
        "article",
        isRow
          ? "border border-[var(--color-line)]/80 bg-white p-2.5"
          : "border border-[var(--color-line)] bg-white p-3.5",
      );

      // Block top bar
      const topBar = el(
        "div",
        "flex flex-wrap items-center justify-between gap-2 pb-2",
      );
      const leftMeta = el("div", "flex flex-wrap items-center gap-2");
      leftMeta.appendChild(
        el(
          "span",
          "text-[11px] font-semibold uppercase tracking-wide text-[var(--color-ink-muted)]",
          `#${index + 1} · ${block.type === "row" ? "Row" : block.type === "heading" ? "Heading" : "Text"}`,
        ),
      );

      if (block.type === "row") {
        const layoutSelect = el(
          "select",
          "border border-[var(--color-line)] bg-white px-2 py-0.5 text-xs font-medium text-[var(--color-ink)]",
        );
        layoutSelect.setAttribute("aria-label", `Layout for row ${index + 1}`);
        for (const layout of BLOG_STORY_ROW_LAYOUTS) {
          const opt = el("option", undefined, ROW_LAYOUT_LABELS[layout]);
          opt.value = layout;
          opt.selected = block.layout === layout;
          layoutSelect.appendChild(opt);
        }
        layoutSelect.addEventListener("change", () => {
          const nextLayout = layoutSelect.value as BlogStoryRowLayout;
          const maxSlots = ROW_LAYOUT_SLOT_COUNT[nextLayout];
          block.layout = nextLayout;
          if (block.photoIds.length > maxSlots) {
            block.photoIds = block.photoIds.slice(0, maxSlots);
          }
          if (
            pickerTarget.kind === "slot" &&
            pickerTarget.blockId === block.id &&
            pickerTarget.slotIndex >= maxSlots
          ) {
            pickerTarget = { kind: "slot", blockId: block.id, slotIndex: maxSlots - 1 };
          }
          markDirty();
          renderAll();
        });
        leftMeta.appendChild(layoutSelect);
      } else if (block.type === "heading") {
        const levelSelect = el(
          "select",
          "border border-[var(--color-line)] bg-white px-2 py-0.5 text-xs font-semibold",
        );
        levelSelect.setAttribute("aria-label", "Heading level");
        for (const lvl of [2, 3] as const) {
          const opt = el("option", undefined, `H${lvl}`);
          opt.value = String(lvl);
          opt.selected = block.level === lvl;
          levelSelect.appendChild(opt);
        }
        levelSelect.addEventListener("change", () => {
          block.level = levelSelect.value === "3" ? 3 : 2;
          markDirty();
          updateExportAndPreviewIfActive();
        });
        leftMeta.appendChild(levelSelect);
      }

      const actions = el("div", "flex items-center gap-1");

      if (block.type === "row") {
        const hasCaptionOpen =
          expandedCaptionBlockIds.has(block.id) || Boolean(block.caption?.trim());
        if (!hasCaptionOpen) {
          const addCaptionBtn = el(
            "button",
            "border border-[var(--color-line)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]",
            "+ Caption",
          );
          addCaptionBtn.type = "button";
          addCaptionBtn.title = "Add an optional caption to this row";
          addCaptionBtn.addEventListener("click", () => {
            expandedCaptionBlockIds.add(block.id);
            renderBlocks();
            const input = blocksContainer?.querySelector<HTMLInputElement>(
              `[data-caption-input="${block.id}"]`,
            );
            input?.focus();
          });
          actions.appendChild(addCaptionBtn);
        }
      }

      const upBtn = el(
        "button",
        "border border-[var(--color-line)] px-1.5 py-0.5 text-xs font-semibold text-[var(--color-ink-muted)] hover:text-[var(--color-ink)] disabled:opacity-40",
        "↑",
      );
      upBtn.type = "button";
      upBtn.title = "Move block up";
      upBtn.disabled = index === 0;
      upBtn.addEventListener("click", () => {
        if (index === 0) return;
        const [moved] = story.blocks.splice(index, 1);
        story.blocks.splice(index - 1, 0, moved!);
        markDirty();
        renderAll();
      });

      const downBtn = el(
        "button",
        "border border-[var(--color-line)] px-1.5 py-0.5 text-xs font-semibold text-[var(--color-ink-muted)] hover:text-[var(--color-ink)] disabled:opacity-40",
        "↓",
      );
      downBtn.type = "button";
      downBtn.title = "Move block down";
      downBtn.disabled = index === story.blocks.length - 1;
      downBtn.addEventListener("click", () => {
        if (index >= story.blocks.length - 1) return;
        const [moved] = story.blocks.splice(index, 1);
        story.blocks.splice(index + 1, 0, moved!);
        markDirty();
        renderAll();
      });

      const delBtn = el(
        "button",
        "border border-rose-200 px-2 py-0.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-50",
        "Remove",
      );
      delBtn.type = "button";
      delBtn.addEventListener("click", () => {
        if (pickerTarget.kind === "slot" && pickerTarget.blockId === block.id) {
          pickerTarget = { kind: "auto" };
        }
        expandedCaptionBlockIds.delete(block.id);
        story.blocks.splice(index, 1);
        markDirty();
        renderAll();
      });

      appendChildren(actions, upBtn, downBtn, delBtn);
      appendChildren(topBar, leftMeta, actions);
      card.appendChild(topBar);

      // Block body
      if (block.type === "row") {
        const slotCount = ROW_LAYOUT_SLOT_COUNT[block.layout];
        const slotsWrap = buildRowSlotsEditor(block, slotCount);
        card.appendChild(slotsWrap);

        // Captions are omitted by default; only show input when explicitly toggled or already set.
        if (expandedCaptionBlockIds.has(block.id) || Boolean(block.caption?.trim())) {
          const captionRow = el("div", "mt-2 flex items-center gap-1.5");
          const captionInput = el(
            "input",
            "w-full border border-[var(--color-line)] bg-[var(--color-paper)]/50 px-2.5 py-1 text-sm placeholder:text-[var(--color-ink-muted)]",
          );
          captionInput.type = "text";
          captionInput.dataset.captionInput = block.id;
          captionInput.placeholder = "Row caption…";
          captionInput.value = block.caption ?? "";
          captionInput.addEventListener("input", () => {
            const val = captionInput.value;
            if (val.trim()) {
              block.caption = val;
            } else {
              delete block.caption;
            }
            markDirty();
            updateExportAndPreviewIfActive();
          });

          const clearCaptionBtn = el(
            "button",
            "shrink-0 border border-[var(--color-line)] px-2 py-1 text-xs font-semibold text-[var(--color-ink-muted)] hover:text-rose-700",
            "×",
          );
          clearCaptionBtn.type = "button";
          clearCaptionBtn.title = "Remove row caption";
          clearCaptionBtn.addEventListener("click", () => {
            delete block.caption;
            expandedCaptionBlockIds.delete(block.id);
            markDirty();
            renderAll();
          });

          appendChildren(captionRow, captionInput, clearCaptionBtn);
          card.appendChild(captionRow);
        }
      } else if (block.type === "heading") {
        const input = el(
          "input",
          "w-full border border-[var(--color-line)] bg-white px-3 py-2 font-display text-lg font-semibold",
        );
        input.type = "text";
        input.placeholder = "Section heading (e.g. Golden Hour Portraits by the Lake)";
        input.value = block.text;
        input.addEventListener("input", () => {
          block.text = input.value;
          markDirty();
          updateExportAndPreviewIfActive();
        });
        card.appendChild(input);
      } else {
        const textarea = el(
          "textarea",
          "w-full border border-[var(--color-line)] bg-white px-3 py-2 text-sm leading-relaxed",
        );
        textarea.rows = 4;
        textarea.placeholder = "Write story copy in Markdown…";
        textarea.value = block.markdown;
        textarea.addEventListener("input", () => {
          block.markdown = textarea.value;
          markDirty();
          updateExportAndPreviewIfActive();
        });
        card.appendChild(textarea);
      }

      blocksContainer.appendChild(card);
    });
  }

  function buildRowSlotsEditor(
    block: Extract<BlogStoryBlock, { type: "row" }>,
    slotCount: number,
  ): HTMLElement {
    const createSlotNode = (
      slotIndex: number,
      opts: { primary?: boolean; stacked?: boolean } = {},
    ): HTMLElement => {
      const photoId = block.photoIds[slotIndex];
      const photo = photoId ? photoById.get(photoId) ?? null : null;
      const isTargeted =
        pickerTarget.kind === "slot" &&
        pickerTarget.blockId === block.id &&
        pickerTarget.slotIndex === slotIndex;

      const ar = photo
        ? Number((photo.width / Math.max(1, photo.height)).toFixed(4))
        : 1.5;

      const slotClasses = [
        "pg-story-cell group relative overflow-hidden rounded-none transition",
        opts.primary ? "pg-story-primary" : "",
        isTargeted
          ? "ring-2 ring-inset ring-[var(--color-accent)] bg-teal-50/40"
          : photo
            ? "bg-stone-100"
            : "border border-dashed border-[var(--color-line)] bg-stone-50",
      ]
        .filter(Boolean)
        .join(" ");

      const slotEl = el("div", slotClasses);
      slotEl.style.setProperty("--pg-ar", String(ar));

      if (photo) {
        const imgBtn = el(
          "button",
          "block h-full w-full cursor-pointer text-left",
        );
        imgBtn.type = "button";
        imgBtn.title = "Click to replace this photo from the gallery drawer";
        imgBtn.addEventListener("click", () => {
          pickerTarget = { kind: "slot", blockId: block.id, slotIndex };
          renderPickerTargetBanner();
          renderBlocks();
        });

        const img = el("img", "block h-full w-full rounded-none object-cover");
        img.src = adminWebUrl(photo);
        img.alt = photo.altText ?? photo.filename;
        img.loading = "lazy";
        imgBtn.appendChild(img);
        slotEl.appendChild(imgBtn);

        const overlay = el(
          "div",
          "absolute inset-x-0 bottom-0 flex items-center justify-between gap-1 bg-gradient-to-t from-stone-950/80 via-stone-950/40 to-transparent px-2 pb-1.5 pt-5 text-white opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100",
        );
        const nameSpan = el("span", "truncate text-[11px] font-medium", photo.filename);
        const controls = el("div", "flex shrink-0 items-center gap-1");

        if (slotIndex > 0) {
          const swapLeft = el(
            "button",
            "bg-white/20 px-1.5 py-0.5 text-[11px] font-semibold hover:bg-white/35",
            "←",
          );
          swapLeft.type = "button";
          swapLeft.title = "Swap with previous photo";
          swapLeft.addEventListener("click", (e) => {
            e.stopPropagation();
            const tmp = block.photoIds[slotIndex - 1]!;
            block.photoIds[slotIndex - 1] = block.photoIds[slotIndex]!;
            block.photoIds[slotIndex] = tmp;
            markDirty();
            renderAll();
          });
          controls.appendChild(swapLeft);
        }

        if (slotIndex < block.photoIds.length - 1) {
          const swapRight = el(
            "button",
            "bg-white/20 px-1.5 py-0.5 text-[11px] font-semibold hover:bg-white/35",
            "→",
          );
          swapRight.type = "button";
          swapRight.title = "Swap with next photo";
          swapRight.addEventListener("click", (e) => {
            e.stopPropagation();
            const tmp = block.photoIds[slotIndex + 1]!;
            block.photoIds[slotIndex + 1] = block.photoIds[slotIndex]!;
            block.photoIds[slotIndex] = tmp;
            markDirty();
            renderAll();
          });
          controls.appendChild(swapRight);
        }

        const removeBtn = el(
          "button",
          "bg-rose-600/90 px-1.5 py-0.5 text-[11px] font-semibold hover:bg-rose-500",
          "×",
        );
        removeBtn.type = "button";
        removeBtn.title = "Remove photo from slot";
        removeBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          block.photoIds.splice(slotIndex, 1);
          pickerTarget = {
            kind: "slot",
            blockId: block.id,
            slotIndex: Math.min(slotIndex, block.photoIds.length),
          };
          markDirty();
          renderAll();
        });
        controls.appendChild(removeBtn);

        appendChildren(overlay, nameSpan, controls);
        slotEl.appendChild(overlay);
      } else {
        const emptyBtn = el(
          "button",
          [
            "flex h-full w-full flex-col items-center justify-center gap-1 p-3 text-center text-xs transition hover:bg-teal-50/50",
            opts.primary ? "min-h-[14rem]" : "min-h-[8rem]",
          ].join(" "),
        );
        emptyBtn.type = "button";
        appendChildren(
          emptyBtn,
          el(
            "span",
            isTargeted
              ? "font-semibold text-[var(--color-accent)]"
              : "font-semibold text-[var(--color-ink-muted)]",
            isTargeted ? `Slot ${slotIndex + 1} targeted` : `+ Slot ${slotIndex + 1}`,
          ),
          el(
            "span",
            "text-[11px] text-[var(--color-ink-muted)]",
            isTargeted ? "Click a photo in the drawer →" : "Click to pick a photo",
          ),
        );
        emptyBtn.addEventListener("click", () => {
          pickerTarget = { kind: "slot", blockId: block.id, slotIndex };
          renderPickerTargetBanner();
          renderBlocks();
        });
        slotEl.appendChild(emptyBtn);
      }

      return slotEl;
    };

    const wrapper = el("div", `pg-layout-${block.layout}`);

    if (block.layout === "1-left-2-right") {
      const grid = el("div", "pg-story-grid pg-story-collage-1-2");
      grid.appendChild(createSlotNode(0, { primary: true }));
      const stack = el("div", "pg-story-stack");
      appendChildren(
        stack,
        createSlotNode(1, { stacked: true }),
        createSlotNode(2, { stacked: true }),
      );
      grid.appendChild(stack);
      wrapper.appendChild(grid);
    } else if (block.layout === "2-left-1-right") {
      const grid = el("div", "pg-story-grid pg-story-collage-2-1");
      const stack = el("div", "pg-story-stack");
      appendChildren(
        stack,
        createSlotNode(0, { stacked: true }),
        createSlotNode(1, { stacked: true }),
      );
      grid.appendChild(stack);
      grid.appendChild(createSlotNode(2, { primary: true }));
      wrapper.appendChild(grid);
    } else {
      const grid = el("div", "pg-story-grid");
      for (let i = 0; i < slotCount; i += 1) {
        grid.appendChild(createSlotNode(i));
      }
      wrapper.appendChild(grid);
    }

    return wrapper;
  }

  function handlePickerPhotoClick(photo: BuilderPhoto): void {
    photoById.set(photo.id, photo);

    if (pickerTarget.kind === "cover") {
      story.coverPhotoId = photo.id;
      pickerTarget = { kind: "auto" };
      markDirty();
      renderAll();
      return;
    }

    if (pickerTarget.kind === "slot") {
      const slotTarget = pickerTarget;
      const block = story.blocks.find((b) => b.id === slotTarget.blockId);
      if (block && block.type === "row") {
        const maxSlots = ROW_LAYOUT_SLOT_COUNT[block.layout];
        if (slotTarget.slotIndex < block.photoIds.length) {
          block.photoIds[slotTarget.slotIndex] = photo.id;
        } else {
          block.photoIds.push(photo.id);
        }
        if (block.photoIds.length > maxSlots) {
          block.photoIds = block.photoIds.slice(0, maxSlots);
        }

        // Advance target to next unfilled slot in this row, or return to auto mode when full.
        if (block.photoIds.length < maxSlots) {
          pickerTarget = {
            kind: "slot",
            blockId: block.id,
            slotIndex: block.photoIds.length,
          };
        } else {
          pickerTarget = { kind: "auto" };
        }
        if (!story.coverPhotoId) {
          story.coverPhotoId = photo.id;
        }
        markDirty();
        renderAll();
        return;
      }
      pickerTarget = { kind: "auto" };
    }

    // Auto-build mode: toggle photo in/out of the story and self-build rows using activePreset.
    const usage = countUsageByPhotoId();
    if ((usage.get(photo.id) ?? 0) > 0) {
      story.blocks = removePhotoAndReflow(
        story.blocks,
        photo.id,
        photoById,
        activePreset,
        () => createBlockId(),
      );
    } else {
      story.blocks = appendPhotosWithAutoLayout(
        story.blocks,
        [photo.id],
        photoById,
        activePreset,
        () => createBlockId(),
      );
      if (!story.coverPhotoId) {
        story.coverPhotoId = photo.id;
      }
    }
    markDirty();
    renderAll();
  }

  function renderPickerScenesAndGrid(): void {
    if (!pickerScenePills || !pickerGrid) return;
    pickerScenePills.replaceChildren();
    pickerOrientationPills?.replaceChildren();
    pickerGrid.replaceChildren();

    const hasAnyRow = story.blocks.some(
      (b) => b.type === "row" && b.photoIds.length > 0,
    );
    if (pickerClearRowsBtn) {
      pickerClearRowsBtn.hidden = !hasAnyRow;
    }

    if (!pickerGalleryId) {
      if (pickerCountEl) pickerCountEl.textContent = "0 photos";
      if (pickerAddAllBtn) {
        pickerAddAllBtn.disabled = true;
        pickerAddAllBtn.textContent = "Add all in view";
      }
      pickerGrid.appendChild(
        el(
          "p",
          "col-span-full py-8 text-center text-xs text-[var(--color-ink-muted)]",
          "No galleries found yet. Upload photos to a gallery first.",
        ),
      );
      return;
    }

    if (pickerLoading) {
      if (pickerAddAllBtn) pickerAddAllBtn.disabled = true;
      pickerGrid.appendChild(
        el(
          "p",
          "col-span-full py-8 text-center text-xs text-[var(--color-ink-muted)]",
          "Loading gallery photos…",
        ),
      );
      return;
    }

    if (pickerError) {
      if (pickerAddAllBtn) pickerAddAllBtn.disabled = true;
      pickerGrid.appendChild(
        el(
          "p",
          "col-span-full bg-rose-50 p-3 text-center text-xs text-rose-800",
          pickerError,
        ),
      );
      return;
    }

    const cached = galleryCache.get(pickerGalleryId);
    if (!cached) return;

    const { scenes, photos } = cached;

    // Scene pills
    const makePill = (id: string, label: string, count: number) => {
      const btn = el(
        "button",
        [
          "rounded-full border px-2.5 py-1 text-[11px] font-semibold transition",
          pickerSceneFilter === id
            ? "border-[var(--color-ink)] bg-[var(--color-ink)] text-[var(--color-paper)]"
            : "border-[var(--color-line)] bg-white text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]",
        ].join(" "),
        `${label} (${count})`,
      );
      btn.type = "button";
      btn.addEventListener("click", () => {
        pickerSceneFilter = id;
        renderPickerScenesAndGrid();
      });
      return btn;
    };

    pickerScenePills.appendChild(makePill("all", "All", photos.length));
    for (const scene of scenes) {
      const count = photos.filter((p) => p.sceneId === scene.id).length;
      if (count > 0) {
        pickerScenePills.appendChild(makePill(scene.id, scene.name, count));
      }
    }
    const unassignedCount = photos.filter((p) => !p.sceneId).length;
    if (unassignedCount > 0 && scenes.length > 0) {
      pickerScenePills.appendChild(
        makePill("unassigned", "Unassigned", unassignedCount),
      );
    }

    // Orientation filter pills (scoped to current folder)
    if (pickerOrientationPills && photos.length > 0) {
      const scenePhotos = getSceneFilteredPickerPhotos();
      const orientationCounts = countPhotosByOrientation(scenePhotos);

      const makeOrientationPill = (
        id: PhotoOrientationFilter,
        label: string,
        count: number,
      ) => {
        const active = pickerOrientationFilter === id;
        const btn = el(
          "button",
          [
            "inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold transition",
            active
              ? "border-[var(--color-ink)] bg-[var(--color-ink)] text-[var(--color-paper)]"
              : "border-[var(--color-line)] bg-white text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]",
          ].join(" "),
        );
        btn.type = "button";
        btn.setAttribute("aria-pressed", active ? "true" : "false");
        if (id !== "all") {
          btn.appendChild(createOrientationGlyph(id, "size-3"));
        }
        btn.appendChild(document.createTextNode(`${label} (${count})`));
        btn.addEventListener("click", () => {
          pickerOrientationFilter = id;
          renderPickerScenesAndGrid();
        });
        return btn;
      };

      pickerOrientationPills.appendChild(
        makeOrientationPill("all", "All", orientationCounts.all),
      );
      pickerOrientationPills.appendChild(
        makeOrientationPill("portrait", "Portrait", orientationCounts.portrait),
      );
      pickerOrientationPills.appendChild(
        makeOrientationPill("landscape", "Landscape", orientationCounts.landscape),
      );
      if (orientationCounts.square > 0 || pickerOrientationFilter === "square") {
        pickerOrientationPills.appendChild(
          makeOrientationPill("square", "Square", orientationCounts.square),
        );
      }
    }

    const filtered = getFilteredPickerPhotos();
    const usageCounts = countUsageByPhotoId();
    const unselectedInView = filtered.filter((p) => (usageCounts.get(p.id) ?? 0) === 0);

    if (pickerCountEl) {
      pickerCountEl.textContent = `${filtered.length} ${filtered.length === 1 ? "photo" : "photos"}`;
    }

    if (pickerAddAllBtn) {
      pickerAddAllBtn.disabled = unselectedInView.length === 0;
      pickerAddAllBtn.textContent =
        unselectedInView.length > 0
          ? `Add all in view (${unselectedInView.length})`
          : "All in view added";
    }

    if (filtered.length === 0) {
      pickerGrid.appendChild(
        el(
          "p",
          "col-span-full py-8 text-center text-xs text-[var(--color-ink-muted)]",
          photos.length === 0
            ? "No visible photos in this gallery yet."
            : "No photos match this filter.",
        ),
      );
      return;
    }

    for (const photo of filtered) {
      const usedCount = usageCounts.get(photo.id) ?? 0;
      const isCover = story.coverPhotoId === photo.id;
      const orientation = getPhotoOrientation(photo.width, photo.height);
      const orientationText = formatOrientationLabel(orientation);

      const card = el(
        "div",
        [
          "group relative flex flex-col rounded-none border bg-white transition",
          usedCount > 0 || isCover
            ? "border-[var(--color-ink)]"
            : "border-[var(--color-line)] hover:border-[var(--color-ink)]/60",
        ].join(" "),
      );

      const pickBtn = el("button", "block w-full shrink-0 cursor-pointer text-left");
      pickBtn.type = "button";
      pickBtn.title =
        pickerTarget.kind === "auto" && usedCount > 0
          ? `Remove ${photo.filename} from story · ${orientationText} (${photo.width}×${photo.height})`
          : `Add ${photo.filename} to story · ${orientationText} (${photo.width}×${photo.height})`;
      pickBtn.addEventListener("click", () => handlePickerPhotoClick(photo));

      const frame = el("div", "editor-photo-frame aspect-[4/3] w-full");
      const stage = el("div", "editor-photo-stage");
      const img = el(
        "img",
        "editor-photo-hover-zoom rounded-none transition duration-200 group-hover:scale-[1.03]",
      );
      img.src = adminThumbUrl(photo);
      img.alt = photo.altText ?? photo.filename;
      img.loading = "lazy";
      stage.appendChild(img);
      frame.appendChild(stage);

      // Orientation glyph badge
      const orientBadge = el(
        "span",
        "pointer-events-none absolute bottom-1 right-1 inline-flex items-center justify-center rounded bg-stone-900/65 p-0.5 text-white/95 backdrop-blur-[2px]",
      );
      orientBadge.appendChild(createOrientationGlyph(orientation, "size-3"));
      orientBadge.appendChild(el("span", "sr-only", orientationText));
      frame.appendChild(orientBadge);

      // Badges
      if (usedCount > 0 || isCover) {
        const badgeStack = el("div", "absolute left-1 top-1 flex flex-wrap gap-1");
        if (isCover) {
          badgeStack.appendChild(
            el(
              "span",
              "bg-stone-900/90 px-1.5 py-0.5 text-[10px] font-semibold text-white",
              "Cover",
            ),
          );
        }
        if (usedCount > 0) {
          badgeStack.appendChild(
            el(
              "span",
              "bg-[var(--color-accent)] px-1.5 py-0.5 text-[10px] font-semibold text-white",
              usedCount > 1 ? `✓ ×${usedCount}` : "✓ Added",
            ),
          );
        }
        frame.appendChild(badgeStack);
      }

      pickBtn.appendChild(frame);
      card.appendChild(pickBtn);

      const footer = el(
        "div",
        "flex shrink-0 items-center justify-between gap-1 px-1.5 py-1",
      );
      const label = el(
        "span",
        "truncate text-[10px] text-[var(--color-ink-muted)]",
        photo.filename,
      );
      const coverMiniBtn = el(
        "button",
        "shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold text-[var(--color-ink-muted)] hover:bg-stone-100 hover:text-[var(--color-ink)]",
        isCover ? "★ Cover" : "Set cover",
      );
      coverMiniBtn.type = "button";
      coverMiniBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        story.coverPhotoId = photo.id;
        photoById.set(photo.id, photo);
        markDirty();
        renderAll();
      });

      appendChildren(footer, label, coverMiniBtn);
      card.appendChild(footer);
      pickerGrid.appendChild(card);
    }
  }

  async function loadPickerGallery(galleryId: string): Promise<void> {
    pickerGalleryId = galleryId || null;
    pickerSceneFilter = "all";
    pickerOrientationFilter = "all";
    pickerError = null;

    if (!pickerGalleryId) {
      renderPickerScenesAndGrid();
      return;
    }

    if (galleryCache.has(pickerGalleryId)) {
      renderPickerScenesAndGrid();
      return;
    }

    pickerLoading = true;
    renderPickerScenesAndGrid();

    try {
      const res = await fetch(
        `/api/stories/gallery-photos?galleryId=${encodeURIComponent(pickerGalleryId)}`,
        { headers: { Accept: "application/json" } },
      );
      if (!res.ok) {
        throw new Error(`Could not load photos (HTTP ${res.status})`);
      }
      const data = (await res.json()) as {
        scenes: BuilderScene[];
        photos: BuilderPhoto[];
      };
      for (const p of data.photos) photoById.set(p.id, p);
      galleryCache.set(pickerGalleryId, {
        scenes: data.scenes,
        photos: data.photos,
      });
    } catch (err) {
      pickerError =
        err instanceof Error ? err.message : "Failed to load gallery photos.";
    } finally {
      pickerLoading = false;
      renderPickerScenesAndGrid();
    }
  }

  function renderEditorialPreview(): void {
    if (!previewCanvas) return;
    previewCanvas.replaceChildren();

    const article = el("article", "mx-auto max-w-4xl");

    // Editorial header
    const header = el("header", "border-b border-[var(--color-line)] pb-6");
    if (story.categories.length > 0) {
      const catRow = el("div", "mb-2 flex flex-wrap gap-1.5");
      for (const cat of story.categories) {
        catRow.appendChild(
          el(
            "span",
            "rounded-full bg-teal-100/80 px-2.5 py-0.5 text-xs font-semibold text-teal-900",
            cat,
          ),
        );
      }
      header.appendChild(catRow);
    }

    header.appendChild(
      el(
        "h1",
        "font-display text-3xl font-semibold tracking-tight sm:text-4xl",
        story.title.trim() || "Untitled Story",
      ),
    );
    if (story.description.trim()) {
      header.appendChild(
        el("p", "mt-2 text-base text-[var(--color-ink-muted)]", story.description),
      );
    }
    if (story.pubDate) {
      header.appendChild(
        el("p", "mt-2 text-xs font-medium text-[var(--color-ink-muted)]", story.pubDate),
      );
    }

    const cover = story.coverPhotoId ? photoById.get(story.coverPhotoId) : null;
    if (cover) {
      const heroWrap = el("div", "mt-6 overflow-hidden rounded-none bg-stone-100");
      const heroImg = el("img", "block h-auto w-full rounded-none");
      heroImg.src = adminWebUrl(cover);
      heroImg.alt = cover.altText ?? cover.filename;
      heroWrap.appendChild(heroImg);
      header.appendChild(heroWrap);
    }

    article.appendChild(header);

    // Editorial blocks
    const body = el("div", "mt-6");
    if (story.blocks.length === 0) {
      body.appendChild(
        el(
          "p",
          "py-12 text-center text-sm text-[var(--color-ink-muted)]",
          "Add blocks in the Compose view to preview your editorial layout.",
        ),
      );
    }

    for (const block of story.blocks) {
      if (block.type === "heading") {
        if (!block.text.trim()) continue;
        const h = el(
          block.level === 3 ? "h3" : "h2",
          block.level === 3
            ? "mt-8 mb-3 font-display text-xl font-semibold"
            : "mt-10 mb-3 font-display text-2xl font-semibold",
          block.text,
        );
        body.appendChild(h);
        continue;
      }

      if (block.type === "text") {
        const paragraphs = block.markdown
          .split(/\n{2,}/)
          .map((p) => p.trim())
          .filter(Boolean);
        for (const para of paragraphs) {
          body.appendChild(
            el(
              "p",
              "my-4 max-w-[68ch] whitespace-pre-line text-base leading-relaxed text-[var(--color-ink)]",
              para,
            ),
          );
        }
        continue;
      }

      const rowPhotos = block.photoIds
        .map((id) => photoById.get(id))
        .filter((p): p is BuilderPhoto => Boolean(p));
      if (rowPhotos.length === 0) continue;

      const fig = el("figure", `pg-story-row pg-layout-${block.layout}`);

      const makePreviewCell = (photo: BuilderPhoto, extraClass = "") => {
        const ar = Number((photo.width / Math.max(1, photo.height)).toFixed(4));
        const cell = el("div", extraClass ? `pg-story-cell ${extraClass}` : "pg-story-cell");
        cell.style.setProperty("--pg-ar", String(ar));
        const img = el("img");
        img.src = adminWebUrl(photo);
        img.alt = photo.altText ?? photo.filename;
        img.loading = "lazy";
        cell.appendChild(img);
        return cell;
      };

      if (block.layout === "1-left-2-right" && rowPhotos.length >= 2) {
        const grid = el("div", "pg-story-grid pg-story-collage-1-2");
        grid.appendChild(makePreviewCell(rowPhotos[0]!, "pg-story-primary"));
        const stack = el("div", "pg-story-stack");
        rowPhotos.slice(1, 3).forEach((p) => stack.appendChild(makePreviewCell(p)));
        grid.appendChild(stack);
        fig.appendChild(grid);
      } else if (block.layout === "2-left-1-right" && rowPhotos.length >= 2) {
        const grid = el("div", "pg-story-grid pg-story-collage-2-1");
        const stack = el("div", "pg-story-stack");
        const stackPhotos =
          rowPhotos.length >= 3 ? rowPhotos.slice(0, 2) : rowPhotos.slice(0, 1);
        stackPhotos.forEach((p) => stack.appendChild(makePreviewCell(p)));
        grid.appendChild(stack);
        grid.appendChild(
          makePreviewCell(rowPhotos[rowPhotos.length - 1]!, "pg-story-primary"),
        );
        fig.appendChild(grid);
      } else {
        const grid = el("div", "pg-story-grid");
        rowPhotos.forEach((p) => grid.appendChild(makePreviewCell(p)));
        fig.appendChild(grid);
      }

      if (block.caption?.trim()) {
        fig.appendChild(el("figcaption", "pg-story-caption", block.caption.trim()));
      }

      body.appendChild(fig);
    }

    if (story.tags.length > 0) {
      const tagBar = el("div", "mt-8 flex flex-wrap gap-1.5 border-t border-[var(--color-line)] pt-4");
      for (const tag of story.tags) {
        tagBar.appendChild(
          el("span", "rounded-md bg-stone-100 px-2 py-0.5 text-xs text-stone-700", `#${tag}`),
        );
      }
      body.appendChild(tagBar);
    }

    article.appendChild(body);
    previewCanvas.appendChild(article);
  }

  function renderExportPanel(): void {
    const slug = currentExportSlug();
    if (customCdnConfigEl) {
      customCdnConfigEl.hidden = exportImageMode !== "custom-cdn";
    }
    if (astroLocalConfigEl) {
      astroLocalConfigEl.hidden = exportImageMode !== "astro-local";
    }
    if (exportMediaPreviewEl) {
      const resolved = resolveCustomMediaBaseUrl(customMediaBaseUrl, slug);
      exportMediaPreviewEl.textContent = resolved
        ? `${resolved}/01-photo.jpg`
        : "./images/01-photo.jpg (enter your https:// R2/CDN URL above)";
    }
    if (exportAstroPreviewEl) {
      const resolvedDir = resolveAstroAssetPath(astroAssetPath, slug);
      exportAstroPreviewEl.textContent = `${resolvedDir}/01-photo.jpg`;
    }
    if (exportMdxCode) {
      exportMdxCode.textContent = buildCurrentMdx();
    }
    if (exportHtmlCode) {
      exportHtmlCode.textContent = buildCurrentHtml();
    }
    if (exportJsonUrlEl) {
      exportJsonUrlEl.textContent = buildCurrentJsonUrl();
    }
    if (exportFeedUrlEl) {
      exportFeedUrlEl.textContent = `${normalizeBaseUrl(init.appUrl)}/api/public/stories?studio=${encodeURIComponent(init.studioSlug)}`;
    }
    if (exportDraftWarning) {
      exportDraftWarning.hidden = story.published || exportImageMode !== "hosted";
    }
    if (exportPortableNote) {
      exportPortableNote.hidden = story.published || exportImageMode === "hosted";
    }
  }

  function updateExportAndPreviewIfActive(): void {
    updateHeaderIndicators();
    if (activeTab === "preview") renderEditorialPreview();
    if (activeTab === "export") renderExportPanel();
  }

  function renderAll(): void {
    updateHeaderIndicators();
    renderLayoutPresets();
    renderCoverPreview();
    renderPickerTargetBanner();
    renderBlocks();
    renderPickerScenesAndGrid();
    if (activeTab === "preview") renderEditorialPreview();
    if (activeTab === "export") renderExportPanel();
  }

  function switchTab(next: "compose" | "preview" | "export"): void {
    activeTab = next;
    tabButtons.forEach((btn) => {
      const isCurrent = btn.dataset.builderTab === next;
      btn.setAttribute("aria-selected", isCurrent ? "true" : "false");
    });
    if (composePanel) composePanel.hidden = next !== "compose";
    if (previewPanel) previewPanel.hidden = next !== "preview";
    if (exportPanel) exportPanel.hidden = next !== "export";

    if (next === "preview") renderEditorialPreview();
    if (next === "export") renderExportPanel();
  }

  async function saveStory(): Promise<boolean> {
    if (init.isDemo || saving) return false;
    clearFeedback();

    const trimmedTitle = story.title.trim();
    if (!trimmedTitle) {
      showFeedback("Story title is required before saving.", "error");
      titleInput?.focus();
      return false;
    }

    saving = true;
    if (saveBtn) saveBtn.disabled = true;
    updateHeaderIndicators();

    try {
      const res = await fetch(`/api/stories/${encodeURIComponent(story.id)}`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          title: trimmedTitle,
          slug: story.slug,
          description: story.description,
          pubDate: story.pubDate || null,
          coverPhotoId: story.coverPhotoId,
          galleryId: story.galleryId,
          categories: story.categories,
          tags: story.tags,
          blocks: story.blocks,
          published: story.published,
        }),
      });

      const payload = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        story?: {
          slug: string;
          title: string;
          description: string;
          coverPhotoId: string | null;
          galleryId: string | null;
          categories: string[];
          tags: string[];
          blocks: BlogStoryBlock[];
          published: boolean;
          publishedAt: string | null;
          updatedAt: string;
        };
      };

      if (!res.ok || !payload.ok || !payload.story) {
        throw new Error(payload.error || `Save failed (HTTP ${res.status})`);
      }

      story.slug = payload.story.slug;
      story.title = payload.story.title;
      story.description = payload.story.description;
      story.coverPhotoId = payload.story.coverPhotoId;
      story.galleryId = payload.story.galleryId;
      story.categories = payload.story.categories;
      story.tags = payload.story.tags;
      story.blocks = payload.story.blocks;
      story.published = payload.story.published;
      story.publishedAt = payload.story.publishedAt;
      story.updatedAt = payload.story.updatedAt;

      if (slugInput) slugInput.value = story.slug;
      if (categoriesInput) categoriesInput.value = story.categories.join(", ");
      if (tagsInput) tagsInput.value = story.tags.join(", ");

      dirty = false;
      showFeedback(
        story.published
          ? "Story saved and published — edge-cached media & JSON API are live."
          : "Draft saved.",
        "ok",
      );
      renderAll();
      return true;
    } catch (err) {
      showFeedback(
        err instanceof Error ? err.message : "Could not save story.",
        "error",
      );
      return false;
    } finally {
      saving = false;
      if (saveBtn) saveBtn.disabled = init.isDemo;
      updateHeaderIndicators();
    }
  }

  // --- Wire Event Listeners ---
  tabButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.builderTab as "compose" | "preview" | "export";
      if (target) switchTab(target);
    });
  });

  saveBtn?.addEventListener("click", () => {
    void saveStory();
  });

  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void saveStory();
    }
  });

  titleInput?.addEventListener("input", () => {
    story.title = titleInput.value;
    markDirty();
    updateExportAndPreviewIfActive();
  });

  slugInput?.addEventListener("input", () => {
    story.slug = slugInput.value;
    markDirty();
    updateExportAndPreviewIfActive();
  });

  slugAutoBtn?.addEventListener("click", () => {
    const generated = normalizeStorySlug(story.title);
    if (generated) {
      story.slug = generated;
      if (slugInput) slugInput.value = generated;
      markDirty();
      updateExportAndPreviewIfActive();
    }
  });

  pubDateInput?.addEventListener("change", () => {
    story.pubDate = pubDateInput.value;
    markDirty();
    updateExportAndPreviewIfActive();
  });

  gallerySelect?.addEventListener("change", () => {
    story.galleryId = gallerySelect.value || null;
    markDirty();
    if (story.galleryId && pickerGallerySelect) {
      pickerGallerySelect.value = story.galleryId;
      void loadPickerGallery(story.galleryId);
    }
  });

  descInput?.addEventListener("input", () => {
    story.description = descInput.value;
    markDirty();
    updateExportAndPreviewIfActive();
  });

  categoriesInput?.addEventListener("input", () => {
    story.categories = normalizeTagList(categoriesInput.value, 12, 48);
    markDirty();
    updateExportAndPreviewIfActive();
  });

  tagsInput?.addEventListener("input", () => {
    story.tags = normalizeTagList(tagsInput.value, 24, 48);
    markDirty();
    updateExportAndPreviewIfActive();
  });

  publishedCheckbox?.addEventListener("change", () => {
    story.published = publishedCheckbox.checked;
    markDirty();
    updateExportAndPreviewIfActive();
  });

  pickCoverBtn?.addEventListener("click", () => {
    pickerTarget =
      pickerTarget.kind === "cover" ? { kind: "auto" } : { kind: "cover" };
    renderCoverPreview();
    renderPickerTargetBanner();
    renderBlocks();
  });

  clearCoverBtn?.addEventListener("click", () => {
    story.coverPhotoId = null;
    markDirty();
    renderAll();
  });

  // Add block toolbar buttons
  root.querySelectorAll<HTMLButtonElement>("[data-add-row]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const layout = btn.dataset.addRow as BlogStoryRowLayout;
      const newBlock: Extract<BlogStoryBlock, { type: "row" }> = {
        id: createBlockId(),
        type: "row",
        layout,
        photoIds: [],
      };
      story.blocks.push(newBlock);
      pickerTarget = { kind: "slot", blockId: newBlock.id, slotIndex: 0 };
      markDirty();
      renderAll();
    });
  });

  root
    .querySelector<HTMLButtonElement>("[data-add-heading]")
    ?.addEventListener("click", () => {
      story.blocks.push({
        id: createBlockId(),
        type: "heading",
        level: 2,
        text: "",
      });
      markDirty();
      renderAll();
    });

  root
    .querySelector<HTMLButtonElement>("[data-add-text]")
    ?.addEventListener("click", () => {
      story.blocks.push({
        id: createBlockId(),
        type: "text",
        markdown: "",
      });
      markDirty();
      renderAll();
    });

  // Layout preset cards & undo
  presetButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const preset = btn.dataset.layoutPreset;
      if (isBlogLayoutPreset(preset)) {
        applyLayoutPreset(preset);
      }
    });
  });

  undoLayoutBtn?.addEventListener("click", () => {
    if (!lastBlocksSnapshot) return;
    story.blocks = cloneBlocks(lastBlocksSnapshot);
    lastBlocksSnapshot = null;
    pickerTarget = { kind: "auto" };
    markDirty();
    showFeedback("Restored previous layout.", "ok");
    renderAll();
  });

  // Picker drawer controls
  for (const btn of pickerFitButtons) {
    btn.addEventListener("click", () => {
      const mode = normalizeThumbnailFitMode(btn.dataset.pickerFitBtn);
      applyPickerThumbFit(mode, true);
    });
  }

  pickerGallerySelect?.addEventListener("change", () => {
    void loadPickerGallery(pickerGallerySelect.value);
  });

  pickerAddAllBtn?.addEventListener("click", () => {
    const filtered = getFilteredPickerPhotos();
    const usage = countUsageByPhotoId();
    const toAdd = filtered.filter((p) => (usage.get(p.id) ?? 0) === 0);
    if (toAdd.length === 0) return;

    lastBlocksSnapshot = cloneBlocks(story.blocks);
    for (const p of toAdd) photoById.set(p.id, p);

    story.blocks = appendPhotosWithAutoLayout(
      story.blocks,
      toAdd.map((p) => p.id),
      photoById,
      activePreset,
      () => createBlockId(),
    );

    if (!story.coverPhotoId) {
      const firstLandscape = toAdd.find((p) => p.width >= p.height);
      story.coverPhotoId = (firstLandscape ?? toAdd[0])!.id;
    }

    pickerTarget = { kind: "auto" };
    markDirty();
    showFeedback(
      `Built ${BLOG_LAYOUT_PRESET_META[activePreset].label} layout with ${toAdd.length} ${toAdd.length === 1 ? "photo" : "photos"}.`,
      "ok",
    );
    renderAll();
  });

  pickerClearRowsBtn?.addEventListener("click", () => {
    if (!story.blocks.some((b) => b.type === "row")) return;
    lastBlocksSnapshot = cloneBlocks(story.blocks);
    story.blocks = story.blocks.filter((b) => b.type !== "row");
    expandedCaptionBlockIds.clear();
    pickerTarget = { kind: "auto" };
    markDirty();
    showFeedback("Cleared photo rows. Click Undo layout change to restore.", "ok");
    renderAll();
  });

  pickerSearchInput?.addEventListener("input", () => {
    pickerSearch = pickerSearchInput.value;
    renderPickerScenesAndGrid();
  });

  exportModeRadios.forEach((radio) => {
    radio.addEventListener("change", () => {
      if (!radio.checked) return;
      const mode = radio.value as BlogExportImageMode;
      exportImageMode = mode;
      renderExportPanel();
    });
  });

  exportMediaBaseInput?.addEventListener("input", () => {
    customMediaBaseUrl = exportMediaBaseInput.value;
    renderExportPanel();
  });

  exportAstroPathInput?.addEventListener("input", () => {
    astroAssetPath = exportAstroPathInput.value;
    renderExportPanel();
  });

  downloadBundleBtn?.addEventListener("click", async () => {
    if (dirty && !init.isDemo) {
      const saved = await saveStory();
      if (!saved) return;
    }
    const url = buildBundleDownloadUrl();
    const link = document.createElement("a");
    link.href = url;
    link.download = "";
    document.body.appendChild(link);
    link.click();
    link.remove();
    flashButtonLabel(downloadBundleBtn, "Downloading ZIP…");
  });

  htmlIncludeStylesInput?.addEventListener("change", () => {
    renderExportPanel();
  });

  htmlIncludeHeroInput?.addEventListener("change", () => {
    renderExportPanel();
  });

  // Export action buttons (can exist in both header toolbar and export tab)
  root.querySelectorAll<HTMLButtonElement>("[data-copy-mdx]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const ok = await copyToClipboard(buildCurrentMdx());
      flashButtonLabel(btn, ok ? "Copied MDX!" : "Copy failed");
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-copy-html]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const ok = await copyToClipboard(buildCurrentHtml());
      flashButtonLabel(btn, ok ? "Copied HTML!" : "Copy failed");
    });
  });

  root
    .querySelectorAll<HTMLButtonElement>("[data-download-mdx]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        downloadTextFile(
          `${currentExportSlug()}.mdx`,
          buildCurrentMdx(),
          "text/mdx;charset=utf-8",
        );
        flashButtonLabel(btn, "Downloaded!");
      });
    });

  root
    .querySelectorAll<HTMLButtonElement>("[data-download-html]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        downloadTextFile(
          `${currentExportSlug()}.html`,
          buildCurrentHtml(),
          "text/html;charset=utf-8",
        );
        flashButtonLabel(btn, "Downloaded!");
      });
    });

  root
    .querySelectorAll<HTMLButtonElement>("[data-copy-json-url]")
    .forEach((btn) => {
      btn.addEventListener("click", async () => {
        const ok = await copyToClipboard(buildCurrentJsonUrl());
        flashButtonLabel(btn, ok ? "Copied JSON URL!" : "Copy failed");
      });
    });

  root
    .querySelectorAll<HTMLButtonElement>("[data-copy-css-snippet]")
    .forEach((btn) => {
      btn.addEventListener("click", async () => {
        const ok = await copyToClipboard(BLOG_STORY_LAYOUT_CSS);
        flashButtonLabel(btn, ok ? "Copied CSS!" : "Copy failed");
      });
    });

  // Restore shared Fill/Fit preference and render
  let savedPickerFit: ThumbnailFitMode = "fill";
  try {
    savedPickerFit = normalizeThumbnailFitMode(
      window.localStorage.getItem(THUMB_FIT_STORAGE_KEY),
    );
  } catch {
    savedPickerFit = "fill";
  }
  applyPickerThumbFit(savedPickerFit, false);

  // Initial render
  renderAll();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initStoryBuilder, { once: true });
} else {
  initStoryBuilder();
}
