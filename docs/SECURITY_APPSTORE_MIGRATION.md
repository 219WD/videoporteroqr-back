# PorteroQR security and App Store rollout

This document records the local implementation and the operational steps required before any production deployment. It does not authorize a deployment, an account deletion against production data, an EAS build, or an Apple submission.

## Current implementation

- Socket.IO protocol V2 authenticates residents with the existing JWT plus the current user record, and visitors with a scoped guest JWT bound to one live conversation, host, and QR code.
- V2 checks conversation ownership and expiry before joining or sending events. Sender role and identity come from the authenticated principal, never from the client payload.
- V2 uses `v2:host:*` and `v2:conversation:*` rooms. V1 cannot subscribe to V2 rooms, and V2 notifications are routed only to V2 host rooms.
- Conversations now carry `protocolVersion` (`1` by default for existing records). V1 joins, message writes, and delivery/read updates reject V2 records. V2 guest tokens and handlers reject V1 records. This closes the shared-collection access path found during the pre-release review.
- The backend entrypoint exports the HTTP server with Socket.IO attached. The backend repository has a legacy `vercel.json`, but EAS Production currently points both HTTP and Socket.IO to `videoporteroqr-back-3vhk.onrender.com`; the production runtime is therefore Render, not proven by the Vercel file. Local `node index.js` still connects and listens normally.
- V1 remains enabled unless `LEGACY_SOCKET_PROTOCOL_ENABLED=false`. This is necessary for existing clients during a coordinated transition; V1 remains an insecure compatibility path and is not considered remediated.
- Authenticated account deletion requires the current password in the app. The external web flow verifies an email OTP. Both flows invalidate the QR, mark deletion pending, disconnect host/conversation sockets, remove account data, and delete the account last. Retry is supported after partial cleanup.
- `GET /auth/host-by-qr/:qrCode` no longer returns a resident email or resident ID. The visitor web flow starts a conversation through `POST /auth/guest-sessions` and then connects using its scoped token.
- The visitor web app includes an account deletion page at `/eliminar-cuenta`; it is not a public production URL until that site is deployed and verified.

## API changes

| Method and path | Purpose | Authentication |
| --- | --- | --- |
| `POST /auth/guest-sessions` | Create an anonymous visitor conversation and return a scoped V2 token | QR validation and rate limit |
| Socket.IO handshake `{ protocolVersion: 2, token }` | Establish authenticated resident or scoped guest connection | V2 JWT verification |
| `DELETE /auth/me` | Delete the signed-in personal account (`host`, `admin`, `plate_manager`, or `technician`) | Existing bearer JWT plus password reauthentication and IP rate limit |
| `POST /auth/account-deletion/request` | Send an email confirmation code for the external deletion page | Email OTP flow and IP rate limit |
| `POST /auth/account-deletion/confirm` | Confirm external account deletion | Email OTP plus attempt and IP limits |

## Data handling proposal implemented locally

- Remove: user record, hosted anonymous conversations and their messages, push-token associations, email security-ban record, and the user email from shared IP-ban metadata.
- Anonymize: account-owned QR plate reports by clearing user association, note, shipping address, and contact phone; redact matching audit-log email, IP, user agent, and metadata.
- Unlink: technician assignments that refer to the deleted account, while retaining report workflow status.
- Preserve only operational report status and any record that must be retained for a documented legal obligation. The business owner and legal counsel must approve the actual retention basis and wording before deployment.

Cleanup uses a MongoDB transaction when supported and falls back only for recognized transaction-unsupported errors. The fallback is retryable and idempotent by design, but it has not been run against a real database in this work. Do not treat the existing unit tests as authorization to execute production deletion.

## Required staged rollout

1. Review and approve the data-retention/deletion wording and the privacy-policy update. Confirm backup retention and support procedures.
2. Deploy the dual-protocol backend only to an isolated staging service first. Verify HTTPS/WSS, email stubbing, rate limits, protocol boundaries, instance count, and rollback.
3. Do not begin a production migration until the owner explicitly accepts that V1/V2 clients are incompatible and approves a possible interruption for residents who do not update. There is no transparent update enforcement in the currently published V1 app.
4. Keep visitor web and resident V2 releases coordinated. A V2 guest conversation will not reach a resident connected only to V1 because room namespaces are intentionally isolated.
5. Publish and verify the visitor web deletion page at a stable public URL. Only then enter that real URL in Google Play Console and update the relevant Data safety answers.
6. Monitor aggregate `legacy`/`v2` socket counts and errors, with no user or conversation identifiers in telemetry. Disable V1 only after the owner approves the cutoff and support plan.
7. For Apple review, provide a working reviewer account or complete demo path, sample QR/test resources as needed, and confirm account deletion can be completed. Do not give reviewers production resident credentials or a real resident QR without explicit operational approval.

