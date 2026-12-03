# CINEMAX Development Progress Log (V7.5 + V7.7 + V8.0 + V8.3 + V8.4 + V8.5 + V8.8)

> Strictly preserved: Intro videos (`/public/assets/aistudio/20261128_180035_UTC_0_65ff2f4d.mp4`, `/public/assets/aistudio/20261128_173817_UTC_0_6ba34988.mp4`), `CinematicIntro.tsx`, `cinemax-intro-v1` cache, Firebase/Firestore existing catalog/channels/sources/favorites/history, AdSense setup.

---

## CINEMAX V8.4 / V8.5 / V8.8 — Master System Repair, Dual-Admin Save Engine, Permanent Channel Servers & Universal Smart Player (2026-12-03)
- [x] **V8.5 & V8.8 #1 — P0 Firestore Publication Engine & Dual-Admin Authorization**
  - Files: `firestore.rules`, `firebase-blueprint.json`, `server.ts`, `src/services/firestoreService.ts`, `src/components/UnifiedContentEditorModal.tsx`, `src/pages/AdminDashboard.tsx`
  - Added guarded `createdAt` preservation and `viewsCount` rules, updated `videoProviders` `allow list` to `isVerifiedUser()`, added `diagnosticsProbes/{probeId}` schema/rules (validated with `npx eslint firestore.rules` and deployed via `DeployRules`).
  - Added Express secondary admin REST check (`verifyAdminBearerToken`) and `GET /api/admin/auth/status`, plus Admin UID Lookup / Grant / Revoke management in `AdminDashboard` Users tab.
  - Upgraded `mergeOrCreateContent`, `saveVideoSourceRecord`, `upsertAnimeRecord`, and `saveLiveChannelRecord` with `runAdminWriteWithRetry` (token refresh retry), deep `undefined`-stripping (`stripUndefinedDeep`), strict field clamping (`clampMovieRegion`, `clampSeriesRegion`, `clampContentStatus`, `trailerKey` <= 120 chars), clean `setDoc` on create and update (pruning stray legacy keys outside `hasOnly`), `getDocFromServer` read-back verification (`verifyWritePersisted`), and `SaveStageError` retaining modal state with 1-click Retry in `UnifiedContentEditorModal.tsx`.
  - Added **"تشخيص صلاحيات الحفظ والنشر"** live probe panel (`runAdminWriteDiagnostics`) in `AdminDashboard` Settings tab.
- [x] **V8.8 #2 — Permanent Live TV Server Management (Deleted Servers & Default Server Sync)**
  - Files: `server.ts`, `src/services/firestoreService.ts`, `src/components/AdminLiveChannelsPanel.tsx`, `src/context/AppContext.tsx`, `src/pages/LiveTvPage.tsx`
  - Fixed `AdminLiveChannelsPanel` `loadChannelIntoEditor` default server selection, tracked explicit server edits (`liveServersTouched` + `updateServersAndSyncPrimary`), prevented deleted servers from resurrecting via stale `liveStreamUrl`, synced single-default server state in `POST /api/livetv/upsert-channel`, and respected authoritative Firestore `servers` arrays across `AppContext` and `LiveTvPage`.
- [x] **V8.8 #3 & V8.4 — Universal Smart Player & Live TV Unmount Teardown**
  - Files: `src/lib/sourceSanitizer.ts`, `src/pages/LiveTvPage.tsx`
  - Added `ogg|ogv|flv` direct-media exclusion in `isLikelyWebEmbedUrl`, `ok.ru/video/<id>` -> `ok.ru/videoembed/<id>` + `www.vimeo.com` normalization, alongside existing `HLS (.m3u8)`, `DASH (.mpd)`, `MP4/M4V/MOV/MKV/WEBM`, YouTube, Dailymotion, Archive.org, Google Drive, VK, and V7.9.2 iframe compatibility profiles (`DEFAULT_IFRAME_PROFILES`, `resolveIframeCompatibilityProfile`).
  - Updated `LiveTvPage.tsx` `teardownMedia` + unmount cleanup to prefer `.destroy()` on DASH instances and clear active error-suppression timers.
