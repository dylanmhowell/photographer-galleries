import {
  EDITOR_CLEAN_MODE_STORAGE_KEY,
  normalizeEditorCleanMode,
  normalizeOrientationFilter,
  normalizeThumbnailFitMode,
  THUMB_FIT_STORAGE_KEY,
  type PhotoOrientationFilter,
  type ThumbnailFitMode,
} from "../lib/photo-orientation";

type EditorPhotoPageItem = {
  id: string;
  sceneId: string | null;
  sceneName: string | null;
  filename: string;
  width: number;
  height: number;
  fullBytesLabel: string;
  takenAtLabel: string | null;
  altText: string;
  hiddenByPhotographer: boolean;
  hiddenByClient: boolean;
  isCover: boolean;
  orientation: "portrait" | "landscape" | "square";
  orientationLabel: string;
  favListNames: string[];
  thumbUrl?: string;
};

const HEART_FILLED_SVG =
  '<svg class="size-3" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>';

const ORIENTATION_SVGS: Record<"portrait" | "landscape" | "square", string> = {
  portrait:
    '<svg class="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="3" width="12" height="18" rx="2"/></svg>',
  landscape:
    '<svg class="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="6" width="18" height="12" rx="2"/></svg>',
  square:
    '<svg class="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2"/></svg>',
};

