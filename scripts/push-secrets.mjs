import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "dotenv";

// Local-only migration credentials, Neon CLI metadata, and Cloudflare deploy-time vars.
// The deployed Worker never reads these at runtime.
export const LOCAL_ONLY_KEYS = [
  "DATABASE_URL_UNPOOLED",
  "NEON_BRANCH",
  "NEON_BRANCH_ID",
  "NEON_AUTH_JWKS_URL",
  "CF_WORKER_NAME",
  "CF_DOMAIN",
  "CF_SESSION_KV_ID",
  "CF_R2_BUCKET",
  "CF_CRON_SCHEDULE",
  "CF_DEMO_WORKER_NAME",
  "CF_DEMO_DOMAIN",
  "CF_DEMO_SESSION_KV_ID",
  "CF_DEMO_R2_BUCKET",
  "CF_REMOTE_R2",
  "LOCAL_DEV_BYPASS_AUTH",
  "LOCAL_DEV_BYPASS_EMAIL",
];

// Never allow DEMO_* secrets to leak onto the live studio Worker.
export const DEMO_ONLY_KEYS = [
  "DEMO_LOGIN_ENABLED",
  "DEMO_EMAIL",
  "DEMO_PASSWORD",
  "DEMO_STUDIO_NAME",
];

/**
 * Builds the `wrangler secret bulk` input for an env file, stripping local-only keys
 * (and DEMO_* keys when targeting the live studio Worker).
 */
export function buildSecretsUpload(envText, { demo = false, env = process.env } = {}) {
  const vars = parse(envText);
  const workerName = demo
    ? env.CF_DEMO_WORKER_NAME || vars.CF_DEMO_WORKER_NAME || "photographer-galleries-demo"
    : env.CF_WORKER_NAME || vars.CF_WORKER_NAME || "photographer-galleries";

  const strippedKeys = demo ? LOCAL_ONLY_KEYS : [...LOCAL_ONLY_KEYS, ...DEMO_ONLY_KEYS];
  const stripPattern = new RegExp(
    `^[ \\t]*(?:export[ \\t]+)?(?:${strippedKeys.join("|")})[ \\t]*[=:].*(?:\\r?\\n|$)`,
    "gm",
  );
  const input = envText.replace(stripPattern, "");

  const remaining = Object.keys(parse(input));
  const leaked = remaining.filter((key) => strippedKeys.includes(key));
  if (leaked.length > 0) {
    throw new Error(`Could not strip ${leaked.join(", ")} from the env file`);
  }
  if (remaining.length === 0) {
    throw new Error("No secrets found in the env file");
  }

  return { workerName, input, strippedKeys };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const demo = process.argv.includes("--demo");
  const file = demo ? ".env.demo" : ".env.local";
  try {
    const { workerName, input, strippedKeys } = buildSecretsUpload(
      fs.readFileSync(file, "utf8"),
      { demo },
    );
    console.log(
      `Uploading ${file} to ${workerName} (stripped: ${strippedKeys.join(", ")})`,
    );
    const wranglerPkg = createRequire(import.meta.url).resolve("wrangler/package.json");
    const wrangler = path.join(path.dirname(wranglerPkg), "bin", "wrangler.js");
    const result = spawnSync(process.execPath, [wrangler, "secret", "bulk", "--name", workerName], {
      input,
      stdio: ["pipe", "inherit", "inherit"],
    });
    if (result.error) throw result.error;
    process.exit(result.status ?? 1);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
