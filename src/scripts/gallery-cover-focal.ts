function initCoverFocal(): void {
  const rootEl = document.querySelector<HTMLElement>("[data-cover-focal]");
  if (!rootEl) return;
  const root = rootEl;

  const galleryId = root.dataset.galleryId;
  const photoId = root.dataset.photoId;
  const formEl = root.querySelector<HTMLFormElement>("[data-cover-focal-form]");
  if (!galleryId || !photoId || !formEl) return;
  const form = formEl;

  const isDemo = root.dataset.isDemo === "1";
  const preview = root.querySelector<HTMLElement>("[data-cover-focal-preview]");
  const marker = root.querySelector<HTMLElement>("[data-cover-focal-marker]");
  const resetBtn = root.querySelector<HTMLButtonElement>("[data-cover-focal-reset]");

  const focalXInput = form.querySelector<HTMLInputElement>("input[name='focalX']");
  const focalYInput = form.querySelector<HTMLInputElement>("input[name='focalY']");
  const actionInput = form.querySelector<HTMLInputElement>("input[name='action']");
  const returnToInput = form.querySelector<HTMLInputElement>("input[name='returnTo']");

  function clamp(value: number): number {
    return Math.max(0, Math.min(100, Math.round(value)));
  }

  function setFocalValues(x: number, y: number): void {
    const rx = clamp(x);
    const ry = clamp(y);
    if (marker) {
      marker.style.left = `${rx}%`;
      marker.style.top = `${ry}%`;
    }
    if (focalXInput) focalXInput.value = String(rx);
    if (focalYInput) focalYInput.value = String(ry);
    if (actionInput) actionInput.value = "set_cover_focal";
  }

  function getStoredFocal(): { x: number; y: number } {
    const storedX = Number.parseInt(root.dataset.focalX || "", 10);
    const storedY = Number.parseInt(root.dataset.focalY || "", 10);
    return {
      x: isNaN(storedX) ? 50 : clamp(storedX),
      y: isNaN(storedY) ? 50 : clamp(storedY),
    };
  }

  function buildReturnToUrl(): string {
    const url = new URL(window.location.href);
    url.searchParams.delete("error");
    url.searchParams.set("notice", "cover_focal_saved");
    return `${url.pathname}${url.search}`;
  }

  function submitCoverFocal(): void {
    if (returnToInput) {
      returnToInput.value = buildReturnToUrl();
    }
    form.requestSubmit();
  }

  // Initialise marker position from data attributes (defaults 50/50).
  const initial = getStoredFocal();
  setFocalValues(initial.x, initial.y);

  if (!isDemo) {
    preview?.addEventListener("click", (event) => {
      event.preventDefault();
      if (!preview) return;
      const rect = preview.getBoundingClientRect();
      const x = ((event.clientX - rect.left) / rect.width) * 100;
      const y = ((event.clientY - rect.top) / rect.height) * 100;
      setFocalValues(x, y);
      submitCoverFocal();
    });

    resetBtn?.addEventListener("click", () => {
      setFocalValues(50, 50);
      submitCoverFocal();
    });
  }
}

initCoverFocal();
