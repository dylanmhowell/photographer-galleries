import { crc32Hex } from "../lib/crc32";
import { extractExifTakenAt } from "../lib/exif";
import {
  isHeicFile,
  isSupportedUploadImage,
  replaceHeicExtensionWithJpg,
} from "../lib/heic";

type QueuedFile = {
  clientFileId: string;
  file: File;
  folderName: string | null;
};

type UploadInitItem = {
  clientFileId: string;
  photoId: string;
  r2KeyPrefix: string;
  sceneId: string | null;
  targets: {
    thumb: { url: string; contentType: string };
    web: { url: string; contentType: string };
    full: { url: string; contentType: string };
  };
};

type PreparedPhoto = {
  filename: string;
  mimeType: string | null;
  width: number;
  height: number;
  thumbBytes: Uint8Array;
  webBytes: Uint8Array;
  webCrc32: string;
  fullBytes: Uint8Array;
  fullCrc32: string;
  takenAt: string | null;
};

const THUMB_MAX_EDGE = 600;
const WEB_MAX_EDGE = 2048;
const INIT_BATCH_SIZE = 50;
const UPLOAD_CONCURRENCY = 4;

function isSupportedImage(file: File): boolean {
  return isSupportedUploadImage(file);
}

async function encodeScaledCanvas(
  bitmap: ImageBitmap,
  maxEdge: number,
  mimeType: "image/webp" | "image/jpeg",
  quality: number,
): Promise<Uint8Array> {
  const longest = Math.max(bitmap.width, bitmap.height);
  const scale = longest > maxEdge ? maxEdge / longest : 1;
  const targetW = Math.max(1, Math.round(bitmap.width * scale));
  const targetH = Math.max(1, Math.round(bitmap.height * scale));

  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(targetW, targetH);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D canvas context unavailable");
    ctx.drawImage(bitmap, 0, 0, targetW, targetH);
    const blob = await canvas.convertToBlob({ type: mimeType, quality });
    return new Uint8Array(await blob.arrayBuffer());
  }

  const canvas = document.createElement("canvas");
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas context unavailable");
  ctx.drawImage(bitmap, 0, 0, targetW, targetH);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (result) => (result ? resolve(result) : reject(new Error("Canvas export failed"))),
      mimeType,
      quality,
    );
  });
  return new Uint8Array(await blob.arrayBuffer());
}

async function preparePhotoVariantsOnMainThread(file: File): Promise<PreparedPhoto> {
  const heic = isHeicFile(file);
  const fullBuffer = await file.arrayBuffer();
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    if (heic) {
      throw new Error(
        `${file.name}: This browser cannot decode HEIC natively. Upload from Safari/macOS or use the CLI uploader (scripts/upload-gallery.mjs with heic-convert).`,
      );
    }
    throw new Error(`${file.name}: Could not decode image.`);
  }

  try {
    const rawBytes = new Uint8Array(fullBuffer);
    const takenAt = extractExifTakenAt(rawBytes);
    const [thumbBytes, webBytes, fullBytes] = await Promise.all([
      encodeScaledCanvas(bitmap, THUMB_MAX_EDGE, "image/webp", 0.8),
      encodeScaledCanvas(bitmap, WEB_MAX_EDGE, "image/jpeg", 0.86),
      heic
        ? encodeScaledCanvas(
            bitmap,
            Math.max(bitmap.width, bitmap.height),
            "image/jpeg",
            0.94,
          )
        : Promise.resolve(rawBytes),
    ]);

    return {
      filename: heic ? replaceHeicExtensionWithJpg(file.name) : file.name,
      mimeType: heic ? "image/jpeg" : file.type || null,
      width: bitmap.width,
      height: bitmap.height,
      thumbBytes,
      webBytes,
      webCrc32: crc32Hex(webBytes),
      fullBytes,
      fullCrc32: crc32Hex(fullBytes),
      takenAt,
    };
  } finally {
    bitmap.close();
  }
}

class ImagePrepWorkerPool {
  private workers: Worker[] = [];
  private idle: Worker[] = [];
  private queue: Array<{
    file: File;
    resolve: (value: PreparedPhoto) => void;
    reject: (reason?: unknown) => void;
  }> = [];
  private nextId = 1;
  private disabled = false;

  constructor(size: number) {
    if (typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined") {
      this.disabled = true;
      return;
    }
    try {
      for (let i = 0; i < size; i += 1) {
        const w = new Worker(new URL("./upload-worker.ts", import.meta.url), {
          type: "module",
        });
        this.workers.push(w);
        this.idle.push(w);
      }
    } catch {
      this.terminate();
      this.disabled = true;
    }
  }

  prepare(file: File): Promise<PreparedPhoto> {
    if (this.disabled || this.workers.length === 0) {
      return preparePhotoVariantsOnMainThread(file);
    }
    return new Promise<PreparedPhoto>((resolve, reject) => {
      this.queue.push({ file, resolve, reject });
      this.drain();
    });
  }

