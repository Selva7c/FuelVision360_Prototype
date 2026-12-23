# FuelVision 360 — Technology Guide for Beginners

This document explains the technology in everyday language. You do not need to become a Firebase engineer to understand the system, but you should know what each part does and what questions to ask.

## 1. Big picture

Think of FuelVision as a digital office:

- **Frontend (React app):** the screens employees see and use.
- **Firebase Authentication:** the security guard checking who signed in.
- **Cloud Firestore:** the organised digital filing room holding station records.
- **Firestore Security Rules:** the filing-room access policy.
- **Cloud Functions:** trusted back-office staff that perform sensitive operations.
- **GitHub:** the source-code library and change history.
- **GitHub Actions / CI:** an automated inspection line that checks changes before release.
- **Firebase Emulators:** a safe practice environment that imitates Firebase locally.
- **Hosting:** the public/private web address where the built app is served.

## 2. What is React?

React is the frontend library used to build the user interface from reusable components. A screen such as Retail or Daily Summary is composed of smaller pieces: forms, tables, buttons, cards and dialogs.

**Why used:** it supports interactive screens and reusable UI.  
**When used:** whenever a user opens or interacts with the web application.  
**What it does not do:** React alone does not secure database records. A hidden button is not a security control.

## 3. What is TypeScript?

TypeScript adds types to JavaScript. It helps developers catch certain mistakes while writing code, such as passing the wrong kind of value to a function.

**Why used:** reduce avoidable coding errors and make data models clearer.  
**When used:** during development and the TypeScript check in CI.  
**Limit:** a successful type check cannot prove the business formula is correct.

## 4. What are Node.js, npm and Vite?

- **Node.js:** runs JavaScript tools outside the browser, such as build and test tools.
- **npm:** downloads and manages project packages and runs scripts defined in `package.json`.
- **package.json:** the project's package list and named commands.
- **package-lock.json:** records exact dependency versions for repeatable installation.
- **npm ci:** installs exactly from the lockfile, commonly used in CI.
- **Vite:** starts the local development server and creates the production frontend build.

**Why used:** repeatable development, build and test workflows.  
**When used:** when developers run the app, install dependencies, build or test it.

## 5. What is Firebase?

Firebase is a Google platform that provides managed services used by applications. In this repository, visible services include Authentication, Firestore and Cloud Functions.

A Firebase **project** is a cloud container for services and configuration. A project can contain one or more Firestore databases, Authentication users and deployed Functions.

**Important:** Firebase project ID and Firestore database ID are not the same thing. The current code intentionally selects a named Firestore database using its configured database ID.

## 6. What is Firebase Authentication?

Authentication answers: **Who are you?**

A user signs in through Firebase Authentication. The app listens for sign-in state and requires a verified email before loading operational data.

Authentication does not by itself answer what the person may do. That is authorization.

## 7. What is authorization and RBAC?

Authorization answers: **What are you allowed to do?**

RBAC means Role-Based Access Control. FuelVision's source defines five roles:
- Shift Operator
- Supervisor / Manager
- Owner
- Admin
- Super Admin

A user profile links a Firebase Auth identity to a station and role. Permissions must be checked in the UI, Firestore Security Rules and trusted Cloud Functions. The backend/database is the security boundary.

## 8. What is Cloud Firestore?

Firestore is a cloud-hosted NoSQL document database.

- **Database:** the selected data store.
- **Collection:** a group of related documents (similar to a folder/table concept, but not a relational SQL table).
- **Document:** one record, stored as fields and values.
- **Field:** one value such as stationId, businessDate, amount or status.
- **Document ID:** unique identifier for a document.
- **Query:** asks Firestore for matching documents.
- **Index:** a lookup structure that helps Firestore run certain queries efficiently.

Example (illustrative only):

```text
Firestore database
  retailTransactions (collection)
    transaction_001 (document)
      stationId: "station-main"
      businessDate: "2026-12-23"
      productCode: "MS"
      totalAmount: 12500.00
      status: "submitted"
```

The exact live schema must be taken from the code and deployed data, not this illustration.

**Why Firestore:** managed cloud database, client SDK, real-time listeners and security rules.  
**When used:** loading/saving station master and operational records.  
**Risks to manage:** wrong database binding, missing indexes, loose rules, incomplete queries, cost/quotas, accidental data deletion and poor data modelling.

## 9. What are Firestore Security Rules?

Rules are the database-side gatekeeper. They evaluate each client request and allow or deny it.

The inspected `firestore.rules` starts with a default-deny safety rule for unknown paths and defines helpers for verified users, roles, station matching, business date and record validation.

**Why used:** a person must not be able to bypass the UI and read/write another station's records or approve their own work without permission.  
**When used:** every client request governed by Firestore rules.  
**Important limit:** Admin SDK operations from Cloud Functions bypass Firestore Security Rules. Cloud Functions must implement their own authorization checks.

Rules are not automatically live just because the file exists. They must be deployed to the correct Firebase project/database and tested.

## 10. What are Firebase Cloud Functions?

