# DECISIONS

Decisions made while building Atelier, with the reason for each. Newest sections are appended per milestone.

## Environment this was built in

| Constraint | Effect |
|---|---|
| Docker image pulls blocked (registry CDN 403) | `supabase start` cannot run here. Built against plain Postgres 16 + pgvector 0.6 with a small **auth shim** (`packages/db/supabase/local-shim.sql`) that recreates `auth.users`, `auth.uid()`, `auth.jwt()` and the `anon/authenticated/service_role` roles. The same migrations run unchanged on Supabase (the shim is skipped when `auth.users` already exists). |
| No API keys (Anthropic, fal, Replicate, Stripe, Resend, Google, Dropbox, Are.na, Unsplash) | Every provider has a real implementation **and** a local fallback chosen automatically when its key is missing. Fallbacks are labelled in the UI ("LOCAL PREVIEW") so nobody mistakes them for real output. |
| Outbound network limited (fal.run, api.openverse.org, cdn.tldraw.com blocked) | Openverse search shows a clear "unreachable" error state; tldraw assets are **self-hosted** from `@tldraw/assets` (copied to `public/tldraw-assets` on `predev`/`prebuild`) — better for production anyway. |
| No git remote attached | Work is committed locally; see README "Pushing". |

## Architecture

- **Monorepo**: pnpm workspaces + Turborepo. `apps/web` (Next.js 15 App Router), `apps/extension` (MV3, Vite + CRXJS + React), `packages/db` (SQL migrations, migration runner, RLS tests), `packages/shared` (Zod schemas, size presets, colour maths, plans, seed requirements).
- **Data access**: server code talks to Postgres directly with `postgres` (porsager). Every user-scoped query runs inside `withUser()`/`asUser()`, which opens a transaction, sets `request.jwt.claims` and `set local role authenticated`. **RLS is therefore enforced by Postgres on every request**, exactly as PostgREST would, rather than relying on app-level `where workspace_id = …`. A `serviceDb()` connection (bypasses RLS) is used only by jobs, webhooks, admin and the extension-token lookup.
- **Why not supabase-js for data**: one code path that works identically on Supabase and on plain Postgres, transactions (credits reservation + generation insert are atomic), and pgvector queries without RPC wrappers. Supabase is still used for Auth, Storage and Realtime when configured.
- **Auth**: Supabase Auth (magic link + Google OAuth via `@supabase/ssr`) when `NEXT_PUBLIC_SUPABASE_*` is set. Otherwise a local magic-link implementation (HS256 JWT cookie via `jose`, link tokens stored hashed in `auth.dev_magic_links`, 20-minute TTL). In dev with no email provider the link is shown on the login page; never when `NODE_ENV=production` (there is deliberately no switch to turn it on there).
- **Storage**: `StorageDriver` interface. Supabase Storage (private buckets `assets`, `exports`, signed URLs) or a local filesystem driver serving HMAC-signed, expiring URLs from `/api/files/...` with a path-traversal guard.
- **Jobs**: `enqueue()` always writes a row to `jobs` (progress UI reads it). With `INNGEST_EVENT_KEY` set it sends an Inngest event (functions in `apps/web/inngest`); otherwise an inline runner drains the table with `FOR UPDATE SKIP LOCKED`, concurrency 3, 3 attempts, stale-lock reclaim. Same handlers either way.
- **Workspace bootstrap**: an `auth.users` insert trigger creates profile, workspace, owner membership, brand kit and 10 free credits — so the same thing happens for Supabase Auth and local auth.

## Security & legal (hard constraints)

