# FuelVision 360

Petrol-station operations application for the initial DURAI ENERGY FUELS deployment.

## Documentation and learning

**Start with the interactive learning portal:** [FuelVision 360 Learning Portal](docs/index.html)

The documentation explains the business workflows and the software in beginner-friendly language, including Firebase, Firestore, security, roles, Excel verification, CI, deployment, backups, recovery and customer migration.

- [Current Application Assessment](docs/00_CURRENT_APPLICATION_ASSESSMENT.md)
- [Master Documentation Index](docs/00_MASTER_DOCUMENTATION_INDEX.md)
- [Business & Operational Workflows](docs/01_BUSINESS_AND_OPERATIONAL_WORKFLOWS.md)
- [Technology Guide for Beginners](docs/02_TECHNOLOGY_GUIDE_FOR_BEGINNERS.md)
- [Production, Testing, Excel & Migration Handbook](docs/03_PRODUCTION_TESTING_EXCEL_MIGRATION_HANDBOOK.md)

## Application technology

The current source uses React, TypeScript, Vite, Firebase Authentication, a named Cloud Firestore database, Firestore Security Rules and Firebase Cloud Functions. See the [Technology Guide](docs/02_TECHNOLOGY_GUIDE_FOR_BEGINNERS.md) for explanations and the [Current Assessment](docs/00_CURRENT_APPLICATION_ASSESSMENT.md) for evidence and limitations.

## Important

The presence of source code does not establish production deployment or real-station acceptance. Do not use this application as the sole system of record until the source workbook has been reconciled, critical workflows and permissions have been verified, deployment and backup/restore have been proven, and the station owner/accountant have signed off.

## Development

See `package.json` for available scripts. Use a local Firebase Emulator Suite for tests; do not run test fixtures against the live station database.
