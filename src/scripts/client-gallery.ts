import {
  createFavoriteSync,
  type FavoriteList as ClientFavoriteList,
  type FavoriteSaveRequest,
  type FavoriteSaveResult,
} from "../lib/favorite-sync";
import {
  parseGallerySortMode,
  sortGalleryPhotos,
  type GallerySortMode,
} from "../lib/gallery-order";

type ClientPhoto = {
  id: string;
  sceneId: string | null;
  sceneName: string | null;
  filename: string;
  width: number;
  height: number;
  alt: string;
  sortOrder: number;
  takenAt: string | null;
  createdAt?: string | null;
  hiddenByClient: boolean;
  hiddenByPhotographer: boolean;
  thumbUrl?: string;
  webUrl?: string;
};

type ClientScene = {
  id: string;
  name: string;
  count: number;
};

type ClientGalleryState = {
  galleryId: string;
  slug: string;
  role: "admin" | "client" | "guest";
  trackAnalytics?: boolean;
  canHide: boolean;
  allowWebDownload: boolean;
  allowFullResDownload: boolean;
  requiresDownloadPin: boolean;
  requiresEmailForFavorites: boolean;
  sectionLabel?: {
    singular: string;
    plural: string;
  };
  initialSort?: GallerySortMode;
  scenes: ClientScene[];
  photos: ClientPhoto[];
  favoriteLists: ClientFavoriteList[];
  pagination?: {
    enabled: boolean;
    pageSize: number;
    totalMainCount: number;
    totalHiddenCount: number;
    totalInActiveTab: number;
    hasMore: boolean;
    nextCursor: number | null;
  };
};

type DownloadManifestPart = {
  partNumber: number;
  totalParts: number;
  photoCount: number;
  contentBytes: number;
  zipBytes: number;
  filename: string;
  url: string;
  usePost?: boolean;
};

type DownloadManifestResponse = {
  ok: boolean;
  size: "web" | "full";
  scope: "gallery" | "scene" | "favorites" | "selection";
  scopeLabel: string;
  requiresPin: boolean;
  photoCount: number;
  totalContentBytes: number;
  totalZipBytes: number;
  totalParts: number;
  parts: DownloadManifestPart[];
};

function formatBytesClient(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let idx = 0;
  let value = bytes;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  const digits = idx >= 2 ? 1 : 0;
  return `${value.toFixed(digits)} ${units[idx]}`;
}

const EYE_PATH =
  '<svg class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF_PATH =
  '<svg class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/></svg>';
const HEART_PATH =
  '<svg class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>';
const DOWNLOAD_PATH =
  '<svg class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>';