- **No scraping, no bulk import from other sites.** The only web-fetch paths are: one user-chosen image URL from the extension; Dropbox Chooser direct links (host allowlisted to `dl.dropboxusercontent.com`); Drive files via the Picker's `drive.file` token; Are.na image blocks of the user's own channels via OAuth; Openverse images after a server-side licence re-check. The board's URL paste handler is disabled (it would unfurl remote pages).
- **SSRF**: `fetchImage` resolves DNS and rejects private/loopback/link-local/CGNAT addresses, re-checks every redirect, allows only image content types (no SVG), streams with a 20MB cap, sends no cookies. `REMOTE_FETCH_ALLOW_HOSTS` exists for local e2e tests only and is ignored when `NODE_ENV=production`.
- **Provenance on every asset**: `origin`, `source_url`, `source_page_url`, `license`, `attribution_text`, `allow_ai_training` (default false). A CHECK constraint makes `allow_ai_training = true` impossible unless the licence is `owned` or `generated`; the bulk "mark brand-owned" action requires an explicit ownership attestation and is audited.
- **Saved web images are never training data.** They are used only as transient references at generation time. The LoRA trainer (feature-flagged placeholder) selects only `allow_ai_training` owned/generated assets of the same workspace. There is no shared/global model; taste profiles are per workspace.
- **Tokens**: extension tokens (`atx_…`), invite tokens and magic-link tokens are stored only as salted SHA-256 hashes. Extension tokens are scoped (`save`, `read`), revocable, and revoked automatically on suspension. The Are.na OAuth token is never persisted: it lives in an AES-256-GCM sealed, httpOnly, 1-hour cookie scoped to `/api/import/arena`.
- **Privileged columns**: column-level grants stop authenticated users from changing plan, credits, founding status etc.; credits only move through the `adjust_credits()` SECURITY DEFINER function (atomic, idempotent per Stripe event, not executable by `authenticated`).

## Assets & library (M1)

- **Dedupe** by SHA-256 of the original bytes, per workspace (partial unique index). A re-save of a removed (DMCA) image is refused.
- Uploaded images are normalised (EXIF-rotated, metadata stripped, GIF → PNG and AVIF → JPEG, animated images keep the first frame) and get a 480px WebP thumbnail. SVG is rejected (script risk), and decompression bombs are rejected by a 100-megapixel input cap.
- **Analysis**: palette = k-means in CIE Lab seeded by node-vibrant swatches (6 colours with proportions) → 12 colour families for filtering; tags/caption from the vision LLM (Claude, strict JSON schema + Zod, one corrective retry) or the local heuristic analyser.
- **Search**: Postgres full-text over caption/tags/title (generated `tsvector`) with tag/ILIKE fallback; "find similar" uses pgvector HNSW cosine via `match_assets()` (SECURITY INVOKER, so RLS applies).
- **Embeddings**: 768-d. CLIP via Replicate or fal when configured; the local fallback is a deterministic 768-d Lab colour-layout vector (16×16×3). It's good at "looks similar" (palette/composition) and is clearly not semantic — documented as a dev fallback.

## Extension (M2)

