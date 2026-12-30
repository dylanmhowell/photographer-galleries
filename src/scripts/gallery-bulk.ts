import {
  normalizeOrientationFilter,
  normalizeThumbnailFitMode,
  THUMB_FIT_STORAGE_KEY,
  type PhotoOrientationFilter,
  type ThumbnailFitMode,
} from "../lib/photo-orientation";

function initGalleryBulkActions(): void {
  const rootEl = document.querySelector<HTMLElement>("[data-gallery-bulk-root]");
  if (!rootEl) return;
  const root: HTMLElement = rootEl;

  const galleryId = root.dataset.galleryId;
  const isDemo = root.dataset.isDemo === "1";
  const sectionSingular = root.dataset.sectionSingular || "Folder";
  if (!galleryId) return;

  const cards = Array.from(root.querySelectorAll<HTMLElement>("[data-photo-card]"));
  if (cards.length === 0) return;

  const photoGrid = root.querySelector<HTMLElement>("[data-photo-grid]");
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
  const sceneLinks = Array.from(
    root.querySelectorAll<HTMLAnchorElement>("[data-scene-filter-link]"),
  );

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

  const cardById = new Map<string, HTMLElement>();
  const orderedIds: string[] = [];
  for (const card of cards) {
    const id = card.dataset.photoId;
    if (!id) continue;
    cardById.set(id, card);
    orderedIds.push(id);
  }

  let activeOrientation: PhotoOrientationFilter = normalizeOrientationFilter(
    root.dataset.initialOrientation,
  );
  const selected = new Set<string>();
  let lastToggledId: string | null = null;
  let busy = false;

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

    if (syncUrl) {
      const url = new URL(window.location.href);
      if (next === "all") {
        url.searchParams.delete("orientation");
      } else {
        url.searchParams.set("orientation", next);
      }
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);

      const currentPathWithQuery = url.pathname + url.search;
      for (const input of root.querySelectorAll<HTMLInputElement>(
        'input[name="returnTo"]',
      )) {
        input.value = currentPathWithQuery;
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

  for (const card of cards) {
    const photoId = card.dataset.photoId;
    if (!photoId) continue;
    const checkbox = card.querySelector<HTMLInputElement>("[data-photo-checkbox]");
    const selectArea = card.querySelector<HTMLElement>("[data-photo-select-area]");

    checkbox?.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleSelectionById(photoId, (e as MouseEvent).shiftKey, checkbox.checked);
    });

    selectArea?.addEventListener("click", (e) => {
      // Ignore clicks on the checkbox itself (handled above).
      if ((e.target as HTMLElement | null)?.closest("[data-photo-checkbox-label]")) {
        return;
      }
      e.preventDefault();
      toggleSelectionById(photoId, (e as MouseEvent).shiftKey);
    });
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
  try {
    savedFit = normalizeThumbnailFitMode(
      window.localStorage.getItem(THUMB_FIT_STORAGE_KEY),
    );
  } catch {
    savedFit = "fill";
  }
  applyThumbFit(savedFit, false);
  applyOrientationFilter(activeOrientation, false);
}

initGalleryBulkActions();