- [x] **V8.8 #4 — Foreign Co-Production Exclusion from Egyptian & Arabic Categories**
  - Files: `server.ts`, `src/lib/countries.ts`, `src/components/UnifiedContentEditorModal.tsx`
  - Excluded non-Arabic explicit-language co-productions (e.g. `['US', 'EG']` with `originalLanguage: 'en'`) from `arab` / `EG` derivation and filters, while syncing `originalLanguage` when admins manually reclassify non-TMDB works to `'arab'`.

---

## CINEMAX V8.3 — Global Content Management, Direct UI Editing & First-Visit Performance (Completed)
- [x] **Phase 07 — Critical First-Visit Performance (P0)**
  - Files: `server.ts`, `src/services/discoveryService.ts`, `src/context/AppContext.tsx`, `src/pages/HomePage.tsx`, `src/types/streaming.ts`
  - Added SWR caching (`getCachedEntryWithSwr`), in-flight promise deduplication (`runDeduplicated`), precomputed `zlib.gzipSync` responses (`sendJsonMaybeGzip` with `Vary: Accept-Encoding`, `Cache-Control: public, max-age=120, stale-while-revalidate=600`), trimmed discovery overview text (`clipSummaryOverview`), tightened `8500ms` TMDB/Trakt fetch timeouts, parallelized Trakt TMDB enrichment (`CHUNK=12`), and added non-blocking post-listen warm-up (`1200ms`).
  - Added client `localStorage` snapshot hydration (`readDiscoverySnapshot` / `writeDiscoverySnapshot` / `readAniListSnapshot` / `writeAniListSnapshot` with `6h` TTL + `string | number` `cacheVersion` invalidation), `1200ms` `catalogLoading` fail-safe, progressive Home render without waiting on slow secondary feeds, and CSS `[content-visibility:auto]` for off-screen rows.
  - Verified benchmarks (`curl`): `/api/discover/sections` compressed `394,874b -> 100,826b` gzip (`7.4 ms`), `/api/anilist/sections` compressed `335,048b -> 34,459b` gzip (`22.0 ms`).
- [x] **Phases 03, 04, 06 — Global Admin Search Engine, Canonical Unimported Film Editing & Content Visibility Diagnostics**
  - Files: `src/services/firestoreService.ts`, `src/components/UnifiedContentEditorModal.tsx`, `src/pages/AdminDashboard.tsx`
  - Added Arabic/Latin diacritic normalization (`normalizeSearchText`), canonical ID helper (`resolveCanonicalWorkId` & `getFirestoreDocByCanonicalId`), full Firestore admin loader (`fetchAllFirestoreCatalogForAdmin` bypassing storefront `limit(200)`), and `runContentVisibilityDiagnostics` / `applyContentVisibilityDiagnosticFix` preview-before-apply repair flow (fixed `lastCheckedAt: serverTimestamp()` on `videoSources` relink to satisfy `firestore.rules`).
  - Upgraded `UnifiedContentEditorModal.tsx` with `isPersistedInFirestore` & `persistedFlag` so external preview items (`tmdb_movie_<id>`) queue Tab 5 playback servers cleanly until parent document creation without pre-save Firestore failures or duplicates.
  - Upgraded `AdminDashboard.tsx` with a 250ms-debounced, paginated, filterable 3-section Global Admin Search Engine (`مكتبة CINEMAX المحلية`, `المحتوى الخارجي الظاهر في الواجهة`, `نتائج الاستيراد الخارجي`), **"إدارة هذا الفيلم"** action button, paginated full catalog table, and **"فحص تطابق مكتبة المحتوى"** diagnostics UI.