function triggerFileDownload(url: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = "";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function triggerPostFileDownload(
  actionUrl: string,
  fields: Record<string, string>,
): void {
  const form = document.createElement("form");
  form.method = "POST";
  form.action = actionUrl;
  form.style.display = "none";
  for (const [key, value] of Object.entries(fields)) {
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = key;
    input.value = value;
    form.appendChild(input);
  }
  document.body.appendChild(form);
  form.submit();
  form.remove();
}

type TileControls = {
  badge: HTMLElement | null;
  noteBadge: HTMLElement | null;
  selectBadge: HTMLElement | null;
  favBtn: HTMLButtonElement | null;
  hideBtn: HTMLButtonElement | null;
  rendered: string;
};

function setText(el: HTMLElement | null, text: string): void {
  if (el && el.textContent !== text) el.textContent = text;
}

function initClientGallery(): void {
  const rootEl = document.querySelector("[data-client-gallery]") as HTMLElement | null;
  const stateEl = document.getElementById("gallery-state");
  const rawState = stateEl?.dataset.state;
  if (!rootEl || !rawState) return;
  const root: HTMLElement = rootEl;

  let state: ClientGalleryState;
  try {
    state = JSON.parse(rawState) as ClientGalleryState;
  } catch {
    return;
  }

  const photoMap = new Map<string, ClientPhoto>(
    state.photos.map((p) => [p.id, p]),
  );
  const tileMap = new Map<string, HTMLElement>();
  const tileControlsMap = new Map<string, TileControls>();
  root.querySelectorAll<HTMLElement>("[data-photo-tile]").forEach((tile) => {
    const id = tile.dataset.photoTile;
    if (!id) return;
    tileMap.set(id, tile);
    tileControlsMap.set(id, {
      badge: tile.querySelector<HTMLElement>("[data-tile-hidden-badge]"),
      noteBadge: tile.querySelector<HTMLElement>("[data-tile-note-badge]"),
      selectBadge: tile.querySelector<HTMLElement>("[data-tile-select-badge]"),
      favBtn: tile.querySelector<HTMLButtonElement>("[data-fav-toggle]"),
      hideBtn: tile.querySelector<HTMLButtonElement>("[data-hide-toggle]"),
      rendered: "",
    });
  });

  let activeTab = "all";
  let activeSort: GallerySortMode = state.initialSort ?? "default";
  let activeListId: string | null = state.favoriteLists[0]?.id ?? null;
  let lightboxPhotoId: string | null = null;
  let lastFocusedEl: HTMLElement | null = null;
  let pendingAfterEmailAction: (() => Promise<void>) | null = null;
  let pendingPinAction: (() => void) | null = null;
  let selectedDownloadSize: "web" | "full" = state.allowFullResDownload
    ? "full"
    : "web";
  let manifestRequestSeq = 0;
  let selectMode = false;
  const selectedDownloadIds = new Set<string>();

  const isPaginated = Boolean(state.pagination?.enabled);
  const pageSize = state.pagination?.pageSize ?? 60;
  let totalMainCount = state.pagination?.totalMainCount ?? state.photos.filter((p) => !p.hiddenByClient && !p.hiddenByPhotographer).length;
  let totalHiddenCount = state.pagination?.totalHiddenCount ?? state.photos.filter((p) => p.hiddenByClient || p.hiddenByPhotographer).length;
  let totalInActiveTab = state.pagination?.totalInActiveTab ?? totalMainCount;
  let hasMorePhotos = Boolean(state.pagination?.hasMore);
  let nextCursor: number | null = state.pagination?.nextCursor ?? null;
  let loadingPhotos = false;
  let pageRequestSeq = 0;
  const sceneTotalCounts = new Map<string, number>(
    state.scenes.map((s) => [s.id, s.count]),
  );

  // DOM references
  const photoGrid = root.querySelector<HTMLElement>("[data-photo-grid]");
  const paginationWrap = root.querySelector<HTMLElement>("[data-grid-pagination]");
  const paginationStatus = root.querySelector<HTMLElement>("[data-grid-pagination-status]");
  const loadMoreBtn = root.querySelector<HTMLButtonElement>("[data-grid-load-more]");
  const gridSentinel = root.querySelector<HTMLElement>("[data-grid-sentinel]");
  const selectModeToggle = root.querySelector<HTMLButtonElement>(
    "[data-select-mode-toggle]",
  );
  const selectionBar = root.querySelector<HTMLElement>(
    "[data-client-selection-bar]",
  );
  const selectionCountEl = root.querySelector<HTMLElement>(
    "[data-client-selection-count]",
  );
  const selectVisibleBtn = root.querySelector<HTMLButtonElement>(
    "[data-client-select-visible]",
  );
  const selectClearBtn = root.querySelector<HTMLButtonElement>(
    "[data-client-select-clear]",
  );
  const downloadSelectedBtn = root.querySelector<HTMLButtonElement>(
    "[data-client-download-selected]",
  );
  const selectDoneBtn = root.querySelector<HTMLButtonElement>(
    "[data-client-select-done]",
  );
  const sortSelect = root.querySelector(
    "[data-gallery-sort-select]",
  ) as HTMLSelectElement | null;
  const tabButtons = Array.from(
    root.querySelectorAll<HTMLButtonElement>("[data-filter-tab]"),
  );
  const favoritesSelect = root.querySelector(
    "[data-favorites-select]",
  ) as HTMLSelectElement | null;
  const newListBtn = root.querySelector<HTMLButtonElement>("[data-new-list-btn]");
  const countAllEl = root.querySelector<HTMLElement>("[data-count-all]");
  const countFavEl = root.querySelector<HTMLElement>("[data-count-favorites]");
  const countHiddenEl = root.querySelector<HTMLElement>("[data-count-hidden]");
  const hiddenBanner = root.querySelector<HTMLElement>("[data-hidden-banner]");
  const favoritesBanner = root.querySelector<HTMLElement>("[data-favorites-banner]");
  const activeListTitleEl = root.querySelector<HTMLElement>(
    "[data-active-list-title]",
  );
  const emptyState = root.querySelector<HTMLElement>("[data-empty-state]");
  const emptyTitle = root.querySelector<HTMLElement>("[data-empty-title]");
  const emptyBody = root.querySelector<HTMLElement>("[data-empty-body]");
  const sceneCountEls = Array.from(
    root.querySelectorAll<HTMLElement>("[data-count-scene]"),
  );
  const favoritesError = root.querySelector<HTMLElement>("[data-favorites-error]");

  // Lightbox elements
  const lightbox = root.querySelector<HTMLElement>("[data-lightbox]");
  const lbStage = root.querySelector<HTMLElement>("[data-lb-stage]");
  const lbImg = root.querySelector<HTMLImageElement>("[data-lb-img]");
  const lbFilename = root.querySelector<HTMLElement>("[data-lb-filename]");
  const lbCounter = root.querySelector<HTMLElement>("[data-lb-counter]");
  const lbScene = root.querySelector<HTMLElement>("[data-lb-scene]");
  const lbClose = root.querySelector<HTMLButtonElement>("[data-lb-close]");
  const lbPrev = root.querySelector<HTMLButtonElement>("[data-lb-prev]");
  const lbNext = root.querySelector<HTMLButtonElement>("[data-lb-next]");
  const lbFavBtn = root.querySelector<HTMLButtonElement>("[data-lb-fav]");
  const lbFavLabel = root.querySelector<HTMLElement>("[data-lb-fav-label]");
  const lbHideBtn = root.querySelector<HTMLButtonElement>("[data-lb-hide]");
  const lbHideLabel = root.querySelector<HTMLElement>("[data-lb-hide-label]");
  const lbDlWeb = root.querySelector<HTMLAnchorElement>("[data-lb-dl-web]");
  const lbDlFull = root.querySelector<HTMLButtonElement>("[data-lb-dl-full]");
  const lbNoteForm = root.querySelector<HTMLFormElement>("[data-lb-note-form]");
  const lbNoteInput = root.querySelector<HTMLInputElement>("[data-lb-note-input]");
  const lbNoteSaveBtn = root.querySelector<HTMLButtonElement>("[data-lb-note-save]");
  const lbNoteStatus = root.querySelector<HTMLElement>("[data-lb-note-status]");

  // Modals
  const newListModal = root.querySelector<HTMLElement>("[data-modal-new-list]");
  const newListForm = root.querySelector<HTMLFormElement>("[data-form-new-list]");
  const newListError = root.querySelector<HTMLElement>("[data-new-list-error]");

  const guestEmailModal = root.querySelector<HTMLElement>(
    "[data-modal-guest-email]",
  );
  const guestEmailForm = root.querySelector<HTMLFormElement>(
    "[data-form-guest-email]",
  );
  const guestEmailError = root.querySelector<HTMLElement>(
    "[data-guest-email-error]",
  );

  const pinModal = root.querySelector<HTMLElement>("[data-modal-download-pin]");
  const pinForm = root.querySelector<HTMLFormElement>("[data-form-download-pin]");
  const pinError = root.querySelector<HTMLElement>("[data-download-pin-error]");

  const downloadModal = root.querySelector<HTMLElement>("[data-modal-download]");
  const dlScopeSelect = root.querySelector(
    "[data-dl-scope]",
  ) as HTMLSelectElement | null;
  const dlSizeButtons = Array.from(
    root.querySelectorAll<HTMLButtonElement>("[data-dl-size]"),
  );
  const dlPinBadge = root.querySelector<HTMLElement>("[data-dl-pin-badge]");
  const dlStatusEl = root.querySelector<HTMLElement>("[data-dl-status]");
  const dlErrorEl = root.querySelector<HTMLElement>("[data-dl-error]");
  const dlPartsEl = root.querySelector<HTMLElement>("[data-dl-parts]");

  const apiBase = `/api/g/${encodeURIComponent(state.slug)}`;

  function photoThumbUrl(photo: ClientPhoto): string {
    return photo.thumbUrl || `/media/${state.galleryId}/${photo.id}/thumb`;
  }

  function photoWebUrl(photo: ClientPhoto): string {
    return photo.webUrl || `/media/${state.galleryId}/${photo.id}/web`;
  }

  function getActiveList(): ClientFavoriteList | null {
    if (!activeListId) return state.favoriteLists[0] ?? null;
    return (
      state.favoriteLists.find((l) => l.id === activeListId) ??
      state.favoriteLists[0] ??
      null
    );
  }

  function getActiveFavoriteSet(): Set<string> {
    const list = getActiveList();
    return new Set(list?.photoIds ?? []);
  }

  function isPhotoInHiddenTab(photo: ClientPhoto): boolean {
    return photo.hiddenByClient || photo.hiddenByPhotographer;
  }

  function matchesTab(photo: ClientPhoto, tab: string, favSet: Set<string>): boolean {
    if (tab === "hidden") {
      return isPhotoInHiddenTab(photo);
    }
    if (tab === "favorites") {
      return favSet.has(photo.id);
    }
    if (isPhotoInHiddenTab(photo)) return false;
    if (tab === "all") return true;
    if (tab.startsWith("scene:")) {
      return photo.sceneId === tab.slice("scene:".length);
    }
    return true;
  }

  function getFilteredPhotos(): ClientPhoto[] {
    const favSet = getActiveFavoriteSet();
    return state.photos.filter((p) => matchesTab(p, activeTab, favSet));
  }

  function getActiveFavoriteNote(photoId: string): string {
    return getActiveList()?.notes?.[photoId] ?? "";
  }

  function syncSelectionBar(): void {
    if (selectModeToggle) {
      selectModeToggle.setAttribute("aria-pressed", selectMode ? "true" : "false");
      selectModeToggle.className = selectMode
        ? "inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-accent)] bg-[var(--color-accent)] px-2.5 py-1.5 text-xs font-semibold text-white transition"
        : "inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-line)] bg-[var(--color-paper-elevated)] px-2.5 py-1.5 text-xs font-semibold text-[var(--color-ink)] transition hover:border-[var(--color-accent)]";
    }
    if (selectionBar) {
      selectionBar.hidden = !selectMode;
    }
    setText(selectionCountEl, String(selectedDownloadIds.size));
    if (downloadSelectedBtn) {
      downloadSelectedBtn.disabled = selectedDownloadIds.size === 0;
    }
    if (selectClearBtn) {
      selectClearBtn.disabled = selectedDownloadIds.size === 0;
    }
  }

  function toggleDownloadSelection(photoId: string): void {
    if (selectedDownloadIds.has(photoId)) {
      selectedDownloadIds.delete(photoId);
    } else {
      selectedDownloadIds.add(photoId);
    }
    syncSelectionBar();
    const photo = photoMap.get(photoId);
    if (photo) {
      updateTileControls(photo, getActiveFavoriteSet());
    }
  }

  function setSelectMode(enabled: boolean): void {
    selectMode = enabled;
    if (!enabled) {
      selectedDownloadIds.clear();
    }
    syncSelectionBar();
    renderGridAndCounts();
  }

  function createPhotoTile(photo: ClientPhoto, favSet: Set<string>): HTMLElement {
    const ar = Number((Math.max(1, photo.width) / Math.max(1, photo.height)).toFixed(4));
    const isFav = favSet.has(photo.id);
    const isHidden = isPhotoInHiddenTab(photo);
    const note = getActiveFavoriteNote(photo.id);

    const figure = document.createElement("figure");
    figure.className = "gallery-tile";
    figure.style.setProperty("--ar", String(ar));
    figure.dataset.photoTile = photo.id;
    figure.dataset.sceneId = photo.sceneId ?? "";
    figure.dataset.hiddenClient = photo.hiddenByClient ? "1" : "0";
    figure.dataset.hiddenAdmin = photo.hiddenByPhotographer ? "1" : "0";

    const frameBtn = document.createElement("button");
    frameBtn.type = "button";
    frameBtn.className = "gallery-tile-frame w-full border-0 bg-transparent p-0 text-left";
    frameBtn.dataset.openLightbox = photo.id;
    frameBtn.setAttribute("aria-label", `Open ${photo.filename} in lightbox`);

    const img = document.createElement("img");
    img.src = photoThumbUrl(photo);
    img.alt = photo.alt;
    img.width = photo.width;
    img.height = photo.height;
    img.loading = "lazy";
    img.decoding = "async";
    frameBtn.appendChild(img);
    figure.appendChild(frameBtn);

    const selectBadge = document.createElement("span");
    selectBadge.dataset.tileSelectBadge = "";
    selectBadge.hidden = !selectMode;
    selectBadge.setAttribute("aria-hidden", "true");
    selectBadge.className =
      "pointer-events-none absolute right-2 top-2 flex size-6 items-center justify-center rounded-full border-2 border-white bg-black/50 text-xs font-bold text-white shadow-sm backdrop-blur-xs";
    figure.appendChild(selectBadge);

    const noteBadge = document.createElement("span");
    noteBadge.dataset.tileNoteBadge = "";
    noteBadge.hidden = !note || isHidden;
    noteBadge.title = note;
    noteBadge.textContent = note;
    noteBadge.className =
      "pointer-events-none absolute left-2 top-2 max-w-[calc(100%-3rem)] truncate rounded-full bg-black/75 px-2.5 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm";
    figure.appendChild(noteBadge);

    let badge: HTMLElement | null = null;
    if (isHidden || state.canHide) {
      badge = document.createElement("span");
      badge.dataset.tileHiddenBadge = "";
      badge.hidden = !isHidden;
      badge.className =
        "pointer-events-none absolute left-2 top-2 rounded-full bg-black/75 px-2.5 py-0.5 text-[11px] font-semibold text-white backdrop-blur-sm";
      badge.textContent = photo.hiddenByPhotographer
        ? "Hidden (Admin)"
        : "Hidden from guests";
      figure.appendChild(badge);
    }

    const actions = document.createElement("div");
    actions.className =
      "gallery-tile-actions pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 px-2.5 pb-2.5 pt-8";

    const leftActions = document.createElement("div");
    leftActions.className = "pointer-events-auto flex items-center gap-1.5";

    const favBtn = document.createElement("button");
    favBtn.type = "button";
    favBtn.dataset.favToggle = photo.id;
    favBtn.setAttribute("aria-pressed", isFav ? "true" : "false");
    favBtn.setAttribute(
      "aria-label",
      isFav ? "Remove from Favorites" : "Add to Favorites",
    );
    favBtn.className = "flex size-9 items-center justify-center rounded-full";
    favBtn.innerHTML = HEART_PATH;
    leftActions.appendChild(favBtn);

    let hideBtn: HTMLButtonElement | null = null;
    if (state.canHide && !photo.hiddenByPhotographer) {
      hideBtn = document.createElement("button");
      hideBtn.type = "button";
      hideBtn.dataset.hideToggle = photo.id;
      hideBtn.setAttribute("aria-pressed", photo.hiddenByClient ? "true" : "false");
      const label = photo.hiddenByClient
        ? "Unhide photo for guests"
        : "Hide photo from guests";
      hideBtn.setAttribute("aria-label", label);
      hideBtn.title = label;
      hideBtn.className =
        "flex size-9 items-center justify-center rounded-full bg-black/45 text-white backdrop-blur-sm transition hover:bg-black/70";
      hideBtn.innerHTML = photo.hiddenByClient ? EYE_PATH : EYE_OFF_PATH;
      leftActions.appendChild(hideBtn);
    }

    actions.appendChild(leftActions);

    if (state.allowWebDownload || state.allowFullResDownload) {
      const dlBtn = document.createElement("button");
      dlBtn.type = "button";
      dlBtn.dataset.quickDownload = photo.id;
      dlBtn.setAttribute("aria-label", `Download ${photo.filename}`);
      dlBtn.title = "Download photo";
      dlBtn.className =
        "pointer-events-auto flex size-9 items-center justify-center rounded-full bg-black/45 text-white backdrop-blur-sm transition hover:bg-black/70";
      dlBtn.innerHTML = DOWNLOAD_PATH;
      actions.appendChild(dlBtn);
    }

    figure.appendChild(actions);

    tileMap.set(photo.id, figure);
    tileControlsMap.set(photo.id, {
      badge,
      noteBadge,
      selectBadge,
      favBtn,
      hideBtn,
      rendered: "",
    });

    return figure;
  }

  function updatePaginationUi(visibleCount: number): void {
    if (!paginationWrap) return;
    const total = isPaginated ? Math.max(visibleCount, totalInActiveTab) : visibleCount;
    paginationWrap.hidden = !isPaginated || (!hasMorePhotos && !loadingPhotos);
    if (paginationStatus) {
      setText(
        paginationStatus,
        loadingPhotos
          ? `Loading photos… (${visibleCount.toLocaleString()} of ${total.toLocaleString()})`
          : `Showing ${visibleCount.toLocaleString()} of ${total.toLocaleString()} photos`,
      );
    }
    if (loadMoreBtn) {
      loadMoreBtn.disabled = loadingPhotos;
      loadMoreBtn.textContent = loadingPhotos ? "Loading…" : "Load more photos";
    }
  }

  async function fetchPhotosPage(opts: { replace: boolean }): Promise<void> {
    if (!isPaginated || !photoGrid) return;
    if (!opts.replace && (!hasMorePhotos || loadingPhotos || nextCursor === null)) {
      return;
    }

    const seq = ++pageRequestSeq;
    loadingPhotos = true;
    updatePaginationUi(getFilteredPhotos().length);

    if (activeTab === "favorites" && favoriteSync.hasPending()) {
      await favoriteSync.settled();
      if (seq !== pageRequestSeq) return;
    }

    const cursor = opts.replace ? 0 : (nextCursor ?? 0);
    const params = new URLSearchParams();
    params.set("tab", activeTab);
    params.set("sort", activeSort);
    params.set("cursor", String(cursor));
    params.set("limit", String(pageSize));
    if (activeTab === "favorites") {
      const list = getActiveList();
      if (list) params.set("listId", favoriteSync.resolveListId(list.id));
    }

    try {
      const res = await fetch(`${apiBase}/photos?${params.toString()}`, {
        headers: { Accept: "application/json" },
      });
      if (seq !== pageRequestSeq) return;
      if (!res.ok) return;

      const data = (await res.json()) as {
        ok?: boolean;
        photos?: ClientPhoto[];
        totalCount?: number;
        hasMore?: boolean;
        nextCursor?: number | null;
      };
      if (seq !== pageRequestSeq || !data.ok || !Array.isArray(data.photos)) {
        return;
      }

      const favSet = getActiveFavoriteSet();
      if (opts.replace) {
        state.photos = [];
        photoMap.clear();
        tileMap.clear();
        tileControlsMap.clear();
        photoGrid.innerHTML = "";
      }

      const frag = document.createDocumentFragment();
      for (const photo of data.photos) {
        if (photoMap.has(photo.id)) continue;
        state.photos.push(photo);
        photoMap.set(photo.id, photo);
        frag.appendChild(createPhotoTile(photo, favSet));
      }
      photoGrid.appendChild(frag);

      totalInActiveTab =
        typeof data.totalCount === "number" ? data.totalCount : state.photos.length;
      hasMorePhotos = Boolean(data.hasMore);
      nextCursor = typeof data.nextCursor === "number" ? data.nextCursor : null;
    } finally {
      if (seq === pageRequestSeq) {
        loadingPhotos = false;
        renderGridAndCounts();
      }
    }
  }

  function applyPhotoSort(mode: GallerySortMode, updateUrl = true): void {
    activeSort = mode;

    if (sortSelect && sortSelect.value !== mode) {
      sortSelect.value = mode;
    }

    if (updateUrl) {
      const url = new URL(window.location.href);
      if (mode === "default") {
        url.searchParams.delete("sort");
      } else {
        url.searchParams.set("sort", mode);
      }
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    }

    if (isPaginated) {
      void fetchPhotosPage({ replace: true });
      return;
    }

    state.photos = sortGalleryPhotos(state.photos, mode);

    if (photoGrid) {
      const frag = document.createDocumentFragment();
      for (const photo of state.photos) {
        const tile = tileMap.get(photo.id);
        if (tile) frag.appendChild(tile);
      }
      photoGrid.appendChild(frag);
    }

    renderGridAndCounts();
  }

  function updateFavoritesSelect(): void {
    if (!favoritesSelect) return;
    const active = getActiveList();
    if (active) activeListId = active.id;

    const options =
      state.favoriteLists.length === 0
        ? [{ value: "", label: "Favorites (0)" }]
        : state.favoriteLists.map((list) => ({
            value: list.id,
            label: `${list.name} (${list.photoIds.length})`,
          }));

    // Update in place so background saves don't close an open dropdown.
    while (favoritesSelect.options.length > options.length) {
      favoritesSelect.remove(favoritesSelect.options.length - 1);
    }
    options.forEach(({ value, label }, i) => {
      let opt = favoritesSelect.options[i];
      if (!opt) {
        opt = document.createElement("option");
        favoritesSelect.appendChild(opt);
      }
      if (opt.value !== value) opt.value = value;
      setText(opt, label);
    });

    const selected = active?.id ?? "";
    if (favoritesSelect.value !== selected) favoritesSelect.value = selected;
  }

  function updateTileControls(photo: ClientPhoto, favSet: Set<string>): void {
    const tile = tileMap.get(photo.id);
    const controls = tileControlsMap.get(photo.id);
    if (!tile || !controls) return;

    const isFav = favSet.has(photo.id);
    const note = getActiveFavoriteNote(photo.id);
    const isSelectedForDl = selectMode && selectedDownloadIds.has(photo.id);
    const rendered = `${isFav ? 1 : 0}|${photo.hiddenByClient ? 1 : 0}|${selectMode ? 1 : 0}|${isSelectedForDl ? 1 : 0}|${note}`;
    if (controls.rendered === rendered) return;
    controls.rendered = rendered;

    const { badge, noteBadge, selectBadge, favBtn, hideBtn } = controls;
    tile.dataset.hiddenClient = photo.hiddenByClient ? "1" : "0";
    tile.classList.toggle("ring-2", isSelectedForDl);
    tile.classList.toggle("ring-[var(--color-accent)]", isSelectedForDl);

    if (badge) {
      badge.hidden = !isPhotoInHiddenTab(photo);
      badge.textContent = photo.hiddenByPhotographer
        ? "Hidden (Admin)"
        : "Hidden from guests";
    }

    if (noteBadge) {
      const showNote = Boolean(note) && !isPhotoInHiddenTab(photo);
      noteBadge.hidden = !showNote;
      noteBadge.textContent = note;
      noteBadge.title = note;
    }

    if (selectBadge) {
      selectBadge.hidden = !selectMode;
      selectBadge.textContent = isSelectedForDl ? "✓" : "";
      selectBadge.className = isSelectedForDl
        ? "pointer-events-none absolute right-2 top-2 flex size-6 items-center justify-center rounded-full border-2 border-white bg-[var(--color-accent)] text-xs font-bold text-white shadow-sm"
        : "pointer-events-none absolute right-2 top-2 flex size-6 items-center justify-center rounded-full border-2 border-white bg-black/50 text-xs font-bold text-white shadow-sm backdrop-blur-xs";
    }

    if (favBtn) {
      favBtn.setAttribute("aria-pressed", isFav ? "true" : "false");
      favBtn.setAttribute(
        "aria-label",
        isFav ? "Remove from Favorites" : "Add to Favorites",
      );
    }

    if (hideBtn) {
      hideBtn.setAttribute("aria-pressed", photo.hiddenByClient ? "true" : "false");
      const label = photo.hiddenByClient
        ? "Unhide photo for guests"
        : "Hide photo from guests";
      hideBtn.setAttribute("aria-label", label);
      hideBtn.title = label;
      hideBtn.innerHTML = photo.hiddenByClient ? EYE_PATH : EYE_OFF_PATH;
    }
  }

  function renderGridAndCounts(): void {
    const favSet = getActiveFavoriteSet();
    let mainCount = 0;
    let hiddenCount = 0;
    const sceneCounts = new Map<string, number>();

    let visibleInActiveTab = 0;
    for (const photo of state.photos) {
      if (isPhotoInHiddenTab(photo)) {
        hiddenCount += 1;
      } else {
        mainCount += 1;
        if (photo.sceneId) {
          sceneCounts.set(photo.sceneId, (sceneCounts.get(photo.sceneId) ?? 0) + 1);
        }
      }

      const show = matchesTab(photo, activeTab, favSet);
      const tile = tileMap.get(photo.id);
      if (tile) {
        if (tile.hidden === show) tile.hidden = !show;
        updateTileControls(photo, favSet);
      }
      if (show) visibleInActiveTab += 1;
    }

    setText(countAllEl, String(isPaginated ? totalMainCount : mainCount));
    setText(countFavEl, String(favSet.size));
    setText(countHiddenEl, String(isPaginated ? totalHiddenCount : hiddenCount));

    sceneCountEls.forEach((el) => {
      const sid = el.dataset.countScene;
      if (sid) {
        const count = isPaginated
          ? (sceneTotalCounts.get(sid) ?? 0)
          : (sceneCounts.get(sid) ?? 0);
        setText(el, String(count));
      }
    });

    tabButtons.forEach((btn) => {
      const isSelected = btn.dataset.filterTab === activeTab ? "true" : "false";
      if (btn.getAttribute("aria-selected") !== isSelected) {
        btn.setAttribute("aria-selected", isSelected);
      }
    });

    if (hiddenBanner) hiddenBanner.hidden = activeTab !== "hidden";
    if (favoritesBanner) favoritesBanner.hidden = activeTab !== "favorites";
    photoGrid?.toggleAttribute("data-favorites-view", activeTab === "favorites");
    setText(activeListTitleEl, getActiveList()?.name ?? "Favorites");

    if (emptyState) {
      emptyState.hidden = visibleInActiveTab > 0 || loadingPhotos;
      if (visibleInActiveTab === 0 && !loadingPhotos && emptyTitle && emptyBody) {
        if (activeTab === "favorites") {
          emptyTitle.textContent = "No favorites in this list yet";
          emptyBody.textContent =
            "Tap the heart icon on any photo to save it to this list.";
        } else if (activeTab === "hidden") {
          emptyTitle.textContent = "No hidden photos";
          emptyBody.textContent =
            "Any photos you hide from guests will appear here so you can review or unhide them anytime.";
        } else {
          emptyTitle.textContent = "No photos in this section";
          emptyBody.textContent = "Try switching to All photos above.";
        }
      }
    }

    updatePaginationUi(visibleInActiveTab);
    updateFavoritesSelect();
    if (lightboxPhotoId) {
      renderLightbox();
    }
  }

  // --- Lightbox ---
  let preloadedAroundId: string | null = null;
  let lightboxLoadSeq = 0;
  const preloadedWebImages = new Map<string, HTMLImageElement>();
  const MAX_PRELOADED_WEB_IMAGES = 16;

  function preloadImage(photoId: string | undefined): void {
    if (!photoId) return;
    const photo = photoMap.get(photoId);
    if (!photo) return;
    const url = photoWebUrl(photo);
    const existing = preloadedWebImages.get(photoId);
    if (existing && existing.src === url) {
      // Refresh LRU position.
      preloadedWebImages.delete(photoId);
      preloadedWebImages.set(photoId, existing);
      return;
    }
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    preloadedWebImages.set(photoId, img);
    if (preloadedWebImages.size > MAX_PRELOADED_WEB_IMAGES) {
      const oldestKey = preloadedWebImages.keys().next().value;
      if (oldestKey) preloadedWebImages.delete(oldestKey);
    }
  }

  // --- Batched Lightbox Photo-View Analytics ---
  const trackAnalytics = Boolean(state.trackAnalytics);
  const reportedPhotoViews = new Set<string>();
  const pendingPhotoViews = new Set<string>();
  let dwellTimer: number | null = null;
  let flushTimer: number | null = null;

  function flushPendingPhotoViews(useBeacon = false): void {
    if (!trackAnalytics || pendingPhotoViews.size === 0) return;
    const batch = Array.from(pendingPhotoViews);
    pendingPhotoViews.clear();
    if (flushTimer !== null) {
      window.clearTimeout(flushTimer);
      flushTimer = null;
    }

    const endpoint = `${apiBase}/analytics/view`;
    const payload = JSON.stringify({ photoIds: batch });

    if (useBeacon && typeof navigator.sendBeacon === "function") {
      try {
        const blob = new Blob([payload], { type: "application/json" });
        if (navigator.sendBeacon(endpoint, blob)) return;
      } catch {
        // Fallback to keepalive fetch below.
      }
    }

    void fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      keepalive: true,
    }).catch(() => {});
  }

  function schedulePhotoViewTrack(photoId: string): void {
    if (!trackAnalytics || !photoId || reportedPhotoViews.has(photoId)) return;
    if (dwellTimer !== null) {
      window.clearTimeout(dwellTimer);
      dwellTimer = null;
    }
    // Brief dwell debounce (400ms) so rapidly arrowing past frames doesn't count skipped photos.
    dwellTimer = window.setTimeout(() => {
      dwellTimer = null;
      if (lightboxPhotoId !== photoId || reportedPhotoViews.has(photoId)) return;
      reportedPhotoViews.add(photoId);
      pendingPhotoViews.add(photoId);
      if (pendingPhotoViews.size >= 20) {
        flushPendingPhotoViews(false);
      } else if (flushTimer === null) {
        flushTimer = window.setTimeout(() => {
          flushTimer = null;
          flushPendingPhotoViews(false);
        }, 6000);
      }
    }, 400);
  }

  function renderLightbox(): void {
    if (!lightbox || !lightboxPhotoId) return;
    const list = getFilteredPhotos();
    const idx = list.findIndex((p) => p.id === lightboxPhotoId);
    const photo = idx >= 0 ? list[idx]! : photoMap.get(lightboxPhotoId);
    if (!photo) {
      closeLightbox();
      return;
    }

    const webUrl = photoWebUrl(photo);
    if (lbImg && lbImg.dataset.loadedId !== photo.id) {
      lbImg.dataset.loadedId = photo.id;
      lbImg.alt = photo.alt;
      const loadSeq = ++lightboxLoadSeq;
      const preloaded = preloadedWebImages.get(photo.id);
      if (preloaded && preloaded.complete && preloaded.naturalWidth > 0) {
        lbImg.src = webUrl;
      } else {
        // Show the already-cached thumbnail immediately while high-res web JPEG decodes.
        lbImg.src = photoThumbUrl(photo);
        const hiRes = preloaded ?? new Image();
        if (!preloaded) {
          hiRes.decoding = "async";
          hiRes.src = webUrl;
          preloadedWebImages.set(photo.id, hiRes);
        }
        const applyHiRes = () => {
          if (loadSeq !== lightboxLoadSeq || lightboxPhotoId !== photo.id) return;
          if (lbImg) lbImg.src = webUrl;
        };
        if (typeof hiRes.decode === "function") {
          hiRes.decode().then(applyHiRes, applyHiRes);
        } else {
          hiRes.onload = applyHiRes;
          hiRes.onerror = applyHiRes;
        }
      }
    }

    if (lbFilename) lbFilename.textContent = photo.filename;
    if (lbCounter) {
      const total = isPaginated ? Math.max(list.length, totalInActiveTab) : list.length;
      lbCounter.textContent =
        idx >= 0 ? `${idx + 1} / ${total}` : "1 / 1";
    }
    if (lbScene) {
      lbScene.textContent = photo.sceneName ? ` · ${photo.sceneName}` : "";
    }

    if (lbPrev) lbPrev.hidden = list.length <= 1;
    if (lbNext) lbNext.hidden = list.length <= 1;

    const favSet = getActiveFavoriteSet();
    const isFav = favSet.has(photo.id);
    const pressed = isFav ? "true" : "false";
    if (lbFavBtn && lbFavBtn.getAttribute("aria-pressed") !== pressed) {
      lbFavBtn.setAttribute("aria-pressed", pressed);
      lbFavBtn.className = isFav
        ? "inline-flex min-h-10 items-center gap-2 rounded-full bg-rose-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-rose-500"
        : "inline-flex min-h-10 items-center gap-2 rounded-full border border-white/20 bg-white/10 px-4 py-2 text-xs font-semibold text-white transition hover:bg-white/20";
      lbFavBtn
        .querySelector("svg")
        ?.setAttribute("fill", isFav ? "currentColor" : "none");
    }
    const listName = getActiveList()?.name ?? "Favorites";
    setText(lbFavLabel, isFav ? `Saved in ${listName}` : `Favorite`);

    if (lbHideBtn) {
      lbHideBtn.hidden = !state.canHide || photo.hiddenByPhotographer;
      lbHideBtn.setAttribute(
        "aria-pressed",
        photo.hiddenByClient ? "true" : "false",
      );
      const svg = lbHideBtn.querySelector("svg");
      if (svg) svg.outerHTML = photo.hiddenByClient ? EYE_PATH : EYE_OFF_PATH;
    }
    if (lbHideLabel) {
      lbHideLabel.textContent = photo.hiddenByClient
        ? "Unhide for guests"
        : "Hide from guests";
    }

    if (lbDlWeb) {
      lbDlWeb.href = `/media/${state.galleryId}/${photo.id}/web?download=1`;
    }

    if (lbNoteInput && document.activeElement !== lbNoteInput) {
      lbNoteInput.value = getActiveFavoriteNote(photo.id);
    }
    if (lbNoteStatus) {
      lbNoteStatus.hidden = true;
      lbNoteStatus.textContent = "";
    }

    // Preload adjacent web-res images for instant next/prev navigation.
    if (idx >= 0 && list.length > 1 && preloadedAroundId !== photo.id) {
      preloadedAroundId = photo.id;
      const nextIdx = (idx + 1) % list.length;
      const prevIdx = (idx - 1 + list.length) % list.length;
      preloadImage(list[nextIdx]?.id);
      preloadImage(list[prevIdx]?.id);
    }

    // Auto-load next page when navigating near the end of loaded photos in a large gallery.
    if (isPaginated && hasMorePhotos && !loadingPhotos && idx >= list.length - 5) {
      void fetchPhotosPage({ replace: false });
    }

    schedulePhotoViewTrack(photo.id);
  }

  function openLightbox(photoId: string): void {
    if (!lightbox) return;
    lastFocusedEl = document.activeElement as HTMLElement | null;
    lightboxPhotoId = photoId;
    lightbox.hidden = false;
    document.body.style.overflow = "hidden";
    renderLightbox();
    lbClose?.focus();
  }

  function closeLightbox(): void {
    if (!lightbox) return;
    if (dwellTimer !== null) {
      window.clearTimeout(dwellTimer);
      dwellTimer = null;
    }
    flushPendingPhotoViews(false);
    lightboxPhotoId = null;
    preloadedAroundId = null;
    lightbox.hidden = true;
    document.body.style.overflow = "";
    lastFocusedEl?.focus();
  }

  function stepLightbox(delta: number): void {
    if (!lightboxPhotoId) return;
    const list = getFilteredPhotos();
    if (list.length <= 1) return;
    const idx = list.findIndex((p) => p.id === lightboxPhotoId);
    const nextIdx =
      idx < 0 ? 0 : (idx + delta + list.length) % list.length;
    lightboxPhotoId = list[nextIdx]!.id;
    renderLightbox();
  }

  // --- Modals ---
  function closeAllModals(): void {
    if (newListModal) newListModal.hidden = true;
    if (guestEmailModal) guestEmailModal.hidden = true;
    if (pinModal) pinModal.hidden = true;
    if (downloadModal) downloadModal.hidden = true;
  }

  function openPinModal(afterVerify: () => void): void {
    pendingPinAction = afterVerify;
    if (pinError) {
      pinError.hidden = true;
      pinError.textContent = "";
    }
    if (pinModal) {
      pinModal.hidden = false;
      pinModal.querySelector<HTMLInputElement>("input")?.focus();
    }
  }

  function updateDownloadSizeButtons(): void {
    dlSizeButtons.forEach((btn) => {
      const isSelected = btn.dataset.dlSize === selectedDownloadSize;
      btn.setAttribute("aria-pressed", isSelected ? "true" : "false");
      btn.className = isSelected
        ? "flex flex-col items-start rounded-xl border-2 border-[var(--color-accent)] bg-[var(--color-paper)] px-3.5 py-2.5 text-left transition"
        : "flex flex-col items-start rounded-xl border border-[var(--color-line)] bg-[var(--color-paper)] px-3.5 py-2.5 text-left transition hover:border-[var(--color-ink-muted)]";
    });
    if (dlPinBadge) {
      dlPinBadge.hidden = !state.requiresDownloadPin;
    }
  }

  function populateDownloadScopeOptions(preferredValue: string): void {
    if (!dlScopeSelect) return;
    dlScopeSelect.innerHTML = "";

    const allOpt = document.createElement("option");
    allOpt.value = "gallery";
    allOpt.textContent = "Full Gallery (all visible photos)";
    dlScopeSelect.appendChild(allOpt);

    if (selectedDownloadIds.size > 0) {
      const selOpt = document.createElement("option");
      selOpt.value = "selection";
      selOpt.textContent = `Selected photos (${selectedDownloadIds.size})`;
      dlScopeSelect.appendChild(selOpt);
    }

    const sectionSingular = state.sectionLabel?.singular?.trim() || "Folder";
    for (const scene of state.scenes ?? []) {
      const opt = document.createElement("option");
      opt.value = `scene:${scene.id}`;
      opt.textContent = `${sectionSingular}: ${scene.name}`;
      dlScopeSelect.appendChild(opt);
    }

    for (const list of state.favoriteLists) {
      if (list.photoIds.length === 0) continue;
      const opt = document.createElement("option");
      opt.value = `favorites:${list.id}`;
      opt.textContent = `Favorites: ${list.name} (${list.photoIds.length})`;
      dlScopeSelect.appendChild(opt);
    }

    const exists = Array.from(dlScopeSelect.options).some(
      (opt) => opt.value === preferredValue,
    );
    dlScopeSelect.value = exists ? preferredValue : "gallery";
  }

  async function refreshDownloadManifest(): Promise<void> {
    if (!downloadModal || !dlScopeSelect || !dlStatusEl || !dlPartsEl) return;
    const seq = ++manifestRequestSeq;

    dlStatusEl.textContent = "Calculating archive size…";
    if (dlErrorEl) {
      dlErrorEl.hidden = true;
      dlErrorEl.textContent = "";
    }
    dlPartsEl.innerHTML = "";

    // The archive is built server-side, so let pending favorite saves land first.
    if (favoriteSync.hasPending()) {
      await favoriteSync.settled();
      if (seq !== manifestRequestSeq) return;
    }
    const favoritesPrefix = "favorites:";
    let scopeVal = dlScopeSelect.value || "gallery";
    if (scopeVal.startsWith(favoritesPrefix)) {
      scopeVal =
        favoritesPrefix +
        favoriteSync.resolveListId(scopeVal.slice(favoritesPrefix.length));
    }
    populateDownloadScopeOptions(scopeVal);
    scopeVal = dlScopeSelect.value || "gallery";

    const params = new URLSearchParams();
    params.set("size", selectedDownloadSize);
    const isSelectionScope = scopeVal === "selection" && selectedDownloadIds.size > 0;
    const selectionList = isSelectionScope ? Array.from(selectedDownloadIds) : [];
    if (scopeVal.startsWith("scene:")) {
      params.set("sceneId", scopeVal.slice("scene:".length));
    } else if (scopeVal.startsWith(favoritesPrefix)) {
      params.set("listId", scopeVal.slice(favoritesPrefix.length));
    }

    try {
      const res = isSelectionScope
        ? await fetch(`${apiBase}/download/manifest`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify({
              size: selectedDownloadSize,
              photoIds: selectionList,
            }),
          })
        : await fetch(`${apiBase}/download/manifest?${params.toString()}`, {
            headers: { Accept: "application/json" },
          });
      if (seq !== manifestRequestSeq) return;

      if (!res.ok) {
        dlStatusEl.textContent = "";
        if (dlErrorEl) {
          dlErrorEl.hidden = false;
          dlErrorEl.textContent =
            res.status === 403
              ? "This download option isn't enabled for your account."
              : "Could not load download details. Please try again.";
        }
        return;
      }

      const data = (await res.json()) as DownloadManifestResponse;
      if (seq !== manifestRequestSeq) return;

      if (data.photoCount === 0 || data.parts.length === 0) {
        dlStatusEl.textContent = "There are no downloadable photos in this selection yet.";
        return;
      }

      const photoLabel = data.photoCount === 1 ? "photo" : "photos";
      const sizeLabel = formatBytesClient(data.totalZipBytes);

      if (data.totalParts === 1) {
        const part = data.parts[0]!;
        dlStatusEl.textContent = `${data.photoCount.toLocaleString()} ${photoLabel} · ${sizeLabel} ZIP`;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-primary w-full text-sm";
        btn.textContent =
          data.requiresPin && state.requiresDownloadPin
            ? `Enter PIN & Download ZIP (${sizeLabel})`
            : `Download ZIP (${sizeLabel})`;
        btn.addEventListener("click", () => {
          triggerZipPartDownload(part, data.size === "full", selectionList, btn);
        });
        dlPartsEl.appendChild(btn);
      } else {
        dlStatusEl.textContent = `${data.photoCount.toLocaleString()} ${photoLabel} · ${sizeLabel} total — split into ${data.totalParts} parts for reliable downloading:`;
        for (const part of data.parts) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className =
            "flex w-full items-center justify-between gap-2 rounded-lg border border-[var(--color-line)] bg-[var(--color-paper-elevated)] px-3.5 py-2.5 text-left text-sm font-semibold text-[var(--color-ink)] transition hover:border-[var(--color-accent)]";
          const left = document.createElement("span");
          left.textContent = `Part ${part.partNumber} of ${part.totalParts} (${part.photoCount} photos)`;
          const right = document.createElement("span");
          right.className = "text-xs font-semibold text-[var(--color-accent)]";
          right.textContent = formatBytesClient(part.zipBytes);
          btn.appendChild(left);
          btn.appendChild(right);
          btn.addEventListener("click", () => {
            triggerZipPartDownload(part, data.size === "full", selectionList, btn, right);
          });
          dlPartsEl.appendChild(btn);
        }
      }
    } catch {
      if (seq !== manifestRequestSeq) return;
      dlStatusEl.textContent = "";
      if (dlErrorEl) {
        dlErrorEl.hidden = false;
        dlErrorEl.textContent = "Network error while checking download size.";
      }
    }
  }

  function triggerZipPartDownload(
    part: DownloadManifestPart,
    isFullRes: boolean,
    selectionIds: string[],
    buttonEl: HTMLButtonElement,
    statusBadgeEl?: HTMLElement,
  ): void {
    const run = () => {
      if (part.usePost && selectionIds.length > 0) {
        triggerPostFileDownload(`${apiBase}/download`, {
          size: isFullRes ? "full" : "web",
          photoIds: selectionIds.join(","),
          part: String(part.partNumber),
        });
      } else {
        triggerFileDownload(part.url);
      }
      if (statusBadgeEl) {
        statusBadgeEl.textContent = "Downloading…";
      } else {
        buttonEl.textContent = "Download started";
      }
    };

    if (isFullRes && state.requiresDownloadPin) {
      openPinModal(() => {
        updateDownloadSizeButtons();
        run();
        void refreshDownloadManifest();
      });
      return;
    }

    run();
  }

  function openDownloadModal(preset: string): void {
    if (!downloadModal) return;
    let preferredScope = "gallery";
    if (preset === "selection" && selectedDownloadIds.size > 0) {
      preferredScope = "selection";
    } else if (preset === "favorites") {
      const list = getActiveList();
      if (list && list.photoIds.length > 0) {
        preferredScope = `favorites:${list.id}`;
      }
    } else if (preset === "current") {
      if (activeTab.startsWith("scene:")) {
        preferredScope = activeTab;
      } else if (activeTab === "favorites") {
        const list = getActiveList();
        if (list && list.photoIds.length > 0) {
          preferredScope = `favorites:${list.id}`;
        }
      }
    } else if (preset.startsWith("scene:") || preset.startsWith("favorites:")) {
      preferredScope = preset;
    }

    populateDownloadScopeOptions(preferredScope);
    updateDownloadSizeButtons();
    downloadModal.hidden = false;
    dlScopeSelect?.focus();
    void refreshDownloadManifest();
  }

  function openGuestEmailModal(afterAction: () => Promise<void>): void {
    pendingAfterEmailAction = afterAction;
    if (guestEmailError) {
      guestEmailError.hidden = true;
      guestEmailError.textContent = "";
    }
    if (guestEmailModal) {
      guestEmailModal.hidden = false;
      guestEmailModal.querySelector<HTMLInputElement>("input")?.focus();
    }
  }

  function openNewListModal(): void {
    if (state.requiresEmailForFavorites) {
      openGuestEmailModal(async () => {
        openNewListModal();
      });
      return;
    }
    if (newListError) {
      newListError.hidden = true;
      newListError.textContent = "";
    }
    if (newListModal) {
      newListModal.hidden = false;
      newListModal.querySelector<HTMLInputElement>("input")?.focus();
    }
  }

  function startDownload(photoId: string, preferFullRes: boolean): void {
    if (preferFullRes && state.allowFullResDownload) {
      if (state.requiresDownloadPin) {
        openPinModal(() => {
          triggerFileDownload(
            `/media/${state.galleryId}/${photoId}/full?download=1`,
          );
        });
        return;
      }
      triggerFileDownload(
        `/media/${state.galleryId}/${photoId}/full?download=1`,
      );
      return;
    }
    if (state.allowWebDownload) {
      triggerFileDownload(`/media/${state.galleryId}/${photoId}/web?download=1`);
    }
  }

  // --- Server Actions ---
  let favoritesErrorTimer: number | undefined;
  function showFavoritesError(message: string): void {
    if (!favoritesError) return;
    favoritesError.textContent = message;
    favoritesError.hidden = false;
    window.clearTimeout(favoritesErrorTimer);
    favoritesErrorTimer = window.setTimeout(() => {
      favoritesError.hidden = true;
    }, 4000);
  }

  async function saveFavorite(
    request: FavoriteSaveRequest,
  ): Promise<FavoriteSaveResult> {
    const res = await fetch(`${apiBase}/favorites/toggle`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(request),
      // Let the save finish even if the visitor leaves the page right away.
      keepalive: true,
    });

    if (res.status === 401) return { status: "unauthorized" };
    if (!res.ok) return { status: "error" };

    const data = (await res.json()) as {
      ok?: boolean;
      list?: { id: string; name: string };
      favorited?: boolean;
    };
    if (!data.ok || !data.list) return { status: "error" };

    return {
      status: "saved",
      list: data.list,
      favorited: Boolean(data.favorited),
    };
  }

  function retryFavoriteAfterEmail(
    photoId: string,
    favorited: boolean,
    listId?: string,
  ): void {
    openGuestEmailModal(async () => {
      const previous = state.favoriteLists.find((l) => l.id === listId);
      if (previous) activeListId = previous.id;
      setFavorite(photoId, favorited);
    });
  }

  const favoriteSync = createFavoriteSync({
    save: saveFavorite,
    onChange: renderGridAndCounts,
    onListCreated: (list, provisionalId) => {
      if (activeListId === provisionalId) activeListId = list.id;
    },
    onListDiscarded: (list) => {
      state.favoriteLists = state.favoriteLists.filter((l) => l !== list);
      if (activeListId === list.id) {
        activeListId = state.favoriteLists[0]?.id ?? null;
      }
      renderGridAndCounts();
    },
    onFailure: ({ list, photoId, favorited, reason }) => {
      if (reason === "unauthorized") {
        state.requiresEmailForFavorites = true;
        retryFavoriteAfterEmail(photoId, favorited, list.id);
        return;
      }
      showFavoritesError("Couldn't save that favorite. Please try again.");
    },
  });

  function setFavorite(photoId: string, favorited: boolean): void {
    let list = getActiveList();
    if (!list) {
      if (!favorited) return;
      list = favoriteSync.createProvisionalList();
      state.favoriteLists.push(list);
      activeListId = list.id;
    }
    favoriteSync.set(list, photoId, favorited);
    if (activeTab === "favorites") {
      renderGridAndCounts();
      return;
    }
    // Fast O(1) UI update when hearting outside the Favorites tab.
    const favSet = getActiveFavoriteSet();
    const photo = photoMap.get(photoId);
    if (photo) {
      updateTileControls(photo, favSet);
    }
    setText(countFavEl, String(favSet.size));
    updateFavoritesSelect();
    if (lightboxPhotoId === photoId) {
      renderLightbox();
    }
  }

  function toggleFavorite(photoId: string): void {
    const favorited = !getActiveList()?.photoIds.includes(photoId);
    if (state.requiresEmailForFavorites) {
      retryFavoriteAfterEmail(photoId, favorited, getActiveList()?.id);
      return;
    }
    setFavorite(photoId, favorited);
  }

  async function toggleHidePhoto(photoId: string): Promise<void> {
    if (!state.canHide) return;
    const photo = photoMap.get(photoId);
    if (!photo || photo.hiddenByPhotographer) return;

    const nextHidden = !photo.hiddenByClient;
    const res = await fetch(
      `${apiBase}/photos/${encodeURIComponent(photoId)}/hide`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ hidden: nextHidden }),
      },
    );
    if (!res.ok) return;

    const data = (await res.json()) as {
      ok?: boolean;
      hiddenByClient?: boolean;
    };
    if (!data.ok || typeof data.hiddenByClient !== "boolean") return;

    const wasHidden = isPhotoInHiddenTab(photo);
    photo.hiddenByClient = data.hiddenByClient;
    const isNowHidden = isPhotoInHiddenTab(photo);
    if (isPaginated && wasHidden !== isNowHidden) {
      const delta = isNowHidden ? 1 : -1;
      totalHiddenCount = Math.max(0, totalHiddenCount + delta);
      totalMainCount = Math.max(0, totalMainCount - delta);
      if (photo.sceneId) {
        sceneTotalCounts.set(
          photo.sceneId,
          Math.max(0, (sceneTotalCounts.get(photo.sceneId) ?? 0) - delta),
        );
      }
      if (activeTab === "hidden") {
        totalInActiveTab = Math.max(0, totalInActiveTab + delta);
      } else if (activeTab !== "favorites") {
        totalInActiveTab = Math.max(0, totalInActiveTab - delta);
      }
    }

    // If hiding from the lightbox while in a tab that no longer contains this photo, advance smoothly.
    if (lightboxPhotoId === photoId) {
      const remaining = getFilteredPhotos();
      if (!remaining.some((p) => p.id === photoId)) {
        if (remaining.length > 0) {
          lightboxPhotoId = remaining[0]!.id;
        } else {
          closeLightbox();
        }
      }
    }

    renderGridAndCounts();
  }

  async function saveFavoriteNote(photoId: string, rawNote: string): Promise<void> {
    if (state.requiresEmailForFavorites) {
      openGuestEmailModal(async () => {
        await saveFavoriteNote(photoId, rawNote);
      });
      return;
    }

    if (favoriteSync.hasPending()) {
      await favoriteSync.settled();
    }

    const activeList = getActiveList();
    if (lbNoteSaveBtn) lbNoteSaveBtn.disabled = true;

    try {
      const res = await fetch(`${apiBase}/favorites/note`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          photoId,
          listId: activeList ? favoriteSync.resolveListId(activeList.id) : undefined,
          note: rawNote,
        }),
      });

      if (res.status === 401) {
        state.requiresEmailForFavorites = true;
        openGuestEmailModal(async () => {
          await saveFavoriteNote(photoId, rawNote);
        });
        return;
      }

      if (!res.ok) {
        showFavoritesError("Couldn't save that note. Please try again.");
        return;
      }

      const data = (await res.json()) as {
        ok?: boolean;
        list?: { id: string; name: string } | null;
        favorited?: boolean;
        note?: string | null;
      };
      if (!data.ok) return;

      if (data.list) {
        let target = state.favoriteLists.find((l) => l.id === data.list!.id);
        if (!target) {
          target = {
            id: data.list.id,
            name: data.list.name,
            photoIds: [],
            notes: {},
          };
          state.favoriteLists.push(target);
        }
        activeListId = target.id;
        if (data.favorited && !target.photoIds.includes(photoId)) {
          target.photoIds.push(photoId);
        }
        if (!target.notes) target.notes = {};
        if (data.note) {
          target.notes[photoId] = data.note;
        } else {
          delete target.notes[photoId];
        }
      }

      renderGridAndCounts();
      if (lbNoteInput && lightboxPhotoId === photoId) {
        lbNoteInput.value = data.note ?? "";
      }
      if (lbNoteStatus) {
        lbNoteStatus.hidden = false;
        lbNoteStatus.textContent = data.note ? "Note saved" : "Note cleared";
      }
    } catch {
      showFavoritesError("Network error saving note. Please try again.");
    } finally {
      if (lbNoteSaveBtn) lbNoteSaveBtn.disabled = false;
    }
  }

  // --- Event Listeners ---
  selectModeToggle?.addEventListener("click", () => {
    setSelectMode(!selectMode);
  });

  selectDoneBtn?.addEventListener("click", () => {
    setSelectMode(false);
  });

  selectClearBtn?.addEventListener("click", () => {
    selectedDownloadIds.clear();
    syncSelectionBar();
    renderGridAndCounts();
  });

  selectVisibleBtn?.addEventListener("click", () => {
    for (const photo of getFilteredPhotos()) {
      selectedDownloadIds.add(photo.id);
    }
    syncSelectionBar();
    renderGridAndCounts();
  });

  downloadSelectedBtn?.addEventListener("click", () => {
    if (selectedDownloadIds.size === 0) return;
    openDownloadModal("selection");
  });

  lbNoteForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!lightboxPhotoId || !lbNoteInput) return;
    void saveFavoriteNote(lightboxPhotoId, lbNoteInput.value);
  });
  loadMoreBtn?.addEventListener("click", () => {
    void fetchPhotosPage({ replace: false });
  });

  if (isPaginated && gridSentinel && typeof IntersectionObserver !== "undefined") {
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting) && hasMorePhotos && !loadingPhotos) {
          void fetchPhotosPage({ replace: false });
        }
      },
      { rootMargin: "480px 0px" },
    );
    observer.observe(gridSentinel);
  }

  tabButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.filterTab;
      if (!next) return;
      activeTab = next;
      if (isPaginated) {
        void fetchPhotosPage({ replace: true });
      } else {
        renderGridAndCounts();
      }
    });
  });

  favoritesSelect?.addEventListener("change", () => {
    activeListId = favoritesSelect.value || null;
    if (isPaginated && activeTab === "favorites") {
      void fetchPhotosPage({ replace: true });
    } else {
      renderGridAndCounts();
    }
  });

  sortSelect?.addEventListener("change", () => {
    applyPhotoSort(parseGallerySortMode(sortSelect.value), true);
  });

  newListBtn?.addEventListener("click", () => {
    openNewListModal();
  });

  dlScopeSelect?.addEventListener("change", () => {
    void refreshDownloadManifest();
  });

  dlSizeButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.dlSize;
      if (next !== "web" && next !== "full") return;
      selectedDownloadSize = next;
      updateDownloadSizeButtons();
      void refreshDownloadManifest();
    });
  });

  root.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;

    const openDlModalBtn = target.closest<HTMLElement>(
      "[data-open-download-modal]",
    );
    if (openDlModalBtn) {
      openDownloadModal(openDlModalBtn.dataset.openDownloadModal || "gallery");
      return;
    }

    const closeModalBtn = target.closest<HTMLElement>("[data-close-modal]");
    if (closeModalBtn) {
      const dialog = closeModalBtn.closest<HTMLElement>('[role="dialog"]');
      if (dialog) {
        dialog.hidden = true;
      } else {
        closeAllModals();
      }
      return;
    }

    const favBtn = target.closest<HTMLButtonElement>("[data-fav-toggle]");
    if (favBtn?.dataset.favToggle) {
      event.stopPropagation();
      toggleFavorite(favBtn.dataset.favToggle);
      return;
    }

    const hideBtn = target.closest<HTMLButtonElement>("[data-hide-toggle]");
    if (hideBtn?.dataset.hideToggle) {
      event.stopPropagation();
      void toggleHidePhoto(hideBtn.dataset.hideToggle);
      return;
    }

    const dlBtn = target.closest<HTMLButtonElement>("[data-quick-download]");
    if (dlBtn?.dataset.quickDownload) {
      event.stopPropagation();
      startDownload(
        dlBtn.dataset.quickDownload,
        state.allowFullResDownload && !state.requiresDownloadPin,
      );
      return;
    }

    const openBtn = target.closest<HTMLElement>("[data-open-lightbox]");
    if (openBtn?.dataset.openLightbox) {
      if (selectMode) {
        event.preventDefault();
        toggleDownloadSelection(openBtn.dataset.openLightbox);
      } else {
        openLightbox(openBtn.dataset.openLightbox);
      }
    }
  });

  lbClose?.addEventListener("click", closeLightbox);
  lbPrev?.addEventListener("click", () => stepLightbox(-1));
  lbNext?.addEventListener("click", () => stepLightbox(1));
  lbFavBtn?.addEventListener("click", () => {
    if (lightboxPhotoId) toggleFavorite(lightboxPhotoId);
  });
  lbHideBtn?.addEventListener("click", () => {
    if (lightboxPhotoId) void toggleHidePhoto(lightboxPhotoId);
  });
  lbDlFull?.addEventListener("click", () => {
    if (lightboxPhotoId) startDownload(lightboxPhotoId, true);
  });

  lightbox?.addEventListener("click", (event) => {
    if (event.target === lbStage) {
      closeLightbox();
    }
  });

  // Touch swipe navigation in Lightbox
  let touchStartX = 0;
  let touchStartY = 0;
  lbStage?.addEventListener(
    "touchstart",
    (event) => {
      if (event.touches.length !== 1) return;
      touchStartX = event.touches[0]!.clientX;
      touchStartY = event.touches[0]!.clientY;
    },
    { passive: true },
  );
  lbStage?.addEventListener(
    "touchend",
    (event) => {
      if (event.changedTouches.length !== 1) return;
      const dx = event.changedTouches[0]!.clientX - touchStartX;
      const dy = event.changedTouches[0]!.clientY - touchStartY;
      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        stepLightbox(dx < 0 ? 1 : -1);
      } else if (dy > 95 && Math.abs(dy) > Math.abs(dx) * 1.4) {
        closeLightbox();
      }
    },
    { passive: true },
  );

  // Keyboard shortcuts
  document.addEventListener("keydown", (event) => {
    const tag = (event.target as HTMLElement | null)?.tagName;
    const isTyping =
      tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";

    if (event.key === "Escape") {
      if (
        (newListModal && !newListModal.hidden) ||
        (guestEmailModal && !guestEmailModal.hidden) ||
        (pinModal && !pinModal.hidden) ||
        (downloadModal && !downloadModal.hidden)
      ) {
        closeAllModals();
        return;
      }
      if (lightboxPhotoId) {
        closeLightbox();
      }
      return;
    }

    if (isTyping || !lightboxPhotoId) return;

    if (event.key === "ArrowLeft") {
      event.preventDefault();
      stepLightbox(-1);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      stepLightbox(1);
    } else if (event.key.toLowerCase() === "f") {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      if (!event.repeat) toggleFavorite(lightboxPhotoId);
    } else if (event.key.toLowerCase() === "h" && state.canHide) {
      event.preventDefault();
      void toggleHidePhoto(lightboxPhotoId);
    }
  });

  // Form: Create named Favorites list
  newListForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const formData = new FormData(newListForm);
    const name = String(formData.get("name") ?? "").trim();
    if (!name) return;

    // A default list still being created would otherwise resolve to this new one.
    await favoriteSync.settled();

    const res = await fetch(`${apiBase}/favorites/lists`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ action: "create", name }),
    });

    if (!res.ok) {
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (newListError) {
        newListError.hidden = false;
        newListError.textContent =
          payload.error === "too_many_lists"
            ? "You've reached the maximum number of lists for this gallery."
            : "Could not create list. Please try another name.";
      }
      return;
    }

    const data = (await res.json()) as {
      ok?: boolean;
      list?: ClientFavoriteList;
    };
    if (data.ok && data.list) {
      state.favoriteLists.push(data.list);
      activeListId = data.list.id;
      newListForm.reset();
      closeAllModals();
      renderGridAndCounts();
    }
  });

  // Form: Guest email identification for Favorites on open Standard galleries
  guestEmailForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const formData = new FormData(guestEmailForm);
    const email = String(formData.get("email") ?? "").trim();
    const name = String(formData.get("name") ?? "").trim();

    const res = await fetch(`${apiBase}/access`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ email, name, intent: "identify" }),
    });

    if (!res.ok) {
      const errData = (await res.json().catch(() => null)) as {
        error?: string;
      } | null;
      if (guestEmailError) {
        guestEmailError.hidden = false;
        guestEmailError.textContent =
          errData?.error === "client_email_requires_client_link"
            ? "That email belongs to the primary client. Please open your private Client Link from the studio."
            : "Please enter a valid email address.";
      }
      return;
    }

    state.requiresEmailForFavorites = false;

    // Fetch any existing favorites lists belonging to this returning guest.
    const listsRes = await fetch(`${apiBase}/favorites/lists`, {
      headers: { Accept: "application/json" },
    });
    if (listsRes.ok) {
      const listsPayload = (await listsRes.json()) as {
        lists?: ClientFavoriteList[];
      };
      if (Array.isArray(listsPayload.lists)) {
        state.favoriteLists = listsPayload.lists;
        activeListId = state.favoriteLists[0]?.id ?? null;
      }
    }

    guestEmailForm.reset();
    closeAllModals();
    renderGridAndCounts();

    const nextAction = pendingAfterEmailAction;
    pendingAfterEmailAction = null;
    if (nextAction) {
      await nextAction();
    }
  });

  // Form: Full-res download PIN verification
  pinForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const formData = new FormData(pinForm);
    const pin = String(formData.get("pin") ?? "").trim();

    const res = await fetch(`${apiBase}/verify-pin`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ pin }),
    });

    if (!res.ok) {
      if (pinError) {
        pinError.hidden = false;
        pinError.textContent =
          res.status === 429
            ? "Too many attempts. Please wait a few minutes."
            : "Incorrect download PIN. Please try again.";
      }
      return;
    }

    state.requiresDownloadPin = false;
    updateDownloadSizeButtons();
    pinForm.reset();
    if (pinModal) pinModal.hidden = true;

    const nextAction = pendingPinAction;
    pendingPinAction = null;
    if (nextAction) {
      nextAction();
    }
  });

  if (trackAnalytics) {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        flushPendingPhotoViews(true);
      }
    });
    window.addEventListener("pagehide", () => {
      flushPendingPhotoViews(true);
    });
  }

  renderGridAndCounts();
}

initClientGallery();