  private drain(): void {
    while (this.idle.length > 0 && this.queue.length > 0) {
      const worker = this.idle.pop()!;
      const job = this.queue.shift()!;
      const id = this.nextId++;

      const cleanup = () => {
        worker.removeEventListener("message", onMessage);
        worker.removeEventListener("error", onError);
      };

      const onMessage = (event: MessageEvent) => {
        const data = event.data as
          | {
              id: number;
              ok: true;
              result: {
                filename: string;
                mimeType: string | null;
                width: number;
                height: number;
                thumbBuffer: ArrayBuffer;
                webBuffer: ArrayBuffer;
                webCrc32: string;
                fullBuffer: ArrayBuffer;
                fullCrc32: string;
                takenAt: string | null;
              };
            }
          | { id: number; ok: false; error: string };
        if (!data || data.id !== id) return;
        cleanup();
        this.idle.push(worker);
        if (data.ok) {
          job.resolve({
            filename: data.result.filename,
            mimeType: data.result.mimeType,
            width: data.result.width,
            height: data.result.height,
            thumbBytes: new Uint8Array(data.result.thumbBuffer),
            webBytes: new Uint8Array(data.result.webBuffer),
            webCrc32: data.result.webCrc32,
            fullBytes: new Uint8Array(data.result.fullBuffer),
            fullCrc32: data.result.fullCrc32,
            takenAt: data.result.takenAt,
          });
        } else {
          job.reject(new Error(data.error));
        }
        this.drain();
      };

      const onError = () => {
        cleanup();
        this.disabled = true;
        // Fallback transparently to main thread if worker execution is blocked.
        preparePhotoVariantsOnMainThread(job.file).then(job.resolve, job.reject);
      };

      worker.addEventListener("message", onMessage);
      worker.addEventListener("error", onError);
      worker.postMessage({ id, file: job.file });
    }
  }

  terminate(): void {
    for (const worker of this.workers) {
      worker.terminate();
    }
    this.workers = [];
    this.idle = [];
    this.queue = [];
  }
}

async function putObject(
  target: { url: string; contentType: string },
  bytes: Uint8Array,
): Promise<void> {
  // Pass the Uint8Array view directly to Blob (avoids cloning 15-25 MB originals).
  const body = new Blob([bytes as BlobPart], { type: target.contentType });
  const res = await fetch(target.url, {
    method: "PUT",
    headers: { "Content-Type": target.contentType },
    body,
  });
  if (!res.ok) {
    throw new Error(`Upload failed (HTTP ${res.status})`);
  }
}

async function collectDroppedFiles(dataTransfer: DataTransfer): Promise<QueuedFile[]> {
  const collected: QueuedFile[] = [];
  let seq = 0;

  async function walkEntry(entry: FileSystemEntry, topFolder: string | null): Promise<void> {
    if (entry.isFile) {
      const fileEntry = entry as FileSystemFileEntry;
      const file = await new Promise<File>((resolve, reject) => {
        fileEntry.file(resolve, reject);
      });
      if (isSupportedImage(file)) {
        collected.push({
          clientFileId: `f_${Date.now()}_${seq++}`,
          file,
          folderName: topFolder,
        });
      }
      return;
    }

    if (entry.isDirectory) {
      const dirEntry = entry as FileSystemDirectoryEntry;
      const reader = dirEntry.createReader();
      const children: FileSystemEntry[] = [];
      // readEntries returns batches (up to 100 on Chrome) until empty.
      while (true) {
        const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
          reader.readEntries(resolve, reject);
        });
        if (batch.length === 0) break;
        children.push(...batch);
      }
      children.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      const folderLabel = entry.name;
      for (const child of children) {
        await walkEntry(child, child.isDirectory ? child.name : folderLabel);
      }
    }
  }

  const items = Array.from(dataTransfer.items ?? []);
  const entries = items
    .map((item) => item.webkitGetAsEntry?.() ?? null)
    .filter((entry): entry is FileSystemEntry => entry !== null);

  if (entries.length > 0) {
    entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    for (const entry of entries) {
      await walkEntry(entry, entry.isDirectory ? entry.name : null);
    }
    return collected;
  }

  for (const file of Array.from(dataTransfer.files ?? [])) {
    if (isSupportedImage(file)) {
      collected.push({
        clientFileId: `f_${Date.now()}_${seq++}`,
        file,
        folderName: null,
      });
    }
  }
  return collected;
}

