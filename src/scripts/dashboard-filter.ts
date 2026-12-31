import {
  normalizeDashboardPrivacyFilter,
  normalizeDashboardStatusFilter,
  type DashboardPrivacyFilter,
  type DashboardStatusFilter,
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

  applyFilter(false);
}

initDashboardFilter();
