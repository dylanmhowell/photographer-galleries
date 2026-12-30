import type { APIContext, AstroGlobal } from "astro";
import { eq } from "drizzle-orm";
import { createDb, getDatabaseUrl } from "../db";
import { studios } from "../db/schema";
import { getNeonSessionUser } from "./auth";
import { seedDemoStudioData } from "./demo";
import { isDemoUserEmail, readAppBrand, readEnv, type AppEnv } from "./env";
import type { RateLimitKvLike } from "./security";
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
  SESSION?: RateLimitKvLike;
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
  const kv: RateLimitKvLike | null =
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
  const user = await getNeonSessionUser(ctx, app.env);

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
