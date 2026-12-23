# FuelVision 360 — Browser End-to-End & Performance Test Report

**Automated E2E Harness:** `/scripts/e2e-browser.sh` (invoked via `npm run test:e2e` and CI Gate 10)  
**Browser Engine:** `playwright-cli` (Real Headless Chromium)  
**Application Under Test:** `http://localhost:3000/?emulators=1`  
**Backend Stack During E2E:** Real Firebase Auth Emulator (`127.0.0.1:9099`), Real Firestore Emulator (`127.0.0.1:8085`, named DB `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`), Real Cloud Functions Emulator (`127.0.0.1:5001`, `us-central1`)  
**Status Classification:** **Browser end-to-end tested (Automated, Emulator-backed)**. Live production Google OAuth popup sign-in remains **Not tested in container** (requires account owner Google credentials).

---

## 1. Automated Role-Based Browser Journeys Executed (`npm run test:e2e`)

All **5 station roles + deactivated account** were seeded into the Auth & Named Firestore DB Emulators (triggering `us-central1-syncUserRoleClaims` cleanly 6/6 times) and exercised end-to-end in real Chromium:

| # | Actor Account | Role | Automated Browser Assertions Verified | Result |
|---|---|---|---|---|
| 1 | `kumar.selva.c@gmail.com` | **Super Admin** (Bootstrap) | Dashboard loaded with **0 failed collections** (11-collection regression check) -> Exact seeded KPI `₹51,315.00` rendered -> Navigated across all **10 screens** (`Retail MS & HSD`, `Tank Stock & Dip`, `Collections`, `Credit Ledger`, `Cash Denominations`, `Expenses`, `Daily Summary`, `Lubricants`, `Reports & Audit`, `Super Admin`) -> Verified `H. Modules` tab visible -> Toggled `Dark` and `Light` themes -> Passed Tablet (`768×1024`) and Mobile (`390×844`) zero horizontal overflow checks -> Signed out cleanly. | **PASS** |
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

## 3. Load, Scale & Concurrency Performance Verification (`npm run test:load`)

| Benchmark | Workload | Observed Metric | Threshold | Result |
|---|---|---|---|---|
| **365-Day Full-Year Audit & Reconciliation** | 365 days · 2,920 nozzle readings · 1,460 digital collections · 730 credit ledger entries · 730 expenses · ₹3,56,22,540.00 fuel sales · ₹54,75,000.00 credit sales | **109.0 ms** · **0.00 paise drift** | `< 2000 ms`, exact paise | **PASS** |
| **50-Way Simultaneous UTR Deduplication** | 50 concurrent mixed-case/whitespace UTR submissions (`Promise.all`) | **1 accepted, 49 rejected** (`station-main_UTR-99887766`) | Strictly 1 winner | **PASS** |
| **Client Query Pagination / Quota Safety** | Static verification of `src/services/firestoreService.ts` | ≥ 10 bounded `limit(...)` queries + deterministic `orderBy(documentId())` pagination | Bounded reads only | **PASS** |

---

## 4. E2E Scope Notes

- Automated Chromium E2E (`scripts/e2e-browser.sh`) is wired into GitHub Actions CI Gate 10 (`/.github/workflows/ci.yml`) and passes locally end-to-end across all 5 roles + deactivated user.
- Financial mutation workflows (server retail recalculation, concurrent UTR settlement, concurrent credit settlement, daily closing lifecycle, historical reopen, and token revocation) are verified end-to-end in `src/tests/functionsEmulator.test.ts` (25/25 scenarios PASS).
- Live Google OAuth popup sign-in on the production URL requires real Google user credentials and must be verified once by the account owner post-deployment.
