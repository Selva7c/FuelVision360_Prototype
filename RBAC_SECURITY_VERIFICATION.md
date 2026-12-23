# FuelVision 360 — RBAC & Security Verification Report

**Station:** DURAI ENERGY FUELS  
**Firebase Project:** `master-woodland-ww2pc`  
**Named Firestore Database:** `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`  
**Functions Region:** `us-central1`  
**Audit Date:** 2026-12-23 (UTC)

---

## 1. Five-Role Hierarchy & Enforcement Layers

FuelVision 360 enforces an exact 5-role model across **four independent layers** — never relying on UI hiding or client-supplied role fields:

1. `shift_operator` — Shift data entry, draft saving, shift submission, daily closing submission (`OPEN -> SUBMITTED`). Cannot approve, unlock, settle UTRs, reopen days, view `baselineReferences`, or access Admin screens.
2. `supervisor_manager` — Shift/expense/petty-cash/2T approval (non-self only), UTR settlement, daily closing close (`SUBMITTED -> CLOSED`), tank dip/receipt entry. Cannot unlock approved shifts, verify closings, reopen historical days, or edit station configuration.
3. `owner` — Financial oversight, exceptional unlock of approved shifts (mandatory reason), daily closing verification (`CLOSED -> VERIFIED`) and audited historical reopen, capacity exception review, payment reversals, `baselineReferences` viewing, and audit log viewing. Cannot edit station master configuration or run Super Admin loaders.
4. `admin` — Full functional parity with Super Admin across Station Configuration, Report Configuration (16 reports), Staff & User Management (for non-`super_admin` roles), Error Logs, and Reference Data Loader — **explicitly excluding `H. Modules` toggles and Super Admin identity/role management**.
5. `super_admin` — Full authority within authorized station, exclusively holding `H. Modules` toggles (`updateStationModulesSuperAdminOnly`), Super Admin identity management, and emergency self-approval override (strictly requiring `emergencySelfApproval: true` + mandatory reason ≥ 10 chars + immutable audit log).

### Enforcement Layers Audited
- **Layer 1 (UI / Navigation & Controls)**: `src/utils/calculations.ts` (`hasPermission`, `canEditField`, `resolveEffectiveRole`) + `src/components/AppShell.tsx` + `src/screens/SuperAdminScreen.tsx`.
- **Layer 2 (Firestore Security Rules)**: `/firestore.rules` (all 33 collections, explicit catch-all deny, single-pass `effectiveRole()` + `matchesStaffStation(sid)`).
- **Layer 3 (Cloud Functions Server Authority)**: `/functions/src/index.ts` (`resolveVerifiedCaller`, `requireRoles`, `assertStationScope`, `assertNotSelfApproval`, `syncUserRoleClaims`, `assignStaffUserRole`, `updateStationModulesSuperAdminOnly`, and all financial callables).
- **Layer 4 (Firebase Auth Token & Custom Claims)**: Email verification required (`email_verified == true`), immediate `setCustomUserClaims` + `revokeRefreshTokens` on role change or deactivation.

---

## 2. Security Controls Verification Matrix

