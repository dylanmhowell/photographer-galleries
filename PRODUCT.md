# Photographer Galleries

Open-source client photo galleries, instant ZIP downloads, favorites lists, and a visual Astro blog builder — self-hosted on **Cloudflare Workers + R2 + Neon Postgres**, without print-store clutter or SaaS bloat.

Designed to run standalone or pair seamlessly with [photographer-crm](https://github.com/dylanmhowell/photographer-crm).

## Who it's for

- Wedding, portrait, and boudoir photographers who want fast, branded client galleries they own
- Studios storing hundreds of gigabytes of images who want ~$1–$10/mo R2 storage instead of $40–$50/mo gallery subscriptions
- Photographers using Astro who want a visual blog layout builder without slow third-party JS embeds

## Three-Tier Access Model

1. **Admin (Photographer):** Full Neon Auth login (`ALLOW_SIGNUP=false` single-owner mode by default). Manages galleries, folders (customizable grouping label in Settings), uploads, studio branding, guest lists, blog stories, and CRM delivery.
2. **Client (Couple / Primary Subject):** Receives a private Client Link (`/g/<slug>/client/<token>`), which sets an `HttpOnly` signed session cookie and redirects to the clean `/g/<slug>` URL so sharing the address bar never leaks Client privileges. Clients can hide/unhide photos from guests, download full-res files, and manage Favorites lists.
3. **Guests (Friends, Family, Vendors):** Never forced to create passwords. Depending on the gallery's privacy level, guests enter their email (and optional shared gallery password) to browse, heart Favorites, and download permitted sizes.

## Three Per-Gallery Privacy Levels

| Privacy Mode | Who Can View | Best For |
|---|---|---|
| **Standard** *(default)* | Anyone with the unguessable link (+ optional guest email gate) | Weddings, engagements, events |
| **Password Protected** | Link + shared gallery password (+ optional separate Download PIN) | Families, minors, corporate, VIP weddings |
| **Private / Client-Only** | Guests disabled; requires Client Link + passcode or 6-digit email OTP | Boudoir, intimate, strictly private sessions |

All client photos live in a **private R2 bucket** (no public bucket URL). Gallery images are served only after verifying the signed session cookie (`private, no-store` for Private/Boudoir galleries). Only photos explicitly placed inside a **published** blog story are exposed on a public, edge-cached `/blog-media/` route.

## Core Architecture

- **Pre-generated image variants at upload time:** `thumb` (~600px WebP), `web` (~2048px JPEG), and `full` (original JPEG) + stored `crc32` & byte sizes → zero image-transformation bills and instant streaming Store-mode ZIP downloads with real browser progress bars.
- **1-Year Archival Lifecycle:** Galleries default to a 12-month active window (`expiresAt`), then transition to `archived` (R2 Infrequent Access) with an optional yearly renewal flow triggered directly or via `photographer-crm`.
- **Two-Way CRM Integration:** Publishes delivered galleries to `photographer-crm`'s `POST /api/webhooks/gallery` and accepts renewal extensions via `POST /api/webhooks/renewal`.

## Non-goals (for now)

Integrated print-lab storefronts, video hosting, AI slideshow/reel generators, and multi-tenant SaaS billing.
