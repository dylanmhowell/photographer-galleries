## Development

When starting the dev server, use background mode:

```
astro dev --background
```

Manage the background server with `astro dev stop`, `astro dev status`, and `astro dev logs`.

## Deployment

Deployment settings live in gitignored env files so this repo stays safe to fork and self-host (`cloudflare.config.ts` reads them automatically):

- **Studio (live):** `.env.local` — `CF_WORKER_NAME` (default `photographer-galleries`), `CF_DOMAIN` (optional custom domain), `CF_SESSION_KV_ID` (optional KV namespace ID), `CF_R2_BUCKET` (private R2 bucket name), plus Neon `production` branch URLs and app secrets. Deploy with `npm run deploy`.
- **Public demo (optional):** `.env.demo` — `CF_DEMO_WORKER_NAME` (default `photographer-galleries-demo`), `CF_DEMO_DOMAIN`, `CF_DEMO_SESSION_KV_ID`, `CF_DEMO_R2_BUCKET` (separate sample bucket), plus Neon `demo` branch URLs and `DEMO_*` secrets. Deploy with `npm run deploy:demo`. Never enable `DEMO_*` secrets on the studio Worker.
- **Cloudflare Workers Builds (optional auto-deploy on push to `main`):** Connect the repo under **Workers & Pages → `<worker>` → Settings → Builds** using `npm run build` (studio) or `npm run build:demo` (demo) as the Build command and `npm run deploy:prebuilt` as the Deploy command, with `CF_*` values as Build variables. Keep runtime secrets on the Worker and keep `DATABASE_URL_UNPOOLED` / migrations off Cloudflare.

### Setting up a new self-hosted deployment

If `.env.local` is not configured yet:

1. Run `neon init -y --services postgres,auth` and `neon deploy` to provision Postgres + Neon Auth and pull connection strings into `.env.local`.
2. Create a private Cloudflare R2 bucket (e.g. `cf r2 bucket create photographer-galleries`) and set `CF_R2_BUCKET` in `.env.local`.
3. Add `CF_WORKER_NAME`, optional `CF_DOMAIN`, generated `NEON_AUTH_COOKIE_SECRET`, `GALLERY_SESSION_SECRET`, `CRON_SECRET`, `RENEWAL_WEBHOOK_SECRET`, and `APP_URL` / `PUBLIC_APP_URL` to `.env.local` (see `.env.example`).
4. Apply migrations (`npm run db:migrate`; use `npm run db:generate` after editing `src/db/schema.ts`), deploy (`npm run deploy`), upload secrets (`npm run secrets:push`, which keeps the owner credential `DATABASE_URL_UNPOOLED` off the Worker), and trust the deployed URL in Neon Auth (`neon neon-auth domain add <APP_URL>`).

### Quality checks

Run before opening a PR:

- `npm run db:check` (Drizzle migration journal consistency)
- `npm run check` (Astro + TypeScript strict check)
- `npm test` (unit tests)
- `npm run build` (production Cloudflare Worker bundle)