| Security Control | Implementation Details | Verification Evidence | Status |
|---|---|---|---|
| **Unauthenticated Denial** | Catch-all `allow read, write: if false;` + `isSignedIn()` on all 33 collections + `request.auth` check in all callables | `test:rules` Test 1 & 16; `test:functions` Scenario 1 (`unauthenticated`); Live REST API HTTP 403 on all 11 collections | **Firestore Emulator tested / Cloud Functions Emulator tested / Live Firebase verified (REST 403)** |
| **Email Verification Enforcement** | `request.auth.token.email_verified == true` required in rules, callables, and `ensureUserProfile()` | `test:rules` Test 16; `test:functions` Scenario 2 (`permission-denied`) | **Firestore Emulator tested / Cloud Functions Emulator tested** |
| **Account Deactivation & Token Revocation** | `active == true` checked on `/users/{uid}` even for bootstrap email; `assignStaffUserRole` & `syncUserRoleClaims` set `{ role: 'revoked', active: false }` and call `revokeRefreshTokens(uid)` | `test:rules` Test 13 & 16; `test:functions` Scenario 3 & 25 (`customAttributes.role == 'revoked'` AND `validSince` advanced); `npm run test:e2e` deactivated user saw "Station Access Restricted" | **Firestore Emulator tested / Cloud Functions Emulator tested / Browser end-to-end tested** |
| **Privilege Escalation Prevention** | Admin cannot create/promote/demote/deactivate `super_admin` in `users` or `staff`, nor modify `roleModuleAccess.super_admin`; sole active Super Admin self-deactivation lockout blocked | `test:unit` (`rbac.test.ts`, `staff.test.ts`); `test:rules` Test 2 & 3; `test:functions` Scenario 5 & sole-SA lockout check | **Unit tested / Firestore Emulator tested / Cloud Functions Emulator tested** |
| **Admin vs. Super Admin `H. Modules` Separation** | Rules compare `incoming().modules == existing().modules` for Admin; `updateStationModulesSuperAdminOnly` strictly allows `['super_admin']`; UI hides `H. Modules` tab from Admin | `test:rules` Test 2; `test:functions` Scenario 19; `npm run test:e2e` verified `H. Modules` count = 0 for Admin and visible for Super Admin | **Firestore Emulator tested / Cloud Functions Emulator tested / Browser end-to-end tested** |
| **Cross-Station Isolation** | `matchesStaffStation(sid)` in rules + `assertStationScope()` in callables + cross-station `tankId` (`tankerReceipts`) and `customerId` (`creditLedger`) guards + E2E foreign-station canary (`station-other` / `₹77,777.00`) | `test:rules` Test 9, 10, 13, 16; `test:functions` Scenario 6 & 15; `test:e2e` verified zero foreign-station leakage on Dashboard & Credit Ledger | **Firestore Emulator tested / Cloud Functions Emulator tested / Browser end-to-end tested** |
| **Separation of Duties (SoD)** | Creator cannot approve own retail shift, 2T reading, petty cash movement, or close/verify own daily closing; Super Admin override requires explicit flag + reason ≥ 10 chars | `test:unit` (`rbac.test.ts`); `test:rules` Test 4 & 14; `test:functions` Scenario 8 & 17 | **Unit tested / Firestore Emulator tested / Cloud Functions Emulator tested** |
| **Audit Log Integrity** | Append-only (`allow update, delete: if false`); client writes restricted to whitelisted non-financial `client_telemetry` events matching `actorUid == request.auth.uid`; all financial/role audits written by Cloud Functions with `auditSource: 'server_function'` | `test:rules` Test 11; `test:functions` Scenario 20 | **Firestore Emulator tested / Cloud Functions Emulator tested** |
| **OOXML `.xlsx` Parser Hardening** | Replaced vulnerable `xlsx@0.18.5` with zero-dependency `fflate` + `/src/utils/ooxmlWorkbook.ts`: strict ZIP magic validation, Zip-Slip path traversal blocking (`..`, absolute paths), Zip-Bomb limits (25 MB archive / 250 entries / 60 MB uncompressed), null-prototype cell maps (prototype pollution prevention), and linear ReDoS-safe XML tokenizer | `workbookOoxml.test.ts` (4/4 PASS including malformed, legacy `.xls`, Zip-Slip rejection & 5,000-row round-trip) | **Unit tested & Security Audit Verified** |
| **E2E Fail-Closed Emulator Guard** | `/scripts/e2e-browser.sh` aborts immediately (`SAFETY ABORT`) unless `FIRESTORE_EMULATOR_HOST`, `FIREBASE_AUTH_EMULATOR_HOST`, and `E2E_APP_URL` explicitly bind to `localhost`/`127.0.0.1` with `?emulators=1` | Verified direct abort when run without emulator env vars; full pass under `firebase emulators:exec` | **Browser end-to-end tested** |
| **Repository Secret & Credential Scan** | Automated script `/scripts/secret-scan.mjs` scans all tracked source/config files for service-account private keys, Gemini/OAuth secrets, JWTs, GitHub PATs, and hardcoded production credentials (explicitly allowing standard public Firebase web config) | `npm run security:scan`: **0 secret leaks across 69 scanned repository files** | **CI Gate 12 verified locally** |
| **XSS / Client Storage Hygiene** | Static grep verified **0 occurrences** of `dangerouslySetInnerHTML`, `innerHTML`, or `eval` across `src/`; `localStorage` stores ONLY UI theme/sidebar preferences and local diagnostic error log buffer (never roles or permissions) | Static codebase inspection | **Implemented / Static audit verified** |
| **Rules Static Lint** | `@firebase/eslint-plugin-security-rules` | `npm run lint:rules`: **0 errors, 0 warnings** | **Lint verified** |

