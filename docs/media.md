# Private screenshot pipeline · 3C

**Local implementation and native fixture proof only.** [P3/3C](audits/P3.md#checkpoint-3c), [STATE](../STATE.md), [project contract](../plan.md#project-contract). Hosted Storage/Edge, actual GitHub authorization, deployment configuration and real account data remain gated in 8B. Project upload/feed/detail controls are 3D work. Production publication still fails closed until Phase 4.

## Inputs and processing

`process-image` accepts an authenticated POST with multipart fields `metadata` (JSON `projectId`, `requestId`, `expectedRevision`, `alt`) and `image` (one file). Metadata is strict; alt is normalized plain text, 1–200 Unicode code points. The file is limited to **2,000,000 bytes** and **4,000,000 pixels**. The entire multipart request is bounded to 2,020,000 bytes and a ten-second body-read deadline. Filenames, paths, owner IDs, status, signing TTL and checked-image evidence cannot be supplied by the browser.

Preflight validates the actual JPEG/PNG/WebP container, checks dimensions before calling the full decoder, and rejects mismatched MIME, active/unsupported formats, animation, truncation, trailing payloads, malformed marker/chunk boundaries and over-budget dimensions. PNG CRCs are verified, APNG control/data chunks rejected, JPEG scans/markers bounded, and WebP animation flags/chunks rejected. EXIF/GPS, textual and other unused ancillary metadata is removed before full decoding. Supported JPEG frames are 8-bit baseline/progressive with one or three components; malformed/unhandled variants fail explicitly. No demo URLs or uploaded URLs are fetched.

`@cf-wasm/photon@0.4.0` decodes real pixels; decoded dimensions must agree with preflight. Only newly encoded JPEG variants enter Storage: display ≤1280 pixels on either side / **180,000 bytes**, thumbnail ≤256 / **20,000 bytes**. Each uses at most three bounded resize/quality attempts, with transparency flattened onto white. Failure rejects the screenshot. EXIF orientation is discarded with metadata; no camera-orientation preservation promise. Every WASM image allocation is freed in finally. Originals are never written to Storage or disk by the product handler.

One processing request at a time per worker bounds overlap; independent workers still share the database's three-slot authority. A CPU/memory-killed worker cannot mark an image ready: its reservation expires and is reaped. No native Sharp, external image service, paid transformation or client-compression trust is used.

## Authority, storage and signing

M06 `202612150007_screenshots.sql` owns private image/cleanup records with RLS/default-denied access. Active-owner reservation locks the project, checks the current revision and allocates one of three slots atomically. Pending + ready rows share the three-slot constraint. Same-request reservation retry reconciles current state; only the trusted server may claim work once or finalize it. Claims/finalization recheck the current owner mapping, live session, maker status, parent state and restriction. Pending images block first publication/republish; only ready images enter the public projection.

Paths use the public numeric GitHub ID, project ID, image UUID and a second random UUID, followed by `display.jpg` / `thumbnail.jpg`. They contain no submitted filename or private Auth ID. The `project-screenshots` bucket is private, limited to JPEG and 180,000 bytes/object. A restrictive Storage policy denies all direct anon/authenticated object operations for this bucket, even if a later permissive SELECT policy appears. Direct client upload, overwrite, reads and long-lived URL minting are denied; knowing an owner path grants no Storage privilege.

`media-access` GET accepts exactly `imageId` and `variant=display|thumbnail`. The trusted server resolves a currently visible public image, or uses the supplied bearer token through the database for an active owner's private read. It asks Storage for **exactly 60 seconds**, rechecks authorization/path after signing and returns a private/no-store response. TTL overrides are rejected. Guest access to visible images remains possible; pending/suspended visitors browse public images without participation rights. Owners may privately inspect their own nondeleted images; moderator restrictions still deny new processing and public signing. Phase 6 must review these private-review semantics with its case workflow.

Hiding, withdrawal, suspension, removal, deletion and closure stop fresh public signatures immediately through the shared current-state predicate. An already issued URL may remain readable until its ≤60-second expiry unless the object is physically removed first; downloaded/cached pixels cannot be recalled. No instantaneous revocation claim. Uploads set a zero cache lifetime, and dynamic signing responses are not publicly cached.

## Failure, removal and cleanup

`media-access` DELETE accepts owner bearer + `imageId`/`expectedRevision`, retires the row and invokes cleanup. Processing failures also retire/queue the claimed image and attempt cleanup. No ready image is erased merely because its completion reply was lost. Repeated requests reconcile the saved row, rather than uploading a second copy.

`cleanup-images` is a POST restricted to the server credential. It reaps expired pending reservations, leases at most ten jobs, deletes both variants through the actual Storage API, and only then acknowledges eligible work and erases private object paths. Storage failures retain jobs with backoff; expired/wrong acknowledgements cannot erase renewed work. Parent → image → cleanup lock order and skip-locked parent selection avoid reversing the owner/closure lock order. Repeated physical deletion is safe.

Pending leases last ten minutes. For a failed/in-flight upload, cleanup may repeat until lease expiry plus 60 seconds to catch late writes; ready-image removal can complete immediately. Worker processing has a 150-second maximum wall lifetime in the native fixture, below that grace. Closing an account immediately hides all project media, clears alt/session/raw owner fields and queues file deletion. Queued paths may temporarily contain the public GitHub ID until acknowledged cleanup; retained project hashes/history remain pseudonymous.

Before enabling uploads on an authorized hosted target, assign a trusted operator/maintenance trigger for `cleanup-images`, prove retries after a stopped worker/outage and monitor queue age. Normal removal/failure paths invoke it already; idle abandoned work requires that maintenance invocation. This is a required 8B/O6 operating proof, not a configured cloud schedule or promise of unattended cleanup. No keep-alive job or paid scheduler is added.

## Reproducible local execution

Use the existing dedicated, positively marked Tryit database; do not select a different target or use real data.

```sh
fnm exec --using 24.24.0 pnpm install --frozen-lockfile
fnm exec --using 24.24.0 pnpm check
fnm exec --using 24.24.0 pnpm db:test
```

The guarded DB wrapper replays digest-pinned vendor Auth/Storage migrations before app migrations, then SQL assertions and native integration. Native integration starts temporary loopback-only Storage/PostgREST/Edge services on 54324/54325/54326, generates synthetic signing material, runs the real handlers and object APIs, waits for actual 60-second expiry and removes services/env files/fixtures. It never disables Storage's metadata-deletion protection. Only the existing guarded Postgres container remains afterward.

`pnpm media:bundle` prepares the marked `.local/media-bundle/functions` artifact from pinned package bytes. It rewrites import locations without changing codec implementation, copies the WASM and both package licenses, and reports complete raw tree bytes plus the WASM SHA-256. It refuses to replace an unmarked output directory. Do not deploy raw source without its static WASM. No code or server secret is added to the browser bundle; no fixture main/router is part of the function artifact.

Host configuration remains unapplied. A later authorized setup must supply server-only `MEDIA_REST_URL`, `MEDIA_STORAGE_URL`, `MEDIA_STORAGE_PUBLIC_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and one exact `MEDIA_ALLOWED_ORIGIN`; use HTTPS on hosted targets. Native fixtures allow only fixed loopback/container HTTP hosts. Public `media-access` needs a gateway route that admits guests; private reads/deletes still validate the bearer at the database. `process-image` and `cleanup-images` retain authenticated gateways plus their own checks. Verify this against the then-current [function configuration](https://supabase.com/docs/guides/functions/function-configuration) and include the static WASM using [WASM bundling guidance](https://supabase.com/docs/guides/functions/wasm) in 8B. Canonical local TOML/hash stays unchanged and Auth/API/Storage/Edge remain disabled by default.

## Decoder, licenses and measured boundary

Checked 15 December 2026 IST. Photon and its JS polyfill wrapper are Apache-2.0; upstream Photon uses the Rust image stack. Package and binary hashes are pinned. The jSquash WebP candidate was rejected after its actual `version()` returned libwebp **1.1.0**, despite a clean package-registry audit; it predates the [CVE-2023-4863 fix](https://nvd.nist.gov/vuln/detail/CVE-2023-4863). No jSquash dependency remains. Photon 0.4.2 was also excluded by the existing package release-age policy; the policy was preserved and mature 0.4.0 selected. Package audit is not a comprehensive audit of Rust code compiled into WASM.

Primary references: [Photon package/source and supported runtimes](https://github.com/fineshopdesign/cf-wasm/tree/main/packages/photon), [upstream Photon dependencies](https://github.com/silvia-odwyer/photon/blob/1390383/crate/Cargo.toml), [Supabase WASM image example](https://supabase.com/docs/guides/functions/examples/image-manipulation), [Edge limits](https://supabase.com/docs/guides/functions/limits), [Storage access control](https://supabase.com/docs/guides/storage/security/access-control). Recheck security/provenance and provider limits before hosted use.

The native harness enforces **256 MB and 2,000 ms CPU per user worker**; wall time is measured separately. Its aggregate multi-worker container has 1,536 MiB because a 512 MiB aggregate container exited 137 during the warm-worker run. The individual worker limits were never raised. The existing 3 GiB / 2 CPU dedicated VM hosted the bounded services; this is local capacity evidence, not a hosted benchmark. Runtime snapshots expose main-worker heap/counters, not exact peak user-worker memory or per-image CPU; do not mislabel them. Accepted requests under enforced limits establish compatibility for the tested synthetic cases, not every possible file or production concurrency.

The prepared function tree is **1,775,547 raw bytes**, including WASM/licenses. WASM is **1,566,855 bytes**, SHA-256 `f477b87cbea0445c65fc7e580e89050190600379fcd44821cec67403483872b1`. Six cold/warm 4-MP JPEG/PNG/WebP cases and two concurrent PNG workers passed. Exact final timings and output bytes are in the P3 evidence directory's `media-proof.json`; refresh them if implementation/artifact bytes change. Hosted memory/CPU, eszip/deploy bundling, keys/gateway/CORS/storage behavior, signed/cache expiry and staffed cleanup remain LIVE-O3 / 8B gates.

## 6C moderation propagation

[Action contract](moderation-actions.md): owner and public signing, processing claim and checked completion now use shared current media eligibility. Committed hide/remove/suspension denies new access, including the former owner fallback; restoration releases only the selected cause. Native local Storage proof observed an old URL readable immediately after hide and denied after an actual 63-second wait, with unchanged maximum configured TTL **60 seconds**. Downloaded bytes cannot be recalled. Hosted gateway/cache/recovery proof remains O3/8B.

## 6D closure verification

[Privacy/review contract](privacy-retention.md) extends the closure inventory with private notices/reviews and terminal retention purpose. Closure retains only private retriable file paths until Storage deletion succeeds; owner/session/alt fields and public references detach immediately. The native6D fixture deliberately stops Storage, observes the queued job, then retries physical deletion after recovery. This is local fixture evidence; exact pass/failed-run history is in P6. Scoped holds preserve existing case records only, not original images or full registration information; O6 must resolve that legal preservation conflict before real use.
