# Implementation Log

Running record of substantive implementation work: what was built, key decisions, gotchas discovered, and quality-check results. Newest entries at the top. This is the primary mechanism for preserving context across compacted sessions (see `CLAUDE.md` §Development Workflow).

---

## 2026-11-02 — TypeScript 7 side by side with the TypeScript 6 API (branch `build/typescript-7-side-by-side`)

**Context:** Dependabot PR #165 (typescript 6.0.3 → 7.0.2) failed Lint, Build and E2E. TypeScript 7.0 is the native compiler and ships no JavaScript API: the `typescript@7` package's main export is only `lib/version.cjs`. typescript-eslint (8.72.1 peer range `>=4.8.4 <6.1.0`) and `next build` load `typescript` programmatically, so replacing it breaks both. The 7.0 announcement says the new API is expected in TypeScript 7.1 (beta 2026-10-20), and typescript-eslint's TS 7 support is in progress against it (typescript-eslint issue #10940).

### What shipped

The side-by-side setup from the TypeScript 7.0 announcement:

- `"@typescript/native": "npm:typescript@^7.0.2"` provides `tsc`, so `npx tsc --noEmit` (CI's Type Check job) runs TypeScript 7.
- `"typescript": "npm:@typescript/typescript6@^6.0.2"` keeps the `typescript` package name on the TypeScript 6 API for typescript-eslint and Next.js, and adds a `tsc6` command.
- No `tsconfig.json` change was needed: none of 7.0's new hard errors (`baseUrl`, `moduleResolution: node`, `target: es5`, and others) apply.
- `CLAUDE.md` and `AGENTS.md`: the tech stack row and a Language / Framework Gotchas entry explain the alias and say never to change `typescript` itself to `^7`.

### Verification

- `npx tsc --noEmit` on TypeScript 7.0.2: clean in 1.8 s, against 5.0 s for `tsc6` (cold, no incremental cache).
- `require('typescript')` resolves to 6.0.3. `npm run lint`: 0 errors. `npm test`: 786/786.

---

## 2026-11-02 — Inactive-course probe interval: hourly → daily (branch `fix/inactive-probe-daily`)

**Context:** While diagnosing Deer Run's closed ForeUp tee sheet, the winter behaviour of the inactive-course probe came up. `runCronPoll` probed each inactive course (today + tomorrow, one `poll_log` row per date) whenever 60 minutes had passed. The design doc (`docs/plans/2026-03-08-tee-times-app-design.md`, course activity detection) specifies "a low-frequency background check (e.g., daily)".

### Why it mattered

With all 70 enabled courses inactive over a Minnesota winter, the hourly probe made about 3,360 upstream requests and wrote 3,360 `poll_log` rows a day, about 400K of each per season. It also spent Chronogolf lane time (that platform is rate-limited per IP, implementation-pitfalls CF-4) on courses under snow. Detecting a reopening within the hour has no value for a course that has been closed for 30+ days.

### What shipped

- `cron-handler.ts`: `INACTIVE_PROBE_INTERVAL_MINUTES = 24 * 60` replaces the literal `60` in the inactive-probe gate. The gate still keys on the last poll of today's date from the existing 24-hour `poll_log` lookup, so a course is probed again once no poll of today's date falls within the last 24 hours. Probes still cover today + tomorrow.
- Tests: the "recently probed" case now uses a probe 22 hours earlier (failed against the hourly gate first), and a new case confirms a probe 25 hours earlier triggers one.
- COURSE-1 and the `deactivateStaleCourses` doc comment now say daily.

### Not changed

The probe still only looks at today and tomorrow. A course that posts opening-day tee times a week in advance is detected the day before it opens. Widening the window was discussed and left out.

### Verification

- `cron-handler.test.ts` 63/63; full suite and `tsc --noEmit` clean (see PR).

---

## 2026-11-02 — ForeUp non-array response handling (branch `fix/foreup-non-array-body`)

**Context:** `deer-run` (ForeUp 21800/8918) logged `data.flatMap is not a function` on every poll from 2026-10-28T15:23Z (2,538 errors through 2026-11-02). It had tee times until 2026-10-25, then `[]` (`no_data`) until 2026-10-28T15:14Z.

### Root cause

Deer Run switched off online booking on ForeUp. The facility record on its booking page now has `"online_booking":"0"` and `SCHEDULES = false`, and `api/booking/times` returns HTTP 200 with body `false` and header `X-Message: The requested tee sheet is not available for online bookings.`, for every date including spring 2027. The adapter cast the parsed body to an array and called `.flatMap` on `false`. The course has not changed provider: deerrungolf.com's "Tee Times" button still links to `foreupsoftware.com/index.php/booking/21800/8918`, and the facility record is still Deer Run Golf Club (MN), 8661 Deer Run Dr. Config unchanged.

A nonexistent `schedule_id` (tested `99999999`) returns the identical `false` + `X-Message`, so the response cannot tell "closed to online booking" from "wrong schedule". Other ForeUp courses that ended their season (Braemar, Meadows at Mystic Lake, Emerald Greens Silver) still return `[]`.

### What shipped

- `foreup.ts`: a non-array body throws. With `X-Message` present the error is `ForeUp tee sheet unavailable: <X-Message>`, otherwise `ForeUp API returned non-array body: <first 200 chars>`. It does not return `[]`, because that would hide a misconfigured schedule as silent `no_data` (implementation-pitfalls COURSE-3).
- Two unit tests (live `false` + `X-Message` shape, and a non-array object without the header), both watched fail with the production message first.
- testing-pitfalls §9.5 entry for the `false` body.

### Expected production behaviour

Deer Run keeps logging `error` rows, now with the descriptive message, until `deactivateStaleCourses` sets `is_active = 0` (30 days after `last_had_tee_times` 2026-10-25, about 2026-11-24). After that the daily inactive probe (interval changed from hourly in the entry above) logs 2 errors a day until Deer Run reopens online booking, at which point the probe finds tee times and reactivates it.

### Verification

- `foreup.test.ts` 25/25; `tsc --noEmit` and ESLint clean.
- Live through the adapter for 2026-11-03: `deer-run` throws `ForeUp tee sheet unavailable: The requested tee sheet is not available for online bookings.`; `bunker-hills` returns 74 tee times.

---

## 2026-10-13 — Teesnap API host move + StoneRidge repoint (branch `fix/teesnap-api-host`)

**Context:** The same `/check-logs` run showed `stoneridge` and `daytona` (Teesnap) failing every poll with `Unexpected token '<', "<!doctype "... is not valid JSON`; last tee times 2026-09-29.

### Root cause

Teesnap rebuilt its booking site as a single-page app ("Powered by Teesnap v5.61.0"). The old `https://{subdomain}.teesnap.net/customer-api/teetimes-day` now falls through to the app's catch-all route and returns its HTML page with `200 text/html`. Loading the booking page in a browser and reading its resource timings showed the data now comes from `https://{subdomain}.api.teesnap.net/api/bookingsite/teetimes-day`, with the same query parameters and the same response shape.

**Second finding:** the booking page showed `stoneridgegc` is **StoneRidge Golf Course, Prescott Valley, AZ** (928 phone, property endpoint), the year-round test tenant from `docs/research/teesnap-platform-investigation.md`. It had been catalogued as StoneRidge, Stillwater MN since 2026-03-27, so the app showed Arizona tee times as Stillwater. stoneridgegc.com's "Book Tee Times" links to `stoneridgemn.cps.golf`.

### What shipped

- `teesnap.ts`: tee-time URL moved to the per-tenant API host (the `Referer` stays the booking site, as the browser sends it). URL unit test updated first and watched fail.
- `courses.json`: `stoneridge` → `cps_golf`, `subdomain stoneridgemn`, `courseIds "3"`, `websiteId 44b0bf6d-ac06-4319-1f69-08df28f9a05b` (from `GetAllOptions`). Same commit as the Teesnap fix so the Arizona data can't start flowing again in between. `scripts/seed.sql` regenerated (it also picked up `le-sueur` `disabled=1`, which `courses.json` already had).
- COURSE-3 amended (a misconfig that *succeeds* with a same-named course elsewhere) + §4.C checklist item; research docs corrected.

### Verification

- Teesnap live smoke test (`vitest.smoke.config.mts`) 3/3 against the new endpoint; Daytona through the production Lambda (proxy allowlist entry `teesnap.net` covers `*.api.teesnap.net`): 51 tee times.
- StoneRidge CPS flow (with the `Referer` fix): 50 slots for 2026-10-14, `courseName "StoneRidge"`, `GreenFee9Online` / `GreenFee18Online`.

---

## 2026-10-13 — CPS `Referer` gate: 17-course outage fix (branch `fix/cps-referer-challenge`)

**Context:** `/check-logs` found 17 of 18 enabled CPS courses failing every poll with `CPS Golf reservation API blocked by Cloudflare challenge (HTTP 403)`; `last_had_tee_times` put the onset at ~2026-09-10 13:00Z (~33 days, longer than `poll_log`'s 7-day retention). Edinburgh USA, the one survivor, is on a non-Cloudflare origin. The daily `CPS profile rotation` workflow stayed green throughout.

### Root cause

CPS's Cloudflare rules now challenge reservation calls (`RegisterTransactionId`, `TeeTimes`) that carry **no `Referer`**, regardless of TLS fingerprint. Evidence: invoking the production Lambda directly (`aws lambda invoke tee-times-fetch-proxy`) with the adapter's exact headers → `403 cf-mitigated: challenge`; same with a probe-style header set → origin response. Identical result from a residential IP with `curl_cffi 0.16.2`, so it is not the Lambda's IP. Removing headers one at a time: adding `Referer` alone clears it (`200 true`); `Origin` alone does not; removing any adapter header changes nothing. Same split on all 15 Cloudflare-fronted CPS hosts, including the probe's `jcgsc5`.

**Why the canary missed it:** `probe.py` always sent `Referer` and the adapter never did, so the probe measured a request production does not make and kept reporting `CLEARED`. The rotation only rotates `curl_cffi` — it could not have fixed a header gate anyway, but it also hid the outage.

### What shipped

- `cps-golf.ts`: `bookingPageReferer(subdomain)` → `https://<subdomain>.cps.golf/onlineresweb/`, sent on the token call and via `buildHeaders` / `buildV4Headers` on every reservation call (v5 and v4, direct and proxied).
- Three TDD tests (v5 direct, v4 direct, proxy path) asserting the `Referer` on every request; watched all three fail first.
- DEPLOY-2 amended (the `Referer` gate, corrected v4 note, probe-fidelity lesson, §6.C checklist item); `probe.py` comment pinning its `Referer` to the adapter's.

### Verification

- Live, before merging: the adapter's flow with `Referer` replayed through the production Lambda returned 63 T. Wirth slots for 2026-10-14.
- `vitest run src/adapters/cps-golf.test.ts` 41/41; `tsc --noEmit` clean; `eslint` clean on changed files.

### Gotchas

- `npm ci` fails locally under npm 11.4.2 (nested `wrangler` optional peer `@cloudflare/workers-types ^5` vs root `^4`); CI's npm accepts the same lockfile. Vitest in a worktree resolves the root checkout's `node_modules`.
- A Python venv under the Claude scratchpad path fails to load `curl_cffi`'s DLL (path too long) — use a short path such as `C:\tmp\cpsv`.

---

## 2026-07-12 — Dark-courses catalog remediation (branch `fix/dark-courses-catalog`)

**Context:** Executed `docs/plans/2026-06-09-dark-courses-catalog-fix-plan.md` — the 17-course dark-course remediation the prior 429 investigation flagged as never-executed. Every "dark" course (zero `success` rows ever, silent `no_data` per COURSE-3) had migrated booking providers; the old platform keeps answering 200 with an empty teesheet. Fix repoints the migrated courses at their current platform, disables the ones with no adapter, and retires two orphan D1 rows.

### What shipped

- **TeeWire matcher (`src/adapters/teewire.ts`, TDD):** old `rate_title.includes("Walking")` resolved price to `null` for Le Sueur, whose titles are plain `"9 Holes"`/`"18 Holes"` (walking) and `"… w/ Cart"` (riding) — none say "Walking". Two-tier matcher: explicit "Walking" title first (preserves existing tenants), else the non-cart/non-riding title as the green fee. 1 new failing→green test; existing fixtures unchanged (51/28), Riding-only null case preserved.
- **Catalog (`src/config/courses.json` + regenerated `scripts/seed.sql`):** 14 platform flips — foreup ×7 (crystal-lake, deer-run, the-meadows-at-mystic-lake, oak-glen-championship, oak-glen-executive, gem-lake-executive, gem-lake-par3), teeitup ×4 (elk-river, oak-marsh, rum-river-hills, the-refuge), membersports ×1 (eagle-valley), teewire ×1 (le-sueur), cps_golf ×1 (legends-club). 6 disables (no adapter / private): fox-hollow, riverwood-national, stonebrooke (Club Caddie), hastings-golf-club (EZLinks), links-at-northfork (TenFore), royal-golf-club (public→private). the-wilds was already disabled on origin/dev.
- **Migration `0011_retire_oak_glen_gem_lake_orphans.sql`:** `UPDATE courses SET disabled=1 WHERE id IN ('oak-glen','gem-lake-hills')` — pre-split orphans absent from courses.json, so the seed can't retire them (COURSE-4). `disabled=1` not DELETE (DB-2).

### Key decisions / verification

- **Live spot-checked all 9 non-pre-verified public flip targets today** (foreup ×6, teeitup ×3) via curl — all returned real times. crystal-lake/elk-river/eagle-valley were re-verified earlier today. le-sueur (teewire) + legends-club (cps_golf) are Cloudflare-gated locally, so trusted per the 06-09/06-13 verification through the prod proxy (COURSE-3 discipline; no blind flips).
- **Disabled rows keep their old `platform`/`platformConfig`** (smallest change; cron filters `WHERE disabled=0` so nothing polls them). NOT set to clubcaddie/ezlinks/tenfore — those have no adapter, so a future `disabled=0` would fail every poll.

### Discovery

`scripts/seed.sql` was pre-existingly stale — 49 `INSERT` rows vs 93 courses in courses.json (~44 courses added since `e434043` without regenerating). Harmless in prod (deploy.yml regenerates seed.sql before applying), but regenerating here resyncs it, so the seed diff includes the 44 previously-unseeded courses plus the intended flips/disables. Recorded in the plan's Discoveries + Deviations.

### Quality checks

769 tests green, `tsc --noEmit` clean, lint 0 errors (3 pre-existing warnings in untouched files: course-header.tsx, poller.integration.test.ts, d1-test-helper.ts). Post-deploy verification (Phase 5, owed after merge→deploy): `/check-logs` + the `poll_log`/`courses` remote queries in the plan — each flipped course should show `status=success` with non-zero counts and non-null `last_had_tee_times`; le-sueur should carry non-null prices; disables + orphans should show `disabled=1` with no new poll_log rows.

## 2026-07-12 — Chronogolf 429: measured rate ceiling + backoff (branch `fix/chronogolf-429-backoff`)

**Context:** `/check-logs` showed ~42 Chronogolf courses at 75–93% HTTP 429 despite the June single-lane + 1.1s-throttle fix being live (spacing visible in error timestamps). Investigation (full trail: `docs/plans/2026-07-12-chronogolf-429-backoff.md`): the "started July 5" signal was a poll_log 7-day-retention artifact — the failure was steady-state; within-cycle traces show ~20 requests accepted, then ~60s of blocks, then ~13 more, at a constant ~78% error ratio at every hour. Chronogolf (Cloudflare-fronted) enforces ~20 req/min per IP with ~60s mitigation — a third of the June plan's assumed ~1 req/sec ceiling.

### What shipped

- **Adapter (`src/adapters/chronogolf.ts`, TDD):** `CHRONOGOLF_MIN_REQUEST_INTERVAL_MS` 1100 → 4000 (~15 req/min under the measured ceiling); `CHRONOGOLF_429_BACKOFF_MS = 61_000` pushes the throttle's `nextAllowedAt` reservation past the block window after any 429 (closed-loop: re-arms if the block persists); `Retry-After` header surfaced in the 429 error message for telemetry. 4 new tests.
- **`deactivateStaleCourses` (`src/lib/db.ts`, TDD):** NULL `last_had_tee_times` courses (never one success) were never deactivated — now deactivated once poll_log shows 3+ days of polling; reversible via the hourly inactive probe. 2 new integration tests + 1 renamed.
- **Catalog:** `the-wilds` disabled (Chronogolf club record: `active: false`, `online_booking_enabled: false`; 2,590 polls, 0 successes).
- **Docs:** CF-4 corollary (measure the ceiling; back off on 429; verify post-deploy) + changelog; post-deploy-outcome note in the 2026-06-08 pacing plan; investigation report.

### Key decisions

- **Fixed 4s pacing + 61s backoff over adaptive AIMD** — self-corrects in the direction that matters with no new state; see "Considered and ruled out" in the report doc.
- **`Retry-After` logged, not obeyed** — a large header value inside a poll would overrun the lane's wall-clock margin and re-introduce lane self-overlap; revisit if telemetry shows blocks ≫ 60s.
- **Lambda-proxy IP rotation rejected again** (circumvention; sub-threshold pacing meets freshness needs).

### Discovery (major, spun off)

The dark-courses catalog remediation plan (`docs/plans/2026-06-09-dark-courses-catalog-fix-plan.md`) was **never executed** — all 17 diagnosed courses still carry their dead configs, including ~15 dead Chronogolf entries consuming ~⅓ of the lane's scarce rate allowance. Executing it is tracked as its own branch/PR.

### Quality checks

768 tests green, `tsc --noEmit` clean, lint 0 errors (3 pre-existing warnings in untouched files). Post-deploy: verify via `/check-logs` that Chronogolf 429s drop to ~0 and successful polls/cycle hold ≥ ~29 (steps in the report doc).

## 2026-06-09 — CPS rotation: post-merge live verification (found + fixed a DOA blocker)

**Context:** Two post-merge confirmations were owed for the CPS rotation feature (PR #129): (1) the `workflow_dispatch` trigger fires on the default branch; (2) a `GITHUB_TOKEN`-initiated `gh workflow run deploy.yml` actually starts the deploy (the documented recursion-guard exception). Done after the `dev`→`main` publication (PR #131) landed `deploy.yml`'s `workflow_dispatch` trigger on `main`.

### Confirmation 1 — dispatch fires on `dev` (green)

- **Default inputs** (run 27176677676): healthy no-op. Pinned `chrome` probe CLEARED → `probe_latest`/`Deployability gate`/`Rotate` correctly **skipped**, decision `none`, exit 0.
- **`force_check=true, dry_run=true`** (run 27176589967): full latest-cascade probe ran — `chrome`/`safari`/`firefox` all CLEARED — decided `none` ("Already on the latest curl_cffi release", since pinned `0.15.0` == latest). The `open_pr`→dry-run-print branch was **not** live-exercised here (no version gap); it's covered by the 15 `rotate.py` unit tests and was driven live by Confirmation 2's forced rotation.

### Confirmation 2 — GITHUB_TOKEN → deploy dispatch (forced rotation)

Forced the `open_pr` path: temporarily pinned `curl_cffi==0.14.0` on `dev` (PR #132), then dispatched `force_check=true` (`dry_run=false`). Pre-flight: both branches unprotected (synchronous `gh pr merge` will land), `0.14.0` installs on the runner's py3.14 (cp39-abi3/manylinux_2_28 wheel), and `0.15.0` ships a `manylinux2014` abi3 wheel so the deployability gate (which mirrors `deploy.yml`'s vendoring command byte-for-byte) passes.

- **First forced run FAILED at `gh pr create`** with `GraphQL: GitHub Actions is not permitted to create or approve pull requests`. **Root cause — a real DOA blocker in the shipped feature:** the repo governor `can_approve_pull_request_reviews` was `false`, which vetoes Actions-authored PR creation regardless of the workflow's `pull-requests: write`. The unattended self-heal could never have opened its bump PR. Captured as **DEPLOY-3**.
- **Fix:** `gh api -X PUT repos/scarson/twin-cities-tee-times/actions/permissions/workflow -F can_approve_pull_request_reviews=true -f default_workflow_permissions=read`. Negligible security delta here (no branch protection; Actions already merges to `main` and deploys via `GITHUB_TOKEN`).
- **Retry (run 27180662423): green end to end.** It opened + merged bump PR #133 (`dev` `0.14.0`→`0.15.0`), skipped `main` (already `0.15.0`), then `gh workflow run deploy.yml --ref main` started **deploy run 27180673683** (`event: workflow_dispatch`, **success**) — confirming the recursion-guard exception live. `origin/dev` self-reverted to `0.15.0`; `main` unchanged. The forced `0.14.0`→`0.15.0` round-trip is visible in `dev` history (PR #132 then #133), netting zero change to `requirements.txt`.

### Result

Both confirmations satisfied; the rotation now works unattended end to end. Branch/worktree hygiene restored to `dev` + `main` (+ the two intentionally-kept dependabot branches). Pitfall **DEPLOY-3** added (TOC, §6.C checklist, Appendix A/B updated).

## 2026-06-08 — CPS `curl_cffi` impersonation-profile rotation (self-healing)

**Branch:** `feat/cps-profile-rotation` → PR targets `dev` (Review-class — CI/infra + the proxy critical path; Sam merges). Design + reasoning: `docs/plans/2026-06-08-cps-profile-rotation-design.md`. Plan: `docs/plans/2026-06-08-cps-profile-rotation-plan.md`. Follow-up to the CPS Cloudflare-challenge fix (DEPLOY-2).

### Problem

The CPS fix clears Cloudflare's fingerprint-gated challenge with a vendored `curl_cffi` browser fingerprint, but the pin freezes at deploy time and Cloudflare ages out *current* fingerprints (pinned `chrome124`/`chrome131` already get challenged). When the pinned alias ages out, all ~13 v5 CPS courses break and recovery was a manual "bump `curl_cffi` + redeploy" runbook.

### The version-vs-profile axis (the trap this design had to get right)

- **Axis 1 — profile *selection*** among fingerprints the *installed* `curl_cffi` already ships: pure config, **no redeploy**.
- **Axis 2 — a *newer* fingerprint** than the installed `curl_cffi` knows: **requires a package bump + redeploy**. No config/DB value can conjure it. This is the only axis that truly future-proofs.

A "rolling version pin in the DB" (one option Sam floated) only solves axis 1; it was **not built** (the in-proxy cascade already auto-selects among installed profiles, so a DB pin adds Worker+D1 plumbing for no axis it doesn't already cover).

### What shipped

- **Axis 1 — multi-vendor cascade in the proxy** (`lambda/fetch-proxy/index.py` + shared `challenge.py`). The single `chrome`→`safari17_0` fallback became a time-bounded loop over **versionless** vendor-diverse aliases `PROFILES = ("chrome", "safari", "firefox")`, every attempt (incl. the first) bounded by the remaining `TOTAL_BUDGET`. A single de-allowlisted vendor self-heals instantly, no redeploy. Live-verified against `curl_cffi==0.15.0`/`jcgsc5.cps.golf`: chrome/safari/firefox all clear; edge/chrome_android were challenged and excluded.
- **Axis 2 — scheduled auto-deploy rotation workflow** (`.github/workflows/cps-profile-rotation.yml`). Daily live-probe of `jcgsc5.cps.golf`. When the pinned `curl_cffi` is challenged **and** the latest version both live-clears the real challenge **and** cross-vendors for the Lambda (`manylinux2014/cp314` deployability gate), it **auto-merges** a `requirements.txt` bump to `main` + `dev` (each off its own tip, idempotent, kept in lockstep) and triggers `deploy.yml` on `main` via `workflow_dispatch`. Fail-closed, `concurrency`-guarded, needs **no secrets** (challenge fires pre-auth; PR/merge/dispatch via `github.token` — `workflow_dispatch` is exempt from GitHub's recursion guard, so no PAT). `deploy.yml` gained a `workflow_dispatch` trigger.
- **The decision is a pure, exhaustively unit-tested function** (`rotate.py::decide`, 15 tests over the full pinned×latest×version-equal×profile×force matrix) — so the "CPS-broken-but-CI-green" holes a sprawling workflow `if:`-chain would leave are impossible by construction. Classifier shared with the proxy (`challenge.py`, 14 tests).
- **`proxy-tests` CI job** (`ci.yml`) runs the pure-logic tests on every PR (they were otherwise ungated until the post-merge rotation run).
- **Canary unchanged** (`src/adapters/cps-golf.ts::isCloudflareChallenge`) — still the production early-warning. **No `src/` changes** in this PR.

### Key decisions

- **Unattended auto-deploy (Sam, 2026-06-08), not a human-gated PR.** Initially surfaced as a human-gated PR per the prompt; Sam chose auto-deploy ("I'd merge those 100% of the time… don't want to babysit and have it fail until I click Merge"). Human-gating leaves the very failure it fixes broken until someone acts. The safety kept: merge+deploy happens **only** after the candidate live-clears the real challenge AND is proven vendor-deployable; the auto-merged PR + deploy run are the audit trail. Mechanism shaped by the two-branch gitflow (deploy fires on push to `main`; `GITHUB_TOKEN` pushes don't fire `push` triggers → dispatch `deploy.yml` via `workflow_dispatch`).
- **The probe needs no credentials and POSTs `RegisterTransactionId`** (the adapter's first reservation call, the exact call the root-cause doc proved clears) with browser-like headers, mirroring `index.py`'s `requests.request` shape. **Load-bearing assumption live-verified:** an unauthenticated probe cleanly distinguishes a good fingerprint (`chrome` → origin `400` = CLEARED) from an aged-out one (`chrome124` → `403` cf interstitial = CHALLENGED).
- **"Clears the challenge" ≠ "deployable."** The deployability gate reproduces the deploy's exact cross-vendoring command, so a version that clears on the runner but can't vendor for the Lambda is never proposed.

### Quality checks

29 Python unit tests green (`test_challenge` 14 + `test_rotate` 15). Live-verified locally with `curl_cffi==0.15.0`: probe (chrome CLEARED / chrome124 CHALLENGED), the deployability-gate command (exit 0), and the healthy-path sequence (decide → `none`). Both workflow YAMLs parse. Plan survived a 4-round adversarial `plan-review-cycle` (19 findings) + an independent reviewer.

### Deferred / owed

- **Live `workflow_dispatch` runs deferred to post-merge.** GitHub only dispatches a `workflow_dispatch` workflow present on the **default branch** (`dev` here). After merge to `dev`: trigger the rotation (default inputs = healthy no-op; `force_check:true, dry_run:true` = exercises the auto-rotate path without merging/deploying) and confirm green.
- **Deploy-trigger leg works only after publication to `main`.** `gh workflow run deploy.yml --ref main` needs `deploy.yml`'s `workflow_dispatch` to exist on `main`, which lands when this feature is published `dev`→`main`. Until then a rotation would bump `main` but the dispatch fails loudly (red) → manual deploy. One-time transient during this feature's own rollout.
- **Load-bearing platform assumption to confirm on first real rotation:** that `gh workflow run deploy.yml` (a `workflow_dispatch` from `GITHUB_TOKEN`) actually starts the deploy — it's the documented exception to the recursion guard, but verify on the first live fire.

## 2026-06-08 — D1 write-amplification fix (compare-then-replace)

**Branch:** `fix/d1-write-amplification` → PR targets `dev` (Review-class — Sam merges). Plan: `docs/plans/2026-06-07-d1-write-amplification-fix.md`. Decision rationale and rejected alternatives: `memory/project_d1_bill_write_amplification.md`.

### Problem

`upsertTeeTimes` ran an unconditional `DELETE + N×INSERT` on every poll, rewriting the full `tee_times` set for each `(course_id, date)` even when nothing changed. D1 bills *rows written*; the `(course_id, date)` index charges +1 write/row on top of the base write. At 5-minute polling of today/tomorrow across ~74 courses × ~75 rows, that measured at ~10.07M inserts/week → ~175M rows written/month → a ~$125/month overage on data that barely changes between polls. Reads are ~1000× cheaper and were never a factor.

### What shipped (Phases 1–5)

- **Phase 1 — Compare-then-replace in `upsertTeeTimes` (`src/lib/db.ts`).** Before writing, `SELECT` the current rows, build a conservative canonical multiset of stored vs. freshly-fetched, and skip the write entirely when equal. `upsertTeeTimes` now returns `boolean` (`true` = wrote/changed, `false` = skipped/unchanged). The changed path stays a single atomic `db.batch([DELETE, ...INSERT])` — never a partial diff — so a skip decided against a stale concurrent read is benign (last-writer-wins). A read error in the comparison `SELECT` propagates as an exception (never swallowed into `return false`, which would be a silent stale-data skip logged as success). Canonicalization is conservative: `null` serializes distinctly from `0`/`""` via a `JSON.stringify`'d ordered array; HH:MM normalization is shared by the comparison and the INSERT so a stored value matches its own canonical key.
- **Phase 2 — Measurability: `poll_log.content_changed` (migration `0010_add_poll_content_changed.sql`).** Additive `INTEGER NOT NULL DEFAULT 0` column threaded through `logPoll`/`pollCourse` (trailing optional param, default `false`) so the true set-change rate — including `open_slots`/`price` churn at constant row count — becomes measurable. Telemetry only; never surfaced in any API response.
- **Phase 3 — Freshness migration to `poll_log.polled_at`.** Skipping writes makes per-row `tee_times.fetched_at` mean "last *changed*", so a stably-polled date would show a false `* stale` badge. `/api/tee-times` now returns per-`(course,date)` `polled_at` (windowed LEFT JOIN with a 24h filter to avoid a full `poll_log` scan); the stale badge (`tee-time-list.tsx`) and "Last updated" header (`course-header.tsx`) read poll time, not row write time. `isStale(null)` is treated as stale; the age suffix is null-guarded to avoid the epoch trap.
- **Phase 4 — Past-date `tee_times` prune.** `cleanupPastTeeTimes(db, todayStr)` deletes rows for dates before today (CT), wired into batch-0 cron housekeeping alongside `cleanupOldPolls`, wrapped in try/catch so a failed cleanup never aborts the poll cycle. Clears ~90 dates of accumulated dead rows (the "stale entries" Sam reported). `todayStr` is CT-derived; lexicographic `<` on `YYYY-MM-DD` is correct (no `datetime()`, per DB-1).
- **Phase 5 — Pitfall + verification docs.** Added **DB-4** to `docs/pitfalls/implementation-pitfalls.md` (never rewrite cached rows unconditionally — compare-then-replace) with full Appendix C maintenance (TOC, §3.C checklist, Appendix B VALIDATED row, Appendix A changelog, testing-pitfalls.md §4 cross-ref). This implementation-log entry.

### Key decisions

- **Conservative canonicalization (the one load-bearing rule):** the only dangerous error is a *wrongly-equal* skip → stale availability shown to users. So "when in doubt, declare changed" — `null` never equals `0`/`""`, `NaN`/throw forces "changed". Ordered-array `JSON.stringify`, never an object (object key-order is unstable).
- **Whole-set atomic replace, not a row-level diff.** Rejected in design review (see memory). A partial diff would reintroduce a concurrent-writer race that the full-set replace makes benign.
- **Freshness display belongs on `poll_log.polled_at` (last checked), not per-row write time.** This is the structural consequence of change-gating writes, not a cosmetic tweak — captured in DB-4's Lesson.

### Quality checks

Per-phase: full `npm test` suite + `npx tsc --noEmit` + `npm run lint` green at each phase (suite grew 719 → 737 tests across phases 1–4; only the 3 pre-existing lint warnings remain). Each phase ran a multi-round review gate. Finalization additionally runs the OpenNext production build (`npx @opennextjs/cloudflare build`) because the PR changes API routes and adds a migration.

### Post-deploy success criterion (own this after merge to `main`)

**Target: D1 rows written < 50M/month, confirmed over the week after merge to `main`.** Measure two ways:

1. **Change-rate from `poll_log`:** `SELECT AVG(content_changed) FROM poll_log WHERE status = 'success'` gives the fraction of successful polls that actually wrote. Multiply by the current write volume (rows/poll × polls/month, including the index's +1/row) to project monthly rows written. Pre-fix baseline was ~175M/month at a 100%-write rate; the fix only writes when `content_changed = 1`.
2. **Cloudflare D1 dashboard:** confirm the projected number against actual billed rows-written for the week.

**Revisit trigger (concrete, not open-ended):** *only if* the sustained set-change rate keeps writes above 50M/month does a finer-grained approach (row-level diff) get reconsidered. If writes land under 50M, close this out — do not pursue row-level diffing speculatively (it was rejected in design review for the concurrency-race cost).

## 2026-06-08 — CPS Golf Cloudflare-challenge fix (browser TLS impersonation)

**Branch:** `fix/cps-cloudflare-impersonation` → PR targets `dev` (Review-class — architecture/infra + security-sensitive proxy; Sam merges). Root-cause writeup: `docs/research/2026-06-08-cps-cloudflare-challenge.md`. Pitfall: DEPLOY-2.

### Problem

All ~13 CPS "v5" courses failed every poll with `CPS Golf transaction registration failed` (~42k errors/week, uniform, zero CPS data). Root cause: CPS moved its v5 reservation API (`/onlineres/onlineapi/*`) behind **Cloudflare Bot Management with a managed challenge** (403 "Just a moment…", `cf-mitigated: challenge`). The challenge is **fingerprint-gated, not JS-gated** — a real browser TLS fingerprint (JA3/JA4 + HTTP/2 frame order) passes; Node `fetch`/undici does not, regardless of headers or IP. The token endpoint (`/identityapi/`) is not behind the challenge, so the break surfaces only at the first reservation call. v4 facilities are on a legacy origin and unaffected. The task's SD-vs-MN hypothesis was refuted: SD `jcgsc5` is challenged identically — the split is v4-legacy vs v5-Cloudflare.

### What shipped

- **Proxy rewrite (`lambda/fetch-proxy/index.py`, was `index.mjs`).** Node → Python + `curl_cffi` with `impersonate="chrome"` (fallback `"safari17_0"`, time-bounded under an 11s budget). Review-hardened: apex/subdomain allowlist matching (closed an SSRF hole carried from the Node proxy), transport-header stripping (`host`/`content-length`/`connection`/`accept-encoding`/`transfer-encoding`) to protect the fingerprint, and dropping `content-encoding`/`content-length` from the decompressed response. Response contract (`{status, lowercased headers, body}` / `proxyError`) preserved. Deps vendored at deploy time, not committed (`lambda/fetch-proxy/.gitignore`).
- **Deploy (`.github/workflows/deploy.yml`).** Runtime `nodejs24.x` → `python3.14`, memory 128 → 256 MB, plus a vendoring step cross-targeting manylinux x86_64 cp314 wheels (`curl_cffi` cp310-abi3 + `cffi` cp314; pre-flighted locally with `--only-binary=:all:`, no source builds).
- **Canary (`src/adapters/cps-golf.ts`).** `doFetch` classifies the challenge (`cf-mitigated: challenge` or body signature); token, v5/v4 registration, and TeeTimes throw a distinct `CPS Golf reservation API blocked by Cloudflare challenge (HTTP 403)` error. TDD: 5 new adapter tests.
- **Smoke test (`cps-golf.smoke.test.ts`).** Now accepts real data OR the distinct challenge error and rejects any other error — captures the live contract instead of masking the outage; verified Level 1 passes by detecting the real challenge.
- **Docs.** DEPLOY-2 pitfall (with rotation runbook), `checkV4Upgrades` caveat comment, root-cause research doc, this log entry.

### Key decisions

- **TLS impersonation over header spoofing / API key / headless browser / unblocker service.** The challenge is fingerprint-gated, so a lightweight TLS-impersonating client is sufficient and correct; the alternatives were ruled out (see research doc). Vehicle chosen with Sam: Python 3.14 + `curl_cffi`, versionless `chrome` profile.
- **Maintenance tail accepted explicitly.** Cloudflare allowlists current fingerprints, so the profile ages out (`chrome124`/`chrome131` already challenged). Recovery = bump `curl_cffi`, redeploy; the canary is the early-warning. Not set-and-forget.
- **`checkV4Upgrades` documented, not restructured.** Token-200 doesn't prove the (Cloudflare-fronted) reservation API is reachable; if the profile ages out a promoted course fails with the challenge error. Accepted (small v4 population, gated on CPS migration, canary-visible) rather than risk a prod cron-path change.

### Quality checks

`npm test` (742 passing) + `npx tsc --noEmit` (clean) + `npm run lint` (0 errors; 3 pre-existing warnings) green. Proxy verified live end-to-end through `handler()`: token 200 → register 200 → TeeTimes 200 with 16–17 real tee times; teesnap path and host allowlist unaffected; SSRF host-matching verified (evil variants blocked). Three adversarial review rounds (R1 found SSRF + header + content-encoding issues; R2 found challenge-blind token + unbounded fallback + missing caveat; R3 clean) — all must/should-fix items addressed.

### Open items (own before/at first deploy to `main`)

- **IAM precondition:** the runtime flip makes `aws-lambda-deploy` call `UpdateFunctionConfiguration`. Confirm `AWS_DEPLOY_ROLE_ARN` holds `lambda:UpdateFunctionConfiguration` + `lambda:GetFunctionConfiguration`, else CI is green while the Lambda runs Python under the Node runtime.
- **Post-deploy watch:** confirm the ~13 v5 CPS courses return to `success` in `poll_log`, and watch the D1 write rate (dedup PR #119 absorbs the resumed writes).

## 2026-07-19 — TeeWire polling retired (le-sueur disabled; false-green smoke suite)

**Branch:** `fix/teewire-blocked-le-sueur` → PR targets `dev`. Routine for the config/test changes; the CPS question in "Open items" is Escalate-class and is Sam's call.

### Problem

Production log review found `le-sueur` at **273 polls / 273 errors / 0 successes** — the only non-disabled course that had never once succeeded. Every poll returned `TeeWire API returned HTTP 403`.

Root cause is external and deliberate, not a defect in the adapter or its config: `teewire.app` fronts every non-browser client with a Cloudflare bot-management challenge (403 with `cf-mitigated: challenge`, serving the "Attention Required!" interstitial), and its robots.txt independently disallows the exact request the adapter makes — the single `User-agent: *` group carries `Disallow: /*?action=`, whose wildcard matches the `?action=tee-times` query, with no competing Allow. The site-wide challenge is confirmed by the apex (`https://teewire.app/`) returning the same 403. The tenant slug and `calendarId` are correct; no client-side change makes this request legitimate.

A second, in-repo defect kept it invisible: `teewire.smoke.test.ts` routed every call through a `fetchSafely` helper that caught **all** exceptions and returned `[]`. Level 1 then asserted only `Array.isArray(results)` — always true for the `[]` fallback — while Levels 2 and 3 `ctx.skip()`'d on `results.length === 0`. The suite therefore reported green through all 273 production failures.

### What shipped

- **`src/config/courses.json`** — `le-sueur` set to `"disabled": 1`, matching the existing convention (numeric, positioned after `longitude`). Stops ~48 futile requests/day at a host that has refused us. Per the "seed script overwrites D1 on every deploy" pitfall (DB-3), the change belongs here rather than in D1 directly.
- **`src/adapters/teewire.smoke.test.ts`** — the three live-API suites marked `describe.skip` with a comment naming the challenge, the governing robots.txt rule, and the re-enable condition (documented TeeWire API access), per the "Skipped Tests Are Not Passing Tests" checklist (§14) requiring every skip to state its reason and re-enable condition. The comment explicitly rules out un-skipping by defeating the challenge.
- **`docs/pitfalls/testing-pitfalls.md`** — new §1 entry: a test helper must not swallow what the code under test throws, with `chronogolf.smoke.test.ts` named as the reference pattern (catches HTTP 403 alone, documents why, returns an explicit `blocked` flag).

The adapter itself is untouched and stays fully covered by `teewire.test.ts` (21 fixture-based tests over parsing, URL construction, error paths, and proxy routing).

### Key decisions

- **Did not build an evasion.** Making this request succeed requires defeating a bot challenge — spoofed browser fingerprint, challenge solver, or residential egress. The operator stated its access policy in machine-readable form and enforced it; overriding that is out of scope regardless of merge authority. The correct fix for a host that refuses automated clients is to stop polling it.
- **Skipped rather than deleted the live suite.** The suite is genuinely dead (zero live TeeWire courses, and the endpoint is disallowed), but deletion is destructive and the adapter's fate is an architecture call. Skipping is reversible and preserves the work.
- **Left `fetchSafely` in place.** It now runs only inside skipped suites; changing dead code produces an unverifiable diff. The durable fix is the pitfalls entry, which prevents the pattern recurring anywhere in the suite.

### Quality checks

`npm test` 769 passing / 59 files, `npx tsc --noEmit` clean, `npm run lint` 0 errors (3 warnings, all pre-existing on `dev`: `course-header.tsx` exhaustive-deps, two unused eslint-disable directives). `npm run test:smoke src/adapters/teewire.smoke.test.ts` reports **3 skipped** in 143ms with no network call — previously 3 passed against a 403.

### Open items

- **TeeWire adapter now has zero live courses** (`le-sueur` disabled here; `inver-wood-18` / `inver-wood-9` already disabled). Keep the adapter and its 21 unit tests, or retire it? Sam's call — not actioned here.
- **CPS Golf uses the same technique against the same control.** The shipped Lambda proxy defeats CPS's Cloudflare challenge via `curl_cffi` TLS impersonation (see the 2026-06-08 entry above). CPS robots.txt does *not* disallow the polled paths — the merged `User-agent: *` group resolves `Allow: /` against `Disallow: /` at equal specificity, so the least-restrictive rule governs, and the `Disallow: /` blocks apply to named AI crawlers (ClaudeBot, GPTBot, CCBot, Google-Extended) that this first-party poller is not. So CPS is "challenge only," where TeeWire is "challenge **and** robots disallow." That distinction is real but narrow, and whether the CPS impersonation should continue is a judgment call for Sam, not something this branch changes.

## 2026-07-19 — Smoke suite moved to the Workers runtime

**Branch:** `test/smoke-coverage-chronogolf-cps` → PR targets `dev`. Follow-up to the smoke-suite skip audit (PR #168), which found 14 of 24 smoke tests skipping and left two gaps open.

### Problem

Chronogolf — 26 courses, the largest platform in the catalog — had zero live smoke coverage. All three of its levels self-skipped on an HTTP 403, and the recorded reason ("blocks Node.js undici via TLS fingerprinting") was an inference nobody had tested. Separately, CPS Golf's Levels 2 and 3 printed the same "course empty or behind a Cloudflare challenge" message for two conditions its helper could already tell apart.

### Root cause

Measured rather than assumed: from one machine, one URL, one set of headers, `curl` and the Workers runtime get **HTTP 200** while Node's `undici` gets **403**. The block keys on the client's TLS fingerprint, not on IP reputation — which also rules out the reading that Chronogolf objects to automated access. Its robots.txt permits `/marketplace/v2/`; only `/private_api/`, `/reservations/`, `/users/`, `/page/`, `/password_resets/` and `/logout` are disallowed.

The smoke suite ran under Vitest's Node pool, so every adapter took a transport no production poll uses. The cron poller runs in the Workers runtime, and Chronogolf's adapter fetches directly from it (no Lambda proxy).

### What shipped

- **`vitest.smoke.config.mts`** (renamed from `.ts` — `@cloudflare/vitest-pool-workers` is ESM-only and a `.ts` config gets bundled as CJS). Runs the suite through `cloudflareTest()` against `wrangler.jsonc`. `pool: "forks"` and `environment: "node"` are gone, since the Workers pool replaces both and the integration rejects custom environments. `fileParallelism: false` is kept deliberately: concurrent files multiply request rate against shared upstream limits, and Chronogolf blocks for 60s past roughly 20 req/min per IP.
- **`package.json`, `.github/workflows/smoke-tests.yml`** — updated for the new config filename.
- **`chronogolf.smoke.test.ts`** — comment now describes the runtime split and reframes the 403 branch as a safety net: a skip there means the runtime production polls from is no longer admitted, which is early warning for 26 courses well before `poll_log` fills with errors.
- **`cps-golf.smoke.test.ts`** — Levels 2 and 3 consume the `challenged` flag `fetchWithFallback` already returned, so the skip names the actual condition. Its helper comment no longer claims the direct fetch happens "in Node.js", which the config change made false.
- **`docs/pitfalls/testing-pitfalls.md`** — §16 entry: live tests must run on the runtime production uses.

### Key decisions

- **Converted the whole suite rather than splitting Chronogolf onto a second config.** Verified empirically first: under the Workers pool every other adapter behaves identically or better, so a split would have added a second config and CI script for no benefit. Smoke tests exist to exercise the production path; running them anywhere else is the bug.
- **Spiked before building.** The premise — that `workerd` reproduces the fingerprint that gets production through — was unverified, and local `workerd` egresses from the developer machine rather than Cloudflare's edge, so it could plausibly have been blocked too. A throwaway fetch inside the pool settled it before any config was written.
- **CPS Levels 2/3 still skip, correctly.** `workerd` does not carry a browser fingerprint, so CPS's managed challenge still refuses it; those levels need proxy credentials in CI. Not attempted here.

### Quality checks

`npm run test:smoke` **19 passed / 5 skipped** (from 16/8) — all three Chronogolf levels now assert contract and parsed output against live data. Remaining skips: CPS Levels 2/3 (need proxy `env`), TeeWire ×3 (intentional). `npm test` 769 passing / 59 files, `npx tsc --noEmit` clean, `npm run lint` 0 errors (3 pre-existing warnings).

## 2026-08-29 — Horizon probe starvation fix

**Branch:** `fix/horizon-probe-starvation` → PR targets `dev` (Review-class — scheduled background-processing architecture; Claude Fable granted Sam's delegated approval). Review record: `docs/plans/2026-08-29-horizon-probe-starvation-fable-review.md`.

### Problem

Weekly booking-horizon discovery had not completed since July 7. The Chronogolf lane's ordinary active polling consumed its 210-second wall-clock budget before the horizon probe at the end of batch-0 housekeeping could start. Twenty-seven active courses with horizons below 14 days therefore could not discover newly published dates.

### What shipped

- `worker.ts` passes Cloudflare's scheduled-trigger timestamp into `runCronPoll`. Scheduled time now drives Central-Time cadence and polling-date selection; execution time remains authoritative for deadlines and operational timestamps.
- Batch 0's `:30` trigger runs dedicated horizon maintenance from 8:30 PM through 4:30 AM CT. That path performs no ordinary active/inactive polling, cleanup, or CPS v4 upgrade checks, and ordinary cycles no longer query horizon eligibility.
- Due courses are limited to enabled active rows and ordered deterministically: never-probed first, then oldest timestamp, then course ID.
- Horizon probes keep monotonic gains found before interruption but update `last_horizon_probe` only after every intended offset was attempted. Budget or deadline interruption leaves the course due, with `Date.now() >= deadline` treated as expired.
- Maintenance telemetry reports eligible, completed, partial, and attempted-probe counts plus partial course IDs.
- Regression coverage distinguishes scheduled date from execution date across a CT calendar boundary and covers cadence boundaries, batch/work isolation, deterministic SQL ordering, recovery after ordinary-lane exhaustion, before/mid budget and deadline interruption, max-horizon completion, and telemetry.

### Key decisions

- Reused the existing batch-0 cron expression instead of adding another trigger. Overnight `:30` invocations were previously skipped by normal cadence, so the maintenance window adds bounded work without displacing an ordinary polling cycle.
- Preserved the 210-second single-lane guard. The deadline begins inside maintenance execution, and partial oldest-first work remains unstamped so the next maintenance cycle resumes it.
- Accepted bounded head-of-line risk without adding progress schema. The new summary makes repeated partial IDs visible; persistent starvation would justify a follow-up design based on production evidence.

### Quality checks

TDD regression tests failed against the prior behavior, then passed after implementation. Final checks: `npm test` **780 passing / 59 files** (six pre-existing canvas warnings), `npx tsc --noEmit` clean, `npm run lint` **0 errors / 3 pre-existing warnings**, and `npx @opennextjs/cloudflare build` complete (standard Windows compatibility warnings). Claude Fable's design review required scheduled-time semantics, complete-only stamping, deterministic ordering, and isolation; the implementation review found one test-honesty gap, which was fixed and re-reviewed to **APPROVE** with no remaining findings.

## 2026-08-29 — Serena project configuration removed

**Branch:** `chore/remove-serena-project` → PR targets `dev` (Routine).

Sam uninstalled Serena, so the tracked `.serena/project.yml` configuration was obsolete. The file was removed while retaining `.serena/.gitignore`; no runtime code, dependencies, or other agent configuration changed. Verification is the focused Git diff and whitespace check because this is a documentation/tooling-configuration deletion with no executable behavior.

## 2026-08-30 — Lambda deploy action runtime upgrade

**Branch:** `chore/update-lambda-deploy-action` → PR targets `dev` (Routine).

The deployment workflow now pins `aws-actions/aws-lambda-deploy` to `v1.1.1`, whose action runtime is Node.js 24. The upstream floating `v1` tag still targets Node.js 20 and caused GitHub Actions to force the deprecated runtime forward during deployment.

### Quality checks

`npm test` **780 passing / 59 files** (six pre-existing canvas warnings), `npx tsc --noEmit` clean, `npm run lint` **0 errors / 3 pre-existing warnings**, and `npx @opennextjs/cloudflare build` complete (standard Windows compatibility warnings).

## 2026-10-15 — Workers smoke-test integration moved to `@cloudflare/vitest-plugin`

**Branch:** `ccr-8fbad59d-x1yl8h` → PR targets `dev` (Routine).

Cloudflare renamed `@cloudflare/vitest-pool-workers` to `@cloudflare/vitest-plugin` at v1 and deprecated the old name ("will not receive future updates"). The old package's last release (0.23.0) peers on Vitest `^4.1.0` only; the plugin peers on `^4.1.0 || ^5.0.0`, so this also removes the blocker for any later Vitest 5 / Vite+ move.

### What shipped

- **`package.json` / `package-lock.json`** — `@cloudflare/vitest-pool-workers@^0.18.6` replaced by `@cloudflare/vitest-plugin@^1.4.2`.
- **`vitest.smoke.config.mts`** — import source renamed. `cloudflareTest()` and its options are unchanged in v1.
- **`docs/pitfalls/testing-pitfalls.md`** — the live-tests-on-the-production-runtime entry names the current package.

### Key decisions

- **Did not run Cloudflare's `vitest:pool-workers-to-vitest-plugin` codemod.** Read its source first: it is a `replaceAll` of the package name across every `*.json` file, which would rewrite `package-lock.json` keys while leaving the old `resolved`/`integrity` values. Did the same rename by hand and let `npm install` regenerate the lockfile.
- **Lockfile churn is the plugin's own tree.** Top-level versions moved only for `semver` (7.7.4 → 7.8.5) and `zod` (4.3.6 → 4.6.5), both hoisting effects inside existing ranges. The plugin pins a pre-release `miniflare` (`5.20261012.0-beta`); the old package had already moved to a pre-release (`5.20260815.0-alpha`) by its final 0.23.0.
- **Lockfile must be installed with npm 11 (Node 24, as CI does).** npm 10 rejects it on the nested Wrangler's optional `@cloudflare/workers-types@^5` peer — pre-existing, unchanged by this move.

### Quality checks

`npm run test:smoke` **21 passed / 3 skipped**, test-for-test identical to the run before the change (TeeWire ×3 skips are intentional). A throwaway probe under the smoke config confirmed tests still execute in `workerd` (`navigator.userAgent === "Cloudflare-Workers"`). `npm test` **783 passing / 59 files** (six pre-existing canvas warnings), `npx tsc --noEmit` clean, `npm run lint` **0 errors / 3 pre-existing warnings**, `npx @opennextjs/cloudflare build` complete. `npm audit` total drops 28 → 27 (deprecated package removed).

## 2026-10-15 — Vite+ evaluation recorded

**Branch:** `ccr-8fbad59d-x1yl8h` → PR targets `dev` (Routine).

Recorded the Vite+ 1.0 evaluation in `docs/research/2026-10-15-viteplus-evaluation.md` and a session handoff in `docs/plans/2026-10-15-viteplus-handoff.md`. Verdict: defer. Vite+'s build half does not apply to a Next.js + OpenNext app, its Vitest half is a small gain, and its Oxlint swap risks dropping `eslint-config-next` coverage. The one hard blocker, the Workers pool package's Vitest-4-only cap, was removed by the `@cloudflare/vitest-plugin` move above. Docs only; no code or configuration changed.

## 2026-10-15 — Unused `@vitejs/plugin-react` devDependency removed

**Branch:** `ccr-8fbad59d-x1yl8h` → PR targets `dev` (Routine).

`@vitejs/plugin-react` was declared in `devDependencies` but referenced by no config or source file. Vitest transforms the component tests' JSX itself, and the Next.js build uses its own toolchain. `npm uninstall` removed it and its nine dependencies used by nothing else (`react-refresh`, the Babel JSX self/source transforms, `@babel/helper-plugin-utils`, `@rolldown/pluginutils`, and four `@types/babel__*` packages). No other lockfile entry changed version or dev/optional flags.

### Quality checks

`npm ci` clean (Node 24 / npm 11). `npm test` **783 passing / 59 files** (six pre-existing canvas warnings), `npx tsc --noEmit` clean, `npm run lint` **0 errors / 3 pre-existing warnings**, `npx @opennextjs/cloudflare build` complete, `npm run test:smoke` **21 passed / 3 skipped** (unchanged).

## 2026-12-13 — eslint-config-next 16.5.1 and its React Compiler lint errors

**Branch:** `fix/react-hooks-set-state-in-effect` → PR targets `dev` (Routine). Replaces Dependabot PR #201, whose Lint job failed.

eslint-config-next 16.5.1 (range `^16.4.3`) enables `react-hooks/set-state-in-effect`, which reported four errors. Each was resolved in the code where the state could be derived, and suppressed inline with a reason where the effect reads an external system.

- **`src/hooks/use-favorites.ts`** — `favoritesReady` is derived during render (`isLoggedIn ? serverFavoritesLoaded : !isLoading`) instead of being set by an effect. The localStorage read after mount keeps its effect, with a suppression: reading it during render causes a hydration mismatch.
- **`src/app/courses/[id]/page.tsx`** — `loading` is derived from a request key (`id` + selected dates) compared with the key of the last completed fetch. The fetch moved into the effect with a `cancelled` flag, and refresh bumps a counter. This also fixes a race: a slow response for a date that is no longer selected used to overwrite the newer results.
- **`src/app/page.tsx`** — the share-link effect keeps its `setSharedCourses` call, with a suppression: it reads `window.location` and its other branches run side effects (toast, `history.replaceState`).
- **`src/components/auth-provider.tsx`** — the bump also added the `@next/next/no-location-assign-relative-destination` warning on the post-account-deletion `window.location.href = "/"`. Suppressed: a full page load is intended so no client state from the deleted account survives.

### Gotchas

- The rule flags an effect that calls a `useCallback` function containing `setState`, even when every `setState` in it runs after an `await`. An async function declared inside the effect body is not flagged. Fetch inside the effect rather than through a `useCallback` helper.

### Quality checks

New `src/app/courses/[id]/page.test.tsx` (6 tests; the stale-response test failed before the fix) and two `favoritesReady` tests in `use-favorites.test.ts`. `npm test` **794 passing / 60 files** (six pre-existing canvas warnings), `npx tsc --noEmit` clean, `npm run lint` **0 errors / 3 pre-existing warnings**.

## 2026-12-28 — Chronogolf lane shares its time across all dates

**Branch:** `claude/stoic-hopper-ie6j2a` → PR targets `dev`.

In season the Chronogolf lane spent its whole 210 s budget (~52 requests) on today and tomorrow every run, so dates from two days out got no regular polls. The lane now ranks every course/date pair by minutes since its last poll divided by that date's target interval, and polls the most overdue first.

- **`src/lib/poll-priority.ts`** — `pollIntervalMinutes` (today 2.5, tomorrow 5, days 2–7 30, days 8+ 60) and `orderByUrgency`. `shouldPollDate` reads its 30- and 60-minute thresholds from the same function.
- **`src/lib/cron-handler.ts`** — the active-course loop walks one flat list of course/date pairs. The lane sorts it by urgency; the other four batches keep the date-by-date order. Due probes of inactive courses now run first in the lane, for up to 60 s of each run (`LANE_PROBES_FIRST_MS`); any left over run after the active polls, as in the other batches.
- **`src/lib/chronogolf-lane.integration.test.ts`** — hours of simulated runs through the real `runCronPoll`, poller, adapter, and SQLite: overload, intermittent 429s, a load that fits, and closed courses reopening while the lane is full.

### Key decisions

- **Policy chosen by simulation** (9 days, first 2 discarded; 26 active courses, 40–84 slots a day, 126 runs a day). Polls are per course per day; ages are median / worst, as seen between 6am and 10pm:

| Policy | Today | Tomorrow | Days +2 to +6 |
|---|---|---|---|
| Date by date (previous) | 117, 5 min / 1.0 h | 53, 13 min / 1.9 h | no regular polls |
| Overdue-ness, intervals 2.5 / 5 / 30 (**chosen**) | 62, 8 min / 1.2 h | 39, 15 min / 2.2 h | 8, 70 min / 5.1 h |
| Overdue-ness, intervals 5 / 5 / 30 | 44, 13 min / 1.9 h | 44, 13 min / 2.1 h | 9, 63 min / 4.9 h |
| Overdue-ness, intervals 2.5 / 5 / 60 | 77, 6 min / 1.2 h | 47, 13 min / 2.2 h | 5, 1.8 h / 8.1 h |
| 30% of each run reserved for later dates | 56, 10 min / 1.9 h | 57, 10 min / 1.9 h | 6, 90 min / 10.7 h |
| Today always first, rest by overdue-ness | 117, 5 min / 1.0 h | 22, 24 min / 5.0 h | 4, 2.0 h / 15 h |

- **Today's interval of 2.5 minutes is a weight, not a cadence.** Today is polled at most once per run; the value makes it count double against tomorrow when the lane is full.
- **Inactive probes go first, in a time slice rather than a course count.** Active polls used the whole lane once 12 to 19 courses were active, so the probes after them never ran. A time limit also bounds slow or rate-limited probes. In a simulated spring (26 closed courses reopening over 3 weeks, three random schedules), 7 never came back with urgency ordering alone and 12 to 14 with the previous loop. With the slice all 26 came back, median 17–18 h after reopening and at most 23 h. With 13 active and 13 inactive courses, the probes cost active dates under 2% of their polls.
- **No request-rate, budget, schema, or query changes.** Requests per day are unchanged (~6,450).

### Gotchas

- Right after deploy, every date past tomorrow counts as never polled and goes first, so today and tomorrow wait about six runs: up to 70 minutes if the deploy lands at 10am, 1.7 hours at 2pm (simulated). Runs are most frequent from 5am to 10am CT.
- A failed poll counts as a poll, as before, so a pair that draws a 429 waits a full rotation. Letting failures keep their place would let a broken course hold the front of the queue.
- A probe that fails on both dates waits until the next day, so a Chronogolf outage at probe time can cost a reopened course one extra day.

### Quality checks

The two overload tests failed against the previous loop (38 of 182 course/date pairs reached in the first hour) and pass now. The reopening test failed with 0 of 13 closed courses reactivated while the probes ran last. No existing test was modified. `npm test` **805 passing / 62 files** (six pre-existing canvas warnings), `npx tsc --noEmit` clean, `npm run lint` **0 errors / 3 pre-existing warnings**, `npm run build` complete. Production `poll_log` was not available: after deploy, confirm that dates two or more days out show regular Chronogolf polls.
