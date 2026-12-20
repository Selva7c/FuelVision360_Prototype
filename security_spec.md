# FuelVision 360 — Firestore Security Specification

## 1. Data Invariants
1. **Default Deny**: Any unmatched path is denied read and write access.
2. **Verified Identity**: All reads and writes require `request.auth != null` and `request.auth.token.email_verified == true`.
3. **RBAC Enforcement**:
   - Super Admin (`isSuperAdmin()`): Bootstrapped admin email (`kumar.selva.c@gmail.com` with verified email) OR active user document with `role == 'super_admin'`.
   - Operator (`isStaff()`): Active user document with `role in ['super_admin', 'operator']` bound to `stationId`.
   - Operators CANNOT modify Super Admin configuration collections (`stations`, `stationConfig`, `fuelProducts`, `fuelRateHistory`, `dispensers`, `nozzles`, `shifts`, `paymentModes`, `expenseCategories`).
4. **No Self-Privilege Escalation**: Non-bootstrapped users creating their own `/users/{uid}` document are strictly restricted to `role == 'operator'`. Users cannot alter their own `role`, `active`, or `stationId`.
5. **PII Isolation**: `/users/{userId}` can only be read by the document owner (`request.auth.uid == userId`) or `isSuperAdmin()`.
6. **Terminal State Locking**:
   - `retailTransactions` and `retailNozzleReadings` in `submitted` or `approved` status cannot be modified or deleted by Operators (only Super Admin can override).
   - `cashDenominations` in `submitted` status cannot be modified by Operators.
   - `dailyClosings` in `closed` or `verified` status cannot be modified by Operators.
   - `collections` and `expenses` in `locked` status cannot be modified or deleted by Operators.
7. **Financial & Meter Integrity**:
   - Closing meter reading must be `>= openingReading`.
   - Testing quantity must be `>= 0` and `<= (closingReading - openingReading)`.
   - All financial amounts, rates, quantities, and denomination counts must be non-negative numbers.
8. **Temporal & Immutability Integrity**:
   - `createdAt == request.time` on create; `updatedAt == request.time` on create and update.
   - `createdAt`, `createdBy`, and `stationId` are immutable on update.
9. **Immutable Audit Trail**: `auditLogs` are append-only (`update` and `delete` denied for all users).
10. **Secure List Queries**: Every `allow list` explicitly checks `resource.data.stationId == staffStationId()` (or `isSuperAdmin()`), never delegating filtering to the client.

## 2. The "Dirty Dozen" Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Unauthenticated Read**: `GET /stations/station-main` with `auth = null`.
2. **Email Spoofing**: `WRITE /stationConfig/station-main` with `auth.token.email = 'kumar.selva.c@gmail.com'` and `email_verified = false`.
3. **Self-Assigned Super Admin**: Non-admin user creating `/users/{uid}` with `{ role: 'super_admin', active: true }`.
4. **Role Escalation Update**: Operator updating own `/users/{uid}` with `{ role: 'super_admin' }`.
5. **PII Blanket Read**: Operator reading another user's `/users/{otherUid}` document.
6. **Operator Modifying Fuel Rate**: Operator creating/updating `/fuelProducts/ms` or `/fuelRateHistory/r1`.
7. **Shadow Field Injection**: Creating `/expenses/e1` with extra ghost field `{ isApprovedOverride: true }`.
8. **Identity Spoofing on Create**: Operator creating `/collections/c1` with `createdBy: 'other-uid'`.
9. **Terminal State Mutation**: Operator updating a `/retailTransactions/tx1` whose existing status is `'submitted'`.
10. **Invalid Meter Reading**: Creating `/retailNozzleReadings/r1` where `closingReading < openingReading` or `testingQty > (closingReading - openingReading)`.
11. **Resource / ID Poisoning**: Writing `/expenses/<150-char-invalid-id>` or `description` > 200 characters.
12. **Audit Log Tampering**: Attempting to update or delete an existing `/auditLogs/log1` document.
