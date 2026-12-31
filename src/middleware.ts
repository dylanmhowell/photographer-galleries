import { defineMiddleware } from "astro:middleware";
import { extractPreviewGuestCookieNames } from "./lib/gallery-access";

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function buildCspHeader(https: boolean): string {
  const directives = [
    "default-src 'self'",
    "script-src 'self'",
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob: https:",
    "connect-src 'self' https:",
    "frame-src 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
  ];
  if (https) {
    directives.push("upgrade-insecure-requests");
  }
  return directives.join("; ");
}

function isSameOrigin(request: Request, url: URL): boolean {
  const secFetchSite = request.headers.get("sec-fetch-site");
  if (secFetchSite && secFetchSite !== "same-origin") {
    return false;
  }

  const originHeader = request.headers.get("origin");
  if (originHeader && originHeader !== "null") {
    return originHeader === url.origin;
  }

  if (secFetchSite === "same-origin") {
    return true;
  }

  const refererHeader = request.headers.get("referer");
  if (refererHeader) {
    try {
      return new URL(refererHeader).origin === url.origin;
    } catch {
      return false;
    }
  }

  return false;
}

export const onRequest = defineMiddleware(async (context, next) => {
  const { request, url } = context;
  const pathname = url.pathname;

  // Same-origin CSRF check on state-changing requests (exempt Bearer-protected webhooks/cron).
  const exemptCsrf =
    pathname.startsWith("/api/webhooks/") ||
    pathname.startsWith("/api/cron/");
  if (STATE_CHANGING_METHODS.has(request.method.toUpperCase()) && !exemptCsrf) {
    if (!isSameOrigin(request, url)) {
      return new Response("Forbidden (invalid origin)", { status: 403 });
    }
  }

  // Returning to any studio admin page (`/app` or `/app/...`) exits lingering
  // gallery preview cookies so private gallery thumbnails never break with 401.
  const method = request.method.toUpperCase();
  if (
    (method === "GET" || method === "HEAD") &&
    (pathname === "/app" || pathname.startsWith("/app/"))
  ) {
    const previewCookies = extractPreviewGuestCookieNames(
      request.headers.get("cookie"),
    );
    if (previewCookies.length > 0) {
      const isHttps = url.protocol === "https:";
      for (const cookieName of previewCookies) {
        context.cookies.delete(cookieName, {
          path: "/",
          httpOnly: true,
          secure: isHttps,
          sameSite: "lax",
        });
      }
    }
  }

  const response = await next();
  const headers = new Headers(response.headers);

  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  // Prevent leaking client gallery links (/g/<slug>/client/<token>) via cross-origin Referer.
  if (!headers.has("Referrer-Policy")) {
    headers.set("Referrer-Policy", "same-origin");
  }
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  headers.set("Content-Security-Policy", buildCspHeader(url.protocol === "https:"));

  if (url.protocol === "https:") {
    headers.set(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains",
    );
  }

  // Never allow search engines to index studio dashboards, auth pages, client galleries, or private media.
  if (
    pathname.startsWith("/app") ||
    pathname.startsWith("/login") ||
    pathname.startsWith("/signup") ||
    pathname.startsWith("/g/") ||
    pathname.startsWith("/media/") ||
    pathname.startsWith("/api/")
  ) {
    if (!headers.has("Cache-Control")) {
      headers.set("Cache-Control", "no-store");
    }
    headers.set("X-Robots-Tag", "noindex, nofollow");
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
});
