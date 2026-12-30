import { createDb, getDatabaseUrl } from "../db";
import {
  runDailyArchivalCron,
  type DailyArchivalCronSummary,
} from "./archival";
import { isDemoLoginEnabled, readEnv } from "./env";

export type ScheduledControllerLike = {
  cron: string;
  scheduledTime: number;
};

export type ExecutionContextLike = {
  waitUntil(promise: Promise<unknown>): void;
};

/**
 * Runs the daily archival lifecycle job from a Cloudflare Cron Trigger.
 * Skips automatically on public demo deployments (`DEMO_LOGIN_ENABLED=true`).
 */
export async function runScheduledArchival(
  controller: ScheduledControllerLike,
  rawEnv: Record<string, unknown>,
  deps?: {
    runCron?: typeof runDailyArchivalCron;
    createDatabase?: typeof createDb;
  },
): Promise<{
  skipped: boolean;
  reason?: string;
  summary?: DailyArchivalCronSummary;
}> {
  const env = readEnv(rawEnv);
  if (isDemoLoginEnabled(env)) {
    console.log("[cron] Skipping scheduled archival on demo deployment");
    return { skipped: true, reason: "demo_deployment" };
  }

  const db = (deps?.createDatabase ?? createDb)(getDatabaseUrl(env));
  const runner = deps?.runCron ?? runDailyArchivalCron;
  const summary = await runner(db, env, {
    now: new Date(controller.scheduledTime || Date.now()),
  });

  console.log(
    `[cron] Daily archival complete (${controller.cron}): checked=${summary.checkedGalleries}, 30d=${summary.reminders30d.galleries}, 7d=${summary.reminders7d.galleries}, archived=${summary.archived.length}`,
  );

  return { skipped: false, summary };
}
