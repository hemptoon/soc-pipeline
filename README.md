# soc-pipeline

Objave za društvene mreže Evolako i BlokVolt (Cloudflare Workers).

Posts for the Evolako and BlokVolt social accounts: a closed review page and, later, automatic publishing to Instagram, Facebook, X and LinkedIn.

## How it works

1. **Drafts are built outside the repo.** `render/build.py` renders the images (photo + text and brand added by code, `render/templates.py`, font Onest) from a private spec and writes one encrypted bundle: `batches/<name>.bundle.enc`. The repo is public, so drafts are committed only encrypted.
2. **Deploy job** (`.github/workflows/deploy.yml`, on every push to `main`): D1 migrations → Worker deploy → review page password → `scripts/ingest.py` decrypts new bundles with the key kept in D1 (`settings.bundle_key`), uploads images to R2 and upserts posts into D1.
3. **Queue page** (`src/index.js`, `https://soc-pipeline.mr-smekhov.workers.dev/`): password login, every post with both images, captions per network, alt text, a «Выйдет» checkbox and a comment. Since 11.12.2026 the queue is automatic: new and reworked posts are scheduled at once (`approved`), and Andrei takes off what he does not want by unticking «Выйдет» (optionally with a comment). `settings.auto_queue = 'off'` in D1 brings back manual approval. A reworked post comes back with a higher `rev` and the old comment shown.
4. **Publishing** (`src/publish.js`, cron every 5 minutes): page «Подключения» (`/connect`) — Meta app secret + «Подключить Facebook и Instagram» (Facebook login → page tokens, which do not expire, and the linked Instagram accounts; pages are matched to brands by name), X API key/secret + «подключить» per brand (OAuth 1.0a, the X login of that account), and the on/off switch. When on, each run publishes at most one due approved post to one network: Instagram (`/{ig}/media` + `media_publish`, alt text), Facebook (`/{page}/photos`, `alt_text_custom`), X (`/2/media/upload` + `/2/tweets`, alt text via `/2/media/metadata`). At most one post per brand and network every 3 hours, 3 tries per network 20 minutes apart, a lock so two runs never publish the same post. LinkedIn — after the Community Management API is approved.
   Tokens and app secrets are stored in D1 `settings` encrypted (AES-GCM, key derived from `ADMIN_PASSWORD`); a new password means connecting again. Test: `node test/oauth1.mjs` (OAuth signature from the X docs, Belgrade time).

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