- [x] **Phase 05 — Direct Admin Editing from Public UI**
  - Files: `src/context/AppContext.tsx`, `src/components/GlobalAdminEditorHost.tsx`, `src/App.tsx`, `src/components/MediaCard.tsx`, `src/components/HeroBanner.tsx`, `src/pages/DetailsPage.tsx`, `src/pages/WatchPage.tsx`, `src/pages/LiveTvPage.tsx`, `src/pages/SearchPage.tsx`
  - Added `AdminEditorTarget`, `openAdminEditor` (strictly guarded on `isAdmin`), and `closeAdminEditor` in `AppContext.tsx`.
  - Created code-split `GlobalAdminEditorHost.tsx` (`dist/assets/GlobalAdminEditorHost-*.js`, `25.58 kB` / `5.29 kB` gzip) lazily mounted strictly inside `{isAdmin && <Suspense>...</Suspense>}` in `App.tsx`, resolving Firestore docs or external TMDB/AniList feeds into `<UnifiedContentEditorModal>` or inline Anime/Live Channel editors.
  - Added `isAdmin`-gated direct Edit buttons (`e.stopPropagation()`, zero nested `<button>` tags) across `MediaCard`, `HeroBanner`, `DetailsPage` (hero + episodes), `WatchPage`, `LiveTvPage` (channel row + control bar), and `SearchPage`.
- [x] **Phases 08–13 — Rules Audit, Production Build, Dev Restart & Verification**
  - Verified `firestore.rules` (aligned `applyContentVisibilityDiagnosticFix` `videoSources` relink with `lastCheckedAt: serverTimestamp()`).
  - Executed `compile_applet`, `lint_applet` (`tsc --noEmit`), `npx eslint firestore.rules`, `npm run build` (`vite v8.4.0` + `dist/sw.js`), `restart_dev_server`, HTTP probes, and Node/SSR verification suite.

---

## CINEMAX V8.0 Resume, Critical Performance, Permissions & System Repair (2026-12-02)
- [x] **Phases 05–06 — Firestore Permissions & Unified Save Engine**
  - Files: `firestore.rules`, `firebase-blueprint.json`, `src/services/firestoreService.ts`, `src/components/UnifiedContentEditorModal.tsx`
  - Case-insensitive `isPrimaryAdminToken()` (`email.lower() == 'tbmtradingqatar@gmail.com'`), aligned `releaseYear` bounds `1880..2100`, synced `Favorite.contentType` enum (`movie|series|anime|live`), added `assertAuthenticatedWriteSession`, numeric `NaN`/bounds guards, ISO country cap (15), `clampSeriesRegion`, `normalizeTimestampField`, idempotent `persistedWorkIdRef` for retries, and auto-capture of unsaved Tab 5 URLs on save.
  - Rules validated via `npx eslint firestore.rules` and deployed via `fax.DeployRules`.
- [x] **Phase 04 — Critical Image Loading Performance & Bandwidth Repair**
  - Files: `index.html`, `src/sw.ts`, `src/lib/imageMetrics.ts`, `src/components/SmartImage.tsx`, `src/components/MediaCard.tsx`, `src/components/HeroBanner.tsx`, `src/pages/HomePage.tsx`, `src/pages/DetailsPage.tsx`, `src/pages/ActorPage.tsx`, `src/pages/SearchPage.tsx`, `src/components/Navbar.tsx`
  - Added CDN `preconnect`/`dns-prefetch` (`image.tmdb.org`, `s4.anilist.co`), switched `SAFE_IMAGE_HOSTS` in `src/sw.ts` to **Cache-First** (stopping duplicate warm revalidation fetches), added 10-min TTL cooldown + `getEffectiveNetworkTier()` + deduplicated `preloadImageOnce()` in `imageMetrics.ts`, fixed `SmartImage` `srcSet` emission when custom `srcSet` prop is omitted, added `imgRef.complete` instant cached mount display, added progressive `w300` Hero backdrop underlayer, network-aware card poster widths (`w185` on slow / `w342` default), `priority="high"` on top showcase cards/Hero, and safe lazy channel logo fallback on `HomePage` & `SearchPage`.
