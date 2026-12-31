import { AsyncLocalStorage } from "node:async_hooks";
import {
  createAuthServer,
  NEON_AUTH_SESSION_COOKIE_NAME,
  NEON_AUTH_SESSION_DATA_COOKIE_NAME,
  type CookieOptions,
  type NeonAuthServer,
  type RequestContext,
} from "@neon/auth/server";
import type { APIContext, AstroGlobal } from "astro";
import type { AppEnv } from "./env";

type AstroLike = Pick<APIContext, "request" | "cookies" | "url"> | AstroGlobal;

const authContext = new AsyncLocalStorage<RequestContext>();

function parseRequestCookies(cookieHeader: string): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(";")) {
    const eqIndex = part.indexOf("=");
    if (eqIndex === -1) continue;
    const name = part.slice(0, eqIndex).trim();
    const value = part.slice(eqIndex + 1).trim();
    if (name) cookies.set(name, value);
  }
  return cookies;
}

function createAstroRequestContext(
  astro: AstroLike,
  appUrl: string,
  isolated: boolean,
): RequestContext {
  const trustedOrigin = new URL(appUrl).origin;
  const cookieMap = parseRequestCookies(
    isolated ? "" : (astro.request.headers.get("cookie") ?? ""),
  );
  // Always validate sessions against Neon Auth rather than relying on cached cookies.
  cookieMap.delete(NEON_AUTH_SESSION_DATA_COOKIE_NAME);

  return {
    getCookies: () =>
      Array.from(cookieMap.entries())
        .map(([name, value]) => `${name}=${value}`)
        .join("; "),
    setCookie: (name, value, options: CookieOptions) => {
      if (name === NEON_AUTH_SESSION_DATA_COOKIE_NAME) return;
      if (!isolated) {
        astro.cookies.set(name, value, {
          path: options.path,
          domain: options.domain,
          expires: options.expires,
          maxAge: options.maxAge,
          httpOnly: options.httpOnly,
          secure: options.secure,
          sameSite: options.sameSite,
        });
      }
      const isDeletion =
        value === "" ||
        options.maxAge === 0 ||
        (options.expires !== undefined && options.expires.getTime() <= Date.now());
      if (isDeletion) {
        cookieMap.delete(name);
      } else {
        cookieMap.set(name, encodeURIComponent(value));
      }
    },
    getHeader: (name) => astro.request.headers.get(name),
    getOrigin: () => {
      const origin = astro.request.headers.get("origin");
      if (origin && origin === trustedOrigin) return origin;
      const requestOrigin = new URL(astro.request.url).origin;
      return requestOrigin === trustedOrigin ? requestOrigin : trustedOrigin;
    },
    getFramework: () => "astro",
  };
}

const authServerCache = new Map<string, NeonAuthServer>();

function getOrCreateNeonAuth(env: AppEnv): NeonAuthServer {
  const key = `${env.NEON_AUTH_BASE_URL}::${env.NEON_AUTH_COOKIE_SECRET}`;
  let server = authServerCache.get(key);
  if (!server) {
    if (authServerCache.size >= 8) authServerCache.clear();
    server = createAuthServer({
      baseUrl: env.NEON_AUTH_BASE_URL,
      cookieSecret: env.NEON_AUTH_COOKIE_SECRET,
      sameSite: "lax",
      context: () => {
        const ctx = authContext.getStore();
        if (!ctx) {
          throw new Error("Neon Auth request context is missing");
        }
        return ctx;
      },
    });
    authServerCache.set(key, server);
  }
  return server;
}

export async function withNeonAuthContext<T>(
  astro: AstroLike,
  env: AppEnv,
  fn: (auth: NeonAuthServer) => Promise<T>,
  opts: { isolated?: boolean } = {},
): Promise<T> {
  const auth = getOrCreateNeonAuth(env);
  const ctx = createAstroRequestContext(astro, env.APP_URL, opts.isolated ?? false);
  return authContext.run(ctx, () => fn(auth));
}

export function clearAuthSessionCookies(astro: AstroLike): void {
  for (const name of [
    NEON_AUTH_SESSION_COOKIE_NAME,
    NEON_AUTH_SESSION_DATA_COOKIE_NAME,
  ]) {
    astro.cookies.set(name, "", {
      path: "/",
      maxAge: 0,
      httpOnly: true,
      secure: true,
      sameSite: "lax",
    });
  }
}

export function hasAuthSessionCookie(cookieHeader: string | null): boolean {
  if (!cookieHeader) return false;
  return /(?:^|;\s*)(?:__Secure-|__Host-)?(?:neon[-_]?auth|better-auth)[^=]*=/i.test(
    cookieHeader,
  );
}

/**
 * Extract a deterministic fingerprint string containing only Neon Auth / Better Auth
 * session cookies (ignoring unrelated gallery session/preview cookies).
 */
export function extractAuthCookieMaterial(
  cookieHeader: string | null,
): string | null {
  if (!cookieHeader) return null;
  const pairs: string[] = [];
  for (const part of cookieHeader.split(";")) {
    const eqIndex = part.indexOf("=");
    if (eqIndex === -1) continue;
    const name = part.slice(0, eqIndex).trim();
    const value = part.slice(eqIndex + 1).trim();
    if (!name || !value) continue;
    if (name === NEON_AUTH_SESSION_DATA_COOKIE_NAME) continue;
    if (/^(?:__Secure-|__Host-)?(?:neon[-_]?auth|better-auth)/i.test(name)) {
      pairs.push(`${name}=${value}`);
    }
  }
  if (pairs.length === 0) return null;
  pairs.sort();
  return pairs.join(";");
}

export type AuthUser = {
  id: string;
  name: string;
  email: string;
  image?: string | null;
};

export async function getNeonSessionUser(
  astro: AstroLike,
  env: AppEnv,
): Promise<AuthUser | null> {
  if (!hasAuthSessionCookie(astro.request.headers.get("cookie"))) {
    return null;
  }
  return withNeonAuthContext(astro, env, async (auth) => {
    const result = await auth.getSession();
    const data = (result as { data?: { user?: AuthUser | null } | null })?.data;
    const user = data?.user;
    if (!user?.id) return null;
    return {
      id: user.id,
      name: user.name || user.email,
      email: user.email,
      image: user.image,
    };
  });
}
