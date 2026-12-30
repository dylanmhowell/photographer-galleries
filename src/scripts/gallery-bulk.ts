function initGalleryBulkActions(): void {
  const root = document.querySelector<HTMLElement>("[data-gallery-bulk-root]");
  if (!root) return;

  const galleryId = root.dataset.galleryId;
  const isDemo = root.dataset.isDemo === "1";
  const sectionSingular = root.dataset.sectionSingular || "Folder";
  if (!galleryId) return;

  const cards = Array.from(root.querySelectorAll<HTMLElement>("[data-photo-card]"));
  if (cards.length === 0) return;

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

  const selected = new Set<string>();
  let lastToggledIndex: number | null = null;
  let busy = false;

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
    const count = selected.size;
    if (bulkBar) {
      bulkBar.hidden = count === 0;
    }
    if (countEl) {
      countEl.textContent = String(count);
    }

    const allSelected = count > 0 && count === orderedIds.length;
    for (const btn of selectAllButtons) {
      btn.textContent = allSelected
        ? `All selected (${orderedIds.length})`
        : `Select all (${orderedIds.length})`;
      btn.disabled = busy || allSelected;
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

  function toggleSelectionAt(index: number, shiftKey: boolean, explicitState?: boolean): void {
    if (busy) return;
    const id = orderedIds[index];
    if (!id) return;

    const nextSelected = explicitState !== undefined ? explicitState : !selected.has(id);

    if (shiftKey && lastToggledIndex !== null) {
      const start = Math.min(lastToggledIndex, index);
      const end = Math.max(lastToggledIndex, index);
      for (let i = start; i <= end; i += 1) {
        const rangeId = orderedIds[i]!;
        if (nextSelected) {
          selected.add(rangeId);
        } else {
          selected.delete(rangeId);
        }
        syncCardVisual(rangeId);
      }
    } else {
      if (nextSelected) {
        selected.add(id);
      } else {
        selected.delete(id);
      }
      syncCardVisual(id);
    }

    lastToggledIndex = index;
    showError(null);
    syncToolbar();
  }

  cards.forEach((card, index) => {
    const checkbox = card.querySelector<HTMLInputElement>("[data-photo-checkbox]");
    const selectArea = card.querySelector<HTMLElement>("[data-photo-select-area]");

    checkbox?.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleSelectionAt(index, (e as MouseEvent).shiftKey, checkbox.checked);
    });

    selectArea?.addEventListener("click", (e) => {
      // Ignore clicks on the checkbox itself (handled above).
      if ((e.target as HTMLElement | null)?.closest("[data-photo-checkbox-label]")) {
        return;
      }
      e.preventDefault();
      toggleSelectionAt(index, (e as MouseEvent).shiftKey);
    });
  });

  for (const btn of selectAllButtons) {
    btn.addEventListener("click", () => {
      if (busy) return;
      for (const id of orderedIds) {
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
    lastToggledIndex = null;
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
    lastToggledIndex = null;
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

  syncToolbar();
}

initGalleryBulkActions();