- MV3 with the minimum permissions: `contextMenus`, `storage`, `activeTab`, host permission only for the Atelier origin. No `cookies`, `tabs`, `history`, `<all_urls>` host permission or `scripting`.
- **Hand-off**: the popup opens `/extension/connect?ext=<id>` on Atelier; the signed-in page mints a scoped token and passes it via `chrome.runtime.sendMessage` (allowed only from the Atelier origin by `externally_connectable`, and the service worker re-checks `sender.origin`). Fallback: the token is shown once to paste into Options.
- **One image per gesture**: hover button (images rendered ≥150px on both sides, configurable), image context menu, or "Save screenshot of selection" (context menu / popup / Alt+Shift+S → drag a rectangle → `captureVisibleTab` → crop in the service worker with `OffscreenCanvas` → upload). No "save all", no board import.
- The server downloads the image itself (the extension never uploads arbitrary page bytes except the user's screenshot), stores it as `license = third_party_saved`, `origin = extension`, private to the workspace.
- In-page UI lives in a **closed shadow root** so pages can't restyle or read it.

## Imports & stock (M3)

- **ZIP**: only the user's own exports (e.g. Cosmos Premium). Up to 500MB/2,000 entries; each entry is stream-decompressed with a 20MB cap (zip-bomb safe). Any JSON/CSV manifest inside the ZIP is used for source links (keys like `filename`/`url`/`source`/`title`); `javascript:` and other non-http URLs are dropped. Nothing referenced by the manifest is fetched.
- **"These images are…" picker** on every import: inspiration (not ours → `third_party_saved`) vs our past work / product / logo (→ `owned`, optional training opt-in).
- **Google Drive**: Google Picker + Identity Services with the `drive.file` scope (access only to picked files); the access token is used once server-side and not stored.
- **Dropbox**: Chooser with `linkType: "direct"`; the server accepts only `https://dl.dropboxusercontent.com` links.
- **Are.na**: official OAuth; only channels owned by the authenticated Are.na user are listed/importable; max 500 image blocks per import.
- **Openverse**: default licence filter `cc0,pdm` (stored as `cc0`); CC BY only when the user ticks the box (stored as `cc_by` with attribution text). The licence is **re-fetched server-side** before saving — the client's claim is never trusted.
- **Unsplash**: hotlinked only. We store `hotlink_url` and never write the bytes to storage; attribution ("Photo by X on Unsplash" with UTM links) is stored; the `download_location` endpoint is hit each time a photo is added. Palette/embedding are computed from a transient in-memory fetch and only the derived data is kept.

## Board (M4)

- **tldraw 3.15** with custom shapes: `atelier-image` (image card referencing an asset id — signed URLs are resolved at render time from a client store, never baked into the snapshot because they expire), `atelier-note` (sticky note), `atelier-swatch` (colour swatch), `atelier-slot` (generation slot that polls its generation and fills itself). **Group frames use tldraw's native `frame` shape**: it already provides real parenting, clipping, titles and drag-in/out, so a custom copy would only be worse.
- **Persistence**: the tldraw document snapshot is saved to `boards.tldraw_snapshot` (debounced 1s autosave + flush on unmount/unload), and every shape is **mirrored to `board_items`** (kind, asset, page-space x/y/w/h/rotation, z, parent frame, note text). The mirror is what the library's "board" filter, board covers, campaigns and the template gallery query.
- Library items sent to a board from elsewhere (extension board picker, bulk "add to board") are queued as `board_items` with no `shape_id`; the board materialises them into shapes on next open and the server deletes the queue rows on the following save.
- Files dropped/pasted onto the board are uploaded to the library (never embedded as data URLs). URL paste/unfurl is disabled.
- **Presence**: Supabase Realtime presence channel (`board:<id>`) when configured; otherwise a 2-second polling fallback with an in-memory per-process room (fine for one dev server; production uses Realtime). Document edits are last-write-wins — presence shows who else is there.
- Shortcuts: Alt+N note, Alt+F frame selection, Alt+G grid, Alt+M masonry, Alt+S swatches, Alt+T tag, Alt+I generate; tldraw's own shortcuts are untouched.
- New frames are created with an explicit page parent: tldraw otherwise auto-nests a new shape inside any frame containing its origin point (found by the e2e test).
- tldraw requires a licence key in production (`NEXT_PUBLIC_TLDRAW_LICENSE_KEY`); without it the "made with tldraw" watermark shows.

## Taste & onboarding (M5–M6)

- **Freshness of the onboarding build**: step 7 records the active taste version before it asks for a forced rebuild and only reveals once a *newer* version exists and no rebuild job is queued or running. Auto-rebuilds (every 10 uploads) run during steps 2–4, so "the latest profile" is not necessarily the one built with the brand kit.
- **"Never" examples** are uploaded as ordinary private inspiration and then listed in `brand_kits.never_example_asset_ids`. The taste build gives them weight class `rejected` (weight 0 in palette/centroid/references; their mood/style terms feed the avoid list). The seed meter's inspiration count excludes them.
- **Mood vs avoid**: a term can't be both. The top-5 positive moods and the positive style keywords win; weaker positive moods that are characteristic of rejections are dropped from the mood list.
- **Colour suggestions** for the brand kit come from logo (×3), past work (×2) and product photos (×1) palettes, greedily de-duplicated (RGB distance > 48). Palette extraction now ignores transparent pixels (a transparent logo used to contribute black).
- **Starter pack** (8 × `ig_post`, quality final) is granted, not charged: credits are added and reserved in the ledger as a pair, exactly once per workspace (row lock on the workspace + ledger check), and a retry returns the existing starter generation. The same function backs the admin concierge build.
- **Restoring a taste version** copies it into a new version (source `edit`), so history is append-only and auditable.
- **LoRA** stays a placeholder behind `FEATURE_LORA_TRAINING`; when enabled it only ever considers active assets with `allow_ai_training = true` and an owned/generated licence.
- Onboarding is owner-only (workspace updates are owner-only under RLS); editors and viewers land in the library.

## Studio (M7)

- **One pipeline for every mode.** `planGeneration()` validates the request against the workspace (source, references, board, campaign), assembles the prompt and prices it without writing anything; `/api/generate/preview` returns that plan for the Advanced drawer, and `startGeneration()` reuses it, then writes the generation row and the credit reservation in one transaction. `/api/edit` is the same pipeline restricted to modes that need a source image.
- **Exact sizes**: generate/variation/expand run at the provider's closest supported aspect ratio and are then smart-cropped (subject-aware) or expanded to the requested pixels; edit/inpaint/remove-bg/upscale keep the source's size (upscale multiplies it).
- **Brand match** = 0.6 × embedding similarity to the taste centroid (cosine 0.5→0, 0.9→1) + 0.4 × palette similarity; below `BRAND_MATCH_THRESHOLD` (0.6) the output is flagged ⚠ but never hidden.
- **Local preview provider**: without `FAL_KEY`, outputs are full-bleed, brand-graded crops of the taste references with a caption band and a "LOCAL PREVIEW" mark. An earlier card-on-gradient layout scored ~0.35 brand match, so it misrepresented the scoring; the current one scores 0.77–0.95 on on-brand references and still flags off-brand ones.
- Inpaint masks are painted client-side at ≤1024px and exported at the source's exact pixel size (white = repaint), stored privately next to the generation.
- Viewers can browse Studio history but cannot generate (API returns 403; button disabled).

## Export & campaigns (M8–M9)

- **Exports are jobs.** `startExport()` validates every asset and the campaign against the workspace, then `runExport` renders each asset × preset with `fitToSize` (smart crop, or AI expand where the aspect change is large and the user chose it), adds the optional logo/text overlay, and writes one ZIP to the private `exports` bucket. Downloads are 1-hour signed URLs; nothing is public.
- **Filenames** are `brand_campaign_preset_WxH.ext`, slugified, so a ZIP can be dropped straight into an ad manager.
- **Channels → presets** live in `@atelier/shared` (`CHANNELS`), so the campaign wizard, the export dialog and the server agree on sizes.
- **Campaign = moodboard + brief.** Options are generated at the first channel's first preset with the moodboard (minus never-examples, max 14) as references, then exported to every preset of every chosen channel. Favourites are stored as approved `campaign_items` and also written to `taste_feedback`.
- A campaign that is already `done` stays `done` when favourites change; re-exporting moves it through `exporting` → `done` again.

## Billing (M9)

- **Stripe is optional.** Without `STRIPE_SECRET_KEY` the Billing tab shows plans, credits and the ledger with a "not configured" banner, and checkout answers 503. Credits keep working.
- **Credits only change through `adjust_credits()`.** Every Stripe-driven change carries the Stripe event id (unique in `credit_ledger`), and the webhook inserts into `stripe_events` in the same transaction as the change, so retries are no-ops and a failure rolls back cleanly for Stripe to retry. Top-up amounts come from config, never from checkout metadata.
- **Monthly credits** come from `invoice.paid` (`subscription_create` / `subscription_cycle`). Plan credits **roll over**; Free credits do not stack (a daily job tops Free up to 10 once per calendar month; the signup grant counts as that month's).
- **Founding brands** (max 50): Pro limits and Pro's 400 credits every 30 days during the 6-month free period, granted by the daily job. If they pick a plan, Checkout starts a trial that ends at `founding_expires_at` and applies the 50%-forever coupon. Stripe bills a trial as one $0 period, so the $0 trial-start invoice doesn't grant if the job already did that month.
- **Team** is billed per seat: the Stripe quantity follows the member count (on accept/remove, prorated); `customer.subscription.updated` writes the confirmed seats back.
- **Plan limits** are enforced server-side: saved images (generated ones don't count) at ingest, including Unsplash hotlinks; boards at creation; members + pending invites at invite time. Limit errors are 402 `plan_limit` with an upgrade message.
- **Switching plans** goes through the Stripe customer portal, which handles proration; Checkout is only used for the first subscription and for top-ups.
- Invites: owners invite editors/viewers by email (Resend, or the link is shown in dev). Re-inviting the same address replaces the pending invite; it doesn't take a second seat.


## Trust & safety and admin (M10)

- **Who is an admin**: `profiles.is_admin`, which is set on sign-in for emails in `ADMIN_EMAILS`. Users can't write it: column grants allow updating only `full_name` and `avatar_url`. Removing an email from `ADMIN_EMAILS` doesn't clear the flag; clear it in SQL. `/admin` pages call `requireAdmin()`; admin APIs call `apiAdmin()` (401/403, and suspended admins are refused too).
- **Admin reads use the service connection; writes are audited.** Admin views show only what the job needs: notice details, candidate thumbnails, emails, counts. They don't browse a workspace's library. Every admin write (remove, reject, suspend, reinstate, concierge actions, manual credit runs) writes an `audit_logs` row with the reason.
- **DMCA flow**: `/copyright` explains the process and hosts the form (Zod-validated, rate-limited, good-faith and accuracy statements required). A notice goes into `takedown_notices` and the complainant gets a receipt. The admin queue shows candidate assets (matched by source URL / page URL, plus any asset id in the notice). The admin ticks the ones to remove. Removal marks the asset `removed`, deletes the original and thumbnail bytes, drops it from boards, clears its embedding and blocks re-saving the same bytes. The saver gets an email naming the notice.
- **Repeat infringers**: one strike per saver per notice (`user_strikes` is unique on user + notice), so a notice listing five images is one strike. At **3 strikes** the account is suspended: the sign-in redirects to `/suspended`, every API answers 403 and extension tokens are revoked. Admins can reinstate; strikes stay on record.
- **Rejecting a notice** requires a note, so the decision can be explained later.

## Cold start (M11)

- **Founding brands are a concierge programme**, not a self-serve checkbox: an admin creates the workspace, capped at `FOUNDING.maxBrands` (50) under an advisory lock so concurrent creates can't overshoot. They get 6 months free with Pro limits and Pro's 400 credits **at creation** (then every 30 days via the daily job), and the 50%-for-life coupon when they pick a plan.
- **Consent first**: the concierge form requires the consent statement (stored verbatim with a timestamp) and an explicit "the founder gave this consent" tick. Every upload in the concierge tool is labelled "consent on record". Uploaded images are `owned` for past work / products / logo and `third_party_saved` for inspiration. Training stays off (`allow_ai_training = false`) until the founder marks images themselves.
- **Hand-over**: the founder gets an owner invite. Accepting it transfers `owner_id`, **removes the admin's membership** (the admin keeps only the card with counts, no access to contents) and marks onboarding complete when a taste profile exists. It also deletes the founder's own auto-created workspace if it is untouched (no assets, no boards, single member, under a day old), so they land straight in the prepared library. It is audited as `concierge.handoff`.
- **Templates**: any owner can mark a board as a template. It only appears in the gallery if the workspace opted into the showcase (Settings → General). RLS (`is_showcase_workspace`, `is_template_asset`) lets other users read only those boards and, on them, only CC0 / owned / generated images. Saved web images on a template board are never shown or copied. Using a template copies the images into the user's workspace with origin `template`. CC0 keeps its licence and attribution; owned / generated images become `third_party_saved` references attributed to the showcase brand, with training off, and count toward the plan's image limit. Generation slots are dropped from the copy.
- **Weekly feedback**: founding brands see a 0–10 + comment prompt once per ISO week from day 4. Answers are upserted per user per week and listed in `/admin/feedback`.

## Seed, worker and tests (M12)

- **Seed = CC0 only, through the user path.** `scripts/seed.ts` doesn't download a fixed image list. It calls the same code as a user's Openverse save: the licence-filtered search, a per-image detail call that re-reads the licence and keeps CC0 only (anything else is skipped, including the Public Domain Mark that users' stock search allows), the SSRF-safe fetcher, and ingest with origin, source URLs, licence and attribution. It fails loudly if any seeded asset isn't CC0 by licence and attribution wording, or lacks its source. (The schema has one `cc0` value for CC0 and PDM, so the wording is what tells them apart; a first run stored 8 PDM images under it, which is why the seed now checks the Openverse licence itself.) Seed workspaces get Pro limits (six template boards exceed Free's three) and are marked onboarded. The templates workspace opts into the showcase; the demo one doesn't. Re-running is idempotent; `--reset` rebuilds the template boards.
- In this build environment `api.openverse.org` is blocked, so the seed was verified against a local mock of the Openverse API. The mock includes a non-CC0 search result and an image whose detail licence differs from search; both were rejected. It has not been run against the live API from here.
- **Worker**: without Inngest, `pnpm --filter @atelier/web worker` drains leftover jobs (crash mid-job, retries) and runs the monthly-credit grant every 6 hours (idempotent). The web process still runs jobs right after enqueue, so the worker is for robustness, not throughput.
- **Board queue is idempotent.** Items queued for a board (uploads, extension saves, template copies) become tldraw shapes when the board opens. `onMount` can run twice on the same store (React strict mode), so it skips assets already on the page and saves immediately to clear the queue. Before this fix, a copied template could show every image twice.
- **E2E against the dev server, not a production build.** The suite needs the local fallbacks (dev magic link, local image provider, `REMOTE_FETCH_ALLOW_HOSTS`), and those are disabled when `NODE_ENV=production` by design. Global setup warms the dev server's routes so on-demand compilation doesn't count against the timed checks (5 s save, 60 s generation, 5 min onboarding), and serves fixture images on `127.0.0.1:4011`. Specs make assertions through the API where it can answer, and through SQL for things only the database can show: licences on copied assets, strikes, the email outbox. They run serially (one dev server, one database) and close their browser contexts after each test.
- **`pnpm dev` runs Turbopack.** Webpack dev restarts itself once its heap passes 80% of the limit; mid-suite that dropped in-flight requests (a template copy and a board's drops were lost). Turbopack kept the whole suite on one process and halved the warm-up (85 s → 44 s). Production builds still use `next build`.
- **Synthetic drag-and-drop is confirmed, not trusted.** Headless Chromium's HTML5 drag loses about 1 drop in 20, on a different drag each run. The board spec checks each drop landed in the editor and repeats a lost one, at most 3 times in total, so a real drop bug still fails the test.
- **Malformed bodies are 400s.** Upload and ZIP routes read the form through `parseForm`, so a non-multipart request gets `400 bad_request` instead of an unhandled 500 (covered by `tests/unit/http.test.ts`).
- **Subject visibility in exports** is computed by the pipeline per file (for a crop, the detected subject box must lie inside it; an AI/blur expand keeps the whole image) and shown in the export dialog. The e2e test asserts ≥7/8 from that. It was also checked by eye on contact sheets (8/8 and 18/18) and has a smart-crop unit test.
- **The sign-in link is never shown in production.** Earlier, `AUTH_DEV_SHOW_LINK=true` (set in `.env.example`) also showed it in production when no email provider was configured, which would let anyone sign in as any email. The flag is gone. The link shows only when `NODE_ENV` isn't `production` and `RESEND_API_KEY` is unset. A `next start` smoke test confirmed it's absent from the API response and the page.
- **Lint is part of the bar**: `eslint --max-warnings=0` with `no-explicit-any` as an error, and `tsc --noEmit` in every package. A misnamed Studio handler (`useAsSource`, which isn't a hook) was renamed to keep `rules-of-hooks` meaningful.

## Visual design (post-M12)
- **Direction: calm retrofuturism.** Late-1960s space-age product design (Braun, *2001*) rather than neon or "mission control". A first, busier pass (dark sidebar, CRT readouts, dot grid, starbursts, ticker) was rejected as cluttered and removed entirely. The rule now: one signal colour, one ornament, hairlines, lots of air.
- **Palette** (tokens in `app/globals.css` `@theme`): warm paper `#f3f0e8` background, `#fbfaf6` surfaces, ink `#161513`, muted text `#69655c`, hairline `#d9d3c5`. International orange `#ff5f1f` ("signal") is decoration only: progress fills, the active-nav dot, the eclipse. Orange *text* and the focus ring use the darker `#c2410c` ("accent") so they pass contrast.
- **Contrast (WCAG 2.1 AA, ≥ 4.5:1 for text):** ink/paper 16.0, muted/paper 5.10, muted/surface 5.56, muted/muted-bg 4.57, accent/paper 4.55, accent/surface 4.96, white on accent 4.96, ink on signal 6.00, success 5.55, warning 5.20, danger 5.77. Signal on paper is 2.67, which is why it never carries text or the focus ring.
- **Type:** Space Grotesk for everything (headings at weight 500, -0.025em tracking); Space Mono for hex codes and step numbers; Michroma (wide, Eurostile-like) only for the wordmark and tiny uppercase labels (`.label-wide`). All self-hosted with fontsource packages, because Google Fonts is not reachable from the build environment and self-hosting avoids a third-party request.
- **Ornament:** the "eclipse" (`components/ui/retro.tsx`): an orange sun, one tilted orbit line, a small ink moon. It appears on the sign-in panel; a 9 px version is the logo mark; empty states reuse the orbit ring. Nothing else is decorative.
- **Shape:** pill buttons and nav items, 12–18 px card radii, soft two-layer shadows. Fields focus with an ink border plus a soft orange halo; everything else keeps a 2 px accent outline.
- **Base styles live in `@layer base`.** Unlayered global rules beat Tailwind v4 utilities, which had been silently overriding utility border colours and `focus-visible:outline-none`.
- **Board covers** (`components/ui/cover-mosaic.tsx`) lay out 1, 2, 3 or 4 images to fill the tile, so a board with two images no longer shows an empty half.

## UX: task-first rebuild (post-M12)
- **Why.** The two visual passes changed colour and type but left the flows as they were. Sign-in landed on Library: a search box, four dropdowns and eleven colour dots, with no way to make anything. Studio put about 22 controls ahead of the Generate button, and its results sat in a side history column. The landing hero was decoration. The rule now: every screen leads with the job the user came to do.
- **Home (`/w/[slug]`, the new default after sign-in, setup and invites).** A dark composer is the only dark object on the page: prompt, format chips that show their shape, a 1/4/8 image count, a brand-style switch with the palette dots and Generate with its credit cost (⌘/Ctrl+Enter also works). Results appear right under it. Beside it sit "Your brand" (palette, top mood words, how many images it was learned from), "Next best step" (the first unmet seed requirement with a one-click action: `/library?upload=product` opens the upload dialog preset to that kind) and recent work and boards.
- **Navigation uses the user's words.** Home, Create, Library, Boards, Campaigns, Brand; then Exports and Settings under "Workspace". Routes are unchanged (`studio`, `taste`), so links and the extension keep working.
- **Create (Studio).** "New image" or "Edit an image" replaces eight mode tabs. The six edit tools only appear once you are editing, next to a large "choose an image" target. Dropdowns became chips (`FormatPicker`, `Segmented`, `Toggle` in `components/ui/choice.tsx`); "More options" holds the specific references and the exact prompt. Generate is pinned to the bottom of the panel and says what is missing. Results read as images with one caption line.
- **Library.** Tabs for the common origins (All, Saved, Uploaded, Generated, Stock), search, and a "Filters" button with an active count that opens tag, origin, licence, board and colour. Deep-linked filters open the panel. Cards are image-first: tags appear on hover; status badges (analysing, owned, brand match, similarity) stay visible.
- **Landing.** The hero shows the product in three frames, references → learned look → posts in three sizes, drawn as SVG sun-and-horizon posters (`components/marketing/product-flow.tsx`). The eclipse ornament remains only as the logo mark and on the sign-in panel.
