import { crc32Hex } from "../lib/crc32";
import { extractExifTakenAt } from "../lib/exif";
import { isHeicFile, replaceHeicExtensionWithJpg } from "../lib/heic";

const THUMB_MAX_EDGE = 600;
const WEB_MAX_EDGE = 2048;

type PrepareRequestMessage = {
  id: number;
  file: File;
};

type PrepareSuccessMessage = {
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
};

type PrepareErrorMessage = {
  id: number;
  ok: false;
  error: string;
};

async function encodeScaledOffscreen(
  bitmap: ImageBitmap,
  maxEdge: number,
  mimeType: "image/webp" | "image/jpeg",
  quality: number,
): Promise<ArrayBuffer> {
  const longest = Math.max(bitmap.width, bitmap.height);
  const scale = longest > maxEdge ? maxEdge / longest : 1;
  const targetW = Math.max(1, Math.round(bitmap.width * scale));
  const targetH = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = new OffscreenCanvas(targetW, targetH);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas context unavailable");
  ctx.drawImage(bitmap, 0, 0, targetW, targetH);
  const blob = await canvas.convertToBlob({ type: mimeType, quality });
  return blob.arrayBuffer();
}

self.addEventListener("message", async (event: MessageEvent<PrepareRequestMessage>) => {
  const { id, file } = event.data;
  try {
    const heic = isHeicFile(file);
    const rawBuffer = await file.arrayBuffer();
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
      const rawBytes = new Uint8Array(rawBuffer);
      const takenAt = extractExifTakenAt(rawBytes);
      const [thumbBuffer, webBuffer, fullBuffer] = await Promise.all([
        encodeScaledOffscreen(bitmap, THUMB_MAX_EDGE, "image/webp", 0.8),
        encodeScaledOffscreen(bitmap, WEB_MAX_EDGE, "image/jpeg", 0.86),
        heic
          ? encodeScaledOffscreen(
              bitmap,
              Math.max(bitmap.width, bitmap.height),
              "image/jpeg",
              0.94,
            )
          : Promise.resolve(rawBuffer),
      ]);

      const webBytes = new Uint8Array(webBuffer);
      const fullBytes = new Uint8Array(fullBuffer);

      const response: PrepareSuccessMessage = {
        id,
        ok: true,
        result: {
          filename: heic ? replaceHeicExtensionWithJpg(file.name) : file.name,
          mimeType: heic ? "image/jpeg" : file.type || null,
          width: bitmap.width,
          height: bitmap.height,
          thumbBuffer,
          webBuffer,
          webCrc32: crc32Hex(webBytes),
          fullBuffer,
          fullCrc32: crc32Hex(fullBytes),
          takenAt,
        },
      };

      const transfer: Transferable[] = [thumbBuffer, webBuffer];
      if (fullBuffer !== webBuffer && fullBuffer !== thumbBuffer) {
        transfer.push(fullBuffer);
      }
      (self as unknown as Worker).postMessage(response, transfer);
    } finally {
      bitmap.close();
    }
  } catch (err) {
    const response: PrepareErrorMessage = {
      id,
      ok: false,
      error: err instanceof Error ? err.message : "Could not process image.",
    };
    (self as unknown as Worker).postMessage(response);
  }
});