---

## 3. Deterministic Dependency Installation & Vulnerability Audit

Both root and Cloud Functions lockfiles were verified in an isolated clean directory:
- **Clean Root Install (`npm ci`)**: **PASS** (426 packages installed cleanly from `/package-lock.json`).
- **Clean Functions Install (`npm --prefix functions ci`)**: **PASS** (255 packages installed cleanly from `/functions/package-lock.json`).
- **Resolved `esbuild` & `xlsx` Advisories**:
  - Updated `esbuild` from `^0.25.0` -> `^0.28.1` (`0.28.2`), resolving `vite@8.4.5` peer conflict and `GHSA-g7r4-m6w7-qqqr`.
  - Evaluated `exceljs@4.4.0` empirically in an isolated directory and **rejected** it because it introduced **3 vulnerabilities (2 HIGH `unzipper <=0.12.4` Zip-Slip `GHSA-2756-j7rr-9464` + 1 moderate `uuid <11.1.1`)**.
  - Removed `xlsx@0.18.5` completely and implemented hardened OOXML `.xlsx` import/export atop zero-dependency **`fflate@^0.8.2` (`0.8.4`)** in `/src/utils/ooxmlWorkbook.ts`.

### Exact `npm audit --omit=dev` Findings (Transparent Disclosure)
1. **Root (`package-lock.json`)**: **0 critical, 0 high, 0 moderate, 0 low** (`found 0 vulnerabilities` on both `npm audit --omit=dev` and full `npm audit`). CI Gate 11 tightened to `--audit-level=high` (with zero advisories present).
2. **Cloud Functions (`functions/package-lock.json`)**: **0 critical, 0 high, 9 moderate, 0 low**
   - **`uuid <11.1.1`** (`GHSA-w5hq-g745-h8pq` transitive inside `firebase-admin@^13.0.0` -> `@google-cloud/firestore` / `gaxios` / `google-gax`).
   - **Remediation Path**: Requires breaking upgrade to `firebase-admin@14.7.0` in a dedicated maintenance PR with full emulator regression.

---

## 4. Operational Security, Monitoring, Alerting & Quota Controls (Pre-Production Checklist)

The following GCP/Firebase operational controls are documented in `/PRODUCTION_DEPLOYMENT_AND_ROLLBACK_GUIDE.md` and must be enabled by the GCP project owner on `master-woodland-ww2pc` before production traffic:
- **Firebase App Check (reCAPTCHA Enterprise)**: Register the production web app in Firebase Console → App Check and enable enforcement on Firestore and callable Cloud Functions after smoke verification to throttle automated/abusive traffic.
- **Cloud Functions Concurrency & Rate Limits**: Set `maxInstances` caps on all 7 Gen-2 callables/triggers (e.g., `maxInstances: 10`) and configure GCP Billing Budget alerts (50%, 80%, 100%) to prevent runaway quota exhaustion.
- **Cloud Monitoring & Error Alerting**: Configure alerting policies on Cloud Functions `execution_count` (status != `ok`), `PERMISSION_DENIED` spikes in Cloud Audit Logs, and Firestore read/write quota thresholds (>70% daily tier).
- **Bounded Client Queries**: Verified via `npm run test:load` Test 3 that `src/services/firestoreService.ts` bounds collection reads with explicit `limit(...)` and `orderBy(documentId())` pagination rather than unbounded collection scans.
