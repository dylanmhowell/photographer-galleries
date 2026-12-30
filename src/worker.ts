import { handle } from "@astrojs/cloudflare/handler";
import {
  runScheduledArchival,
  type ExecutionContextLike,
  type ScheduledControllerLike,
} from "./lib/scheduled";

export default {
  fetch: handle,
  async scheduled(
    controller: ScheduledControllerLike,
    env: Record<string, unknown>,
    ctx: ExecutionContextLike,
  ) {
    const task = runScheduledArchival(controller, env).catch((error) => {
      console.error("[cron] Scheduled archival failed:", error);
    });
    ctx.waitUntil(task);
  },
};