- [x] **Phases 07–16 — Player Compatibility & Error Teardown Hardening**
  - Files: `src/components/UniversalPlayer.tsx`, `src/pages/LiveTvPage.tsx`
  - Defaulted `lang = 'ar'` in `UniversalPlayer` (optional prop), verified SSR `<iframe` DOM output for `strict_sandbox` vs `verified_unsandboxed`, and added `suppressVideoErrRef` around `teardownMedia()` / `onError` in `LiveTvPage.tsx` to prevent false server-switch failovers.
- [x] **Phases 17–18 — Live TV Mobile Grid Ordering & Horizontal Server Switcher**
  - Files: `src/pages/LiveTvPage.tsx`
  - Separated the Day-Tabbed EPG Guide into its own responsive grid section (`order-4` on `< lg`) so mobile stacks cleanly as: Sticky 16:9 Player (`max-h-[42vh]`) + Controls + Horizontal Scroll Servers (`order-1`) -> Horizontal Categories (`order-2`) -> Search/Filters/Channels (`order-3`) -> EPG Guide (`order-4`), while preserving the exact 3-column Desktop/TV grid and `theaterExpanded` layout.

---

## CINEMAX V7.5 Completion + Creator/Actor Photo Fix
- [x] **Phase 2.1 — Second Server Iframe Playback Repair** (`sourceSanitizer.ts`, `UniversalPlayer.tsx`, `WatchPage.tsx`, `firestoreService.ts`) — key-remounted iframe container, remembered per-host sandbox mode (`localStorage`), no exit traps.
- [x] **Phase 2.2 — Automatic Cast & Crew Discovery + Photos** (`server.ts`, `UnifiedContentEditorModal.tsx`, `DetailsPage.tsx`, `ActorPage.tsx`, `AdminDashboard.tsx`) — TMDB Crew/Cast portraits + Wikidata `P18` + Wikipedia REST thumbnail fallback, `crewProfiles` schema + UI photo cards for directors/writers/creators, manual creation auto-fetch, and resumable batch enrichment runner.
- [x] **Phase 2.3 — Manual Movie Country Classification & Repair** (`HomePage.tsx`, `CatalogPage.tsx`, `UnifiedContentEditorModal.tsx`) — `EG` + Arabic dual placement (`egyptianMovies` + `arabicMovies`), ISO country & `originRegion` sync.
- [x] **Phase 2.4 — Fast Image Loading** (`SmartImage.tsx`, `MediaCard.tsx`, `imageMetrics.ts`, `src/sw.ts`, Admin Image Cache Diagnostics widget).
- [x] **Phase 2.5 — Live TV Freeze & Bandwidth Repair** (`server.ts` compact cursor pagination, `LiveTvPage.tsx` Firestore merge & debounced server search).
- [x] **Phase 2.6 — Instant Navigation** (`AppContext.tsx` scroll reset, `React.lazy` route & modal splitting in `App.tsx`).
- [x] **Phase 2.7 — Hero Slider Latest Movies Ordering** (`HeroBanner.tsx` sorted DESC by `firstPublishedAt || createdAt`, max 6).
- [x] **Phase 2.8 — Auto-Import Default Category (`ALL`)** (`AdminDashboard.tsx` `importCountryFilter` defaulted to `'all'`).
- [x] **Phase 2.9–2.11 — Trailers Inline Playback, Mobile UI & Mobile Live TV UI** (`UniversalPlayer.tsx`, `DetailsPage.tsx`, `LiveTvPage.tsx`, `AdminLiveChannelsPanel.tsx`).

---

