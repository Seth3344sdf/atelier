# Atelier

The creative workspace for brands: save references (Cosmos/Pinterest-style, legally), arrange them on a board, learn the brand's taste, and generate on-brand images and ad packs in every size.

> Status: milestones **M0–M12** are built and verified locally (see "What works"). Integrations that need accounts (Stripe, Resend, fal, Replicate, Anthropic, Drive, Dropbox, Are.na, Unsplash, Inngest) are wired in and fall back to labelled local implementations without keys; they have not been exercised against the live services from this build environment.

## Repository layout

```
apps/
  web/          Next.js 15 (App Router) — UI, API routes, jobs, providers
  extension/    Chrome MV3 extension (Vite + CRXJS + React)
packages/
  db/           SQL migrations (Supabase-compatible), local auth shim, migration runner, RLS tests
  shared/       Zod schemas, size presets, colour maths, plans, seed requirements
DECISIONS.md    Why things are the way they are
.env.example    Every environment variable, all optional except DATABASE_URL/AUTH_SECRET
```

## Quick start (local, no external accounts)

Requirements: Node 22, pnpm 10, Postgres 16 with pgvector (or the Supabase CLI).

```bash
pnpm install
```

```bash
cp .env.example apps/web/.env.local   # then set AUTH_SECRET to 32+ random characters and DATABASE_URL
```

```bash
pnpm db:migrate
```

```bash
pnpm --filter @atelier/web dev
```

Open http://localhost:3000, sign in with any email — in dev without an email provider the magic link is shown on the page. A workspace with 10 free credits is created on first sign-in.

Optional seed data — CC0 images from Openverse only, each licence re-checked:

```bash
pnpm db:seed            # "Atelier Templates" showcase workspace with 6 template boards
```

```bash
pnpm db:seed --demo     # also demo@atelier.local with a 24-image library and a board (--reset rebuilds templates)
```

The seed uses hand-picked images only: CC0 photographs (Openverse ids listed in `apps/web/scripts/seed.ts`) and public-domain or CC0 files from Wikimedia Commons (`apps/web/scripts/commons-sources.json`). Openverse rate-limits anonymous clients; if it refuses, set `SEED_OPENVERSE_CACHE` to a folder of saved Openverse responses (see DECISIONS.md, "Seed data and stock search").

With `ANTHROPIC_API_KEY` set, Claude learns each brand's visual grammar from its images, writes every image prompt and reviews the results (see DECISIONS.md, "Taste harness v2"). To measure how well it learns a brand:

```bash
pnpm --filter @atelier/web exec tsx --conditions=react-server scripts/taste-eval.ts demo-studio --dry-run
```

Drop `--dry-run` to run it for real (about $0.70 of Claude credit on the demo).

The plates on the public pages (botanical prints in holographic foil, NASA photographs in liquid chrome, medieval panels in gold leaf) are rendered from those Commons files by `apps/web/scripts/plates.ts`:

```bash
PLATES_SRC=/path/to/sources pnpm --filter @atelier/web exec tsx scripts/plates.ts
```

Without Inngest, run the worker next to the web server in production. It retries leftover jobs and runs the daily credit grant:

```bash
pnpm --filter @atelier/web worker
```

### With Supabase

`supabase start` (or a hosted project), then set `DATABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`. Auth (magic link + Google), Storage (private buckets) and Realtime presence switch over automatically. Migrations live in `packages/db/supabase/migrations` and can also be applied with `supabase db push`.

## What works (verified)

