function initGalleryFoldersAndSort(): void {
  const root = document.querySelector<HTMLElement>("[data-gallery-bulk-root]");
  if (!root) return;

  const galleryId = root.dataset.galleryId;
  const isDemo = root.dataset.isDemo === "1";
  const sectionSingular = root.dataset.sectionSingular || "Folder";
  if (!galleryId) return;

  // 1. Admin photo sort selector (navigates with ?sort=... preserving ?scene=...)
  const sortSelect = root.querySelector(
    "[data-admin-sort-select]",
  ) as HTMLSelectElement | null;
  sortSelect?.addEventListener("change", () => {
    const nextUrl = new URL(window.location.href);
    const val = sortSelect.value.trim();
    if (!val || val === "default") {
      nextUrl.searchParams.delete("sort");
    } else {
      nextUrl.searchParams.set("sort", val);
    }
    nextUrl.searchParams.delete("notice");
    nextUrl.searchParams.delete("error");
    window.location.assign(nextUrl.toString());
  });

  // 2. Delete folder confirmations (both active-folder quick bar and manager list)
  root
    .querySelectorAll<HTMLFormElement>("[data-confirm-delete-folder]")
    .forEach((form) => {
      form.addEventListener("submit", (event) => {
        const name = form.dataset.folderName || sectionSingular;
        const count = Number.parseInt(form.dataset.folderCount || "0", 10) || 0;
        const photoNote =
          count > 0
            ? ` Its ${count} ${count === 1 ? "photo" : "photos"} will stay in the gallery as Unassigned.`
            : "";
        const ok = window.confirm(
          `Delete ${sectionSingular.toLowerCase()} "${name}"?${photoNote}`,
        );
        if (!ok) {
          event.preventDefault();
        }
      });
    });

  // 3. Collapsible Folder Manager panel & filter tabs
  const managerToggle = root.querySelector<HTMLButtonElement>(
    "[data-folder-manager-toggle]",
  );
  const managerPanel = root.querySelector<HTMLElement>("[data-folder-manager]");
  const folderList = root.querySelector<HTMLElement>("[data-folder-list]");
  const statusEl = root.querySelector<HTMLElement>("[data-folder-manager-status]");
  const filterTabsContainer = root.querySelector<HTMLElement>(
    "[data-folder-filter-tabs]",
  );

  // 4. Add folder via JSON fetch so creating a folder never reloads the page
  //    or cancels in-progress image uploads.
  const addFolderForm = root.querySelector<HTMLFormElement>("[data-add-folder-form]");
  const addFolderStatus = root.querySelector<HTMLElement>("[data-add-folder-status]");
  const uploadSceneSelect = document.querySelector("[data-scene-select]") as HTMLSelectElement | null;
  const bulkSceneSelect = root.querySelector("[data-bulk-scene-select]") as HTMLSelectElement | null;

  function setAddFolderStatus(message: string, isError = false): void {
    if (!addFolderStatus) return;
    if (!message) {
      addFolderStatus.hidden = true;
      addFolderStatus.textContent = "";
      return;
    }
    addFolderStatus.hidden = false;
    addFolderStatus.textContent = message;
    addFolderStatus.className = isError
      ? "mt-2 text-xs font-semibold text-rose-700"
      : "mt-2 text-xs font-semibold text-teal-800";
  }

  function appendSceneOption(
    select: HTMLSelectElement | null,
    scene: { id: string; name: string },
  ): void {
    if (!select) return;
    if (Array.from(select.options).some((opt) => opt.value === scene.id)) return;
    const option = document.createElement("option");
    option.value = scene.id;
    option.textContent = scene.name;
    const unassignedOption = Array.from(select.options).find((opt) => opt.value === "");
    if (unassignedOption) {
      select.insertBefore(option, unassignedOption);
    } else {
      select.appendChild(option);
    }
  }

  function buildSceneFilterHref(sceneId: string): string {
    const nextUrl = new URL(window.location.href);
    nextUrl.searchParams.set("scene", sceneId);
    nextUrl.searchParams.delete("notice");
    nextUrl.searchParams.delete("error");
    return `${nextUrl.pathname}${nextUrl.search}`;
  }

  function appendFilterTab(scene: { id: string; name: string }): void {
    if (!filterTabsContainer) return;
    if (
      filterTabsContainer.querySelector(`[data-folder-tab='${CSS.escape(scene.id)}']`)
    ) {
      return;
    }
    const tab = document.createElement("a");
    tab.href = buildSceneFilterHref(scene.id);
    tab.dataset.folderTab = scene.id;
    tab.dataset.sceneFilterLink = scene.id;
    tab.className =
      "rounded-lg border px-3 py-1.5 text-sm font-semibold transition border-[var(--color-line)] bg-white text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]";
    tab.textContent = `${scene.name} (0)`;
    const unassignedTab = filterTabsContainer.querySelector<HTMLElement>(
      "[data-folder-tab='unassigned']",
    );
    if (unassignedTab) {
      filterTabsContainer.insertBefore(tab, unassignedTab);
    } else {
      filterTabsContainer.appendChild(tab);
    }
  }

  let creatingFolder = false;
  addFolderForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (isDemo || creatingFolder) return;

    const nameInput = addFolderForm.querySelector<HTMLInputElement>("input[name='name']");
    const submitBtn = addFolderForm.querySelector<HTMLButtonElement>("button[type='submit']");
    const name = nameInput?.value.trim() ?? "";
    if (!name) {
      setAddFolderStatus(`Please enter a ${sectionSingular.toLowerCase()} name.`, true);
      nameInput?.focus();
      return;
    }

    creatingFolder = true;
    if (submitBtn) submitBtn.disabled = true;
    setAddFolderStatus(`Adding ${sectionSingular.toLowerCase()}…`);

    try {
      const res = await fetch(
        `/api/galleries/${encodeURIComponent(galleryId)}/scenes`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            action: "create",
            name,
          }),
        },
      );
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        scene?: { id: string; name: string; slug: string; sortOrder: number };
      } | null;

      if (!res.ok || !data?.ok || !data.scene) {
        setAddFolderStatus(
          data?.error === "demo_readonly"
            ? "Demo mode is read-only."
            : `Could not add ${sectionSingular.toLowerCase()}. Please try again.`,
          true,
        );
        return;
      }

      appendSceneOption(uploadSceneSelect, data.scene);
      appendSceneOption(bulkSceneSelect, data.scene);
      appendFilterTab(data.scene);
      if (nameInput) nameInput.value = "";
      setAddFolderStatus(`Added "${data.scene.name}".`);
    } catch {
      setAddFolderStatus(
        `Network error while adding ${sectionSingular.toLowerCase()}.`,
        true,
      );
    } finally {
      creatingFolder = false;
      if (submitBtn) submitBtn.disabled = isDemo;
    }
  });

  managerToggle?.addEventListener("click", () => {
    if (!managerPanel) return;
    const willOpen = managerPanel.hidden;
    managerPanel.hidden = !willOpen;
    managerToggle.setAttribute("aria-expanded", willOpen ? "true" : "false");
  });

  if (!folderList) return;

  let savingOrder = false;
  let draggedRow: HTMLElement | null = null;

  function getRows(): HTMLElement[] {
    return Array.from(folderList!.querySelectorAll<HTMLElement>("[data-folder-row]"));
  }

  function setStatus(message: string, isError = false): void {
    if (!statusEl) return;
    if (!message) {
      statusEl.hidden = true;
      statusEl.textContent = "";
      return;
    }
    statusEl.hidden = false;
    statusEl.textContent = message;
    statusEl.className = isError
      ? "text-xs font-semibold text-rose-700"
      : "text-xs font-semibold text-teal-800";
  }

  function syncRowButtonsAndOrder(): void {
    const rows = getRows();
    rows.forEach((row, idx) => {
      const badge = row.querySelector<HTMLElement>("[data-folder-index]");
      if (badge) badge.textContent = String(idx + 1);
      const upBtn = row.querySelector<HTMLButtonElement>("[data-folder-move='up']");
      const downBtn = row.querySelector<HTMLButtonElement>(
        "[data-folder-move='down']",
      );
      if (upBtn) upBtn.disabled = isDemo || savingOrder || idx === 0;
      if (downBtn) {
        downBtn.disabled = isDemo || savingOrder || idx === rows.length - 1;
      }
    });
  }

  function syncFilterTabsOrder(orderedSceneIds: string[]): void {
    if (!filterTabsContainer) return;
    const unassignedTab = filterTabsContainer.querySelector<HTMLElement>(
      "[data-folder-tab='unassigned']",
    );
    for (const sceneId of orderedSceneIds) {
      const tab = filterTabsContainer.querySelector<HTMLElement>(
        `[data-folder-tab='${CSS.escape(sceneId)}']`,
      );
      if (!tab) continue;
      if (unassignedTab) {
        filterTabsContainer.insertBefore(tab, unassignedTab);
      } else {
        filterTabsContainer.appendChild(tab);
      }
    }
  }

  async function saveOrder(orderedSceneIds: string[]): Promise<void> {
    if (isDemo || orderedSceneIds.length === 0) return;
    savingOrder = true;
    syncRowButtonsAndOrder();
    setStatus("Saving order…");

    try {
      const res = await fetch(
        `/api/galleries/${encodeURIComponent(galleryId!)}/scenes`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            action: "reorder",
            sceneIds: orderedSceneIds,
          }),
        },
      );
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        sceneIds?: string[];
      } | null;

      if (!res.ok || !data?.ok) {
        setStatus("Could not save order. Please try again.", true);
      } else {
        syncFilterTabsOrder(data.sceneIds ?? orderedSceneIds);
        setStatus("Order saved.");
      }
    } catch {
      setStatus("Network error while saving order.", true);
    } finally {
      savingOrder = false;
      syncRowButtonsAndOrder();
    }
  }

  // Up / Down arrow button click handling (progressive enhancement over form POST)
  folderList.addEventListener("click", (event) => {
    const btn = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>(
      "[data-folder-move]",
    );
    if (!btn || isDemo || savingOrder) return;
    const direction = btn.dataset.folderMove;
    if (direction !== "up" && direction !== "down") return;

    const row = btn.closest<HTMLElement>("[data-folder-row]");
    if (!row) return;
    event.preventDefault();

    const rows = getRows();
    const idx = rows.indexOf(row);
    if (idx === -1) return;
    const targetIdx = direction === "up" ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= rows.length) return;

    if (direction === "up") {
      folderList.insertBefore(row, rows[targetIdx]!);
    } else {
      folderList.insertBefore(rows[targetIdx]!, row);
    }

    const nextIds = getRows()
      .map((r) => r.dataset.sceneId || "")
      .filter(Boolean);
    syncRowButtonsAndOrder();
    void saveOrder(nextIds);
  });

  // HTML5 Drag & Drop reordering
  if (!isDemo) {
    folderList.addEventListener("dragstart", (event) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, button, form")) {
        // Don't start row drag when selecting text inside the rename input
        if (target.closest("input")) {
          event.preventDefault();
          return;
        }
      }
      const row = target?.closest<HTMLElement>("[data-folder-row]");
      if (!row || savingOrder) {
        event.preventDefault();
        return;
      }
      draggedRow = row;
      row.classList.add("opacity-50");
      event.dataTransfer?.setData("text/plain", row.dataset.sceneId || "");
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = "move";
      }
    });

    folderList.addEventListener("dragover", (event) => {
      if (!draggedRow) return;
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = "move";
      }
      const overRow = (event.target as HTMLElement | null)?.closest<HTMLElement>(
        "[data-folder-row]",
      );
      if (!overRow || overRow === draggedRow) return;
      const rect = overRow.getBoundingClientRect();
      const after = event.clientY > rect.top + rect.height / 2;
      if (after) {
        folderList.insertBefore(draggedRow, overRow.nextElementSibling);
      } else {
        folderList.insertBefore(draggedRow, overRow);
      }
    });

    folderList.addEventListener("dragend", () => {
      if (!draggedRow) return;
      draggedRow.classList.remove("opacity-50");
      draggedRow = null;
      const nextIds = getRows()
        .map((r) => r.dataset.sceneId || "")
        .filter(Boolean);
      syncRowButtonsAndOrder();
      void saveOrder(nextIds);
    });
  }

  syncRowButtonsAndOrder();
}

initGalleryFoldersAndSort();
