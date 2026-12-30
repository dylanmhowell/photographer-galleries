import type { APIRoute } from "astro";
import { z } from "zod";
import { withNeonAuthContext } from "../../../lib/auth";
import { getAppContext } from "../../../lib/request";
import { checkEdgeRateLimit, getClientIp } from "../../../lib/security";

const signInSchema = z.object({
  email: z.string().trim().max(254).pipe(z.email()),
  password: z.string().min(1).max(256),
});

export const POST: APIRoute = async (context) => {
  const ip = getClientIp(context.request);
  const { env, kv } = await getAppContext(context);

  const rate = await checkEdgeRateLimit(kv, `auth:signin:${ip}`, 10, 15 * 60_000);
  if (!rate.allowed) {
    return context.redirect("/login?error=rate_limited");
  }

  const form = await context.request.formData();
  const parsed = signInSchema.safeParse({
    email: String(form.get("email") ?? ""),
    password: String(form.get("password") ?? ""),
  });
  if (!parsed.success) {
    return context.redirect("/login?error=invalid_credentials");
  }

  try {
    await withNeonAuthContext(context, env, async (auth) => {
      const result = (await auth.signIn.email(parsed.data)) as {
        error?: { message?: string } | null;
      };
      if (result.error) {
        throw new Error("invalid_credentials");
      }
    });
    return context.redirect("/app");
  } catch {
    return context.redirect("/login?error=invalid_credentials");
  }
};