| Milestone | What | How it was verified |
|---|---|---|
| M0 | Monorepo, schema with RLS on every table, auth (Supabase or local magic link), workspace bootstrap trigger, credits ledger | 14 RLS tests (`packages/db`), sign-in → workspace created in a browser |
| M1 | Library: masonry grid, infinite scroll, search, filters (tag, origin, licence, colour, board), find-similar, multi-select bulk tag / add to board / mark brand-owned / delete, uploads with "what are these?" | Playwright run: upload → cards in ~3s with palette + tags; search/tag/similar/bulk tag |
| M2 | Chrome extension: hover ✦ Save on images ≥150px, context menu, screenshot-of-selection, popup (status, workspace/board pickers, last 5 saves), options, token hand-off | Extension loaded in Chromium: connect → hover-save → visible via API in 0.6s, in Library with source link; screenshot save; bad token → 401 |
| M3 | Imports: ZIP (own exports, manifest-aware), Google Drive Picker, Dropbox Chooser, Are.na OAuth (own channels), Openverse (CC0/PD, licence re-checked), Unsplash (hotlink + attribution + download trigger) | ZIP import in browser; unit tests for manifest, size cap, Openverse licence gating. Drive/Dropbox/Are.na/Unsplash need keys — UI shows "not configured" |
| M4 | Board: tldraw with image cards, notes, swatches, frames, generation slots; library drag-in; grid/masonry auto-arrange; swatches from images; tagging; autosave; presence; "Make campaign" on moodboards | Playwright: create board → drag 20 images → 2 frames → tag → reload → 20 images, 2×10 frames, 20 tagged |
| Board v2 | Feel: free-space placement with a settle animation, drag lift, snapping, sharp originals for cards in view only, animated arrange, empty-board hint. **Assistant panel**: Claude reads the board and attached images, then sorts, groups, frames, writes notes and swatches, finds similar library images and starts generations. Edits apply as one undo step. Quick actions (Tidy, Sort by colour, Frame, Swatches, More like this) work without AI | Headless Chromium: 162 cards pan/zoom/drag at 16.7 ms median frames. Real Claude: "sort by colour + palette note" in 11–16 s (12 cards arranged, note and 6 swatches, undo restores all); "group by subject and frame" → 3 non-overlapping frames. Canned-reply replay: no frame overlaps or covers outsiders. e2e: quick actions, attachment upload, local-mode answer, panel state remembered. 22 unit tests (`board-assistant`, `board-layout`) |
| M5 | Taste engine: per-workspace profile (palette with roles, mood, subjects, lighting, composition, 8–14 references, 120–200-word brief, avoid list), versioned; auto-rebuild at 15 assets then every 10 new images/ratings; Taste page with editable brief (→ new version), history + restore, feedback counts, LoRA card behind `FEATURE_LORA_TRAINING` | Playwright: 40 images → taste v5, palette led by the brand terracotta `#c3512f`, 125-word brief; edit → v6; restore → v7. Unit tests for weights, roles, mood/avoid exclusivity |
| M6 | Onboarding: 7 resumable steps (brand → 20 inspiration → 10 past work → 5 products + logo → colours (pre-filled from your images) & fonts → 3 "never" examples + avoid words → build) with a live seed meter; ends with a starter pack of 8 Instagram posts (credits granted once) | Playwright: full flow in **0.33–0.42 min** with local providers; 8 outputs at 1080×1350; approving one writes `taste_feedback` |
| M7 | Studio: 8 modes (generate, from references, variations, edit, inpaint with a mask painter, expand, remove background, upscale 2×/4×), size presets + prompt starters, draft/final, taste on/off, advanced drawer showing the exact assembled prompt/negative/model/size/cost, history, brand-match % per output, 👍/👎/♥ feeding the taste loop, "Open in Studio" from the library, generation slots on boards | Playwright: "Generate 4 Instagram posts of our product on a beach" → 4 × 1080×1350 in **4.5–8.5 s** (local provider), prompt contains the brand palette; approve → `taste_feedback`; expand → 1080×1920, inpaint, remove-bg, upscale → 2160×2700, variations; out of credits → 402; board slots fill in 15 s and persist |
| M8 | Export: one image → any of 13 presets (8 by default) in one ZIP; smart crop (subject-aware) or AI expand per size; optional logo / text overlay in brand fonts and colours; files named `brand_campaign_preset_WxH.ext`; Exports page with 1-hour signed download links; "Export sizes" from Studio, the library bulk bar and campaigns | Playwright: product photo × 8 presets in **8.0 s**, every file the exact size, subject fully visible in **8/8** (contact sheet checked by eye) |
| M9 | Campaigns: moodboard → brief + channels (Instagram, Facebook, TikTok, LinkedIn, X, Pinterest, YouTube, display) → 12 options → pick favourites → every size for the chosen channels → ZIP. Billing: Stripe Checkout for plans and credit top-ups, customer portal, idempotent webhook, founding-brand trial + lifetime coupon, Team seat sync, daily monthly-credit grants, plan limits (images / boards / seats). Settings: general (usage vs limits, showcase opt-in), brand kit, members & invites, billing (plans, ledger), extension tokens | Playwright: campaign with 3 channels → 12 options in 19 s → 3 favourites → 18 files, 18/18 subject visible. Settings: invite blocked on Free (402), allowed on Pro, teammate accepts and both see each other's presence on a board. 10 webhook/credit unit tests incl. a signed payload, retries and trial double-grant |
| M10 | Trust & safety + admin (`/admin`, `ADMIN_EMAILS` only): overview (users, workspaces, founding spots, 30-day AI cost by provider/operation, takedown and feedback counts, recent audit log), DMCA queue (public `/copyright` form → notice → admin picks matching assets → removed + bytes deleted + saver emailed; one strike per notice, **3 strikes suspend**), user search with suspend / reinstate (reason audited, extension tokens revoked) | Playwright: 4 notices (1 via the public form) → 3 removals give strikes 1/2/3 and the third suspends the saver (`/suspended`, APIs 403); removal emails + complainant receipts in the outbox; suspend/reinstate from the UI; non-admins get 403 on every admin API |
| M11 | Cold start: admin **concierge** (create a founding workspace with the founder's consent stored verbatim → upload their images by kind → build taste + starter pack → "Hand over" invite; on accept the founder owns it, the admin leaves, the founder's empty auto-workspace is removed), **founding brands** (50 max, Pro limits + 400 credits from day one), **template gallery** (boards that showcase-opted-in workspaces mark as templates; only CC0 / owned / generated images are shown or copied), **weekly feedback** prompt for founding brands (from day 4) feeding `/admin/feedback` | Playwright: concierge brand with 40 images → taste v4 + 8-image starter pack in 11 s → hand-over → founder lands in the library, admin membership 0, uploads by admin → 404. Solace board marked as template → founder previews and uses it → 6 images copied as `third_party_saved` references, training off. Founder feedback 9/10 shows in admin. 5 concierge + 4 template unit tests |
| M12 | Seed script (`pnpm db:seed`, CC0 Openverse images only, licence re-checked per image; showcase templates + optional demo account), background worker for deployments without Inngest, Playwright e2e suite covering every acceptance criterion, ESLint clean (`no-explicit-any` as an error), production build, loading/empty/error states audited, production never shows the sign-in link | Seed run against a local Openverse mock: 51 template + 24 demo images, all CC0 (checked in SQL: CC0 attribution, source URLs, training off), the non-CC0, licence-changed and Public Domain Mark traps rejected, re-run idempotent. **8/8 e2e specs pass** (2.4 min on Turbopack dev): extension save in the library in < 5 s, onboarding in 23.6 s, 4 × 1080×1350 in 4.9 s, 8-size ZIP with exact sizes and ≥ 7/8 subject visible. 84 unit tests (web 60, RLS 14, shared 7, extension 3). `next build` passes; `next start` smoke test: protected routes redirect, admin API 401, no sign-in link |

