import {
  DASHBOARD_VIEW_STORAGE_KEY,
  normalizeDashboardPrivacyFilter,
  normalizeDashboardStatusFilter,
  normalizeDashboardViewMode,
  type DashboardPrivacyFilter,
  type DashboardStatusFilter,
  type DashboardViewMode,
} from "../lib/galleries";

function initDashboardFilter(): void {
  const root = document.querySelector<HTMLElement>("[data-dashboard-galleries]");
  if (!root) return;

  const searchInput = root.querySelector<HTMLInputElement>(
    "[data-dashboard-search]",
  );
  const statusButtons = Array.from(
    root.querySelectorAll<HTMLButtonElement>("[data-dashboard-status]"),
  );
  const privacySelect = root.querySelector(
    "[data-dashboard-privacy]",
  ) as HTMLSelectElement | null;
  const clearBtn = root.querySelector<HTMLButtonElement>(
    "[data-dashboard-clear]",
  );
  const countEl = root.querySelector<HTMLElement>("[data-dashboard-count]");
  const emptyEl = root.querySelector<HTMLElement>("[data-dashboard-empty]");
  const listEl = root.querySelector<HTMLElement>("[data-dashboard-list]");
  const viewButtons = Array.from(
    root.querySelectorAll<HTMLButtonElement>("[data-dashboard-view-btn]"),
  );
  const cards = Array.from(
    root.querySelectorAll<HTMLElement>("[data-gallery-row]"),
  );

  let activeStatus: DashboardStatusFilter = normalizeDashboardStatusFilter(
    root.dataset.initialStatus,
  );
  let activePrivacy: DashboardPrivacyFilter = normalizeDashboardPrivacyFilter(
    root.dataset.initialPrivacy,
  );
  let query = searchInput?.value ?? "";

  function applyViewMode(mode: DashboardViewMode, persist = true): void {
    if (listEl) {
      listEl.dataset.dashboardView = mode;
    }
    for (const btn of viewButtons) {
      const isSelected = btn.dataset.dashboardViewBtn === mode;
      btn.setAttribute("aria-pressed", isSelected ? "true" : "false");
      btn.classList.toggle("bg-[var(--color-ink)]", isSelected);
      btn.classList.toggle("text-[var(--color-paper)]", isSelected);
      btn.classList.toggle("text-[var(--color-ink-muted)]", !isSelected);
      btn.classList.toggle("hover:text-[var(--color-ink)]", !isSelected);
    }
    if (persist) {
      try {
        window.localStorage.setItem(DASHBOARD_VIEW_STORAGE_KEY, mode);
      } catch {
        // Ignore storage restrictions (e.g. private browsing).
      }
    }
  }

  function syncUrl(): void {
    const url = new URL(window.location.href);
    const trimmed = query.trim();
    if (trimmed) {
      url.searchParams.set("q", trimmed);
    } else {
      url.searchParams.delete("q");
    }
    if (activeStatus !== "all") {
      url.searchParams.set("status", activeStatus);
    } else {
      url.searchParams.delete("status");
    }
    if (activePrivacy !== "all") {
      url.searchParams.set("privacy", activePrivacy);
    } else {
      url.searchParams.delete("privacy");
    }
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }

  function applyFilter(updateUrl = true): void {
    const needle = query.trim().toLowerCase();
    let visibleCount = 0;

    for (const card of cards) {
      const cardStatus = card.dataset.status || "";
      const cardPrivacy = card.dataset.privacy || "";
      const haystack = card.dataset.search || "";
      const matchesStatus = activeStatus === "all" || cardStatus === activeStatus;
      const matchesPrivacy =
        activePrivacy === "all" || cardPrivacy === activePrivacy;
      const matchesQuery = !needle || haystack.includes(needle);
      const show = matchesStatus && matchesPrivacy && matchesQuery;
      card.hidden = !show;
      if (show) visibleCount += 1;
    }

    for (const btn of statusButtons) {
      const isSelected = btn.dataset.dashboardStatus === activeStatus;
      btn.setAttribute("aria-pressed", isSelected ? "true" : "false");
      btn.classList.toggle("border-[var(--color-ink)]", isSelected);
      btn.classList.toggle("bg-[var(--color-ink)]", isSelected);
      btn.classList.toggle("text-[var(--color-paper)]", isSelected);
      btn.classList.toggle("border-[var(--color-line)]", !isSelected);
      btn.classList.toggle("bg-white", !isSelected);
      btn.classList.toggle("text-[var(--color-ink-muted)]", !isSelected);
      btn.classList.toggle("hover:text-[var(--color-ink)]", !isSelected);
    }

    const hasFilters =
      Boolean(needle) || activeStatus !== "all" || activePrivacy !== "all";
    if (clearBtn) {
      clearBtn.hidden = !hasFilters;
    }
    if (countEl) {
      countEl.textContent = hasFilters
        ? `${visibleCount} of ${cards.length}`
        : `${cards.length} total`;
    }
    if (emptyEl) {
      emptyEl.hidden = visibleCount > 0;
    }

    if (updateUrl) {
      syncUrl();
    }
  }

  searchInput?.addEventListener("input", () => {
    query = searchInput.value;
    applyFilter(true);
  });

  for (const btn of statusButtons) {
    btn.addEventListener("click", () => {
      activeStatus = normalizeDashboardStatusFilter(btn.dataset.dashboardStatus);
      applyFilter(true);
    });
  }

  privacySelect?.addEventListener("change", () => {
    activePrivacy = normalizeDashboardPrivacyFilter(privacySelect.value);
    applyFilter(true);
  });

  clearBtn?.addEventListener("click", () => {
    query = "";
    activeStatus = "all";
    activePrivacy = "all";
    if (searchInput) searchInput.value = "";
    if (privacySelect) privacySelect.value = "all";
    applyFilter(true);
  });

  for (const btn of viewButtons) {
    btn.addEventListener("click", () => {
      const next = normalizeDashboardViewMode(btn.dataset.dashboardViewBtn);
      applyViewMode(next, true);
    });
  }

  let initialView = normalizeDashboardViewMode(root.dataset.initialView);
  if (root.dataset.hasExplicitView !== "1") {
    try {
      const stored = window.localStorage.getItem(DASHBOARD_VIEW_STORAGE_KEY);
      if (stored) {
        initialView = normalizeDashboardViewMode(stored);
      }
    } catch {
      // Ignore storage restrictions (e.g. private browsing).
    }
  }
  applyViewMode(initialView, false);
  applyFilter(false);
}

initDashboardFilter();
