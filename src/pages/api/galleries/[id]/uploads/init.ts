import type { APIRoute } from "astro";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { galleries, scenes } from "../../../../../db/schema";
import { isDemoUserEmail } from "../../../../../lib/env";
import { normalizeSceneNameFromFolder } from "../../../../../lib/galleries";
import { createId, slugify } from "../../../../../lib/id";
import {
  buildPhotoKeyPrefix,
  createR2PresignedPutUrl,
  hasPresignedR2Config,
  normalizeOriginalImageContentType,
  photoObjectKey,
  photoVariantContentType,
  signWorkerUploadToken,
  type PhotoVariant,
} from "../../../../../lib/r2";
import { requirePhotographer } from "../../../../../lib/request";

const initRequestSchema = z.object({
  files: z
    .array(
      z.object({
        clientFileId: z.string().min(1).max(120),
        filename: z.string().trim().min(1).max(255),
        mimeType: z.string().trim().max(80).nullable().optional(),
        sceneId: z.string().trim().max(64).nullable().optional(),
        folderName: z.string().trim().max(120).nullable().optional(),
      }),
    )
    .min(1)
    .max(50),
});

export const POST: APIRoute = async (context) => {
  const galleryId = context.params.id?.trim();
  const { user, studio, db, env, bucket } = await requirePhotographer(context);
  if (!user || !studio) {
    return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  if (isDemoUserEmail(user.email, env)) {
    return Response.json(
      { ok: false, error: "Uploads are disabled in demo mode." },
      { status: 403 },
    );
  }
  if (!galleryId) {
    return Response.json({ ok: false, error: "Missing gallery id" }, { status: 400 });
  }

  const gallery = await db.query.galleries.findFirst({
    where: and(eq(galleries.id, galleryId), eq(galleries.studioId, studio.id)),
    columns: { id: true, studioId: true },
  });
  if (!gallery) {
    return Response.json({ ok: false, error: "Gallery not found" }, { status: 404 });
  }

  const usePresigned = hasPresignedR2Config(env);
  if (!usePresigned && !bucket) {
    return Response.json(
      {
        ok: false,
        error:
          "No R2 storage configured. Bind GALLERIES_BUCKET in Cloudflare or set R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY / R2_BUCKET_NAME.",
      },
      { status: 503 },
    );
  }

  let body: unknown;
  try {
    body = await context.request.json();
  } catch {
    return Response.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = initRequestSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { ok: false, error: "Invalid upload request", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const existingScenes = await db
    .select()
    .from(scenes)
    .where(eq(scenes.galleryId, gallery.id))
    .orderBy(asc(scenes.sortOrder));

  const scenesById = new Map(existingScenes.map((s) => [s.id, s]));
  const scenesByName = new Map(
    existingScenes.map((s) => [s.name.toLowerCase(), s]),
  );
  const usedSlugs = new Set(existingScenes.map((s) => s.slug));
  let nextSceneOrder =
    existingScenes.length > 0
      ? Math.max(...existingScenes.map((s) => s.sortOrder)) + 1
      : 0;

  async function resolveSceneId(
    explicitId: string | null | undefined,
    folderName: string | null | undefined,
  ): Promise<string | null> {
    if (explicitId && scenesById.has(explicitId)) {
      return explicitId;
    }
    if (!folderName) {
      return existingScenes[0]?.id ?? null;
    }
    const cleanName = normalizeSceneNameFromFolder(folderName);
    const matched = scenesByName.get(cleanName.toLowerCase());
    if (matched) return matched.id;

    const baseSlug = slugify(cleanName, 48) || `scene-${createId(4).toLowerCase()}`;
    const finalSlug = usedSlugs.has(baseSlug)
      ? `${baseSlug}-${createId(4).toLowerCase()}`
      : baseSlug;
    usedSlugs.add(finalSlug);

    const newScene = {
      id: createId(),
      galleryId: gallery!.id,
      name: cleanName,
      slug: finalSlug,
      sortOrder: nextSceneOrder++,
    };
    const [inserted] = await db.insert(scenes).values(newScene).returning();
    if (inserted) {
      scenesById.set(inserted.id, inserted);
      scenesByName.set(inserted.name.toLowerCase(), inserted);
      return inserted.id;
    }
    return null;
  }

  const variants: PhotoVariant[] = ["thumb", "web", "full"];
  const exp = Math.floor(Date.now() / 1000) + 900;

  const items = [];
  for (const file of parsed.data.files) {
    const photoId = createId();
    const r2KeyPrefix = buildPhotoKeyPrefix(studio.id, gallery.id, photoId);
    const sceneId = await resolveSceneId(file.sceneId, file.folderName);
    const originalMimeType = normalizeOriginalImageContentType(
      file.mimeType,
      file.filename,
    );

    const targets: Record<PhotoVariant, { url: string; contentType: string }> = {
      thumb: { url: "", contentType: photoVariantContentType("thumb") },
      web: { url: "", contentType: photoVariantContentType("web") },
      full: {
        url: "",
        contentType: photoVariantContentType("full", originalMimeType),
      },
    };

    for (const variant of variants) {
      const key = photoObjectKey(r2KeyPrefix, variant);
      const contentType = photoVariantContentType(variant, originalMimeType);
      if (usePresigned) {
        targets[variant] = {
          url: await createR2PresignedPutUrl({
            accountId: env.R2_ACCOUNT_ID!.trim(),
            accessKeyId: env.R2_ACCESS_KEY_ID!.trim(),
            secretAccessKey: env.R2_SECRET_ACCESS_KEY!.trim(),
            bucketName: env.R2_BUCKET_NAME!.trim(),
            key,
            contentType,
            expiresInSeconds: 900,
          }),
          contentType,
        };
      } else {
        const sig = await signWorkerUploadToken({
          galleryId: gallery.id,
          key,
          contentType,
          exp,
          secret: env.GALLERY_SESSION_SECRET,
        });
        const params = new URLSearchParams({
          key,
          ct: contentType,
          exp: String(exp),
          sig,
        });
        targets[variant] = {
          url: `/api/galleries/${encodeURIComponent(gallery.id)}/uploads/object?${params.toString()}`,
          contentType,
        };
      }
    }

    items.push({
      clientFileId: file.clientFileId,
      photoId,
      r2KeyPrefix,
      sceneId,
      targets,
    });
  }

  return Response.json({
    ok: true,
    mode: usePresigned ? "presigned" : "worker",
    items,
  });
};