## Tests

```bash
pnpm --filter @atelier/db test          # RLS (needs a Postgres test DB: atelier_test)
```

```bash
pnpm --filter @atelier/web test         # unit tests
```

```bash
pnpm --filter @atelier/extension test   # extension unit tests
```

```bash
pnpm test:e2e                           # Playwright, against the dev server (Turbopack; started if not running)
```

The e2e suite runs against the local stack. It needs a migrated database and these `apps/web/.env.local` values:

- No `RESEND_API_KEY`, so the dev server shows the sign-in link on the page.
- `REMOTE_FETCH_ALLOW_HOSTS=127.0.0.1`: the suite serves its own fixture images on `127.0.0.1:4011`.
- `ADMIN_EMAILS=admin@atelier.test` (or set `E2E_ADMIN_EMAIL`).

Leave `FAL_KEY` unset so generation uses the local provider. The suite generates its fixtures with sharp. Before the timed checks it warms up the dev server's routes, so on-demand compilation isn't counted.

| Spec | Covers |
|---|---|
| `01-states` | Empty states on every workspace page, the 404 page, error state + retry, other workspaces unreachable |
| `02-library-extension` | Upload dialog; extension token → save → in the library **within 5 s** with its source; bad token 401 |
| `03-onboarding-studio-export` | 7-step onboarding **under 5 min** → starter pack of **8 × 1080×1350**; Studio "Generate 4 Instagram posts…" → **4 × 1080×1350 under 60 s**; one image → **8 sizes in one ZIP**, each file its exact size |
| `04-board` | **20 images, 2 frames and tags persist after reload** |
| `05-trust` | Public DMCA notice → admin removal → strike + emails; the removed image can't be saved again; non-admins get 403 |
| `06-templates` | Showcase opt-in + template flag in the UI → another brand copies it; only CC0/owned/generated images travel, as references with training off |

