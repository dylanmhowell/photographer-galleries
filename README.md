# Photographer Galleries

Open-source client photo galleries, instant streaming ZIP downloads, Favorites lists with Lightroom export, and a visual Astro blog layout builder — self-hosted on **Cloudflare Workers + R2 + Neon Postgres**, with zero per-gigabyte SaaS markups or slow third-party blog embeds.

Designed to run standalone or pair seamlessly with [photographer-crm](https://github.com/dylanmhowell/photographer-crm).

---

## Features

### 1. Three-Tier Access Model (Zero Guest Friction)

- **Admin (Photographer):** Full Neon Auth login (`ALLOW_SIGNUP=false` single-owner mode by default). Manages galleries, folders (customizable grouping label in Settings), uploads, studio branding, visitors, Favorites, archival lifecycle, blog stories, CRM delivery, standalone gallery delivery emails, guest preview, and cover photo focal point.
- **Client (Couple / Primary Subject):** Receives a private **Client Link** (`/g/<slug>/client/<token>`), which sets an `HttpOnly`, HMAC-signed session cookie and immediately redirects to the clean `/g/<slug>` URL so sharing their browser address bar never leaks Client privileges. The studio gallery page can show and copy the current Client Link at any time; older galleries created before encrypted token storage need one **Rotate Client Link** before the URL can be shown again. Clients can hide/unhide individual photos from guests, download full-resolution files without a guest PIN, and curate named Favorites lists.
- **Guests (Friends, Family, Vendors):** Never forced to create accounts or remember passwords. Depending on the gallery's privacy level, guests enter their email (and optional shared password) to browse, heart Favorites, and download permitted sizes.

### 2. Three Per-Gallery Privacy Modes

| Privacy Mode | Access Flow | Best For |
| --- | --- | --- |
| **Standard** *(default)* | Unguessable `/g/<slug>` link + optional guest email gate (for Favorites & expiry notices) | Weddings, engagements, events |
| **Password Protected** | Link + shared gallery password (PBKDF2 hashed) + optional separate Download PIN | Families, minors, corporate, VIP weddings |
| **Private / Client-Only** | Guests disabled completely; requires private Client Link (+ optional passcode) or 6-digit email OTP (`private, no-store` cache headers) | Boudoir, intimate, strictly private sessions |

All client photos live in a **private Cloudflare R2 bucket** (no public bucket URL). When R2 S3 credentials are configured, `standard` and `password` galleries mint time-bucketed presigned R2 `GET` URLs after verifying gallery access — serving thumbnails and lightbox images directly from R2 with **zero Worker requests per photo**. `private` (client-only) galleries and setups without S3 credentials stream images through `/media/<galleryId>/<photoId>/<variant>` after verifying Admin ownership or a valid signed session cookie.

### 3. Instant Streaming ZIP Downloads

- Images are resized client-side (browser uploader) or locally (CLI uploader) into three variants at upload time: `thumb.webp` (~600px), `web.jpg` (~2048px), and `full.jpg` (original), storing exact byte sizes and IEEE 802.3 CRC-32 checksums in Postgres.
- Full-gallery, single-folder, and Favorites ZIP downloads stream directly from R2 in Store mode (zero compression CPU, zero memory buffering) with an exact `Content-Length` header for real browser progress bars and automatic multi-part splitting for large weddings.

### 4. 1-Year Archival Lifecycle & Automated R2 Infrequent Access

- Delivered galleries default to a 12-month active window (`expiresAt`).
- A daily archival job sends idempotent **30-day** and **7-day** expiration reminders via Resend, then transitions expired galleries to `archived` and copies their R2 objects to `STANDARD_IA` (Infrequent Access) when R2 S3 credentials are configured.
- Galleries can be restored and extended for another year in one click from the studio dashboard or automatically via `POST /api/webhooks/renewal`.

### 5. Visual Astro Blog Builder & Portable Bundles

- Compose responsive **1-up, 2-up, 3-up, 1+2 collage, and 2+1 collage** rows alongside headings and Markdown copy in `/app/stories`.
- **Three zero-JS export workflows:**
  1. **Hosted on Galleries:** Only photos explicitly placed in a *published* story are served on the edge-cached `/blog-media/<storySlug>/<photoId>/<variant>` route (`Cache-Control: public, max-age=31536000, immutable`), paired with build-time JSON at `GET /api/public/stories`.
  2. **Website R2 / Custom CDN (Decoupled):** Rewrites all image URLs to your website's own bucket/CDN so you can archive or delete client galleries while keeping blog posts live forever.
  3. **Astro Local Assets (`<Image />`):** Emits static `astro:assets` ES imports and streams a self-contained **Portable Bundle (`.zip`)** containing `<slug>.mdx`, `<slug>.html` (for WordPress / Showit / Squarespace / Ghost), `blog-story.css`, `story.json`, and all 2048px JPEGs in `images/`.

### 6. Two-Way `photographer-crm` Integration

- **Outbound:** One-click **Publish & Deliver to CRM** pushes the gallery URL, optional password/PIN, expiration date, and delivery note to `photographer-crm`'s `POST /api/webhooks/gallery`.
- **Inbound:** `photographer-crm` (or any billing automation) can renew and un-archive a gallery via `POST /api/webhooks/renewal`.

---

## Tech Stack

- **Framework:** Astro 7 (SSR on Cloudflare Workers via `@astrojs/cloudflare` v15) + Tailwind CSS v4
- **Storage & Edge:** Cloudflare Workers, Cloudflare R2 (private bucket), Cloudflare KV (sessions & edge rate limiting)
- **Database & Auth:** Neon Postgres (Drizzle ORM) + Neon Auth
- **Email (optional):** Resend (6-digit Private gallery OTPs, standalone gallery delivery emails, and 30d/7d expiration reminders)

---

## Self-Hosting Guide

### Prerequisites

- Node.js `>= 22.23.4`
- A [Cloudflare](https://dash.cloudflare.com/) account with Workers & R2 enabled (`npx cf login`)
  - **Recommended:** **Cloudflare Workers Paid ($5/month)** — unlocks 10M requests/month and 10,000 subrequests/invocation so full-gallery streaming ZIP downloads and automated R2 `STANDARD_IA` archival transitions work without artificial part limits.
  - **Staying on Workers Free:** Configure R2 S3 API keys below (so gallery browsing uses direct presigned R2 `GET` URLs with 0 Worker requests per photo), set `MAX_ZIP_PHOTOS_PER_PART=40` in `.env.local` to stay under the Free 50-subrequest per-invocation cap on ZIP downloads, and use a native R2 bucket Lifecycle Rule for Infrequent Access archival.
- A [Neon](https://neon.tech/) account (`npx neon auth`)
- *(Optional)* A [Resend](https://resend.com/) account with a verified sending domain for OTP, delivery, and expiry reminder emails

### 1. Clone & install

```bash
git clone https://github.com/dylanmhowell/photographer-galleries.git
cd photographer-galleries
npm ci
```

### 2. Provision Neon Postgres + Neon Auth

```bash
neon init -y --services postgres,auth
neon deploy
```

This creates your Neon project, enables Neon Auth, and writes `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, and `NEON_AUTH_*` values into `.env.local`.

> **Tip:** For production hardening, create a least-privilege Postgres role for `DATABASE_URL` and keep the database owner connection string in `DATABASE_URL_UNPOOLED` (which stays local and is stripped automatically by `npm run secrets:push`).

### 3. Create a private Cloudflare R2 bucket

```bash
npx cf r2 bucket create photographer-galleries
```

Leave **Public Development URL / Custom Domain** disabled — client photos are served privately through the Worker.

#### Recommended: R2 S3 API keys (direct presigned media delivery, browser/CLI uploads & Infrequent Access archival)

Browser uploads and `/media/` serving work out of the box via the Worker's built-in R2 binding fallback, but configuring an R2 S3 API token unlocks:
- **Direct browser-to-R2 presigned `GET` URLs** for `standard` and `password` galleries (time-bucketed hourly for browser caching; cuts Worker requests by ~95% while keeping the bucket private and keeping `private` galleries cookie-proxied)
- **Direct browser-to-R2 presigned `PUT` uploads** (bypassing Worker request-size limits for large RAW-derived JPEGs)
- **Local CLI batch uploads** via `scripts/upload-gallery.mjs`
- **Automated `STANDARD` ↔ `STANDARD_IA` storage-class transitions** during archival & renewal

1. In the Cloudflare dashboard, go to **R2 → Manage R2 API Tokens → Create API Token** with **Object Read & Write** scoped to your `photographer-galleries` bucket.
2. Add `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and `R2_BUCKET_NAME` to `.env.local`.
3. Add a CORS policy on the R2 bucket so browser presigned requests succeed from your gallery domain:

```json
[
  {
    "AllowedOrigins": ["https://galleries.yourdomain.com", "http://localhost:4321"],
    "AllowedMethods": ["GET", "PUT", "HEAD"],
    "AllowedHeaders": ["Content-Type"],
    "MaxAgeSeconds": 3600
  }
]
```

### 4. Configure `.env.local`

Copy `.env.example` to `.env.local` (or merge with the values created by `neon deploy`) and fill in your secrets:

```bash
# Generate 32+ char secrets
openssl rand -base64 32
```

Key variables in `.env.local`:

- `NEON_AUTH_COOKIE_SECRET` — 32+ char secret for Neon Auth session cookies
- `GALLERY_SESSION_SECRET` — 32+ char secret for signing Client/Guest cookies, AES-256-GCM encryption of stored CRM secrets, and encryption of stored Client Link tokens
- `APP_URL` & `PUBLIC_APP_URL` — your deployed origin (e.g. `https://galleries.yourdomain.com`)
- `ALLOW_SIGNUP=false` — locks sign-up automatically after your studio owner account is created
- `CRON_SECRET` & `RENEWAL_WEBHOOK_SECRET` — Bearer secrets protecting `/api/cron/daily` and `/api/webhooks/renewal`
- `CF_WORKER_NAME`, `CF_R2_BUCKET`, optional `CF_DOMAIN`, optional `CF_SESSION_KV_ID`, optional `CF_CRON_SCHEDULE`
- *(Optional)* `RESEND_API_KEY`, `EMAIL_FROM`, `EMAIL_REPLY_TO` — without `RESEND_API_KEY`, OTP codes, delivery emails, and expiry reminders log to the server console for local development
- *(Optional)* `APP_NAME`, `APP_LOGO_URL`, `APP_FAVICON_URL`, `APP_FAVICON_ICO_URL`, `APP_APPLE_TOUCH_ICON_URL` — customize deployment-level chrome branding

### 5. Run database migrations, deploy Worker, upload secrets & trust domain

```bash
# 1. Apply committed Drizzle SQL migrations to Neon Postgres
npm run db:migrate

# 2. Build and deploy the Cloudflare Worker
npm run deploy

# 3. Upload runtime secrets to the Worker
# (automatically strips DATABASE_URL_UNPOOLED, local CF_* deploy vars, and DEMO_* vars)
npm run secrets:push

# 4. Trust your deployed origin in Neon Auth
neon neon-auth domain add https://galleries.yourdomain.com
```

Production deployments use versioned SQL migrations in `drizzle/` (`npm run db:generate` when changing `src/db/schema.ts`, then `npm run db:migrate`). For quick local prototyping or migrating an existing pre-migration database that was initialized with `db:push`, `npm run db:push` remains available.

### 6. Create your studio owner account

Open `https://galleries.yourdomain.com/signup`, create your photographer account, and configure your logo, fonts, colors, and defaults in **Studio & Branding** (`/app/settings`). With `ALLOW_SIGNUP=false`, `/signup` locks automatically after the first studio is created.

### Optional: Automatic Deploys with Cloudflare Workers Builds

Instead of running `npm run deploy` / `npm run deploy:demo` manually after every merge to `main`, connect your GitHub repo in the Cloudflare dashboard (**Workers & Pages → `<worker>` → Settings → Builds**):

| Setting | Studio Worker | Public Demo Worker |
| --- | --- | --- |
| **Production branch** | `main` | `main` |
| **Build command** | `npm run build` | `npm run build:demo` |
| **Deploy command** | `npm run deploy:prebuilt` | `npm run deploy:prebuilt` |
| **Build variables** | `CF_WORKER_NAME`, `CF_R2_BUCKET`, `CF_SESSION_KV_ID`, optional `CF_DOMAIN`, `CF_CRON_SCHEDULE` | `CF_DEMO_WORKER_NAME`, `CF_DEMO_R2_BUCKET`, `CF_DEMO_SESSION_KV_ID`, optional `CF_DEMO_DOMAIN` |

Notes for Workers Builds:
- **Runtime secrets stay on the Worker:** Keep `DATABASE_URL`, `NEON_AUTH_*`, `GALLERY_SESSION_SECRET`, etc. in **Variables & Secrets** (pushed via `npm run secrets:push` / `npm run secrets:push:demo`), not in Build variables.
- **Database migrations stay manual:** Do not put `DATABASE_URL_UNPOOLED` in Cloudflare. When a PR includes a new migration in `drizzle/`, run `npm run db:migrate` (or `npm run db:migrate:demo` for demo) yourself. For pre-migration databases created with `db:push`, use `npm run db:push` / `npm run db:push:demo`.
- **Preview builds:** Leave non-production branch builds disabled (or configure a dedicated preview branch database) so feature PRs never touch your production Neon branch or R2 bucket.
- **Existing Worker drift:** If a Worker was updated manually with `cf deploy`, Workers Builds will overwrite the active version on the next push to `main`.

---

## Optional Public Demo Deployment

You can deploy a separate, read-only public demo Worker (`--mode demo`) backed by an isolated Neon `demo` branch and a separate R2 bucket without touching your studio deployment:

1. Create a Neon `demo` branch and a separate R2 bucket (`npx cf r2 bucket create photographer-galleries-demo`).
2. Create `.env.demo` (gitignored) with the demo branch `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `NEON_AUTH_*`, `CF_DEMO_WORKER_NAME`, `CF_DEMO_R2_BUCKET`, optional `CF_DEMO_DOMAIN`, and:

```dotenv
DEMO_LOGIN_ENABLED=true
DEMO_EMAIL=demo@example.com
DEMO_PASSWORD=replace-with-strong-demo-password
DEMO_STUDIO_NAME="Cedar & Light Photography"
```

3. Apply migrations, deploy, upload secrets, trust the demo origin, and seed sample galleries & blog stories:

```bash
npm run db:migrate:demo
npm run deploy:demo
npm run secrets:push:demo
neon neon-auth domain add https://demo.yourdomain.com
npm run seed:demo
```

`npm run seed:demo` is **idempotent** and includes built-in production safety guards (refuses to run without `--demo`, refuses `NEON_BRANCH=production|main`, and refuses if `DATABASE_URL` or R2 bucket matches `.env.local`). It seeds:
- **Studio branding** (`Cedar & Light Photography`)
- **3 live galleries** covering all 3 privacy modes with real generated `thumb.webp`, `web.jpg`, and `full.jpg` images + valid CRC-32s uploaded to the demo R2 bucket (via R2 S3 SigV4 if configured, or automatic `wrangler r2 object put` fallback):
  - **Standard wedding gallery:** `/g/demo-payette-lake-wedding` (4 folders, visitors, and a sample `Album Selects` Favorites list)
  - **Password-protected family gallery:** `/g/demo-boise-foothills-family` (password: `cedar2026`, Download PIN: `4821`)
  - **Private client-only gallery (dark theme):** `/g/demo-elena-private-studio` (passcode: `studio2026` on demo deployments)
- **2 published Blog Stories** using demo gallery photos so `/app/stories`, `/blog-media/`, MDX/HTML/ZIP export, and `/api/public/stories` work immediately.

> **Security note:** Never enable `DEMO_*` secrets on your live studio Worker. `npm run secrets:push` automatically strips all `DEMO_*` keys when uploading `.env.local`.

---

## Local CLI Batch Uploader

For 500+ photo weddings or migrating existing Lightroom exports directly from disk, use the resumable CLI uploader:

```bash
# Install sharp once as a dev dependency (not bundled into the Worker)
npm i -D sharp

# Upload a directory (subfolders become gallery folders automatically; existing filenames are skipped)
node --import ./scripts/ts-loader.mjs scripts/upload-gallery.mjs \
  --gallery hannah-and-devon \
  --dir "/path/to/2026-Wedding-Export" \
  --concurrency 4
```

Requires `.env.local` with `DATABASE_URL`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and `R2_BUCKET_NAME`.

---

## Daily Archival Cron Setup

### Option A: Native Cloudflare Cron Trigger (wired automatically)

Studio deployments (`npm run deploy`) automatically register a daily Cloudflare Workers Cron Trigger in `cloudflare.config.ts` (`0 7 * * *` — 07:00 UTC daily), wired to `src/worker.ts`'s `scheduled()` handler:

- Sends idempotent 30-day and 7-day expiry reminders via Resend.
- Archives expired galleries (`expiresAt <= now`) and transitions R2 objects to `STANDARD_IA`.
- Automatically skipped on `--mode demo` deployments.

Customize the schedule via `CF_CRON_SCHEDULE` in `.env.local` (or set `CF_CRON_SCHEDULE=off` to disable the native trigger).

### Option B: External Cron Scheduler (`POST /api/cron/daily`)

You can also trigger the exact same archival runner externally (or manually) with `Authorization: Bearer <CRON_SECRET>`:

```bash
curl -X POST https://galleries.yourdomain.com/api/cron/daily \
  -H "Authorization: Bearer $CRON_SECRET"
```

Example GitHub Actions workflow (`.github/workflows/daily-archival.yml`):

```yaml
name: Daily Gallery Archival
on:
  schedule:
    - cron: "0 7 * * *"
  workflow_dispatch:
jobs:
  run:
    runs-on: ubuntu-latest
    steps:
      - run: |
          curl --fail-with-body -X POST "${{ secrets.GALLERIES_URL }}/api/cron/daily" \
            -H "Authorization: Bearer ${{ secrets.CRON_SECRET }}"
```

---

## Two-Way `photographer-crm` Integration

### Outbound: Deliver Galleries to `photographer-crm`

1. In **Studio & Branding** (`/app/settings`), enter your CRM webhook URL (`https://crm.yourdomain.com/api/webhooks/gallery`) and Bearer secret (or set `CRM_WEBHOOK_URL` / `CRM_WEBHOOK_SECRET` in `.env.local`).
2. On any gallery page (`/app/galleries/<id>`), add the client's email (or `CRM Job ID`) and click **Publish & Deliver to CRM**.
3. `photographer-galleries` sends `galleryUrl`, `expiresAt`, optional `password` / `downloadPin`, `message`, `requireFullPayment`, `notify`, and `markCompleted` directly to your CRM client portal. The payload still sends `galleryUrl` as the guest URL (`/g/<slug>`) and includes an optional `clientUrl` when the Client Link can be recovered from encrypted storage.
4. Photographers can also use the **Email client** on the gallery page to send the Guest Link and recoverable Client Link directly to the client, without involving CRM.
5. Use **Preview as guest** to see password/email gates exactly the way a visitor would.
6. Clicking the cover photo on the gallery page sets the hero focal point; setting a new cover photo recenters it.

### Inbound: Create Draft Galleries on Booking (`POST /api/webhooks/galleries`)

When a job is booked in `photographer-crm`, send a `POST` request to `/api/webhooks/galleries` authenticated with `Authorization: Bearer <CRM_INBOUND_WEBHOOK_SECRET || RENEWAL_WEBHOOK_SECRET>`:

```bash
curl -X POST https://galleries.yourdomain.com/api/webhooks/galleries \
  -H "Authorization: Bearer $CRM_INBOUND_WEBHOOK_SECRET" \
  -H "Content-Type: application/json" \
  -d '{
    "crmJobId": "job_12345",
    "title": "Hannah & Devon Wedding",
    "eventDate": "2026-10-14",
    "location": "Payette Lake, Idaho",
    "clientName": "Hannah & Devon",
    "clientEmail": "couple@example.com"
  }'
```

This endpoint is **idempotent on `crmJobId`** (re-sending for the same job returns the existing gallery with `"created": false`) and returns `galleryId`, `slug`, `adminUrl`, `guestUrl`, and the recoverable `clientUrl`.

### Outbound: Visitor, Favorites & Download Activity Sync

Configure **CRM activity webhook URL** in **Studio & Branding** (or `CRM_ACTIVITY_WEBHOOK_URL`) to push structured `POST` events (`gallery.visitor_accessed`, `gallery.favorite_updated`, and `gallery.downloaded`) with `crmJobId`, `galleryId`, `visitor`, and `favorite`/`download` details back to your CRM using the same Bearer secret.

### Automatic Static-Site Rebuilds (Blog Deploy Hook)

Configure **Website rebuild deploy hook URL** in **Studio & Branding** (or `BLOG_DEPLOY_HOOK_URL`) — for example, a Cloudflare Pages or GitHub Actions webhook — to automatically trigger a static-site rebuild whenever a published blog story is published, edited, unpublished, or deleted, or manually via **Trigger Site Rebuild** in `/app/stories`.

### Inbound: Renew & Un-archive Galleries from `photographer-crm`

When a client pays an annual archive renewal invoice, send a `POST` request to `/api/webhooks/renewal` authenticated with `Authorization: Bearer <RENEWAL_WEBHOOK_SECRET>`:

```bash
curl -X POST https://galleries.yourdomain.com/api/webhooks/renewal \
  -H "Authorization: Bearer $RENEWAL_WEBHOOK_SECRET" \
  -H "Content-Type: application/json" \
  -d '{
    "slug": "hannah-and-devon",
    "extendMonths": 12,
    "restoreStorage": true
  }'
```

Lookup accepts any one of `galleryId`, `slug`, or `crmJobId`. Renewal extends `expiresAt` from `max(existingExpiresAt, now)` by `extendMonths`, sets `status = "active"`, clears reminder timestamps, and restores R2 objects from `STANDARD_IA` back to `STANDARD`.

---

## Astro Blog Integration

### Option A: Exported `.mdx` or Portable Bundle (`.zip`)

1. Compose your post visually in `/app/stories`, switch to the **Export** tab, and choose your image hosting mode:
   - **Hosted on Galleries:** Uses live edge-cached `/blog-media/<slug>/<photoId>/web` URLs with responsive `srcset`.
   - **Website R2 / Custom CDN:** Uses your website's own bucket URL (configure a default in **Studio & Branding**). Download the `.zip` bundle and upload `images/*.jpg` to your website bucket.
   - **Astro Local Assets (`<Image />`):** Download the `.zip` bundle, copy `images/*.jpg` into `src/assets/blog/<slug>/`, and drop `<slug>.mdx` into `src/content/blog/`.
2. Include `blog-story.css` (~18 lines of responsive CSS for `.pg-story-*` rows, included in the `.zip` or copied via **Copy Layout CSS**) once in your Astro global stylesheet.

### Option B: Build-Time Astro Content Layer (`GET /api/public/stories`)

Fetch published stories at Astro build time with zero client-side JavaScript:

```ts
// src/content.config.ts
import { defineCollection, z } from "astro:content";

const GALLERIES_ORIGIN = "https://galleries.yourdomain.com";

export const collections = {
  stories: defineCollection({
    loader: async () => {
      const listRes = await fetch(`${GALLERIES_ORIGIN}/api/public/stories`);
      if (!listRes.ok) throw new Error(`Failed to fetch stories (${listRes.status})`);
      const { stories } = await listRes.json();

      const details = await Promise.all(
        stories.map(async (item: { slug: string }) => {
          const res = await fetch(
            `${GALLERIES_ORIGIN}/api/public/stories/${encodeURIComponent(item.slug)}`,
          );
          if (!res.ok) throw new Error(`Failed to fetch story ${item.slug}`);
          return res.json();
        }),
      );

      return details.map((story) => ({ id: story.slug, ...story }));
    },
    schema: z.object({
      slug: z.string(),
      title: z.string(),
      description: z.string(),
      pubDate: z.string(),
      categories: z.array(z.string()),
      tags: z.array(z.string()),
      heroImage: z
        .object({
          width: z.number(),
          height: z.number(),
          alt: z.string(),
          urls: z.object({ thumb: z.string(), web: z.string() }),
        })
        .nullable(),
      blocks: z.array(z.any()),
    }),
  }),
};
```

---

## Local Development & Quality Checks

```bash
# Start local dev server (background mode)
npx astro dev --background
npx astro dev status
npx astro dev logs
npx astro dev stop

# Run strict Astro + TypeScript checks, unit tests, and production Worker build
npm run check
npm test
npm run build
```

---

## License

MIT — free for photographers to self-host, customize, and adapt.
