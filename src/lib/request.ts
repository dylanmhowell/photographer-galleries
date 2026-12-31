import type { APIContext, AstroGlobal } from "astro";
import { asc, eq, sql } from "drizzle-orm";
import { createDb, getDatabaseUrl } from "../db";
import { studios, type Studio } from "../db/schema";
import { getNeonSessionUser, type AuthUser } from "./auth";
import { seedDemoStudioData } from "./demo";
import {
  isDemoUserEmail,
  isLocalDevAuthBypassActive,
  readAppBrand,
  readEnv,
  type AppEnv,
} from "./env";
import type { MediaCacheKvLike } from "./media-cache";
import { ensureStudioForUser } from "./studio";

type Ctx = APIContext | AstroGlobal;

export type R2ObjectBodyLike = {
  body: ReadableStream<Uint8Array> | null;
  size: number;
  etag?: string;
  httpMetadata?: {
    contentType?: string;
  };
};

export type R2BucketLike = {
  get(key: string): Promise<R2ObjectBodyLike | null>;
  put(
    key: string,
    value: ReadableStream<Uint8Array> | ArrayBuffer | ArrayBufferView | string | Blob | null,
    options?: {
      httpMetadata?: { contentType?: string; cacheControl?: string };
      storageClass?: "Standard" | "InfrequentAccess";
    },
  ): Promise<unknown>;
  head(key: string): Promise<{ size: number; etag?: string } | null>;
  delete(keys: string | string[]): Promise<void>;
};

type CloudflareRuntimeEnv = Partial<AppEnv> & {
  SESSION?: MediaCacheKvLike;
  GALLERIES_BUCKET?: R2BucketLike;
};

let cfEnvPromise: Promise<CloudflareRuntimeEnv> | null = null;
const verifiedDemoStudios = new Set<string>();

export function getCloudflareRuntimeEnv(): Promise<CloudflareRuntimeEnv> {
  if (!cfEnvPromise) {
    cfEnvPromise = import(/* @vite-ignore */ "cloudflare:workers")
      .then((mod) => {
        const env = (mod as unknown as { env?: CloudflareRuntimeEnv }).env;
        return env && typeof env === "object" ? env : {};
      })
      .catch(() => ({}));
  }
  return cfEnvPromise;
}

export async function getAppBrand() {
  return readAppBrand(await getCloudflareRuntimeEnv());
}

export async function getAppContext(_ctx: Ctx) {
  const cfEnv = await getCloudflareRuntimeEnv();
  const env = readEnv(cfEnv);
  const db = createDb(getDatabaseUrl(env));
  const kv: MediaCacheKvLike | null =
    cfEnv.SESSION &&
    typeof cfEnv.SESSION.get === "function" &&
    typeof cfEnv.SESSION.put === "function"
      ? cfEnv.SESSION
      : null;
  const bucket: R2BucketLike | null =
    cfEnv.GALLERIES_BUCKET && typeof cfEnv.GALLERIES_BUCKET.get === "function"
      ? cfEnv.GALLERIES_BUCKET
      : null;
  return { env, db, kv, bucket };
}

export async function requirePhotographer(ctx: Ctx) {
  const app = await getAppContext(ctx);
  let user = await getNeonSessionUser(ctx, app.env);

  const localDevBypass = isLocalDevAuthBypassActive({
    isDev: Boolean(import.meta.env.DEV),
    requestUrl: ctx.request.url,
    forwardedHost: ctx.request.headers.get("x-forwarded-host"),
    env: app.env,
  });

  if (localDevBypass && (!user || isDemoUserEmail(user.email, app.env))) {
    const preferredEmail = app.env.LOCAL_DEV_BYPASS_EMAIL?.trim() || "";
    let existingStudio: Studio | undefined;
    if (preferredEmail) {
      existingStudio = await app.db.query.studios.findFirst({
        where: sql`lower(${studios.contactEmail}) = ${preferredEmail.toLowerCase()}`,
      });
    }
    if (!existingStudio) {
      existingStudio = await app.db.query.studios.findFirst({
        orderBy: [asc(studios.createdAt)],
      });
    }

    const bypassEmail = preferredEmail || "local-dev@localhost";
    const bypassUser: AuthUser = existingStudio
      ? {
          id: existingStudio.ownerUserId,
          name: existingStudio.photographerName || existingStudio.name,
          email: bypassEmail,
        }
      : {
          id: "local-dev-user",
          name: "Local Dev Photographer",
          email: bypassEmail,
        };

    const studio =
      existingStudio ?? (await ensureStudioForUser(app.db, bypassUser, app.env));
    if (!studio) {
      return { ...app, user: bypassUser, studio: null };
    }

    if ("locals" in ctx && ctx.locals && typeof ctx.locals === "object") {
      (ctx.locals as { isDemoSession?: boolean; isLocalDevBypass?: boolean }).isDemoSession = false;
      (ctx.locals as { isDemoSession?: boolean; isLocalDevBypass?: boolean }).isLocalDevBypass = true;
    }

    return {
      ...app,
      user: bypassUser,
      studio,
    };
  }

  if (!user) {
    return { ...app, user: null, studio: null };
  }

  let studio = await ensureStudioForUser(app.db, user, app.env);
  if (!studio) {
    return { ...app, user, studio: null };
  }

  const isDemo = isDemoUserEmail(user.email, app.env);
  if (isDemo && !verifiedDemoStudios.has(studio.id)) {
    const updated = await seedDemoStudioData(
      app.db,
      studio.id,
      app.env.DEMO_STUDIO_NAME,
    );
    if (updated) {
      studio =
        (await app.db.query.studios.findFirst({
          where: eq(studios.id, studio.id),
        })) ?? studio;
    }
    verifiedDemoStudios.add(studio.id);
  }

  if ("locals" in ctx && ctx.locals && typeof ctx.locals === "object") {
    (ctx.locals as { isDemoSession?: boolean }).isDemoSession = isDemo;
  }

  return {
    ...app,
    user,
    studio,
  };
}

export async function requirePhotographerOrRedirect(astro: AstroGlobal) {
  const ctx = await requirePhotographer(astro);
  if (!ctx.user) {
    return { redirected: true as const, response: astro.redirect("/login") };
  }
  if (!ctx.studio) {
    return {
      redirected: true as const,
      response: astro.redirect("/login?error=unauthorized_studio"),
    };
  }
  return { redirected: false as const, ...ctx };
}
