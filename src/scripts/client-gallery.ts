type ClientPhoto = {
  id: string;
  sceneId: string | null;
  sceneName: string | null;
  filename: string;
  width: number;
  height: number;
  alt: string;
  hiddenByClient: boolean;
  hiddenByPhotographer: boolean;
};

type ClientFavoriteList = {
  id: string;
  name: string;
  photoIds: string[];
};

type ClientGalleryState = {
  galleryId: string;
  slug: string;
  role: "admin" | "client" | "guest";
  canHide: boolean;
  allowWebDownload: boolean;
  allowFullResDownload: boolean;
  requiresDownloadPin: boolean;
  requiresEmailForFavorites: boolean;
  photos: ClientPhoto[];
  favoriteLists: ClientFavoriteList[];
};

const HEART_OUTLINE_PATH =
  '<svg class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>';
const HEART_FILLED_PATH =
  '<svg class="size-4" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>';
const EYE_PATH =
  '<svg class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF_PATH =
  '<svg class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/></svg>';

function triggerFileDownload(url: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = "";
  document.body.appendChild(link);
  link.click();
  link.remove();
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
  root.querySelectorAll<HTMLElement>("[data-photo-tile]").forEach((tile) => {
    const id = tile.dataset.photoTile;
    if (id) tileMap.set(id, tile);
  });

  let activeTab = "all";
  let activeListId: string | null = state.favoriteLists[0]?.id ?? null;
  let lightboxPhotoId: string | null = null;
  let lastFocusedEl: HTMLElement | null = null;
  let pendingAfterEmailAction: (() => Promise<void>) | null = null;
  let pendingFullResPhotoId: string | null = null;

  // DOM references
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

  const apiBase = `/api/g/${encodeURIComponent(state.slug)}`;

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

  function updateFavoritesSelect(): void {
    if (!favoritesSelect) return;
    favoritesSelect.innerHTML = "";
    if (state.favoriteLists.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "Favorites (0)";
      favoritesSelect.appendChild(opt);
      return;
    }

    const active = getActiveList();
    if (active) activeListId = active.id;

    for (const list of state.favoriteLists) {
      const opt = document.createElement("option");
      opt.value = list.id;
      opt.textContent = `${list.name} (${list.photoIds.length})`;
      opt.selected = list.id === activeListId;
      favoritesSelect.appendChild(opt);
    }
  }

  function updateTileControls(photo: ClientPhoto, favSet: Set<string>): void {
    const tile = tileMap.get(photo.id);
    if (!tile) return;

    tile.dataset.hiddenClient = photo.hiddenByClient ? "1" : "0";

    const badge = tile.querySelector<HTMLElement>("[data-tile-hidden-badge]");
    if (badge) {
      badge.hidden = !isPhotoInHiddenTab(photo);
      badge.textContent = photo.hiddenByPhotographer
        ? "Hidden (Admin)"
        : "Hidden from guests";
    }

    const favBtn = tile.querySelector<HTMLButtonElement>("[data-fav-toggle]");
    if (favBtn) {
      const isFav = favSet.has(photo.id);
      favBtn.setAttribute("aria-pressed", isFav ? "true" : "false");
      favBtn.setAttribute(
        "aria-label",
        isFav ? "Remove from Favorites" : "Add to Favorites",
      );
      favBtn.className = isFav
        ? "flex size-9 items-center justify-center rounded-full bg-rose-600 text-white backdrop-blur-sm transition"
        : "flex size-9 items-center justify-center rounded-full bg-black/45 text-white backdrop-blur-sm transition hover:bg-black/70";
      favBtn.innerHTML = isFav ? HEART_FILLED_PATH : HEART_OUTLINE_PATH;
    }

    const hideBtn = tile.querySelector<HTMLButtonElement>("[data-hide-toggle]");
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
        tile.hidden = !show;
        updateTileControls(photo, favSet);
      }
      if (show) visibleInActiveTab += 1;
    }

    if (countAllEl) countAllEl.textContent = String(mainCount);
    if (countFavEl) countFavEl.textContent = String(favSet.size);
    if (countHiddenEl) countHiddenEl.textContent = String(hiddenCount);

    root.querySelectorAll<HTMLElement>("[data-count-scene]").forEach((el) => {
      const sid = el.dataset.countScene;
      if (sid) el.textContent = String(sceneCounts.get(sid) ?? 0);
    });

    tabButtons.forEach((btn) => {
      const isSelected = btn.dataset.filterTab === activeTab;
      btn.setAttribute("aria-selected", isSelected ? "true" : "false");
    });

    if (hiddenBanner) hiddenBanner.hidden = activeTab !== "hidden";
    if (favoritesBanner) favoritesBanner.hidden = activeTab !== "favorites";
    if (activeListTitleEl) {
      activeListTitleEl.textContent = getActiveList()?.name ?? "Favorites";
    }

    if (emptyState) {
      emptyState.hidden = visibleInActiveTab > 0;
      if (visibleInActiveTab === 0 && emptyTitle && emptyBody) {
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

    updateFavoritesSelect();
    if (lightboxPhotoId) {
      renderLightbox();
    }
  }

  // --- Lightbox ---
  function preloadImage(photoId: string | undefined): void {
    if (!photoId) return;
    const img = new Image();
    img.src = `/media/${state.galleryId}/${photoId}/web`;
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

    const webUrl = `/media/${state.galleryId}/${photo.id}/web`;
    if (lbImg && lbImg.dataset.loadedId !== photo.id) {
      lbImg.dataset.loadedId = photo.id;
      lbImg.src = webUrl;
      lbImg.alt = photo.alt;
    }

    if (lbFilename) lbFilename.textContent = photo.filename;
    if (lbCounter) {
      lbCounter.textContent =
        idx >= 0 ? `${idx + 1} / ${list.length}` : "1 / 1";
    }
    if (lbScene) {
      lbScene.textContent = photo.sceneName ? ` · ${photo.sceneName}` : "";
    }

    if (lbPrev) lbPrev.hidden = list.length <= 1;
    if (lbNext) lbNext.hidden = list.length <= 1;

    const favSet = getActiveFavoriteSet();
    const isFav = favSet.has(photo.id);
    if (lbFavBtn) {
      lbFavBtn.setAttribute("aria-pressed", isFav ? "true" : "false");
      lbFavBtn.className = isFav
        ? "inline-flex min-h-10 items-center gap-2 rounded-full bg-rose-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-rose-500"
        : "inline-flex min-h-10 items-center gap-2 rounded-full border border-white/20 bg-white/10 px-4 py-2 text-xs font-semibold text-white transition hover:bg-white/20";
      const svg = lbFavBtn.querySelector("svg");
      if (svg) svg.outerHTML = isFav ? HEART_FILLED_PATH : HEART_OUTLINE_PATH;
    }
    if (lbFavLabel) {
      const listName = getActiveList()?.name ?? "Favorites";
      lbFavLabel.textContent = isFav ? `Saved in ${listName}` : `Favorite`;
    }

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

    // Preload adjacent web-res images for instant next/prev navigation.
    if (idx >= 0 && list.length > 1) {
      const nextIdx = (idx + 1) % list.length;
      const prevIdx = (idx - 1 + list.length) % list.length;
      preloadImage(list[nextIdx]?.id);
      preloadImage(list[prevIdx]?.id);
    }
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
    lightboxPhotoId = null;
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
        pendingFullResPhotoId = photoId;
        if (pinError) {
          pinError.hidden = true;
          pinError.textContent = "";
        }
        if (pinModal) {
          pinModal.hidden = false;
          pinModal.querySelector<HTMLInputElement>("input")?.focus();
        }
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
  async function toggleFavorite(photoId: string): Promise<void> {
    if (state.requiresEmailForFavorites) {
      openGuestEmailModal(() => toggleFavorite(photoId));
      return;
    }

    const res = await fetch(`${apiBase}/favorites/toggle`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        photoId,
        listId: getActiveList()?.id ?? undefined,
      }),
    });

    if (res.status === 401) {
      state.requiresEmailForFavorites = true;
      openGuestEmailModal(() => toggleFavorite(photoId));
      return;
    }
    if (!res.ok) return;

    const data = (await res.json()) as {
      ok?: boolean;
      list?: { id: string; name: string };
      photoId?: string;
      favorited?: boolean;
    };
    if (!data.ok || !data.list) return;

    let list = state.favoriteLists.find((l) => l.id === data.list!.id);
    if (!list) {
      list = { id: data.list.id, name: data.list.name, photoIds: [] };
      state.favoriteLists.push(list);
      activeListId = list.id;
    }

    if (data.favorited) {
      if (!list.photoIds.includes(photoId)) {
        list.photoIds.push(photoId);
      }
    } else {
      list.photoIds = list.photoIds.filter((id) => id !== photoId);
    }

    renderGridAndCounts();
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

    photo.hiddenByClient = data.hiddenByClient;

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

  // --- Event Listeners ---
  tabButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.filterTab;
      if (!next) return;
      activeTab = next;
      renderGridAndCounts();
    });
  });

  favoritesSelect?.addEventListener("change", () => {
    activeListId = favoritesSelect.value || null;
    renderGridAndCounts();
  });

  newListBtn?.addEventListener("click", () => {
    openNewListModal();
  });

  root.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;

    const closeModalBtn = target.closest<HTMLElement>("[data-close-modal]");
    if (closeModalBtn) {
      closeAllModals();
      return;
    }

    const favBtn = target.closest<HTMLButtonElement>("[data-fav-toggle]");
    if (favBtn?.dataset.favToggle) {
      event.stopPropagation();
      void toggleFavorite(favBtn.dataset.favToggle);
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
      openLightbox(openBtn.dataset.openLightbox);
    }
  });

  lbClose?.addEventListener("click", closeLightbox);
  lbPrev?.addEventListener("click", () => stepLightbox(-1));
  lbNext?.addEventListener("click", () => stepLightbox(1));
  lbFavBtn?.addEventListener("click", () => {
    if (lightboxPhotoId) void toggleFavorite(lightboxPhotoId);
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
        (pinModal && !pinModal.hidden)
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
      event.preventDefault();
      void toggleFavorite(lightboxPhotoId);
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
      if (guestEmailError) {
        guestEmailError.hidden = false;
        guestEmailError.textContent = "Please enter a valid email address.";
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
    pinForm.reset();
    closeAllModals();

    const photoId = pendingFullResPhotoId;
    pendingFullResPhotoId = null;
    if (photoId) {
      triggerFileDownload(
        `/media/${state.galleryId}/${photoId}/full?download=1`,
      );
    }
  });

  renderGridAndCounts();
}

initClientGallery();