## Chrome extension

```bash
VITE_APP_URL=http://localhost:3000 pnpm --filter @atelier/extension build
```

Load `apps/extension/dist` via chrome://extensions → Developer mode → Load unpacked. Click the icon → "Connect your Atelier account".

## Integrations (all optional)

| Feature | Variables |
|---|---|
| Claude (image analysis, taste harness, board assistant) | `ANTHROPIC_API_KEY` (model `claude-opus-5-5` by default) |
| Image generation/editing (Nano Banana, Flux, inpaint, expand, remove-bg, upscale) | `FAL_KEY` |
| CLIP embeddings | `REPLICATE_API_TOKEN` or `FAL_KEY` |
| Email | `RESEND_API_KEY`, `EMAIL_FROM` |
| Billing | `STRIPE_*` (webhook: `${APP_URL}/api/stripe/webhook`, events listed in `.env.example`) |
| Google Drive Picker | `NEXT_PUBLIC_GOOGLE_CLIENT_ID`, `NEXT_PUBLIC_GOOGLE_API_KEY`, `NEXT_PUBLIC_GOOGLE_APP_ID` |
| Dropbox Chooser | `NEXT_PUBLIC_DROPBOX_APP_KEY` |
| Are.na | `ARENA_CLIENT_ID`, `ARENA_CLIENT_SECRET` (redirect URI `${APP_URL}/api/import/arena/callback`) |
| Unsplash | `UNSPLASH_ACCESS_KEY` |
| Background jobs | `INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY` (otherwise an inline runner is used). Endpoint `/api/inngest`; includes a daily monthly-credits cron |
| tldraw production licence | `NEXT_PUBLIC_TLDRAW_LICENSE_KEY` |

Without keys, local fallbacks are used and labelled in the UI.

## Legal model in one paragraph

Images enter only through user-initiated, legal routes (one-at-a-time extension saves, your own uploads/exports, files you pick in Drive/Dropbox, your own Are.na channels, CC0/public-domain Openverse, hotlinked Unsplash). Every asset records origin, source URLs, licence, attribution and `allow_ai_training` (false by default, and impossible for saved third-party images). Workspace data is private by Postgres RLS. Saved web images are used only as temporary references during generation and never to train anything. See `/copyright` for the DMCA process.