function initGalleryBulkActions(): void {
  const rootEl = document.querySelector<HTMLElement>("[data-gallery-bulk-root]");
  if (!rootEl) return;
  const root: HTMLElement = rootEl;

  const galleryId = root.dataset.galleryId;
  const isDemo = root.dataset.isDemo === "1";
  const sectionSingular = root.dataset.sectionSingular || "Folder";
  const isPaginated = root.dataset.paginated === "1";
  const activeScene = root.dataset.activeScene || "all";
  const activeSort = root.dataset.activeSort || "default";
  const pageSize = Number.parseInt(root.dataset.pageSize || "60", 10) || 60;
  let totalCount = Number.parseInt(root.dataset.totalCount || "0", 10) || 0;
  let nextCursor: number | null =
    root.dataset.nextCursor && /^\d+$/.test(root.dataset.nextCursor)
      ? Number.parseInt(root.dataset.nextCursor, 10)
      : null;
  let returnToValue =
    root.dataset.returnTo || `${window.location.pathname}${window.location.search}`;
  if (!galleryId) return;

  const photoGrid = root.querySelector<HTMLElement>("[data-photo-grid]");
  if (!photoGrid) return;

  const orientationButtons = Array.from(
    root.querySelectorAll<HTMLButtonElement>("[data-orientation-filter]"),
  );
  const orientationEmpty = root.querySelector<HTMLElement>("[data-orientation-empty]");
  const orientationEmptyText = root.querySelector<HTMLElement>(
    "[data-orientation-empty-text]",
  );
  const orientationResetBtn = root.querySelector<HTMLButtonElement>(
    "[data-orientation-reset]",
  );
  const fitButtons = Array.from(
    root.querySelectorAll<HTMLButtonElement>("[data-thumb-fit-btn]"),
  );
  const cleanModeBtn = root.querySelector<HTMLButtonElement>(
    "[data-clean-mode-toggle]",
  );
  const sceneLinks = Array.from(
    root.querySelectorAll<HTMLAnchorElement>("[data-scene-filter-link]"),
  );
  const paginationWrap = root.querySelector<HTMLElement>("[data-editor-pagination]");
  const paginationStatus = root.querySelector<HTMLElement>(
    "[data-editor-pagination-status]",
  );
  const loadMoreBtn = root.querySelector<HTMLButtonElement>(
    "[data-editor-load-more]",
  );
  const sentinel = root.querySelector<HTMLElement>("[data-editor-sentinel]");

  const bulkBar = root.querySelector<HTMLElement>("[data-bulk-bar]");
  const countEl = root.querySelector<HTMLElement>("[data-bulk-count]");
  const selectAllButtons = Array.from(
    root.querySelectorAll<HTMLButtonElement>("[data-bulk-select-all]"),
  );
  const clearBtn = root.querySelector<HTMLButtonElement>("[data-bulk-clear]");
  const sceneSelect = root.querySelector(
    "[data-bulk-scene-select]",
  ) as HTMLSelectElement | null;
  const moveBtn = root.querySelector<HTMLButtonElement>("[data-bulk-move]");
  const listSelect = root.querySelector(
    "[data-bulk-list-select]",
  ) as HTMLSelectElement | null;
  const favBtn = root.querySelector<HTMLButtonElement>("[data-bulk-favorite]");
  const unfavBtn = root.querySelector<HTMLButtonElement>("[data-bulk-unfavorite]");
  const deleteBtn = root.querySelector<HTMLButtonElement>("[data-bulk-delete]");
  const errorEl = root.querySelector<HTMLElement>("[data-bulk-error]");
  const reorderStatusEl = root.querySelector<HTMLElement>(
    "[data-photo-reorder-status]",
  );
  const canDragReorder = activeSort === "default" && !isDemo;

  const cardById = new Map<string, HTMLElement>();
  let orderedIds: string[] = [];

  function registerExistingCards(): void {
    cardById.clear();
    orderedIds = [];
    for (const card of photoGrid!.querySelectorAll<HTMLElement>("[data-photo-card]")) {
      const id = card.dataset.photoId;
      if (!id) continue;
      cardById.set(id, card);
      orderedIds.push(id);
    }
  }
  registerExistingCards();

  let activeOrientation: PhotoOrientationFilter = normalizeOrientationFilter(
    root.dataset.initialOrientation,
  );
  const selected = new Set<string>();
  let lastToggledId: string | null = null;
  let busy = false;
  let loadingMore = false;
  let pageRequestSeq = 0;

  function getVisibleOrderedIds(): string[] {
    return orderedIds.filter((id) => {
      const card = cardById.get(id);
      return Boolean(card && !card.hidden);
    });
  }

  function showError(message: string | null): void {
    if (!errorEl) return;
    if (!message) {
      errorEl.hidden = true;
      errorEl.textContent = "";
      return;
    }
    errorEl.hidden = false;
    errorEl.textContent = message;
  }

  function syncCardVisual(photoId: string): void {
    const card = cardById.get(photoId);
    if (!card) return;
    const isSelected = selected.has(photoId);
    const isCover = card.dataset.isCover === "1";
    card.dataset.selected = isSelected ? "1" : "0";
    card.classList.toggle("ring-2", isSelected || isCover);
    card.classList.toggle("ring-[var(--color-accent)]", isSelected);
    card.classList.toggle("ring-[var(--color-accent)]/25", !isSelected && isCover);
    card.classList.toggle("border-[var(--color-accent)]", isSelected || isCover);
    card.classList.toggle("border-[var(--color-line)]", !isSelected && !isCover);
    card.classList.toggle("bg-teal-50/40", isSelected);
    card.classList.toggle("bg-white", !isSelected);

    const checkbox = card.querySelector<HTMLInputElement>("[data-photo-checkbox]");
    if (checkbox) {
      checkbox.checked = isSelected;
    }
  }

  function syncPaginationUi(): void {
    if (!paginationWrap) return;
    const loadedCount = getVisibleOrderedIds().length;
    const hasMore = isPaginated && nextCursor !== null;
    paginationWrap.hidden = !hasMore && !loadingMore;
    if (paginationStatus) {
      const displayTotal = Math.max(loadedCount, totalCount);
      paginationStatus.textContent = loadingMore
        ? `Loading photos… (${loadedCount.toLocaleString()} of ${displayTotal.toLocaleString()})`
        : `Showing ${loadedCount.toLocaleString()} of ${displayTotal.toLocaleString()} photos`;
    }
    if (loadMoreBtn) {
      loadMoreBtn.disabled = loadingMore;
      loadMoreBtn.textContent = loadingMore ? "Loading…" : "Load more photos";
    }
  }

  function syncToolbar(): void {
    const visibleIds = getVisibleOrderedIds();
    const count = selected.size;
    if (bulkBar) {
      bulkBar.hidden = count === 0;
    }
    if (countEl) {
      countEl.textContent = String(count);
    }

    const allSelected = visibleIds.length > 0 && count === visibleIds.length;
    for (const btn of selectAllButtons) {
      btn.textContent = allSelected
        ? `All selected (${visibleIds.length})`
        : `Select all (${visibleIds.length})`;
      btn.disabled = busy || visibleIds.length === 0 || allSelected;
    }

    const disableActions = busy || isDemo || count === 0;
    if (moveBtn) moveBtn.disabled = disableActions;
    if (favBtn) favBtn.disabled = disableActions;
    if (unfavBtn) unfavBtn.disabled = disableActions;
    if (deleteBtn) deleteBtn.disabled = disableActions;
    if (clearBtn) clearBtn.disabled = busy || count === 0;
    if (sceneSelect) sceneSelect.disabled = busy || isDemo;
    if (listSelect) listSelect.disabled = busy || isDemo;

    syncPaginationUi();
  }

  function buildPhotoActionForm(
    photoId: string,
    action: string,
    buttonText: string,
    buttonClass: string,
  ): HTMLFormElement {
    const form = document.createElement("form");
    form.method = "POST";
    form.action = `/api/galleries/${encodeURIComponent(galleryId!)}/photos/${encodeURIComponent(photoId)}`;

    const actionInput = document.createElement("input");
    actionInput.type = "hidden";
    actionInput.name = "action";
    actionInput.value = action;
    form.appendChild(actionInput);

    const returnInput = document.createElement("input");
    returnInput.type = "hidden";
    returnInput.name = "returnTo";
    returnInput.value = returnToValue;
    form.appendChild(returnInput);

    const btn = document.createElement("button");
    btn.type = "submit";
    btn.className = buttonClass;
    btn.disabled = isDemo;
    btn.textContent = buttonText;
    form.appendChild(btn);

    return form;
  }

  function createEditorPhotoCard(photo: EditorPhotoPageItem): HTMLElement {
    const card = document.createElement("div");
    card.dataset.photoCard = "";
    card.dataset.photoId = photo.id;
    card.dataset.orientation = photo.orientation;
    card.dataset.isCover = photo.isCover ? "1" : "0";
    if (canDragReorder) {
      card.draggable = true;
    }
    card.className = [
      "overflow-hidden rounded-xl border bg-white transition",
      photo.isCover
        ? "border-[var(--color-accent)] ring-2 ring-[var(--color-accent)]/25"
        : "border-[var(--color-line)]",
      photo.hiddenByPhotographer ? "opacity-55" : "",
    ]
      .filter(Boolean)
      .join(" ");

    const selectArea = document.createElement("div");
    selectArea.dataset.photoSelectArea = "";
    selectArea.title = `${photo.filename} · ${photo.orientationLabel} (${photo.width}×${photo.height})`;
    selectArea.className = "editor-photo-frame aspect-[4/3] cursor-pointer select-none";

    const stage = document.createElement("div");
    stage.className = "editor-photo-stage";
    const img = document.createElement("img");
    img.src =
      photo.thumbUrl ||
      `/media/${encodeURIComponent(galleryId!)}/${encodeURIComponent(photo.id)}/thumb`;
    img.alt = photo.altText;
    img.loading = "lazy";
    img.decoding = "async";
    img.draggable = false;
    stage.appendChild(img);
    selectArea.appendChild(stage);

    const checkboxLabel = document.createElement("label");
    checkboxLabel.dataset.photoCheckboxLabel = "";
    checkboxLabel.title = "Select photo";
    checkboxLabel.className =
      "absolute left-2 top-2 flex size-6 cursor-pointer items-center justify-center rounded-md bg-white/90 shadow-sm ring-1 ring-black/15 backdrop-blur-xs transition hover:bg-white";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.dataset.photoCheckbox = "";
    checkbox.setAttribute("aria-label", `Select ${photo.filename}`);
    checkbox.className = "size-4 cursor-pointer rounded";
    checkboxLabel.appendChild(checkbox);
    selectArea.appendChild(checkboxLabel);

    const topRight = document.createElement("div");
    topRight.className =
      "pointer-events-none absolute right-2 top-2 flex flex-wrap items-center justify-end gap-1";
    if (photo.favListNames.length > 0) {
      const favBadge = document.createElement("span");
      favBadge.className =
        "inline-flex items-center gap-1 rounded-full bg-rose-600/90 px-2 py-0.5 text-[11px] font-semibold text-white shadow-xs";
      favBadge.title = `Favorited in: ${photo.favListNames.join(", ")}`;
      favBadge.innerHTML = HEART_FILLED_SVG;
      topRight.appendChild(favBadge);
    }
    if (photo.hiddenByPhotographer || photo.hiddenByClient) {
      const hiddenBadge = document.createElement("span");
      hiddenBadge.className =
        "rounded-full bg-stone-900/80 px-2 py-0.5 text-[11px] font-semibold text-white";
      hiddenBadge.textContent = photo.hiddenByPhotographer
        ? "Hidden (Admin)"
        : "Hidden (Client)";
      topRight.appendChild(hiddenBadge);
    }
    selectArea.appendChild(topRight);

    if (photo.isCover) {
      const coverBadge = document.createElement("span");
      coverBadge.className =
        "pointer-events-none absolute bottom-2 left-2 rounded-full bg-[var(--color-accent)] px-2 py-0.5 text-[11px] font-semibold text-white shadow-xs";
      coverBadge.textContent = "Cover";
      selectArea.appendChild(coverBadge);
    }

    const orientBadge = document.createElement("span");
    orientBadge.className =
      "editor-photo-orient-badge pointer-events-none absolute bottom-2 right-2 inline-flex items-center justify-center rounded-md bg-stone-900/65 p-1 text-white/95 shadow-xs backdrop-blur-[2px]";
    orientBadge.innerHTML = `${ORIENTATION_SVGS[photo.orientation]}<span class="sr-only">${photo.orientationLabel}</span>`;
    selectArea.appendChild(orientBadge);

    card.appendChild(selectArea);

    const body = document.createElement("div");
    body.className = "editor-photo-meta p-2.5";

    const nameEl = document.createElement("p");
    nameEl.className = "truncate text-xs font-semibold";
    nameEl.title = photo.filename;
    nameEl.textContent = photo.filename;
    body.appendChild(nameEl);

    const metaParts = [`${photo.width}×${photo.height}`, photo.fullBytesLabel];
    if (photo.takenAtLabel) metaParts.push(photo.takenAtLabel);
    if (activeScene === "all" && photo.sceneName) metaParts.push(photo.sceneName);

    const metaEl = document.createElement("p");
    metaEl.className = "truncate text-[11px] text-[var(--color-ink-muted)]";
    metaEl.title = `${photo.orientationLabel} · ${photo.width}×${photo.height}`;
    metaEl.textContent = metaParts.join(" · ");
    body.appendChild(metaEl);

    const actions = document.createElement("div");
    actions.className = "mt-2 flex flex-wrap gap-1.5";
    if (!photo.isCover) {
      actions.appendChild(
        buildPhotoActionForm(
          photo.id,
          "set_cover",
          "Set cover",
          "rounded border border-[var(--color-line)] px-2 py-0.5 text-[11px] font-semibold hover:border-[var(--color-accent)]",
        ),
      );
    }
    actions.appendChild(
      buildPhotoActionForm(
        photo.id,
        "toggle_hide",
        photo.hiddenByPhotographer ? "Unhide" : "Hide",
        "rounded border border-[var(--color-line)] px-2 py-0.5 text-[11px] font-semibold hover:border-stone-500",
      ),
    );
    actions.appendChild(
      buildPhotoActionForm(
        photo.id,
        "delete",
        "Delete",
        "rounded border border-rose-200 px-2 py-0.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-50",
      ),
    );
    body.appendChild(actions);

    card.appendChild(body);
    return card;
  }

  async function fetchEditorPhotosPage(opts: { replace: boolean }): Promise<void> {
    if (!isPaginated) return;
    if (!opts.replace && (loadingMore || nextCursor === null)) return;

    const seq = ++pageRequestSeq;
    loadingMore = true;
    syncPaginationUi();

    const cursor = opts.replace ? 0 : (nextCursor ?? 0);
    const params = new URLSearchParams();
    if (activeScene !== "all") params.set("scene", activeScene);
    if (activeSort !== "default") params.set("sort", activeSort);
    if (activeOrientation !== "all") params.set("orientation", activeOrientation);
    params.set("cursor", String(cursor));
    params.set("limit", String(pageSize));

    try {
      const res = await fetch(
        `/api/galleries/${encodeURIComponent(galleryId!)}/photos?${params.toString()}`,
        { headers: { Accept: "application/json" } },
      );
      if (seq !== pageRequestSeq || !res.ok) return;

      const data = (await res.json()) as {
        ok?: boolean;
        photos?: EditorPhotoPageItem[];
        totalCount?: number;
        hasMore?: boolean;
        nextCursor?: number | null;
      };
      if (seq !== pageRequestSeq || !data.ok || !Array.isArray(data.photos)) {
        return;
      }

      if (opts.replace) {
        photoGrid!.innerHTML = "";
        cardById.clear();
        orderedIds = [];
        selected.clear();
        lastToggledId = null;
      }

      const frag = document.createDocumentFragment();
      for (const item of data.photos) {
        if (cardById.has(item.id)) continue;
        const card = createEditorPhotoCard(item);
        cardById.set(item.id, card);
        orderedIds.push(item.id);
        frag.appendChild(card);
      }
      photoGrid!.appendChild(frag);

      totalCount =
        typeof data.totalCount === "number" ? data.totalCount : orderedIds.length;
      nextCursor =
        data.hasMore && typeof data.nextCursor === "number"
          ? data.nextCursor
          : null;

      const visibleCount = getVisibleOrderedIds().length;
      if (orientationEmpty) {
        orientationEmpty.hidden = visibleCount > 0;
      }
      if (orientationEmptyText) {
        orientationEmptyText.textContent =
          activeOrientation === "all"
            ? "No photos in this view."
            : `No ${activeOrientation} photos in this view.`;
      }
    } finally {
      if (seq === pageRequestSeq) {
        loadingMore = false;
        syncToolbar();
      }
    }
  }

  let cleanMode = false;

  function applyCleanMode(enabled: boolean, persist = true): void {
    cleanMode = enabled;
    if (photoGrid) {
      photoGrid.dataset.cleanMode = enabled ? "1" : "0";
    }
    if (cleanModeBtn) {
      cleanModeBtn.setAttribute("aria-pressed", enabled ? "true" : "false");
      cleanModeBtn.title = enabled
        ? "Show filenames, dimensions, file sizes, and card controls"
        : "Hide filenames, dimensions, file sizes, and card controls";
      cleanModeBtn.classList.toggle("border-[var(--color-ink)]", enabled);
      cleanModeBtn.classList.toggle("bg-[var(--color-ink)]", enabled);
      cleanModeBtn.classList.toggle("text-[var(--color-paper)]", enabled);
      cleanModeBtn.classList.toggle("border-[var(--color-line)]", !enabled);
      cleanModeBtn.classList.toggle("bg-white", !enabled);
      cleanModeBtn.classList.toggle("text-[var(--color-ink-muted)]", !enabled);
      cleanModeBtn.classList.toggle("hover:text-[var(--color-ink)]", !enabled);
    }
    if (persist) {
      try {
        window.localStorage.setItem(
          EDITOR_CLEAN_MODE_STORAGE_KEY,
          enabled ? "1" : "0",
        );
      } catch {
        // Ignore storage restrictions (e.g. private browsing).
      }
    }
  }

  function applyThumbFit(mode: ThumbnailFitMode, persist = true): void {
    if (photoGrid) {
      photoGrid.dataset.thumbFit = mode;
    }
    for (const btn of fitButtons) {
      const active = btn.dataset.thumbFitBtn === mode;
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
        // Ignore storage restrictions (e.g. private browsing).
      }
    }
  }

  function applyOrientationFilter(
    next: PhotoOrientationFilter,
    syncUrl = true,
  ): void {
    activeOrientation = next;

    for (const btn of orientationButtons) {
      const active = btn.dataset.orientationFilter === next;
      btn.setAttribute("aria-pressed", active ? "true" : "false");
      btn.classList.toggle("border-[var(--color-ink)]", active);
      btn.classList.toggle("bg-[var(--color-ink)]", active);
      btn.classList.toggle("text-[var(--color-paper)]", active);
      btn.classList.toggle("border-[var(--color-line)]", !active);
      btn.classList.toggle("bg-white", !active);
      btn.classList.toggle("text-[var(--color-ink-muted)]", !active);
      btn.classList.toggle("hover:text-[var(--color-ink)]", !active);
    }

    if (syncUrl) {
      const url = new URL(window.location.href);
      if (next === "all") {
        url.searchParams.delete("orientation");
      } else {
        url.searchParams.set("orientation", next);
      }
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);

      returnToValue = url.pathname + url.search;
      for (const input of root.querySelectorAll<HTMLInputElement>(
        'input[name="returnTo"]',
      )) {
        input.value = returnToValue;
      }

      const currentSort = url.searchParams.get("sort");
      for (const link of sceneLinks) {
        const sceneVal = link.dataset.sceneFilterLink || "all";
        const nextParams = new URLSearchParams();
        if (sceneVal !== "all") nextParams.set("scene", sceneVal);
        if (currentSort) nextParams.set("sort", currentSort);
        if (next !== "all") nextParams.set("orientation", next);
        const qs = nextParams.toString();
        link.href = qs
          ? `/app/galleries/${galleryId}?${qs}`
          : `/app/galleries/${galleryId}`;
      }
    }

    if (isPaginated && syncUrl) {
      void fetchEditorPhotosPage({ replace: true });
      return;
    }

    let visibleCount = 0;
    for (const id of orderedIds) {
      const card = cardById.get(id);
      if (!card) continue;
      const matches = next === "all" || card.dataset.orientation === next;
      card.hidden = !matches;
      if (matches) {
        visibleCount += 1;
      } else if (selected.delete(id)) {
        syncCardVisual(id);
      }
    }

    if (lastToggledId && cardById.get(lastToggledId)?.hidden) {
      lastToggledId = null;
    }

    if (orientationEmpty) {
      orientationEmpty.hidden = visibleCount > 0;
    }
    if (orientationEmptyText) {
      orientationEmptyText.textContent =
        next === "all"
          ? "No photos in this view."
          : `No ${next} photos in this view.`;
    }

    syncToolbar();
  }

  function toggleSelectionById(
    photoId: string,
    shiftKey: boolean,
    explicitState?: boolean,
  ): void {
    if (busy) return;
    const visibleIds = getVisibleOrderedIds();
    const visibleIndex = visibleIds.indexOf(photoId);
    if (visibleIndex === -1) return;

    const nextSelected =
      explicitState !== undefined ? explicitState : !selected.has(photoId);

    const anchorIndex = lastToggledId ? visibleIds.indexOf(lastToggledId) : -1;
    if (shiftKey && anchorIndex !== -1) {
      const start = Math.min(anchorIndex, visibleIndex);
      const end = Math.max(anchorIndex, visibleIndex);
      for (let i = start; i <= end; i += 1) {
        const rangeId = visibleIds[i]!;
        if (nextSelected) {
          selected.add(rangeId);
        } else {
          selected.delete(rangeId);
        }
        syncCardVisual(rangeId);
      }
    } else {
      if (nextSelected) {
        selected.add(photoId);
      } else {
        selected.delete(photoId);
      }
      syncCardVisual(photoId);
    }

    lastToggledId = photoId;
    showError(null);
    syncToolbar();
  }

  // Delegated click handler so dynamically paginated cards work identically.
  photoGrid.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;

    const checkbox = target.closest<HTMLInputElement>("[data-photo-checkbox]");
    if (checkbox) {
      event.stopPropagation();
      const card = checkbox.closest<HTMLElement>("[data-photo-card]");
      const photoId = card?.dataset.photoId;
      if (photoId) {
        toggleSelectionById(photoId, (event as MouseEvent).shiftKey, checkbox.checked);
      }
      return;
    }

    const selectArea = target.closest<HTMLElement>("[data-photo-select-area]");
    if (selectArea) {
      if (target.closest("[data-photo-checkbox-label]")) return;
      const card = selectArea.closest<HTMLElement>("[data-photo-card]");
      const photoId = card?.dataset.photoId;
      if (photoId) {
        event.preventDefault();
        toggleSelectionById(photoId, (event as MouseEvent).shiftKey);
      }
    }
  });

  // Drag-and-drop photo reordering (active when viewing Gallery order)
  if (canDragReorder) {
    let draggedCard: HTMLElement | null = null;
    let savingPhotoOrder = false;

    function setReorderStatus(message: string, isError = false): void {
      if (!reorderStatusEl) return;
      if (!message) {
        reorderStatusEl.hidden = true;
        reorderStatusEl.textContent = "";
        return;
      }
      reorderStatusEl.hidden = false;
      reorderStatusEl.textContent = message;
      reorderStatusEl.className = isError
        ? "text-xs font-semibold text-rose-700"
        : "text-xs font-semibold text-teal-800";
    }

    async function persistPhotoOrder(): Promise<void> {
      if (savingPhotoOrder) return;
      const nextIds = Array.from(
        photoGrid!.querySelectorAll<HTMLElement>("[data-photo-card]"),
      )
        .map((c) => c.dataset.photoId || "")
        .filter(Boolean);
      if (nextIds.length <= 1) return;

      orderedIds = nextIds;
      savingPhotoOrder = true;
      setReorderStatus("Saving photo order…");

      try {
        const res = await fetch(
          `/api/galleries/${encodeURIComponent(galleryId!)}/photos/reorder`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify({
              photoIds: nextIds,
              sceneFilter: activeScene,
            }),
          },
        );
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          error?: string;
        } | null;
        if (!res.ok || !data?.ok) {
          setReorderStatus("Could not save photo order.", true);
        } else {
          setReorderStatus("Photo order saved.");
          window.setTimeout(() => setReorderStatus(""), 2500);
        }
      } catch {
        setReorderStatus("Network error saving photo order.", true);
      } finally {
        savingPhotoOrder = false;
      }
    }

    photoGrid.addEventListener("dragstart", (event) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, button, form, a")) {
        event.preventDefault();
        return;
      }
      const card = target?.closest<HTMLElement>("[data-photo-card]");
      if (!card || savingPhotoOrder) {
        event.preventDefault();
        return;
      }
      draggedCard = card;
      card.classList.add("opacity-50");
      event.dataTransfer?.setData("text/plain", card.dataset.photoId || "");
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = "move";
      }
    });

    photoGrid.addEventListener("dragover", (event) => {
      if (!draggedCard) return;
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = "move";
      }
      const overCard = (event.target as HTMLElement | null)?.closest<HTMLElement>(
        "[data-photo-card]",
      );
      if (!overCard || overCard === draggedCard) return;
      const rect = overCard.getBoundingClientRect();
      const after = event.clientX > rect.left + rect.width / 2;
      if (after) {
        photoGrid.insertBefore(draggedCard, overCard.nextElementSibling);
      } else {
        photoGrid.insertBefore(draggedCard, overCard);
      }
    });

    photoGrid.addEventListener("dragend", () => {
      if (!draggedCard) return;
      draggedCard.classList.remove("opacity-50");
      draggedCard = null;
      void persistPhotoOrder();
    });
  }

  loadMoreBtn?.addEventListener("click", () => {
    void fetchEditorPhotosPage({ replace: false });
  });

  if (isPaginated && sentinel && typeof IntersectionObserver !== "undefined") {
    const observer = new IntersectionObserver(
      (entries) => {
        if (
          entries.some((entry) => entry.isIntersecting) &&
          nextCursor !== null &&
          !loadingMore
        ) {
          void fetchEditorPhotosPage({ replace: false });
        }
      },
      { rootMargin: "480px 0px" },
    );
    observer.observe(sentinel);
  }

  for (const btn of orientationButtons) {
    btn.addEventListener("click", () => {
      const next = normalizeOrientationFilter(btn.dataset.orientationFilter);
      applyOrientationFilter(next, true);
    });
  }

  orientationResetBtn?.addEventListener("click", () => {
    applyOrientationFilter("all", true);
  });

  for (const btn of fitButtons) {
    btn.addEventListener("click", () => {
      const mode = normalizeThumbnailFitMode(btn.dataset.thumbFitBtn);
      applyThumbFit(mode, true);
    });
  }

  cleanModeBtn?.addEventListener("click", () => {
    applyCleanMode(!cleanMode, true);
  });

  for (const btn of selectAllButtons) {
    btn.addEventListener("click", () => {
      if (busy) return;
      for (const id of getVisibleOrderedIds()) {
        selected.add(id);
        syncCardVisual(id);
      }
      showError(null);
      syncToolbar();
    });
  }

  clearBtn?.addEventListener("click", () => {
    if (busy) return;
    selected.clear();
    lastToggledId = null;
    for (const id of orderedIds) {
      syncCardVisual(id);
    }
    showError(null);
    syncToolbar();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || selected.size === 0 || busy) return;
    const tag = (document.activeElement as HTMLElement | null)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    selected.clear();
    lastToggledId = null;
    for (const id of orderedIds) {
      syncCardVisual(id);
    }
    showError(null);
    syncToolbar();
  });

  async function runBulkAction(
    payload:
      | { action: "move_scene"; photoIds: string[]; sceneId: string | null }
      | { action: "delete"; photoIds: string[] }
      | { action: "favorite"; photoIds: string[]; listId: string | null }
      | { action: "unfavorite"; photoIds: string[]; listId: string | null },
  ): Promise<void> {
    if (busy || isDemo || payload.photoIds.length === 0) return;
    busy = true;
    showError(null);
    syncToolbar();

    try {
      const res = await fetch(
        `/api/galleries/${encodeURIComponent(galleryId!)}/photos/bulk`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify(payload),
        },
      );

      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        notice?: string;
      } | null;

      if (!res.ok || !data?.ok) {
        const msg =
          data?.error === "demo_readonly"
            ? "Demo mode is read-only for photo edits and deletions."
            : data?.error === "folder_not_found"
              ? `Selected ${sectionSingular.toLowerCase()} was not found.`
              : "Could not complete that bulk action. Please try again.";
        showError(msg);
        busy = false;
        syncToolbar();
        return;
      }

      const nextUrl = new URL(window.location.href);
      nextUrl.searchParams.delete("error");
      if (data.notice) {
        nextUrl.searchParams.set("notice", data.notice);
      }
      window.location.assign(nextUrl.toString());
    } catch {
      showError("Network error while running bulk action. Please try again.");
      busy = false;
      syncToolbar();
    }
  }

  moveBtn?.addEventListener("click", () => {
    const photoIds = Array.from(selected);
    const sceneId = sceneSelect?.value?.trim() || null;
    void runBulkAction({ action: "move_scene", photoIds, sceneId });
  });

  favBtn?.addEventListener("click", () => {
    const photoIds = Array.from(selected);
    const listId = listSelect?.value?.trim() || null;
    void runBulkAction({ action: "favorite", photoIds, listId });
  });

  unfavBtn?.addEventListener("click", () => {
    const photoIds = Array.from(selected);
    const listId = listSelect?.value?.trim() || null;
    void runBulkAction({ action: "unfavorite", photoIds, listId });
  });

  deleteBtn?.addEventListener("click", () => {
    const photoIds = Array.from(selected);
    if (photoIds.length === 0) return;
    const noun = photoIds.length === 1 ? "photo" : "photos";
    const confirmed = window.confirm(
      `Permanently delete ${photoIds.length} selected ${noun}? This also removes them from R2 storage and cannot be undone.`,
    );
    if (!confirmed) return;
    void runBulkAction({ action: "delete", photoIds });
  });

  let savedFit: ThumbnailFitMode = "fill";
  let savedCleanMode = false;
  try {
    savedFit = normalizeThumbnailFitMode(
      window.localStorage.getItem(THUMB_FIT_STORAGE_KEY),
    );
    savedCleanMode = normalizeEditorCleanMode(
      window.localStorage.getItem(EDITOR_CLEAN_MODE_STORAGE_KEY),
    );
  } catch {
    savedFit = "fill";
    savedCleanMode = false;
  }
  applyThumbFit(savedFit, false);
  applyCleanMode(savedCleanMode, false);
  applyOrientationFilter(activeOrientation, false);
}

initGalleryBulkActions();