Cloud Functions are server-side code executed in Google's environment. The frontend can call a callable function for sensitive operations.

The current backend uses Firebase Admin and callable HTTPS functions. The visible code resolves verified callers, checks active user profiles and station scope, and writes audit records in a Firestore transaction.

**Why used:** keep authoritative financial/security decisions away from an untrusted browser.  
**When used:** privileged operations, financial mutations, approvals or other actions requiring trusted server-side checks.  
**Limit:** function code in Git is not proof the latest function is deployed.

## 11. What is a transaction?

A database transaction groups related reads and writes so they succeed or fail as one logical operation, subject to Firestore's transaction rules.

Example: approving a record and writing its audit event should not leave the approval saved without its corresponding audit entry.

**Why used:** preserve financial integrity when multiple records must change together.  
**When used:** approval, ledger mutation, closing, stock or other multi-record operations.

## 12. Idempotency, concurrency and record versions

- **Idempotency:** repeating the same request should not create duplicate financial effects. A stable operation key can identify a repeated request.
- **Concurrency:** two users may try to change the same record at once.
- **Record version:** a version number can detect that another user changed a record since it was read.
- **Audit trail:** a history of who performed an operation and what changed.

These controls are especially important for duplicate UTRs, repeated submissions, simultaneous approvals and retrying after a network interruption.

## 13. What is Firebase Emulator Suite?

Emulators are local software versions of Firebase services used for safe testing. This repository configures Authentication, Firestore and Functions emulator endpoints.

**Why used:** developers can test rules and backend behavior without writing test data into the real customer database.  
**When used:** automated rules tests, Cloud Function integration tests and browser E2E tests.

Always check that a local test run is actually connected to emulators. Never seed test accounts or fake station records into production.

## 14. What is Git and GitHub?

- **Git:** version control; records changes to files over time.
- **Repository:** the project and its history.
- **Commit:** a saved checkpoint with a message and unique ID.
- **Branch:** a separate line of work.
- **Pull request:** a reviewable proposal to merge changes.
- **Main branch:** the principal shared line of code.

Git history helps answer what changed and when. It does not prove that the code works or is deployed.

## 15. What is CI?

CI means Continuous Integration. GitHub Actions runs automated checks when code is pushed or a pull request is opened.

The FuelVision workflow has 12 gates:
1. Install root dependencies from lockfile.
2. Install Cloud Functions dependencies.
3. TypeScript static check.
4. Firestore rules lint.
5. Frontend production build.
6. Cloud Functions build.
7. Unit, financial, OOXML and load tests.
8. Firestore security rules emulator tests.
9. Cloud Functions emulator integration tests.
10. Browser end-to-end tests.
11. Dependency vulnerability audit.
12. Secret/credential scan.

**Why used:** detect problems early and create repeatable release evidence.  
**When used:** after code changes and before release approval.  
**What a green CI run proves:** only that the configured checks passed for that commit. It does not prove real Excel reconciliation, production deployment, backup recovery or customer acceptance.

## 16. What is deployment?

Deployment means publishing a built application or backend service to the intended environment.

A production deployment can involve:
- Frontend hosting.
- Firebase Authentication configuration.
- Firestore rules and indexes.
- Cloud Functions.
- Environment variables/secrets.
- Domain and HTTPS.
- Monitoring and rollback plan.

A GitHub commit is not a deployment. A local build is not a deployment. A deployment must be verified in the target environment.

## 17. What is an environment?

- **Local:** developer's computer.
- **Test/staging:** controlled environment for testing.
- **Production:** environment used by real station staff and real business data.

Keep environments and credentials separate. Test data must not leak into production; production data must not be casually copied into development.

## 18. Security concepts you should know

- **Least privilege:** give each user only the access required for their job.
- **MFA:** additional sign-in proof beyond a password.
- **Secret:** private credential/API key that must not be committed to source code.
- **Token:** signed proof of an authenticated identity; tokens expire and may need revocation.
- **Station isolation:** users from one station must not read or modify another station's data.
- **Audit log:** tamper-resistant record of important operations.
- **Data minimisation:** store only the personal data needed.
- **Encryption in transit/at rest:** protects data while moving and while stored; verify the provider settings and threat model.
- **Incident response:** steps to contain, investigate, recover and notify after a security incident.

A Firebase web API key is not equivalent to a server secret, but configuration still needs correct restrictions and security rules. Never place service-account private keys or privileged secrets in frontend code.

## 19. What is Three.js and do we need it?

Three.js is a JavaScript library for interactive 3D graphics. It is useful for complex spatial visualisations, but it is not needed to explain most business or architecture flows. The learning portal uses lightweight interactive diagrams and CSS perspective where appropriate, avoiding a heavy 3D dependency that would add no business value.

## 20. Recommended learning order

1. Understand the daily petrol-pump workflow.
2. Learn the app's screens and roles.
3. Learn what data is stored in Firestore.
4. Understand Authentication vs authorization.
5. Learn why security rules and Cloud Functions both exist.
6. Learn how tests and CI protect changes.
7. Learn Excel reconciliation and production release.
8. Learn backups, restore and customer migration.
