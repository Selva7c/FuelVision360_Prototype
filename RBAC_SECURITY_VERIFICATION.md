# FuelVision 360 — RBAC & Security Verification Report

**Station:** DURAI ENERGY FUELS  
**Firebase Project:** `master-woodland-ww2pc`  
**Named Firestore Database:** `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`  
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
- **Layer 3 (Cloud Functions Server Authority)**: `/functions/src/index.ts` (`resolveVerifiedCaller`, `requireRoles`, `assertStationScope`, `assertNotSelfApproval`, `syncUserRoleClaims`, `assignStaffUserRole`, `updateStationModulesSuperAdminOnly`).
- **Layer 4 (Firebase Auth Token & Custom Claims)**: Email verification required (`email_verified == true`), immediate `setCustomUserClaims` + `revokeRefreshTokens` on role change or deactivation.

---

## 2. Security Controls Verification Matrix

| Security Control | Implementation Details | Verification Evidence | Status |
|---|---|---|---|
| **Unauthenticated Denial** | Catch-all `allow read, write: if false;` + `isSignedIn()` on all 33 collections + `request.auth` check in all callables | `test:rules` Test 1 & 16; `test:functions` Scenario 1 (`unauthenticated`); Live REST API HTTP 403 on all 11 collections | **Firestore Emulator tested / Cloud Functions Emulator tested / Live Firebase verified (REST 403)** |
| **Email Verification Enforcement** | `request.auth.token.email_verified == true` required in rules, callables, and `ensureUserProfile()` | `test:rules` Test 16; `test:functions` Scenario 2 (`permission-denied`) | **Firestore Emulator tested / Cloud Functions Emulator tested** |
| **Account Deactivation & Token Revocation** | `active == true` checked on `/users/{uid}` even for bootstrap email; `assignStaffUserRole` & `syncUserRoleClaims` set `{ role: 'revoked', active: false }` and call `revokeRefreshTokens(uid)` | `test:rules` Test 13 & 16; `test:functions` Scenario 3 & 25 (verified Auth Emulator `customAttributes.role == 'revoked'` AND `validSince` strictly advanced); Browser E2E deactivated user saw "Station Access Restricted" | **Firestore Emulator tested / Cloud Functions Emulator tested / Browser end-to-end tested** |
| **Privilege Escalation Prevention** | Admin cannot create/promote/demote/deactivate `super_admin` in `users` or `staff`, nor modify `roleModuleAccess.super_admin`; sole active Super Admin self-deactivation lockout blocked | `test:unit` (`rbac.test.ts`, `staff.test.ts`); `test:rules` Test 2 & 3; `test:functions` Scenario 5 & sole-SA lockout check | **Unit tested / Firestore Emulator tested / Cloud Functions Emulator tested** |
| **Admin vs. Super Admin `H. Modules` Separation** | Rules compare `incoming().modules == existing().modules` for Admin; `updateStationModulesSuperAdminOnly` strictly allows `['super_admin']`; UI hides `H. Modules` tab from Admin | `test:rules` Test 2; `test:functions` Scenario 19; Browser E2E verified `ADMIN_H_MODULES_BUTTON_COUNT=0` for Admin and visible for Super Admin | **Firestore Emulator tested / Cloud Functions Emulator tested / Browser end-to-end tested** |
| **Cross-Station Isolation** | `matchesStaffStation(sid)` in rules + `assertStationScope()` in callables + cross-station `tankId` (tankerReceipts) and `customerId` (creditLedger) guards | `test:rules` Test 9, 10, 13, 16; `test:functions` Scenario 6 & 15 | **Firestore Emulator tested / Cloud Functions Emulator tested** |
| **Separation of Duties (SoD)** | Creator cannot approve own retail shift, 2T reading, petty cash movement, or close/verify own daily closing; Super Admin override requires explicit flag + reason ≥ 10 chars | `test:unit` (`rbac.test.ts`); `test:rules` Test 4 & 14; `test:functions` Scenario 8 & 17 | **Unit tested / Firestore Emulator tested / Cloud Functions Emulator tested** |
| **Audit Log Integrity** | Append-only (`allow update, delete: if false`); client writes restricted to whitelisted non-financial `client_telemetry` events matching `actorUid == request.auth.uid`; all financial/role audits written by Cloud Functions with `auditSource: 'server_function'` | `test:rules` Test 11; `test:functions` Scenario 20 | **Firestore Emulator tested / Cloud Functions Emulator tested** |
| **XSS / Client Storage Hygiene** | Static grep verified **0 occurrences** of `dangerouslySetInnerHTML`, `innerHTML`, or `eval` across `src/`; `localStorage` stores ONLY UI theme/sidebar preferences and local diagnostic error log buffer (never roles or permissions) | Static codebase inspection | **Implemented / Static audit verified** |
| **Rules Static Lint** | `@firebase/eslint-plugin-security-rules` | `npm run lint:rules`: **0 errors, 0 warnings** | **Lint verified** |

---

## 3. Dependency Vulnerability Audit

- **Root `package.json`**: `npm audit --omit=dev` returned `ENOLOCK` because the workspace uses `bun.lock` without a root `package-lock.json`. Generating and committing `package-lock.json` is recommended before enabling `npm ci` in GitHub Actions.
- **Cloud Functions (`functions/package.json`)**: `npm --prefix functions audit --omit=dev` reported **0 critical, 0 high, 8 moderate** transitive advisories (`uuid <11.1.1` GHSA-w5hq-g745-h8pq via `firebase-admin@^13.0.0` -> `@google-cloud/firestore`/`gaxios`). Remediation requires upgrading `firebase-admin` to v14 (breaking change) in a dedicated post-validation maintenance PR.