Do not deploy the V2 visitor page in isolation. Keep the V2 visitor and resident releases together inside the approved maintenance window; unupdated V1 Android clients will not receive V2 events. Do not disable V1 until the approved cutoff.

## Environment and operational checks

- Backend must use HTTPS; Socket.IO must be reachable through HTTPS/WSS-compatible transport.
- Mobile production EAS config requires `EXPO_PUBLIC_BACKEND_URL` and `EXPO_PUBLIC_SOCKET_URL` to be HTTPS URLs. Production app config removes `NSAllowsArbitraryLoads`.
- Visitor web production config requires `VITE_BACKEND_URL` to use HTTPS.
- `LEGACY_SOCKET_PROTOCOL_ENABLED` is an operational backend setting. Its absent/default state currently keeps V1 enabled.
- Never print production environment values, JWT secrets, email credentials, push tokens, or account deletion OTPs in logs or diagnostics.
- Push notification payload behavior and `doorbell.wav` remain configured. Validate delivery on physical devices and through the actual production push environment after an authorized deployment.

## Validation completed locally

- Backend focused security suite: 17/17 tests passed.
- Backend changed JavaScript files: `node --check` passed; `git diff --check` passed.
- Visitor web: TypeScript and Vite production bundle passed via `npm run build`.
- Mobile checks and local iOS/Android JavaScript exports are recorded in the task report. No native build or EAS build/submit was run.
- External network access for live policy-page review and fresh npm audit resolution was unavailable during this task; do not infer policy wording from the URL alone.

## Apple and Google review checklist