## CINEMAX V7.7 Smart Channel, Source Management & Universal File Importer
- [x] **Phase 03–04 — Intelligent Universal Source Engine & Multi-Format File Parser** (`src/lib/sourceSanitizer.ts`, `src/lib/fileSourceParser.ts`, `src/workers/channelImportWorker.ts`, `server.ts` `/api/sources/inspect` & `/api/sources/test`) — supports `.m3u`, `.m3u8` (ABR master `#EXT-X-STREAM-INF` single-stream preservation), `.txt`, `.html`/`.htm`, `.json`, `.csv`, `.xml`.
- [x] **Phase 05 — Smart Add Channel (`إضافة قناة ذكية`)** (`POST /api/livetv/smart-analyze`, `AdminLiveChannelsPanel.tsx`) — single-URL/embed/file metadata & country inference, `<UniversalPlayer>` preview, instant save + publish.
- [x] **Phase 06–08 — Live TV Admin Center, Global Search (16 Filters) & Bulk Multi-File Uploader** (`AdminLiveChannelsPanel.tsx`, `POST /api/livetv/parse-files`, `POST /api/livetv/bulk-import`).
- [x] **Phase 09–11 — Complete Multi-Server Editor (`سيرفرات البث المباشر`), Per-Channel File Upload & Reusable `UniversalSourceInputPanel`** (`pin`, `isDefault`, `enabled`, reorder Up/Down, broken URL replace + `previousUrl` restore, inline `<UniversalPlayer>` preview).
- [x] **Phase 12–18 — Unified Publication Sync, Hidden Channel Diagnosis/Repair, Import History Rollback & Security** (`/api/livetv/upsert-channel`, `DELETE /api/livetv/channel/:id`, `/api/livetv/diagnose-hidden`, `/api/livetv/repair-hidden`, `/api/livetv/imports`, `/api/livetv/imports/:importId/rollback`, `firestore.rules` + `firebase-blueprint.json`, SSRF private-IP block, Bearer `adminToken` guards).

---

## Verification Ledger (2026-12-02)
- `compile_applet` & `lint_applet` (`tsc --noEmit`): **PASSED** (0 errors)
- `npx eslint firestore.rules`: **PASSED** (0 errors)
- `npm run build` (`vite build` + `injectManifest` PWA SW): **PASSED** (`2.08s`, `GlobalAdminEditorHost` code-split into `25.58 kB` / `5.29 kB` gzip)
- Unit & SSR Verification (`npx tsx`):
  - `normalizeSearchText` (Arabic diacritics + `أ/إ/آ -> ا` + `ى -> ي` + `ة -> ه` + whitespace): **PASSED**
  - `resolveCanonicalWorkId` (`tmdb_movie_<id>`, `tmdb_series_<id>`, `anilist_<id>`, custom fallback): **PASSED**
  - `discoveryService` `localStorage` snapshot write/read/TTL & `cacheVersion` invalidation: **PASSED**
  - `UniversalPlayer` SSR (`https://www.elahmad.ru/tv/watchtv.php?id=qoran_tv` `verified_unsandboxed` omits `sandbox=`, `strict_sandbox` enforces `sandbox=`): **PASSED**
  - `MediaCard` SSR non-admin UI isolation (zero admin edit buttons rendered for normal visitors): **PASSED**
- Live HTTP probes against `http://localhost:3000`:
  - `GET /`: **PASSED** (HTTP 200, `46.2 ms`, `2,428` bytes)
  - `GET /api/discover/sections` (gzip): **PASSED** (HTTP 200, `Content-Encoding: gzip`, `Vary: Accept-Encoding`, `Cache-Control: public, max-age=120, stale-while-revalidate=600`, `100,826` bytes, `7.4 ms` vs `7,789.6 ms` cold baseline)
  - `GET /api/anilist/sections` (gzip): **PASSED** (HTTP 200, `Content-Encoding: gzip`, `34,459` bytes, `22.0 ms`)
  - `GET /api/tmdb/search?q=inception` & `GET /api/anilist/search?q=naruto`: **PASSED** (HTTP 200)
  - `POST /api/sources/test` (`http://127.0.0.1/test`): **PASSED** (SSRF rejected `ok: false`)
  - `POST /api/livetv/smart-analyze` & `POST /api/admin/upload-artwork` (no Bearer token): **PASSED** (HTTP 401 rejected)
