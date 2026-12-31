import type { APIRoute } from "astro";
import { runDailyArchivalCron, verifyBearerSecret } from "../../../lib/archival";
import { isDemoLoginEnabled } from "../../../lib/env";
import { getAppContext } from "../../../lib/request";
import { checkEdgeRateLimit, getClientIp } from "../../../lib/security";

/**
 * Daily archival lifecycle cron endpoint (for external schedulers or manual runs).
 * Protected by `Authorization: Bearer <CRON_SECRET>` (CSRF-exempt in middleware).
 *
 * Also invoked natively by Cloudflare Workers Cron Triggers via `src/worker.ts`.
 */
export const POST: APIRoute = async (context) => {
  const { db, env, kv } = await getAppContext(context);

  const ip = getClientIp(context.request);
  const rate = await checkEdgeRateLimit(
    kv,
    `cron:daily:${ip}`,
    20,
    15 * 60_000,
  );
  if (!rate.allowed) {
    return Response.json(
      { ok: false, error: "rate_limited" },
      {
        status: 429,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": String(rate.retryAfterSeconds),
        },
      },
    );
  }

  const auth = await verifyBearerSecret(context.request, env.CRON_SECRET);
  if (!auth.ok) {
    return Response.json(
      { ok: false, error: auth.error },
      { status: auth.status, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (isDemoLoginEnabled(env)) {
    return Response.json(
      { ok: true, skipped: true, reason: "demo_deployment" },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }

  const summary = await runDailyArchivalCron(db, env);
  return Response.json(
    { ok: true, ...summary },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
};