- Apple requires account creation apps to provide an easy in-app account deletion path and delete associated data except information legally required to be retained. Explain processing time and retained information clearly. [Apple guideline 5.1.1(v)](https://developer.apple.com/help/app-review/guideline-reference/5-1-1-account-deletion/)
- The Apple privacy policy must be linked in App Store Connect and be accessible in the app; it must describe collected data, purposes, third-party sharing, retention, and deletion. [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)
- Validate all privacy manifests and required-reason API declarations in the final archive. A local source audit is not a substitute for checking the final IPA. [Apple privacy manifests](https://developer.apple.com/documentation/bundleresources/adding-a-privacy-manifest-to-your-app-or-third-party-sdk?changes=_8), [required-reason APIs](https://developer.apple.com/documentation/BundleResources/describing-use-of-required-reason-api)
- Google Play requires both an in-app deletion path and a publicly accessible external web resource, plus matching Data safety answers. [Google Play account deletion requirements](https://support.google.com/googleplay/android-developer/answer/13327111?hl=en)
- Do not enter an external deletion URL in either store until the route is deployed, public, tested, and stable.
- Confirm App Privacy and Play Data safety declarations against the actual backend, push, email, hosting, and SDK data flows; the legal owner must approve those declarations.

## Release blockers and approvals

- **Release blocker:** legacy V1 remains insecure until client migration and explicit V1 shutdown.
- **Release blocker:** account deletion and retention wording needs legal/business approval; the live legal-page content has not been inspected in this environment.
- **Release blocker for Google Play metadata:** the external deletion page must be publicly deployed and verified.
- **Final archive check:** validate privacy manifests, entitlements, signing, permission strings, and push capability in the generated IPA before App Store submission.
- **Not performed:** production deployment, production database access or deletion, Android native changes/build, EAS build, EAS Submit, App Store Connect upload, or commits/pushes.

The EAS Production origins were read without printing values: `EXPO_PUBLIC_BACKEND_URL` and `EXPO_PUBLIC_SOCKET_URL` both resolve to `https://videoporteroqr-back-3vhk.onrender.com`. Render web services support inbound WebSockets, do not impose a fixed connection duration, and may interrupt connections during deploys or maintenance. Reconnecting clients are not guaranteed to reach the same instance. [Render WebSockets](https://render.com/docs/websocket), [Render scaling](https://render.com/docs/scaling).

## Pre-release validation update (2026-12-09)

- The mobile app login accepts all four persisted roles (`host`, `admin`, `plate_manager`, `technician`) and the profile screen exposes account deletion without a role check. The API and external OTP flow now accept those same roles. QR invalidation and record cleanup remain scoped to the account ID; technician assignments are unlinked and reports belonging to other users are untouched.
- The in-app delete route is limited to five attempts per IP per 15 minutes. The external request/confirmation routes keep their existing five-per-IP limiter and per-user OTP cooldown/attempt cap.
- Account deletion email requests now return a generic response regardless of whether a matching account exists or email delivery succeeds. OTP hashes are compared in constant time and wrong-attempt increments use an atomic conditional update.
- Backend focused unit/security suite has 17 tests; it is run separately from the real integration suite.
- Created an independent MongoDB 7.0.37 replica set in container `porteroqr-mongo-test`, with exclusive named volume, loopback-only binding `127.0.0.1:27019`, and database `porteroqr_it_test`. The pre-existing Docker containers and volumes were not targeted. `MONGODB_TEST_URI` is local-only and was not read from `.env`.
- Added `socket.io-client@4.8.4` as a backend devDependency. Current versions and audit counts are in the latest remediation update below.
- The original integration run passed 6/6 TAP tests; the remediation run added the Mongo-backed health check and passed 7/7 TAP tests (one wrapper plus six scenarios). Email and push delivery were stubbed; MongoDB operations and transactions used only the disposable replica set.
- The first real run exposed a QR deletion collision: setting `qrCode: null` writes a `null` entry into the unique sparse index, so a later deletion could fail with `E11000`. Account deletion now `$unset`s `qrCode`; integration verifies retry/rollback after this change.
- Baseline audit counts before dependency remediation: backend 27 (9 moderate, 15 high, 3 critical), production 8 (1 moderate, 5 high, 2 critical); visitor web 15 (1 low, 2 moderate, 12 high), production 8 (1 moderate, 7 high); mobile 20 (16 moderate, 4 high), production 20 (16 moderate, 4 high). Current counts are recorded in the latest remediation update below.
- The backend has no Socket.IO Redis adapter; rooms, presence, broadcasts, and `disconnectSockets` are process-local. V2 rechecks the user in MongoDB on each conversation action, so revoked tokens are denied on the next action, but an idle socket on another instance is not immediately disconnected. A reconnect can land on another instance, so multi-instance scaling would break cross-instance chat delivery and immediate cross-instance socket revocation. Keep production and staging at one instance until a shared adapter is intentionally implemented and validated.
- Expo config asserts that camera and microphone permission strings are absent in production and `expo-camera` plugin permission options remain disabled; `doorbell.wav` stays configured. Installed SDK privacy manifests include expo-file-system, expo-application, expo-device, expo-constants, expo-system-ui, expo-notifications, AsyncStorage, and React Native support frameworks. There is no app-level `ios.privacyManifests` declaration because no first-party required-reason API usage was found; the final archive still needs validation.
- EAS Production values were not printed or modified. Both backend/socket variables use HTTPS on the Render host, and the production logging setting was not reread in this run. The local `.env` still has HTTP URLs, so do not copy it into a production build.
- Vercel config exists in source, but this checkout has no linked `.vercel/project.json`; that file alone is not evidence of production deployment. Render Production was manually verified by the project owner; the confirmed configuration is recorded below.
- Expo iOS prebuild was attempted in a temporary copy and refused to generate native project files because Expo prebuild on Windows skips the iOS native project. The temporary copy was removed. A macOS/Linux native config export or a final IPA is still needed for generated Info.plist and entitlement verification.
- Local JavaScript exports completed for iOS and Android with dummy HTTPS variables (1,308 and 1,306 modules respectively). These are Metro exports, not native builds.
- Fresh npm audits now completed after network access was restored; see the advisory counts above. No lockfiles outside the backend's approved Socket.IO test client addition were changed.
- The legacy handler previously could load or update a V2 conversation through shared collections despite separate Socket.IO rooms. The `protocolVersion` guard is now persisted and checked at join/write/status boundaries. Legacy users can still impersonate or access legacy V1 records; they cannot access V2 conversation state through those handlers after this correction.
- Expo config asserts that camera and microphone permission strings are absent in production and `expo-camera` plugin permission options remain disabled; `doorbell.wav` stays configured. Installed SDK privacy manifests include expo-file-system, expo-application, expo-device, expo-constants, expo-system-ui, expo-notifications, AsyncStorage, and React Native support frameworks. There is no app-level `ios.privacyManifests` declaration because no first-party required-reason API usage was found; the final archive still needs validation.
- EAS Production origins were re-read without printing variable values and are HTTPS. Logging status was not re-read. Expo config was validated with dummy HTTPS values and rejected dummy HTTP values; the local `.env` still has HTTP URLs, so do not copy the local `.env` into a production build.
- Expo iOS prebuild was attempted in a temporary copy and refused to generate native project files because Expo prebuild on Windows skips the iOS native project. The temporary copy was removed. A macOS/Linux native config export or a final IPA is still needed for generated Info.plist and entitlement verification.
- Local JavaScript exports completed for iOS and Android with dummy HTTPS variables (1,308 and 1,306 modules respectively). These are Metro exports, not native builds.

## Compatibility matrix and rollback

| Resident client | Visitor client | Backend dual V1/V2 | Backend V2-only |
| --- | --- | --- | --- |
| Android V1 | Visitor web V1 | Works on legacy rooms/data | Fails at V1 handshake |
| Android V1 | Visitor web V2 | Does not deliver V2 conversation events to V1 resident | Fails at V1 handshake |
| Mobile V2 | Visitor web V1 | Does not deliver legacy conversation events to V2 resident | V1 visitor handshake fails |
| Mobile V2 | Visitor web V2 | Works on V2 rooms/data | Works on V2 rooms/data |

V1/V2 records share the same Mongo collections for operational continuity, but the stored protocol marker now blocks V1 join/write/status operations on V2 records. Existing records with no marker are treated as V1. The separation does not remediate V1 authorization weaknesses on V1 records.

### Proposed cutover

1. Treat the passing local integration suite as permission to prepare an isolated staging environment only; it is not production approval.
2. Do not assume that deploying a dual-protocol backend and then updating clients avoids an outage. V1 and V2 clients cannot communicate across protocols. As residents and visitor clients update at different times, chat initiation/delivery can fail in either direction.
3. No transparent bridge is implemented or recommended. A server-side rejection of V1 alone does not guarantee a usable forced-update screen in already-published Android V1; no minimum-version update gate was found in the current mobile source. Store update availability is not the same as an enforced update.
4. The safest no-bridge cutover is a communicated maintenance window: stop new QR chat sessions, allow existing conversations to finish/expire according to their stored `expireAt`/`timeoutAt`, deploy the guarded dual-protocol backend and V2 visitor web together, then require supported residents to update before reopening new sessions. Existing Android V1 installations will lose chat after the V1 cutoff; plan customer support and an explicit owner-approved outage.
5. Keep V1 enabled only for the planned transition window. After V1 dependence is retired, set `LEGACY_SOCKET_PROTOCOL_ENABLED=false`, verify V1 handshakes are rejected, and monitor V2 delivery. Do not change protocol markers on active records.

Rollback must not restore a backend version that ignores the V2 handshake and `protocolVersion` marker while V2 clients remain installed: that old version would treat their sockets as legacy and restore the authorization bypass. Use Render's rollback to a reviewed guarded backend deployment, keeping the protocol guards and reverting only the business change that triggered rollback. Roll back the visitor page only if the resident clients being served can use V1; otherwise keep the V2 page and guarded backend together. If the guarded backend itself must be disabled, block V2 WebSocket and guest-session routes at the edge before returning to a V1-only stack. Re-enable V1 only for clients intentionally returned to the legacy protocol and disclose that this restores V1 risks.

## Backup restoration safeguards

No production backup was accessed. Current deletion permanently removes the account and related records, but restoring an older database snapshot could resurrect deleted accounts, QR values, and old token versions. A pre-restore replay mechanism is therefore required before any production restore:

1. Maintain a minimal deletion/revocation ledger outside the database backup/restore boundary. Key it by immutable account ID; include a keyed digest of the revoked QR, the deletion completion marker, and the minimum token version/revocation state needed to reject older sessions. Do not store raw QR values, email, or message content in this ledger.
2. Keep ledger retention and deletion timing explicitly pending Albiero/legal approval; do not invent a retention period. Restrict access and protect the HMAC key separately from the database snapshot.
3. Restore into an isolated maintenance environment with traffic blocked. Replay deletion tombstones to remove restored users, conversations/messages, push-token associations, and account links; remove any restored QR matching a tombstone and ensure restored sessions/tokens are rejected.
4. Verify tombstone replay is idempotent, compare restored records against the ledger, and run auth/QR deletion checks before routing any traffic. Preserve the ledger across future backups.
5. Exercise this procedure only on synthetic snapshots until approved. No restore/replay implementation exists yet; it is a release/operations prerequisite for relying on backups after account deletion.

### Local integration prerequisites

1. From the backend directory run `docker compose -p porteroqr-mongo-test -f docker-compose.test.yml up -d`.
2. Initialize the one-node replica set once: `docker exec porteroqr-mongo-test mongosh --quiet --eval "try { rs.status(); print('already initialized') } catch (e) { rs.initiate({_id:'rs0',members:[{_id:0,host:'localhost:27017'}]}) }"`.
3. In the same PowerShell session set `$env:MONGODB_TEST_URI='mongodb://127.0.0.1:27019/porteroqr_it_test?directConnection=true'`, then run `npm run test:integration`. The test verifies loopback, no URI credentials, `_test` database suffix, and replica set before dropping only `porteroqr_it_test`.
4. The suite is local-only and must never be pointed at production or an existing database. The container and named volume are independent of existing Docker resources.

## Release readiness from the original validation

- **Local integration: GO.** The real replica-set suite and unit suite pass. This is not a production release approval.
- **Public staging deploy: NO-GO at the time of the original validation.** Current dependency status and the staging proposal are recorded below. A staging deployment still needs separate authorization.
- **iOS test build: NO-GO for now.** No isolated staging backend origin was confirmed in EAS Preview; the EAS Production environment points to the production Render host. Do not build a test client against production accidentally. No EAS build or submit was run.
- No new production environment variable was introduced. `MONGODB_TEST_URI` is only the local test-run variable and was set for the command process; it was not added to EAS.

## Dependency remediation and Render confirmation (2026-12-09)

### Render Production, manually confirmed

- Workspace `Albiero Seguridad` (Pro); service `videoporteroqr-back`, Node.js Web Service, Starter plan (USD 7/month), Ohio (US East), 0.5 CPU and 512 MB RAM.
- Dashboard metrics for the previous 48 hours showed one constant instance, memory around 15–20%, and CPU near 0%.
- One instance, autoscaling off. Repository `219WD/videoporteroqr-back`, branch `main`, deployed commit `d90fe4e`, root directory.
- Build command `npm install`; start command `node index.js`; no pre-deploy command and no health-check path configured. Auto-Deploy is On Commit; PR previews are off; edge caching is None; maintenance mode is off.
- Keep the single-instance setting: Socket.IO rooms/presence and immediate socket disconnection are process-local; Redis or another shared adapter is not part of this staging proposal.
- Because Auto-Deploy is On Commit, changes to this repository must not be committed or pushed until deployment impact is approved. No Render settings or production service were changed in this task.

### Proposed isolated staging (not created)

1. Create an independent `staging` branch and Render service with one instance, autoscaling off, Build Command `npm ci`, Start Command `node index.js`, and Auto-Deploy disabled initially. Use `/health` as the health-check path after validating it in staging.
2. Use a separate MongoDB database/cluster, separate JWT and OTP secrets, and only synthetic users/data. Do not point staging or EAS Preview to Production.
3. Set `LEGACY_SOCKET_PROTOCOL_ENABLED=false` in staging. Serve the backend over HTTPS and Socket.IO over WSS/HTTPS. Use controlled email delivery and push credentials/test devices; do not send real resident email or production pushes.
4. Configure a separate EAS Preview environment with only the staging HTTPS backend and socket origins, logging disabled, and internal distribution. Do not alter EAS Production variables or create remote resources as part of this proposal.
5. Pin staging to Node.js `24.14.1`, matching the Production runtime verified manually in Render Shell. Mongoose 9.13.3 requires Node `>=20.19.0`; local compatibility still must be validated under the pinned runtime.

### Health endpoint

- `GET /health` now checks `mongoose.connection.db.command({ ping: 1 })` before the database middleware. It returns only `{ "status": "ok" }` with HTTP 200 when MongoDB responds, and `{ "status": "unavailable" }` with HTTP 503 if MongoDB is disconnected or the ping fails. It does not return exception messages, hostnames, or credentials.
- Integration test exercises both healthy and simulated failed ping cases against the approved disposable test database. No Render health-check setting was changed.

### Dependency results

| Repository | Before (`npm audit`) | After (`npm audit`) | After (`--omit=dev`) |
| --- | --- | --- | --- |
| Backend | 27: 9 moderate, 15 high, 3 critical; production 8: 1 moderate, 5 high, 2 critical | 3 high, 0 moderate, 0 critical | 0 |
| Visitor web | 15: 1 low, 2 moderate, 12 high; production 8: 1 moderate, 7 high | 3 high, 0 critical | 3 high, 0 critical |
| Mobile | 20: 16 moderate, 4 high, 0 critical | 17: 16 moderate, 1 high, 0 critical | 17: 16 moderate, 1 high, 0 critical |

- Backend direct changes: Mongoose `8.24.5` → `9.13.3` (major, required to move to MongoDB driver `7.9` and clear the production-critical MongoDB advisories; Mongoose 9.13.3 requires Node `>=20.19.0`); Nodemailer `10.1.1` → `10.1.4`; Nodemon `1.14.10` → `3.1.11` (development-only major, removes its vulnerable `cross-spawn`/legacy notifier chain and avoids the vulnerable minimatch 10 branch); Socket.IO Client `4.8.3` → `4.8.4`. Compatible lockfile updates also patched Express `body-parser` to 2.4.0, Engine.IO server to 6.6.13, `socket.io-adapter` to 2.5.9, and `follow-redirects` to 1.16.3.
- MongoDB's compatibility table lists Mongoose 9 as compatible with MongoDB Server 7.x, and its migration guide requires Node 20.19.0+. The full integration suite passed on MongoDB 7.0.37; Production's Node `24.14.1` and npm `11.11.0` were subsequently confirmed manually in Render Shell. [Mongoose/MongoDB compatibility](https://mongoosejs.com/docs/compatibility.html), [Mongoose 9 migration guide](https://mongoosejs.com/docs/migrating_to_9.html).
- Backend Mongoose/driver production advisories cleared include `GHSA-gg4r-jv3p-qx3c`, `GHSA-wr5m-5jph-8m96`, `GHSA-8332-j7wj-wjw4`, `GHSA-6972-9mcm-vhwj`, `GHSA-25v4-hrwm-qj9f`, `GHSA-xfcm-rmv3-crmq`, `GHSA-qmhq-mh7j-xr7c`, and `GHSA-77w5-j825-v4qm`. Production audit is now clean.
- Backend residual full-tree advisory is development-only: `ws@8.21.3` / `GHSA-37g9-w4hg-h9qr` through Node-only `socket.io-client@4.8.4` → `engine.io-client@6.6.8`; upstream's compatible client dependency still constrains ws to `~8.21.0`. The advisory is fixed in ws `8.23.0`, but overriding it makes `npm ls` invalid and the only npm-suggested fix downgrades Socket.IO Client to 4.2.0. The published backend excludes dev dependencies; that breaking downgrade was rejected.
- Visitor web compatible updates include Axios `1.15.2` → `1.22.0`, `react-router-dom` `7.14.2` → `7.18.7`, Vite `6.4.2` → `6.4.6`, PostCSS `8.5.12` → `8.5.34`, and Socket.IO Client `4.8.3` → `4.8.4`. Its three residual audit entries all trace to `ws@8.21.3` / `GHSA-37g9-w4hg-h9qr` through `engine.io-client@6.6.8`; fixed release is ws `8.23.0`. The visitor site is a static browser bundle, where Socket.IO uses the browser WebSocket implementation; the Node `ws` transport is not included in the verified production bundle. Keep the finding documented until upstream publishes an Engine.IO Client patch compatible with Socket.IO Client 4.8.x.
- Mobile remains Expo SDK `54.0.38`, Expo Router `6.0.24`, React Native `0.81.5`, React `19.1.0`, and Socket.IO Client `4.8.4`. Added only a scoped `decode-uri-component@0.5.1` override to clear the Expo Router/query-string advisories; Metro exports passed. Do not override Metro's `image-size`: forcing `2.0.3` caused both platform exports to fail with a Metro API incompatibility, so the original dependency was restored.
- Mobile residual high findings are `image-size@1.2.1` / `GHSA-5p2g-fcmc-qvqq` and `GHSA-w3rx-r6r6-pgpr` under Metro; fixed release is `2.0.3`. This is build-time asset parsing, not runtime image processing from users; forcing `image-size@2.0.3` failed both platform exports. The 16 moderate findings are in Expo/RN build and test tooling and would require SDK/RN major migrations; those migrations were not authorized.

### Validation results and remaining gates

- Backend: `npm ci`, `npm ls --all`, 17/17 unit/security tests, 7/7 real MongoDB/Socket.IO integration TAP tests (including health 200/503), `node --check`, and `git diff --check` passed. `npm audit --omit=dev` reports zero.
- Visitor web: `npm ls --all`, TypeScript/Vite production build, and `git diff --check` passed. There is no configured ESLint script.
- Mobile: `npm ls --all`, TypeScript, ESLint (0 errors, 9 existing warnings), `expo install --check`, Expo Doctor 18/18, and iOS/Android JavaScript exports passed. No native build or EAS build was run.
- Backend production full-tree audit still has 3 high and 2 moderate development-tool findings. Visitor web audit still has 3 high dependency-tree findings, limited to the Node-only Engine.IO Client `ws` chain described above. Mobile has 1 high and 16 moderate toolchain findings. No critical production advisories remain in the backend.
- Deployment remains **NO-GO pending staging**: create and approve the isolated staging resources, configure its EAS Preview origins, verify Render's Node runtime constraint, and exercise the integrated mobile + visitor flow with synthetic users. No service, EAS variable, build, or submit was created or run here.

## Definitive local staging preparation (2026-12-09)

- Node/npm on this workstation: Node `22.14.0`, npm `11.21.3`; pinned toolchain commands for staging validation use Node `24.14.1`, npm `11.11.0`. Backend `.node-version` pins Node 24.14.1. Render's `NODE_VERSION` dashboard variable takes precedence, so the future service template sets the same version.
- Backend staging safeguards, synthetic seed, Render Blueprint, visitor-web staging build mode/URL guards, and EAS `testflight` profile were prepared locally. See [STAGING_RUNBOOK.md](STAGING_RUNBOOK.md) for environment inventory, exact setup and sequence. No remote resources, branch, commits, pushes, deploys, EAS builds, or submissions were created or started.
- MongoDB Atlas staging was subsequently created manually by the owner: project `PorteroQR-Staging`; Free cluster `porteroqr-staging` on AWS N. Virginia (`us-east-1`); user `porteroqr_staging_user` with `readWrite` only on `porteroqr_staging`; Network Access currently allows only the owner's current public IP. The private URI was not inspected or copied. Add the Render Ohio outbound CIDRs after creating the Render staging service; keep access restricted.
- The EAS TestFlight profile uses the existing EAS `preview` environment, `distribution: store`, SDK 54 image, remote version source, and auto-increment. Preview remains `distribution: internal`; Production remains a separate `production` environment. iOS build counter was not read or changed during this preparation; last user-confirmed value was 3.
- Staging startup refuses production-marked/incorrect Mongo targets, requires a `_staging` DB and staging HTTPS origins, independent JWT/OTP secrets, V1 disabled, dedicated SMTP and explicit test email recipients. Email and push are constrained by allowlists; push defaults off. Seed guard accepts only a staging host/database and is not run against remote services.
- Local verification this phase: 23/23 backend unit/security tests and 7/7 integration TAP tests passed with installed Node `22.14.0`; the integration suite used only `porteroqr-mongo-test` and `porteroqr_it_test`. Backend JS syntax checks, backend/web `git diff --check`, web `npm ls --all` and TypeScript passed. Expo config resolved for `preview` and `testflight` with staging URLs and rejected a non-staging hostname; the existing app name, slug, project ID, bundle ID and version `1.0.2` were confirmed.
- Exact Node `24.14.1`/npm `11.11.0` local install and tests remain unverified: the npm registry DNS lookup failed (`ENOTFOUND`) and the package was not cached offline. `npm ci` was not run in this phase. Render Blueprint YAML parsing was not independently automated because Python/Ruby YAML tooling is unavailable in the current host; files were reviewed as text. Re-run both checks once registry/tool access is restored, before remote staging creation.
- Atlas Free is suitable only as a synthetic test sandbox after the actual transaction/operation smoke test; its current limits include 0.5 GB storage, 100 operations/s, MongoDB 8.0 and pause after 30 idle days. Multi-document transactions require replica set/sharded deployment, so confirm the Free cluster replica-set topology in the Atlas console before use. [Atlas Free limitations](https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/), [MongoDB transactions](https://www.mongodb.com/docs/manual/core/transactions/).
- Render's Starter API service is currently USD 7/month (0.5 CPU/512 MB); Static Sites are free. Atlas Free has no cluster charge; a paid cluster requires fresh cost approval. [Render pricing](https://render.com/hosting/react), [Render free resources](https://render.com/docs/free).
- **Release gate remains NO-GO** until Render API and visitor site are created under later authorization, Render outbound CIDRs are added to the existing isolated Atlas project, synthetic end-to-end paths pass against Atlas/MongoDB 8, authorized test email/device accounts are set, EAS preview URLs are configured, and the iOS remote counter is rechecked immediately before a separately approved TestFlight build.

## Atlas confirmation and local staging branches (2026-12-10)

- Atlas staging confirmed by the owner: `PorteroQR-Staging`, Free AWS N. Virginia (`us-east-1`), cluster `porteroqr-staging`, database user `porteroqr_staging_user` scoped to `readWrite` on `porteroqr_staging`; Network Access currently has only the owner's current public IP. The URI remains in the ignored private `.env`; it was not read, printed, or used by this task.
- Created local-only `staging` branches in backend, visitor web and mobile, preserving the uncommitted working trees. Branch base commits are respectively `d90fe4e`, `72e1a80` and `4ad005f`; each local `main` ref remains at that same commit. No files were staged and no commit/push/deploy occurred.
- Secret scan found no private `.env`, key file, credentialed database URI, JWT, or Expo push token in the changed Git content. Example env templates remain blank for secrets. The runbook includes only the approved loopback integration-test URI, which has no credentials and targets `localhost:27019/porteroqr_it_test`.
- Backend staging/unit tests passed 23/23 on local Node `22.14.0`; Render YAML files parsed and expected service fields were checked; `git diff --check` passed in all three repositories. Render Starter's current Blueprint plan ID was corrected to `0.5c-512mb`; the current Render default Node is `24.24.0`, so staging explicitly pins `24.14.1`.
- Node `24.14.1` / npm `11.11.0` could not be fetched because registry DNS returned `ENOTFOUND`; local install/validation with the pinned runtime remains pending. The integration suite could not be repeated because the Docker Desktop Engine pipe was unavailable and `localhost:27019` refused connection. No Docker container or volume was started, stopped or changed. The previously recorded successful 7/7 run remains the last passing integration run.
- See [STAGING_RUNBOOK.md](STAGING_RUNBOOK.md) for the Render service steps, outbound CIDR procedure and manual environment-variable list. Staging resources, GitHub remote branches, Render settings and EAS remote environments remain unmodified.

## Staging-only hardening before Albiero Video Portero 1.0.3

- The administrator bootstrap is now opt-in through `ADMIN_BOOTSTRAP_ENABLED=true`. Normal startup defaults to disabled. If a global admin already exists, startup preserves it without changing its name, email, password, role, or verification state, then writes a single marker in `systembootstrapstates`. If the bootstrap creates the initial admin, marker and user are written in one replica-set transaction. The marker is permanent: removing or demoting that account never causes automatic recreation. The configured bootstrap email must be unused; an existing non-admin account is not promoted.
- Initial creation procedure: only when no global admin exists, use a unique verified support email and a temporary strong password; set the flag and values in the environment for one controlled deployment. Confirm login and the marker, then set `ADMIN_BOOTSTRAP_ENABLED=false`. `ADMIN_PASSWORD` is no longer consumed when the flag is false. Do not remove it during this rollout; remove the stored secret later after verifying the existing admin login and that bootstrap is disabled.
- Recovery procedure: if an admin remains, an authorized admin changes roles through the backoffice. If all global admins are lost, do not re-enable startup bootstrap or change the marker. After taking a fresh backup, use a separately reviewed, one-time database recovery operation to grant the global role to one exact, already verified support account; limit it to that account and role field, record the operator/change, and verify access. Do not reset a password or mark an address verified as part of recovery.
- Production startup validation now runs while loading configuration, before MongoDB connection or the bootstrap. It requires the declared production runtime, the fixed production Atlas host/database, V1 disabled, independent strong JWT/OTP secrets, SMTP credentials with OTP bypass off, public HTTPS URLs and matching safe CORS origins. Staging requires its own exact Atlas host/database and HTTPS staging origins. Development/test remains usable with local Docker targets.
- Gmail SMTP uses port 587 with `secure: false` and `requireTLS: true`, relying on Node's default certificate validation. Production refuses `NODEMAILER_BYPASS_ENABLED=true`.
- Store builds (`production` and `testflight`) now accept only the exact approved HTTPS Render API origin for both REST and Socket.IO. Visitor-web and backoffice production bundles enforce that same origin; staging visitor builds continue to require their staging marker and HTTPS staging host, and local development retains its local API.
- Required manual EAS configuration: `EXPO_PUBLIC_BACKEND_URL` and `EXPO_PUBLIC_SOCKET_URL` in the `production` environment must both equal `https://videoporteroqr-back-3vhk.onrender.com` (no credentials, path, query, or alternate host). Vercel Production `VITE_BACKEND_URL` must use the same origin. Do not copy these settings into a staging service or change remote values as part of this code-only hardening.