function collectInputFiles(fileList: FileList | null, detectFolders: boolean): QueuedFile[] {
  if (!fileList) return [];
  const files = Array.from(fileList)
    .filter(isSupportedImage)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

  return files.map((file, idx) => {
    let folderName: string | null = null;
    if (detectFolders) {
      const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || "";
      const parts = rel.split("/").filter(Boolean);
      // e.g. WeddingExport/01 Getting Ready/IMG_001.jpg -> "01 Getting Ready"
      // e.g. Ceremony/IMG_001.jpg -> "Ceremony"
      if (parts.length >= 3) {
        folderName = parts[parts.length - 2] ?? null;
      } else if (parts.length === 2) {
        folderName = parts[0] ?? null;
      }
    }
    return {
      clientFileId: `f_${Date.now()}_${idx}`,
      file,
      folderName,
    };
  });
}

function initCopyButtons(): void {
  document.querySelectorAll("[data-copy-text]").forEach((node) => {
    const btn = node as HTMLButtonElement;
    btn.addEventListener("click", async () => {
      const text = btn.dataset.copyText;
      if (!text) return;
      const original = btn.textContent;
      try {
        await navigator.clipboard.writeText(text);
        btn.textContent = "Copied!";
        window.setTimeout(() => {
          btn.textContent = original;
        }, 1600);
      } catch {
        btn.textContent = "Copy failed";
      }
    });
  });
}

