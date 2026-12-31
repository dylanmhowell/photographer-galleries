import type { APIRoute } from "astro";
import { runDailyArchivalCron, verifyBearerSecret } from "../../../lib/archival";
import { isDemoLoginEnabled } from "../../../lib/env";
import { getAppContext } from "../../../lib/request";

/**
 * Daily archival lifecycle cron endpoint (for external schedulers or manual runs).
 * Protected by `Authorization: Bearer <CRON_SECRET>` (CSRF-exempt in middleware).
 *
 * Also invoked natively by Cloudflare Workers Cron Triggers via `src/worker.ts`.
 */
export const POST: APIRoute = async (context) => {
  const { db, env } = await getAppContext(context);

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
