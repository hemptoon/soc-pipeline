# soc-pipeline

Objave za društvene mreže Evolako i BlokVolt (Cloudflare Workers).

Posts for the Evolako and BlokVolt social accounts: a closed review page and, later, automatic publishing to Instagram, Facebook, X and LinkedIn.

## How it works

1. **Drafts are built outside the repo.** `render/build.py` renders the images (photo + text and brand added by code, `render/templates.py`, font Onest) from a private spec and writes one encrypted bundle: `batches/<name>.bundle.enc`. The repo is public, so drafts are committed only encrypted.
2. **Deploy job** (`.github/workflows/deploy.yml`, on every push to `main`): D1 migrations → Worker deploy → review page password → `scripts/ingest.py` decrypts new bundles with the key kept in D1 (`settings.bundle_key`), uploads images to R2 and upserts posts into D1.
3. **Review page** (`src/index.js`, `https://soc-pipeline.mr-smekhov.workers.dev/`): password login, every post with both images, captions per network, alt text, a checkbox and a comment. A checkbox approves; a comment without a checkbox asks for a rework. A reworked post comes back with a higher `rev`, status reset to waiting, and the old comment shown.
4. **Publishing** — not connected yet (next: Instagram and Facebook via the Meta Graph API, then X, then LinkedIn after the Community Management API is approved).

## Cloudflare resources

| | |
|---|---|
| Worker | `soc-pipeline` (workers.dev) |
| D1 | `soc-pipeline` (`9c9274f7-9a9d-402e-b997-8515470b9467`) |
| R2 | `soc-pipeline-media`, served at `/m/<key>` (public, the networks fetch images from there) |

## Secrets (GitHub → Settings → Secrets and variables → Actions)

- `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` — deploy.
- `ADMIN_PASSWORD` — the review page password (pushed to the Worker as a secret on every deploy). Without it the page stays closed.

## Rules for posts

Style and caption rules live in the Evolako/BlokVolt project (`Soc_Stil_i_Pravila`). Every image is checked by eye before it goes to review.