- Interactive headless browser UI tests (live authenticated `tbmtradingqatar@gmail.com` & secondary admin Firestore editor clicks on `movies/tmdb_movie_1764763` and `movies/tmdb_movie_1379486`, Live TV UI server deletion & new server playback in browser, live Settings write-probe button click): **NOT TESTED** in headless browser (no Playwright/Chromium binary in sandbox — requires user live browser check).

---

## Verification Ledger (2026-12-03 — V8.4 / V8.5 / V8.8 Final Check)
- `compile_applet` & `lint_applet` (`tsc --noEmit`): **PASSED** (0 errors)
- `npx eslint firestore.rules`: **PASSED** (0 errors)
- `npm run build` (`vite build` v8.4.0 + `dist/sw.js`): **PASSED** (`1.72s`)
- Automated `npx tsx` engine & schema checks:
  - `src/lib/countries.ts` (`US+EG` with `en` -> `foreign`, excluded from `EG`/`arab`; `EG` with `ar` -> `arab`): **PASSED**
  - `src/lib/sourceSanitizer.ts` (`HLS`, `DASH`, `MP4/MKV/OGG/OGV/FLV`, `YouTube`, `Vimeo`, `OK.ru`, `Dailymotion`, `Archive.org`, `Google Drive`, `elahmad.ru` `verified_unsandboxed` omitting sandbox): **PASSED**
  - `firestore.rules` `isValidMovie` schema parity check (`tmdb_movie_1764763` & `tmdb_movie_1379486` required keys & `hasOnly` allowlist, `originRegion`, `trailerKey <= 120`): **PASSED**
- Live `http://localhost:3000` endpoint checks after server restart:
  - `GET /api/admin/auth/status` (unauthenticated): **PASSED** (`HTTP 401`)
  - `GET /api/admin/catalog/search?q=test` (unauthenticated): **PASSED** (`HTTP 401`)
  - `GET /api/discover/sections`: **PASSED** (`HTTP 200`, `arabicMovies: 15`, `arabicSeries: 15`, 0 non-Arabic items)
  - `GET /api/anilist/sections`: **PASSED** (`HTTP 200`)
  - `GET /api/livetv/channels?limit=10`: **PASSED** (`HTTP 200`)
- Live authenticated browser UI verification (saving & publishing `movies/tmdb_movie_1764763` and `movies/tmdb_movie_1379486` with both admin accounts, Settings write-probe UI click, Live TV server deletion & new server playback): **REQUIRES LIVE BROWSER VERIFICATION**

---

## CINEMAX V8.9 — Critical Firestore Write Failure Root-Cause Repair (2026-12-03)
- [x] **Root-Cause Diagnosis & Rules Deployment (`crucial-day-8vxch` / `ai-studio-ab4416fd-7a9d-4d2f-a92e-a791ed289398`)**
  - Verified against live Firestore (`movies`, `series`, `liveChannels`) that prior saves with V7.5–V8.8 movie schema fields (`castProfiles`, `crewProfiles`, `countries`, `trailers`, `isDraft`, `firstPublishedAt`, `lockedFields`, `originRegion: 'family'`) failed with `permission-denied` because `deploy_firebase` had not been executed to deploy updated `firestore.rules` to the named database `ai-studio-ab4416fd-7a9d-4d2f-a92e-a791ed289398` (last stored movie docs still carried the 24–27 field Nov 27–29 schema).
  - Audited 100 existing `movies` and 27 `series` docs via Firestore `:runQuery`: confirmed `0` extra stray keys outside `hasOnly` allowlists.
  - Hardened `/firestore.rules` (`isPrimaryAdminToken()` explicit `request.auth.token.email is string` guard), passed `npx eslint firestore.rules`, and executed **`deploy_firebase`** successfully to `crucial-day-8vxch` / `ai-studio-ab4416fd-7a9d-4d2f-a92e-a791ed289398`.
