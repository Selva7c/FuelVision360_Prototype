# FuelVision 360 — Browser End-to-End Test Report

**Test Tool:** `playwright-cli` (Real Headless Chromium)  
**Application Under Test:** `http://localhost:3000/?emulators=1`  
**Backend Stack During E2E:** Real Firebase Auth Emulator (`127.0.0.1:9099`), Real Firestore Emulator (`127.0.0.1:8085`, named DB `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`), Real Cloud Functions Emulator (`127.0.0.1:5001`)  
**Status Classification:** **Browser end-to-end tested (Emulator-backed)**. Live production Google OAuth E2E remains **Not tested in container** (requires account owner Google credentials).

---

## 1. Role-Based Browser Journeys Executed

| Actor Account | Role | Verified Browser Behaviors | Result |
|---|---|---|---|
| `kumar.selva.c@gmail.com` | **Super Admin** (Bootstrap) | Signed in via Email/Password form -> Sidebar identified `Selva Kumar / Super Admin / kumar.selva.c@gmail.com` -> Dashboard rendered **0 failed collections** and exact seeded KPIs (`Total MS Sales ₹51,315.00`, `500.00 Litres`, `Total Expenses ₹1,315.00`, `Paytm/UPI ₹20,000.00`, `Expected Cash ₹20,000.00`, `Reconciliation: Matched`, `Fuel Stock Book Position MS: 19,495.00 L`, `Total Outstanding Customer Credit ₹10,000.00`) -> Navigated across Retail Sales, Collections, Expenses, Cash Denominations, Daily Summary, Reports & Audit, and Super Admin Console -> Verified all 16 configuration tabs including `H. Modules`, `Roles & Responsibilities`, `Report Configuration (16 Reports)`, `Error Log`, and `Reference Data Loader (17-12-2026)` -> Signed out cleanly. | **PASS** |
| `op@durai.in` | **Shift Operator** | Signed in cleanly -> Dashboard rendered with **0 permission failures** (`baselineReferences` properly gated on `view.baselineReference`) -> Confirmed **0 Admin / Super Admin navigation items** visible (`OP_ADMIN_NAV_COUNT=0`) -> Signed out cleanly. | **PASS** |
| `admin@durai.in` | **Admin** | Signed in cleanly -> Opened Admin Configuration console -> Confirmed **`H. Modules` button count = 0** (`ADMIN_H_MODULES_BUTTON_COUNT=0`), confirming strict UI parity with Firestore Rules and Cloud Functions -> Signed out cleanly. | **PASS** |
| `deactivated@durai.in` | **Deactivated Staff (`active: false`)** | Signed in -> Immediately blocked with **Station Access Restricted** screen (`DEACT_RESTRICTED_SHOWN=true`) and **0 Dashboard KPI leakage** (`DEACT_DASHBOARD_LEAKED=false`). | **PASS** |

---

## 2. Visual, Theme & Responsive Viewport Audit

Screenshots captured in real Chromium and visually inspected:

| Check | Viewport / Mode | Observed Result | Result |
|---|---|---|---|
| **Desktop Light Mode (Dashboard)** | `1440 × 900` | Clean slate sidebar, crisp KPI grid, tabular `₹` numbers, Recharts bar & donut charts rendered cleanly, zero overlap, zero failed collection banners. | **PASS** |
| **Desktop Dark Mode (Dashboard)** | `1440 × 900` | Clicking `Dark` header button applied `.dark` on `<html>`, switching background and cards to high-contrast dark slate surfaces with legible emerald/amber semantic accents and zero contrast defects. | **PASS** |
| **Desktop Super Admin Console** | `1440 × 900` | All 16 configuration tabs cleanly wrapped, Station Details form (`DURAI ENERGY FUELS`) crisp and legible. | **PASS** |
| **Tablet Responsive Layout** | `768 × 1024` | Verified `scrollWidth <= clientWidth` (zero horizontal overflow). | **PASS** |
| **Mobile Responsive Layout** | `390 × 844` | Verified `scrollWidth <= clientWidth` (zero horizontal overflow); mobile hamburger menu, dark toggle, refresh button, and vertical tab layout rendered cleanly. | **PASS** |
| **Browser Console Error Audit** | All runs | `playwright-cli console error`: **`Total messages: 3 (Errors: 0, Warnings: 0)`** — **0 JavaScript runtime errors, 0 uncaught exceptions, 0 Firestore permission errors**. | **PASS** |

---

## 3. E2E Scope Notes

- Real Chromium tests verified authentication, multi-role authorization, Dashboard data hydration across all 11 previously failing collections on the exact named Firestore database, screen navigation, Admin vs Super Admin `H. Modules` boundary, deactivated user blocking, dark mode, and desktop/tablet/mobile responsiveness.
- Financial mutation flows (retail approval, concurrent UTR settlement, concurrent credit settlement, daily closing lifecycle, historical reopen, and token revocation) were verified end-to-end against the real Cloud Functions + Auth + Named Firestore Database Emulators in `src/tests/functionsEmulator.test.ts` (25/25 scenarios PASS).
- Live Google OAuth popup sign-in on the production URL could not be executed in the headless container without real user credentials and must be verified once by the account owner post-deployment.
