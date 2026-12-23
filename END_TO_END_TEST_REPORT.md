# FuelVision 360 — Browser End-to-End & Performance Test Report

**Automated E2E Harness:** `/scripts/e2e-browser.sh` (invoked via `npm run test:e2e` and CI Gate 10)  
**Tested Runtime Matrix:** Node.js `v22.24.0` · Adoptium Temurin OpenJDK **`25.0.5.1` LTS** · Pinned **`firebase-tools@16.0.1`** · Pinned **`@playwright/cli@0.1.22`** (Real Headless Chromium)  
**Application Under Test:** `http://localhost:3000/?emulators=1`  
**Fail-Closed Emulator Safety Guard:** Verified `/scripts/e2e-browser.sh` aborts immediately (`SAFETY ABORT`, exit 1) unless `FIRESTORE_EMULATOR_HOST`, `FIREBASE_AUTH_EMULATOR_HOST`, and `E2E_APP_URL` bind strictly to `localhost`/`127.0.0.1` with `?emulators=1` — preventing any possibility of touching live Firebase.  
**Backend Stack During E2E:** Real Firebase Auth Emulator (`127.0.0.1:9099`), Real Firestore Emulator (`127.0.0.1:8085`, named DB `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`), Real Cloud Functions Emulator (`127.0.0.1:5001`, `us-central1`)  
**Status Classification:** **Browser end-to-end tested (Automated, Emulator-backed)**. Live production Google OAuth popup sign-in remains **Not tested in container** (requires account owner Google credentials).

---

## 1. Automated Role-Based Browser Journeys Executed (`npm run test:e2e`)

All **5 station roles + deactivated account** plus a **foreign-station isolation canary** (`station-other` / `CANARY FOREIGN FLEET` / `₹77,777.00`) were seeded into the Auth & Named Firestore DB Emulators (triggering `us-central1-syncUserRoleClaims` cleanly 6/6 times) and exercised end-to-end in real Chromium:

| # | Actor Account | Role | Automated Browser Assertions Verified | Result |
|---|---|---|---|---|
| 1 | `kumar.selva.c@gmail.com` | **Super Admin** (Bootstrap) | Dashboard loaded with **0 failed collections** (11-collection regression check) -> Exact seeded KPI `₹51,315.00` rendered -> **Zero foreign-station canary leakage** (`CANARY FOREIGN FLEET` / `77,777` absent on Dashboard & Credit Ledger) -> Navigated across all **10 screens** with explicit financial/report content assertions (`Retail MS & HSD`: `51,315.00`/`Morning Shift`/`P1`, `Tank Stock & Dip`: `MS Tank 1`/`10,000`/`19,480`, `Collections`: `PhonePe UPI`/`20,000`, `Credit Ledger`: `ABC Fleet Logistics`/`10,000`, `Cash Denominations`: `20,000`, `Expenses`: `Station Maintenance`/`1,315`, `Daily Summary`: `51,315`/`20,000`, `Lubricants`: `2T Machine 1`, `Reports & Audit`: `1. Daily Sales Report`, `Super Admin`: `H. Modules`) -> Toggled `Dark` and `Light` themes -> Passed Tablet (`768×1024`) and Mobile (`390×844`) zero horizontal overflow checks -> Signed out cleanly. | **PASS** |
| 2 | `admin@durai.in` | **Admin** | Dashboard loaded with **0 failed collections** -> Opened Admin Console -> Verified **`H. Modules` button count = 0** (strict UI parity with Firestore Rules & Cloud Functions) -> Signed out cleanly. | **PASS** |
| 3 | `owner@durai.in` | **Owner** | Dashboard loaded with **0 failed collections** -> Verified **0 Admin / Super Admin navigation items** visible -> Signed out cleanly. | **PASS** |
| 4 | `sup@durai.in` | **Supervisor / Manager** | Dashboard loaded with **0 failed collections** (`baselineReferences` properly gated on `view.baselineReference`) -> Signed out cleanly. | **PASS** |
| 5 | `op@durai.in` | **Shift Operator** | Dashboard loaded with **0 failed collections** -> Verified **0 Admin / Super Admin navigation items** visible -> Signed out cleanly. | **PASS** |
| 6 | `deactivated@durai.in` | **Deactivated Staff (`active: false`)** | Immediately blocked with **Station Access Restricted** screen and **0 Dashboard KPI leakage** (`₹51,315.00` absent from DOM). | **PASS** |

---

## 2. Visual, Theme, Responsive & Console Audit

| Check | Viewport / Mode | Observed Result | Result |
|---|---|---|---|
| **Desktop Light Mode (Dashboard)** | `1440 × 900` | Clean slate sidebar, crisp KPI grid, tabular `₹` numbers, Recharts bar & donut charts, zero overlap, zero failed collection banners. | **PASS** |
| **Desktop Dark Mode Toggle** | `1440 × 900` | Clicking `Dark` header button applies `.dark` on `<html>` with legible high-contrast surfaces; clicking `Light` restores light theme. | **PASS** |
| **Tablet Responsive Layout** | `768 × 1024` | Verified `document.documentElement.scrollWidth <= clientWidth + 2` (zero horizontal overflow). | **PASS** |
| **Mobile Responsive Layout** | `390 × 844` | Verified `document.documentElement.scrollWidth <= clientWidth + 2` (zero horizontal overflow). | **PASS** |
| **Browser Console Error Audit** | Full 6-user session | `playwright-cli console error`: **`Total messages: 3 (Errors: 0, Warnings: 0)`** — **0 JavaScript runtime errors, 0 uncaught exceptions, 0 Firestore permission errors**. | **PASS** |

---

## 3. Load, Scale & Concurrency Performance Verification (`npm run test:load` & `workbookOoxml.test.ts`)

| Benchmark | Workload | Observed Metric | Threshold | Result |
|---|---|---|---|---|
| **365-Day Full-Year Audit & Reconciliation** | 365 days · 2,920 nozzle readings · 1,460 digital collections · 730 credit ledger entries · 730 expenses · ₹3,56,22,540.00 fuel sales · ₹54,75,000.00 credit sales | **88.9 ms** · **0.00 paise drift** | `< 2000 ms`, exact paise | **PASS** |
| **5,000-Row OOXML `.xlsx` Round-Trip** | Zero-vulnerability `fflate` OOXML export + re-parse (`workbookOoxml.test.ts`) | **371.9 ms** · exact row/cell fidelity | `< 5000 ms`, 0 data loss | **PASS** |
| **50-Way Simultaneous UTR Deduplication** | 50 concurrent mixed-case/whitespace UTR submissions (`Promise.all`) | **1 accepted, 49 rejected** (`station-main_UTR-99887766`) | Strictly 1 winner | **PASS** |
| **Client Query Pagination / Quota Safety** | Static verification of `src/services/firestoreService.ts` | ≥ 10 bounded `limit(...)` queries + deterministic `orderBy(documentId())` pagination | Bounded reads only | **PASS** |

---

## 4. E2E Scope Notes

- Automated Chromium E2E (`scripts/e2e-browser.sh`) is wired into GitHub Actions CI Gate 10 (`/.github/workflows/ci.yml`) and passes locally end-to-end across all 5 roles + deactivated user.
- Financial mutation workflows (server retail recalculation, concurrent UTR settlement, concurrent credit settlement, daily closing lifecycle, historical reopen, and token revocation) are verified end-to-end in `src/tests/functionsEmulator.test.ts` (25/25 scenarios PASS).
- Live Google OAuth popup sign-in on the production URL requires real Google user credentials and must be verified once by the account owner post-deployment.
