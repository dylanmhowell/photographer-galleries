function initStoriesIndex(): void {
  document
    .querySelectorAll<HTMLButtonElement>("[data-copy-text]")
    .forEach((button) => {
      button.addEventListener("click", async () => {
        const text = button.dataset.copyText;
        if (!text) return;
        const original = button.textContent ?? "Copy";
        try {
          await navigator.clipboard.writeText(text);
          button.textContent = "Copied!";
          window.setTimeout(() => {
            button.textContent = original;
          }, 1800);
        } catch {
          button.textContent = "Copy failed";
          window.setTimeout(() => {
            button.textContent = original;
          }, 1800);
        }
      });
    });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initStoriesIndex, { once: true });
} else {
  initStoriesIndex();
}
