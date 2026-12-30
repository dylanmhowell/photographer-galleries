import { config } from "dotenv";
import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "@astrojs/cloudflare/entrypoints/server" with { type: "cf-worker" };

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

  return {
    worker: {
      name: workerName,
      ...(domain ? { domains: [domain] } : {}),
      compatibilityDate: "2026-12-10",
      compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
      entrypoint,
      env: {
        ASSETS: bindings.assets(),
        SESSION: sessionKvId ? bindings.kv({ id: sessionKvId }) : bindings.kv(),
        GALLERIES_BUCKET: bindings.r2({ name: r2BucketName }),
      },
      observability: {
        enabled: true,
      },
    },
  };
});
