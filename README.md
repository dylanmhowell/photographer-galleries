# Photographer Galleries

Open-source client photo galleries, instant ZIP downloads, favorites lists, and a visual blog layout builder — self-hosted on **Cloudflare Workers + R2 + Neon Postgres**.

Designed to run standalone or pair seamlessly with [photographer-crm](https://github.com/dylanmhowell/photographer-crm).

## Planned Core Features

- **Branded client galleries** with scenes/sections, cover hero, lightbox, and optional PIN/email gates
- **Instant web-size & full-resolution downloads** via streaming Store-mode ZIPs from R2 (no 15-minute wait)
- **Favorites & selection lists** with 1-click Lightroom filename export
- **Visual blog layout builder** exporting clean static Astro MDX / JSON backed by your own R2 CDN
- **1-year archival lifecycle** moving older galleries to R2 Infrequent Access with optional paid yearly renewal
- **Two-way CRM integration** via `photographer-crm`'s `/api/webhooks/gallery` webhook

## License

MIT — free for photographers to self-host and adapt.
