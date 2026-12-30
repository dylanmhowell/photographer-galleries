import type { APIRoute } from "astro";
import { withNeonAuthContext } from "../../../lib/auth";
import { DEFAULT_DEMO_STUDIO_NAME, seedDemoStudioData } from "../../../lib/demo";
import { isDemoLoginEnabled } from "../../../lib/env";
import { getAppContext } from "../../../lib/request";
import { checkEdgeRateLimit, getClientIp } from "../../../lib/security";
import { ensureStudioForUser } from "../../../lib/studio";

type AuthUserLike = { id: string; name?: string | null; email?: string | null };
type AuthResultLike = {
  data?: { user?: AuthUserLike | null } | null;
  error?: { message?: string } | null;
};

export const POST: APIRoute = async (context) => {
  const ip = getClientIp(context.request);
  const { env, db, kv } = await getAppContext(context);
  const rate = await checkEdgeRateLimit(kv, `auth:demo:${ip}`, 20, 15 * 60_000);
  if (!rate.allowed) {
    return context.redirect("/login?error=rate_limited");
  }

  if (!isDemoLoginEnabled(env)) {
    return context.redirect("/login?error=demo_disabled");
  }

  const email = env.DEMO_EMAIL!.trim();
  const password = env.DEMO_PASSWORD!;
  const studioName = env.DEMO_STUDIO_NAME?.trim() || DEFAULT_DEMO_STUDIO_NAME;

  try {
    await withNeonAuthContext(context, env, async (auth) => {
      const signInResult = (await auth.signIn.email({
        email,
        password,
      })) as AuthResultLike;

      let authUser: AuthUserLike | null | undefined = signInResult?.data?.user;
      let signedUp = false;

      if (signInResult?.error) {
        const signUpResult = (await auth.signUp.email({
          name: studioName,
          email,
          password,
        })) as AuthResultLike;
        if (signUpResult?.error) {
          throw new Error(
            signUpResult.error.message ||
              signInResult.error.message ||
              "Demo sign-in failed",
          );
        }
        authUser = signUpResult?.data?.user;
        signedUp = true;
      }

      let session = (await auth.getSession()) as AuthResultLike;
      let user = session?.data?.user ?? (!signedUp ? authUser : undefined);

      if (!user?.id) {
        const retry = (await auth.signIn.email({
          email,
          password,
        })) as AuthResultLike;
        if (retry?.error) {
          throw new Error(retry.error.message || "Demo session could not be created");
        }
        session = (await auth.getSession()) as AuthResultLike;
        user = session?.data?.user ?? retry?.data?.user ?? authUser;
      }

      if (!user?.id) {
        throw new Error("Demo user session missing");
      }

      const studio = await ensureStudioForUser(
        db,
        {
          id: user.id,
          name: user.name || studioName,
          email: user.email || email,
        },
        env,
      );
      if (!studio) {
        await auth.signOut().catch(() => {});
        throw new Error("Demo studio could not be provisioned");
      }

      await seedDemoStudioData(db, studio.id, env.DEMO_STUDIO_NAME);
    });

    return context.redirect("/app");
  } catch (error) {
    console.error("Demo login failed", error);
    return context.redirect("/login?error=demo_login_failed");
  }
};