function initUploader(): void {
  const root = document.querySelector("[data-gallery-uploader]") as HTMLElement | null;
  if (!root) return;

  const galleryId = root.dataset.galleryId;
  if (!galleryId) return;

  const dropzone = root.querySelector("[data-dropzone]") as HTMLElement | null;
  const fileInput = root.querySelector("[data-file-input]") as HTMLInputElement | null;
  const folderInput = root.querySelector("[data-folder-input]") as HTMLInputElement | null;
  if (folderInput) {
    folderInput.setAttribute("webkitdirectory", "");
    folderInput.setAttribute("directory", "");
  }
  const sceneSelect = root.querySelector("[data-scene-select]") as HTMLSelectElement | null;
  const statusBox = root.querySelector("[data-upload-status]") as HTMLElement | null;
  const statusText = root.querySelector("[data-upload-text]") as HTMLElement | null;
  const progressBar = root.querySelector("[data-upload-bar]") as HTMLElement | null;
  const errorBox = root.querySelector("[data-upload-error]") as HTMLElement | null;

  let uploading = false;

  function handleBeforeUnload(event: BeforeUnloadEvent): void {
    if (!uploading) return;
    event.preventDefault();
  }

  window.addEventListener("beforeunload", handleBeforeUnload);

  function setProgress(done: number, total: number, message: string): void {
    if (statusBox) statusBox.hidden = false;
    if (statusText) statusText.textContent = message;
    if (progressBar) {
      const pct = total > 0 ? Math.round((done / total) * 100) : 0;
      progressBar.style.width = `${pct}%`;
    }
  }

  function showError(message: string | null): void {
    if (!errorBox) return;
    if (!message) {
      errorBox.hidden = true;
      errorBox.textContent = "";
      return;
    }
    errorBox.hidden = false;
    errorBox.textContent = message;
  }

  async function runUpload(queue: QueuedFile[]): Promise<void> {
    if (uploading || queue.length === 0) return;
    uploading = true;
    showError(null);

    const selectedSceneId = sceneSelect?.value || null;
    const total = queue.length;
    let completed = 0;
    let failed = 0;

    setProgress(0, total, `Preparing 0 / ${total} photos…`);

    const workerCount = Math.min(
      UPLOAD_CONCURRENCY,
      Math.max(2, (navigator.hardwareConcurrency || 4) - 1),
      total,
    );
    const prepPool = new ImagePrepWorkerPool(workerCount);

    async function requestInitBatch(batch: QueuedFile[]): Promise<UploadInitItem[]> {
      const initRes = await fetch(
        `/api/galleries/${encodeURIComponent(galleryId!)}/uploads/init`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            files: batch.map((item) => {
              const heic = isHeicFile(item.file);
              return {
                clientFileId: item.clientFileId,
                filename: heic
                  ? replaceHeicExtensionWithJpg(item.file.name)
                  : item.file.name,
                mimeType: heic ? "image/jpeg" : item.file.type || null,
                sceneId: item.folderName ? null : selectedSceneId,
                folderName: item.folderName,
              };
            }),
          }),
        },
      );

      const initData = (await initRes.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        items?: UploadInitItem[];
      } | null;

      if (!initRes.ok || !initData?.ok || !initData.items) {
        throw new Error(initData?.error || `Upload init failed (HTTP ${initRes.status})`);
      }

      return initData.items;
    }

    try {
      let nextInitPromise: Promise<UploadInitItem[]> | null = null;
      for (let offset = 0; offset < queue.length; offset += INIT_BATCH_SIZE) {
        const batch = queue.slice(offset, offset + INIT_BATCH_SIZE);
        const initItems = nextInitPromise
          ? await nextInitPromise
          : await requestInitBatch(batch);

        // Prefetch the next batch's presigned PUT URLs while this batch uploads.
        const nextOffset = offset + INIT_BATCH_SIZE;
        nextInitPromise =
          nextOffset < queue.length
            ? requestInitBatch(queue.slice(nextOffset, nextOffset + INIT_BATCH_SIZE))
            : null;
        // Avoid unhandled rejection if current batch throws before awaiting nextInitPromise.
        nextInitPromise?.catch(() => {});

        const itemsByClientId = new Map(
          initItems.map((item) => [item.clientFileId, item]),
        );

        type UploadedMeta = {
          photoId: string;
          sceneId: string | null;
          filename: string;
          mimeType: string | null;
          r2KeyPrefix: string;
          width: number;
          height: number;
          fullBytes: number;
          fullCrc32: string;
          webBytes: number;
          webCrc32: string;
          thumbBytes: number;
          takenAt: string | null;
        };

        const finishedBySlot: Array<UploadedMeta | null> = new Array(
          batch.length,
        ).fill(null);

        let cursor = 0;
        async function worker(): Promise<void> {
          while (cursor < batch.length) {
            const slotIdx = cursor++;
            const next = batch[slotIdx]!;
            const target = itemsByClientId.get(next.clientFileId);
            if (!target) continue;
            try {
              const prepared = await prepPool.prepare(next.file);
              await Promise.all([
                putObject(target.targets.thumb, prepared.thumbBytes),
                putObject(target.targets.web, prepared.webBytes),
                putObject(target.targets.full, prepared.fullBytes),
              ]);
              finishedBySlot[slotIdx] = {
                photoId: target.photoId,
                sceneId: target.sceneId,
                filename: prepared.filename,
                mimeType: prepared.mimeType,
                r2KeyPrefix: target.r2KeyPrefix,
                width: prepared.width,
                height: prepared.height,
                fullBytes: prepared.fullBytes.byteLength,
                fullCrc32: prepared.fullCrc32,
                webBytes: prepared.webBytes.byteLength,
                webCrc32: prepared.webCrc32,
                thumbBytes: prepared.thumbBytes.byteLength,
                takenAt: prepared.takenAt,
              };
              completed += 1;
            } catch (err) {
              failed += 1;
              console.error("Failed uploading", next.file.name, err);
              if (err instanceof Error && err.message.includes("HEIC")) {
                showError(err.message);
              }
            }
            setProgress(
              completed + failed,
              total,
              `Uploaded ${completed} / ${total} photos${failed ? ` (${failed} failed)` : ""}…`,
            );
          }
        }

        await Promise.all(
          Array.from(
            { length: Math.min(UPLOAD_CONCURRENCY, batch.length) },
            () => worker(),
          ),
        );

        const finishedMetadata = finishedBySlot.filter(
          (item): item is UploadedMeta => item !== null,
        );

        if (finishedMetadata.length > 0) {
          const commitRes = await fetch(
            `/api/galleries/${encodeURIComponent(galleryId!)}/uploads/complete`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ photos: finishedMetadata }),
            },
          );
          if (!commitRes.ok) {
            const commitData = (await commitRes.json().catch(() => null)) as {
              error?: string;
            } | null;
            throw new Error(commitData?.error || "Failed saving uploaded photo metadata");
          }
        }
      }

      if (failed > 0 && completed === 0) {
        showError("All uploads failed. Check your R2 storage configuration and try again.");
      } else {
        setProgress(total, total, `Done! Uploaded ${completed} photos. Refreshing…`);
        window.setTimeout(() => window.location.reload(), 500);
      }
    } catch (err) {
      showError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      prepPool.terminate();
      uploading = false;
    }
  }

  dropzone?.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropzone.classList.add("border-[var(--color-accent)]", "bg-teal-50/60");
  });

  dropzone?.addEventListener("dragleave", () => {
    dropzone.classList.remove("border-[var(--color-accent)]", "bg-teal-50/60");
  });

  dropzone?.addEventListener("drop", async (e) => {
    e.preventDefault();
    dropzone.classList.remove("border-[var(--color-accent)]", "bg-teal-50/60");
    if (!e.dataTransfer) return;
    const files = await collectDroppedFiles(e.dataTransfer);
    if (files.length === 0) {
      showError("No JPEG, PNG, WebP, or HEIC images found in what you dropped.");
      return;
    }
    await runUpload(files);
  });

  fileInput?.addEventListener("change", async () => {
    const files = collectInputFiles(fileInput.files, false);
    fileInput.value = "";
    await runUpload(files);
  });

  folderInput?.addEventListener("change", async () => {
    const files = collectInputFiles(folderInput.files, true);
    folderInput.value = "";
    await runUpload(files);
  });
}

initCopyButtons();
initUploader();