- [x] **Diagnostics Probe Schema Bug & Preflight Rules Validator**
  - Files: `src/lib/rulesValidator.ts`, `src/services/firestoreService.ts`
  - Fixed guaranteed `diagnosticsProbes/{uid}` failure in `runAdminWriteDiagnostics()` (replaced disallowed `email`/`probeType` with required `phase: 'create_probe' | 'update_probe'` matching `isValidDiagnosticsProbe`).
  - Added shared `validatePayloadAgainstFirestoreRules()` (`movie`, `series`, `videoSource`, `diagnosticsProbe`) executed before every client write in `mergeOrCreateContent` and `saveVideoSourceRecord`, throwing structured `SaveStageError` at `stage: 'payload_validation'` and enriching `firestore_write` errors with `projectId`, `databaseId`, `documentPath`, `requestId`, and `payloadDiagnostics`.
  - Added legacy doc self-healing fallback on `recalculateContentPlaybackStatus` for `movies`.
  - Upgraded `runAdminWriteDiagnostics()` to separate `[LIVE]`, `[PREFLIGHT]`, and `[CONFIG]` scopes with `projectId`, `databaseId`, `adminRole`, `serverVerifiedAdmin`, `targetTestDocPath` (`movies/tmdb_movie_1137888`), `failedStage`, `errorCode`, `failedDocumentPath`, and `requestId`.
- [x] **Backend Auth Cache Invalidation, Validation & Verified-Token Publish Endpoints**
  - Files: `server.ts`, `src/services/firestoreService.ts`, `src/components/UnifiedContentEditorModal.tsx`, `src/pages/AdminDashboard.tsx`
  - Enhanced `GET /api/admin/auth/status` (`requestId`, `emailVerified`, `hasAdminDoc`, `userRole`), added `POST /api/admin/auth/invalidate` (auto-called by `grantOrRevokeAdminByUid`), and added `POST /api/admin/content/validate`, `POST /api/admin/content/save`, and `POST /api/admin/content/publish` using caller-verified ID tokens against Firestore REST `:commit` (strictly adhering to `admin-sdk.md` project-ownership rules with no IAM bypass).
  - Updated `UnifiedContentEditorModal.tsx` error banner and `AdminDashboard.tsx` diagnostics panel to surface all structured diagnostic fields cleanly.
- **V8.9 Verification Ledger:**
  - `npx eslint firestore.rules`: **PASSED** (0 errors)
  - `deploy_firebase`: **PASSED** (`Firestore rules deploy completed`)
  - `compile_applet` & `lint_applet`: **PASSED** (0 errors)
  - `npm run build` (`vite build` + `dist/sw.js`): **PASSED** (`1.81s`)
  - Automated `npx tsx` tests: real TMDB `tmdb_movie_1137888` (`family`), `tmdb_movie_1764763` (`arab`), `tmdb_movie_1379486` (`foreign`) create & update validation **PASSED**; negative mutation detection **PASSED**; `diagnosticsProbes` schema fix **PASSED**; `videoSources` schema check **PASSED**; HTTP `401` rejection for unauthenticated & spoofed Bearer tokens on `/api/admin/auth/status`, `/api/admin/auth/invalidate`, `/api/admin/content/validate`, `/api/admin/content/save`, `/api/admin/content/publish` **PASSED**.
  - Live authenticated browser save & publish test (`movies/tmdb_movie_1137888` and Settings write-probe button via `tbmtradingqatar@gmail.com` / secondary admin): **REQUIRES USER BROWSER VERIFICATION** (no authenticated Google session available inside sandbox).


