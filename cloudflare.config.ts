import { config } from "dotenv";
import { bindings, defineConfig, triggers } from "cf/config";
import * as entrypoint from "./src/worker.ts" with { type: "cf-worker" };

const DEFAULT_DAILY_CRON = "0 7 * * *";
const DISABLED_CRON_VALUES = new Set(["", "0", "false", "off", "none", "disabled"]);

function resolveCronSchedule(rawValue: string | undefined, isDemo: boolean): string | null {
  if (isDemo) return null;
  if (rawValue === undefined) return DEFAULT_DAILY_CRON;
  const trimmed = rawValue.trim();
  if (DISABLED_CRON_VALUES.has(trimmed.toLowerCase())) return null;
  return trimmed;
}

// `--mode demo` deploys the public demo (separate Neon demo branch + sample R2 bucket);
// anything else deploys the studio instance from `.env.local`.
export default defineConfig(({ mode }) => {
  const isDemo = mode === "demo";
  if (isDemo) {
    config({ path: ".env.demo" });
  } else {
    config({ path: ".env.local" });
    config();
  }

  const workerName = isDemo
    ? process.env.CF_DEMO_WORKER_NAME || "photographer-galleries-demo"
    : process.env.CF_WORKER_NAME || "photographer-galleries";
  const domain = isDemo
    ? process.env.CF_DEMO_DOMAIN || ""
    : process.env.CF_DOMAIN || "";
  const sessionKvId = isDemo
    ? process.env.CF_DEMO_SESSION_KV_ID
    : process.env.CF_SESSION_KV_ID;
  const r2BucketName = isDemo
    ? process.env.CF_DEMO_R2_BUCKET || "photographer-galleries-demo"
    : process.env.CF_R2_BUCKET || "photographer-galleries";
  const rawRemoteR2 = process.env.CF_REMOTE_R2?.trim().toLowerCase();
  const hasPresignedR2 = Boolean(
    process.env.R2_ACCOUNT_ID?.trim() &&
      process.env.R2_ACCESS_KEY_ID?.trim() &&
      process.env.R2_SECRET_ACCESS_KEY?.trim() &&
      process.env.R2_BUCKET_NAME?.trim(),
  );
  // Default to the real remote R2 bucket in local dev when S3 presigned upload
  // credentials are set — otherwise uploads go to remote R2 while GALLERIES_BUCKET
  // reads from an empty local Miniflare simulator and thumbnails 404.
  const remoteR2 =
    rawRemoteR2 === "true" || rawRemoteR2 === "1"
      ? true
      : rawRemoteR2 === "false" || rawRemoteR2 === "0"
        ? false
        : hasPresignedR2;
  const cronSchedule = resolveCronSchedule(process.env.CF_CRON_SCHEDULE, isDemo);

  return {
    worker: {
      name: workerName,
      ...(domain ? { domains: [domain] } : {}),
      compatibilityDate: "2026-12-10",
      compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
      entrypoint,
      ...(cronSchedule
        ? { triggers: [triggers.scheduled({ schedule: cronSchedule })] }
        : {}),
      env: {
        ASSETS: bindings.assets(),
        SESSION: sessionKvId ? bindings.kv({ id: sessionKvId }) : bindings.kv(),
        GALLERIES_BUCKET: bindings.r2({
          name: r2BucketName,
          ...(remoteR2 ? { dev: { remote: true } } : {}),
        }),
      },
      observability: {
        enabled: true,
      },
    },
  };
});
