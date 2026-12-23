import type {
  AdminTabId,
  AdminTabVisibilityMap,
  AppScreenId,
  ModuleConfig,
  RoleModuleAccessMap,
  UserRole,
} from '../types/models';
import {
  AuthenticationRequiredError,
  AuthorizationError,
  BackendFunctionError,
  canAccessAdminTab,
  canAccessScreen,
  DuplicateIdempotencyError,
  InvalidConfigurationError,
  ROLE_LABELS,
  StateTransitionError,
} from './calculations';

export type GuidedErrorSeverity = 'info' | 'warning' | 'error' | 'critical';

export type GuidedErrorCategory =
  | 'validation'
  | 'business_rule'
  | 'configuration'
  | 'authorization'
  | 'module_disabled'
  | 'database'
  | 'cloud_function'
  | 'authentication'
  | 'network'
  | 'report_export'
  | 'system';

export interface GuidedNavigationTarget {
  screen: AppScreenId;
  adminTab?: AdminTabId;
  recordId?: string;
  label: string;
}

export interface GuidedError {
  code: string;
  refId: string;
  module: string;
  screen: string;
  category: GuidedErrorCategory;
  severity: GuidedErrorSeverity;
  title: string;
  problem: string;
  reason: string;
  impact: string;
  steps: string[];
  whereToFix: string;
  requiredRole: string;
  canCurrentUserFix: boolean;
  navigationTarget?: GuidedNavigationTarget;
  technicalCode: string;
  diagnosticSummary: string;
  timestamp: string;
}

export interface GuidedErrorContext {
  role?: UserRole;
  screen?: AppScreenId | 'login' | 'global';
  operation?: string;
  modules?: Partial<ModuleConfig> | null;
  roleModuleAccess?: RoleModuleAccessMap;
  adminTabVisibility?: AdminTabVisibilityMap;
  recordId?: string;
  fieldLabel?: string;
  nozzleLabel?: string;
  utrValue?: string;
  varianceLitres?: number;
  maxVarianceLitres?: number;
  missingFields?: string[];
  targetModule?: keyof ModuleConfig;
  explicitCode?: GuidedErrorCode;
}

export type GuidedErrorCode =
  | 'FV_CFG_NOZZLE_UNMAPPED'
  | 'FV_CFG_MISSING_MASTER'
  | 'FV_CFG_STATION_UNINITIALIZED'
  | 'FV_CFG_INVALID_STATION_CONFIG'
  | 'FV_VAL_REQUIRED_FIELD'
  | 'FV_VAL_INVALID_FORMAT'
  | 'FV_VAL_METER_READING_INVALID'
  | 'FV_OPS_SHIFT_CLOSING_INCOMPLETE'
  | 'FV_OPS_TANK_DIP_VARIANCE'
  | 'FV_OPS_DUPLICATE_UTR'
  | 'FV_OPS_DUPLICATE_VOUCHER'
  | 'FV_OPS_OVER_COLLECTION'
  | 'FV_OPS_LOCKED_RECORD'
  | 'FV_OPS_HISTORICAL_DATE_READONLY'
  | 'FV_OPS_INVALID_TRANSITION'
  | 'FV_OPS_CONCURRENCY_CONFLICT'
  | 'FV_MOD_DISABLED'
  | 'FV_RBAC_PERMISSION_DENIED'
  | 'FV_AUTH_REQUIRED'
  | 'FV_AUTH_INVALID_CREDENTIALS'
  | 'FV_AUTH_EMAIL_UNVERIFIED'
  | 'FV_AUTH_ACCOUNT_DEACTIVATED'
  | 'FV_AUTH_PROVIDER_CONFIG'
  | 'FV_DB_PERMISSION_DENIED'
  | 'FV_DB_QUOTA_OR_INDEX'
  | 'FV_DB_INCOMPLETE_LOAD'
  | 'FV_DB_TRANSACTION_FAILED'
  | 'FV_FN_UNAVAILABLE'
  | 'FV_FN_INTERNAL_ERROR'
  | 'FV_FN_FAILED'
  | 'FV_NET_OFFLINE'
  | 'FV_RPT_EXPORT_BLOCKED'
  | 'FV_SYS_UNEXPECTED';

export interface ErrorCatalogEntry {
  code: GuidedErrorCode;
  module: string;
  category: GuidedErrorCategory;
  severity: GuidedErrorSeverity;
  title: string;
  problem: string;
  reason: string;
  impact: string;
  fixStepsAuthorized: string[];
  fixStepsUnauthorized: string[];
  whereToFix: string;
  requiredRole: string;
  allowedFixRoles: UserRole[];
  defaultTarget?: {
    screen: AppScreenId;
    adminTab?: AdminTabId;
    label: string;
  };
}

const MODULE_DISPLAY_NAMES: Record<keyof ModuleConfig, string> = {
  dashboard: 'Dashboard',
  retail: 'Retail MS & HSD',
  tankStock: 'Tank Stock & Dip',
  collections: 'Collections',
  creditLedger: 'Credit Ledger',
  cashDenominations: 'Cash Denominations',
  expenses: 'Expenses',
  dailySummary: 'Daily Summary',
  reports: 'Reports & Audit',
  lubricants: 'Lubricants',
};

const SCREEN_DISPLAY_NAMES: Record<string, string> = {
  dashboard: 'Dashboard',
  retail: 'Retail MS & HSD',
  tankStock: 'Tank Stock & Dip',
  collections: 'Collections',
  creditLedger: 'Credit Ledger',
  cashDenominations: 'Cash Denominations',
  expenses: 'Expenses',
  dailySummary: 'Daily Summary',
  lubricants: 'Lubricants',
  reports: 'Reports & Audit',
  admin: 'Admin Panel',
  superAdmin: 'Super Admin Console',
  login: 'Sign In',
  global: 'FuelVision 360',
};

export const ERROR_CATALOG: Record<GuidedErrorCode, ErrorCatalogEntry> = {
  FV_CFG_NOZZLE_UNMAPPED: {
    code: 'FV_CFG_NOZZLE_UNMAPPED',
    module: 'Retail & Tank Stock Configuration',
    category: 'configuration',
    severity: 'error',
    title: 'Nozzle Not Linked to an Active Fuel Tank',
    problem: 'This nozzle does not have an active fuel tank assigned, so fuel sales cannot be posted.',
    reason: 'Every nozzle must be mapped to an active MS or HSD tank so dispensed litres deduct from the right tank stock.',
    impact: 'Meter reading submission is blocked to prevent inaccurate tank book stock and reconciliation variance.',
    fixStepsAuthorized: [
      'Open Super Admin Console (or Admin Panel) → C. Dispensers & Nozzles.',
      'Locate the unmapped nozzle and select its matching active MS or HSD fuel tank.',
      'Save the nozzle mapping, then return to Retail MS & HSD to submit the shift reading.',
    ],
    fixStepsUnauthorized: [
      'Do not alter the physical meter values; keep your entered readings ready.',
      'Ask a Station Admin or Super Admin to link this nozzle to its active fuel tank under C. Dispensers & Nozzles.',
      'Once linked, click Refresh and submit your shift entry.',
    ],
    whereToFix: 'Admin / Super Admin → C. Dispensers & Nozzles',
    requiredRole: 'Admin or Super Admin',
    allowedFixRoles: ['admin', 'super_admin'],
    defaultTarget: {
      screen: 'superAdmin',
      adminTab: 'dispensers',
      label: 'Open Dispensers & Nozzles',
    },
  },

  FV_CFG_MISSING_MASTER: {
    code: 'FV_CFG_MISSING_MASTER',
    module: 'Station Master Setup',
    category: 'configuration',
    severity: 'warning',
    title: 'Required Station Configuration Is Missing',
    problem: 'A required station master option (such as fuel products, tanks, shifts, payment modes, or expense categories) is not configured yet.',
    reason: 'FuelVision 360 requires active master definitions before recording operational entries so financial ledgers remain auditable.',
    impact: 'This entry cannot be saved until the missing master record is configured and marked active.',
    fixStepsAuthorized: [
      'Open Admin Panel / Super Admin Console and select the corresponding configuration section.',
      'Add or activate the missing master record (e.g., Payment Mode, Expense Category, Shift, Product, or Tank).',
      'Return to this screen and retry saving your entry.',
    ],
    fixStepsUnauthorized: [
      'Note which dropdown or master item is missing on this screen.',
      'Contact your Station Admin or Super Admin to add or activate the required master item.',
      'Refresh the app once configured and continue your entry.',
    ],
    whereToFix: 'Admin / Super Admin → Station Master Configuration',
    requiredRole: 'Admin or Super Admin',
    allowedFixRoles: ['admin', 'super_admin'],
    defaultTarget: {
      screen: 'superAdmin',
      adminTab: 'station',
      label: 'Open Station Configuration',
    },
  },

  FV_CFG_STATION_UNINITIALIZED: {
    code: 'FV_CFG_STATION_UNINITIALIZED',
    module: 'Station Setup',
    category: 'configuration',
    severity: 'warning',
    title: 'Station Master Data Has Not Been Initialized',
    problem: 'Initial station master data for DURAI ENERGY FUELS has not been set up yet.',
    reason: 'Products, tanks, dispensers, shifts, and report templates must be created before daily station operations begin.',
    impact: 'Operational forms and dashboards have no station master structure until setup completes.',
    fixStepsAuthorized: [
      'Open Super Admin Console → A. Station Details.',
      'Click "Initialize Station Master Data" to bootstrap products, tanks, nozzles, shifts, and defaults safely.',
      'Review Fuel Rates and Tank Opening Stock before starting daily operations.',
    ],
    fixStepsUnauthorized: [
      'Contact your Super Admin to run the one-time Station Master Data initialization.',
      'Once setup is complete, click Refresh to load your station screens.',
    ],
    whereToFix: 'Super Admin Console → A. Station Details',
    requiredRole: 'Super Admin',
    allowedFixRoles: ['super_admin'],
    defaultTarget: {
      screen: 'superAdmin',
      adminTab: 'station',
      label: 'Open Station Setup',
    },
  },

  FV_VAL_REQUIRED_FIELD: {
    code: 'FV_VAL_REQUIRED_FIELD',
    module: 'Form Validation',
    category: 'validation',
    severity: 'warning',
    title: 'Required Information Is Missing',
    problem: 'One or more mandatory fields were left blank or unselected.',
    reason: 'Every financial or operational record requires complete mandatory fields for audit traceability.',
    impact: 'The entry was not saved. Your entered form values remain intact so you can complete the missing fields.',
    fixStepsAuthorized: [
      'Review the highlighted required field(s) in the form.',
      'Enter the missing value or choose a valid option from the dropdown.',
      'Click Save or Submit again.',
    ],
    fixStepsUnauthorized: [
      'Review the highlighted required field(s) in the form.',
      'Enter the missing value and try saving again.',
    ],
    whereToFix: 'Current form on this screen',
    requiredRole: 'Current Operator / User',
    allowedFixRoles: ['shift_operator', 'supervisor_manager', 'owner', 'admin', 'super_admin'],
  },

  FV_VAL_INVALID_FORMAT: {
    code: 'FV_VAL_INVALID_FORMAT',
    module: 'Input Validation',
    category: 'validation',
    severity: 'warning',
    title: 'Invalid Input Format or Value',
    problem: 'One of the values entered is outside the allowed format or numeric range.',
    reason: 'Amounts, quantities, dates, and identifiers must be valid finite numbers or standard formats.',
    impact: 'Saving was blocked to prevent corrupt figures in sales, cash, or stock ledgers.',
    fixStepsAuthorized: [
      'Check that numeric fields contain positive valid numbers (no extra symbols or negative values where prohibited).',
      'Check that dates follow YYYY-MM-DD and emails/references are typed accurately.',
      'Correct the field and click Save again.',
    ],
    fixStepsUnauthorized: [
      'Check the entered value for typos, negative numbers, or invalid characters and retry.',
    ],
    whereToFix: 'Current input field on this screen',
    requiredRole: 'Current Operator / User',
    allowedFixRoles: ['shift_operator', 'supervisor_manager', 'owner', 'admin', 'super_admin'],
  },

  FV_VAL_METER_READING_INVALID: {
    code: 'FV_VAL_METER_READING_INVALID',
    module: 'Retail MS & HSD',
    category: 'validation',
    severity: 'error',
    title: 'Invalid Nozzle Meter Reading',
    problem: 'The closing meter reading or testing quantity does not match valid pump meter rules.',
    reason: 'Closing meter reading cannot be lower than opening reading (unless an authorized meter rollover is flagged), and testing quantity cannot exceed dispensed litres.',
    impact: 'Shift reading cannot be saved because negative or invalid dispensed litres would corrupt daily fuel sales and tank stock.',
    fixStepsAuthorized: [
      'Re-check the physical pump totalizer for opening and closing readings.',
      'If the physical meter wrapped past its maximum capacity (e.g., 999999.99), enable the Meter Rollover option and verify meter capacity.',
      'Ensure Testing Quantity (L) is less than or equal to (Closing − Opening), then save again.',
    ],
    fixStepsUnauthorized: [
      'Verify the opening and closing totalizer numbers on the dispenser.',
      'Correct the closing meter or testing quantity (L), or ask a Supervisor if a meter rollover occurred.',
    ],
    whereToFix: 'Retail MS & HSD → Nozzle Meter Entry Grid',
    requiredRole: 'Shift Operator or Supervisor',
    allowedFixRoles: ['shift_operator', 'supervisor_manager', 'owner', 'admin', 'super_admin'],
    defaultTarget: {
      screen: 'retail',
      label: 'Review Retail Readings',
    },
  },

  FV_OPS_SHIFT_CLOSING_INCOMPLETE: {
    code: 'FV_OPS_SHIFT_CLOSING_INCOMPLETE',
    module: 'Daily Operations & Shift Closing',
    category: 'business_rule',
    severity: 'warning',
    title: 'Shift or Daily Closing Requirements Are Incomplete',
    problem: 'Required closing entries (such as nozzle closing readings, physical cash denomination count, or shift approvals) are not yet complete.',
    reason: 'Financial closing controls require physical cash counts and approved source records before a shift or business day can be closed or verified.',
    impact: 'The business day cannot move to CLOSED or VERIFIED until the missing operational entries are recorded.',
    fixStepsAuthorized: [
      'Confirm all active nozzles have closing readings saved and approved in Retail MS & HSD.',
      'Record and verify the physical ₹500–₹1 cash tally in Cash Denominations.',
      'Return to Daily Summary and complete the Submit → Close → Verify workflow.',
    ],
    fixStepsUnauthorized: [
      'Complete any pending meter readings in Retail MS & HSD or cash counts in Cash Denominations.',
      'Notify your Supervisor/Manager once all entries are submitted so they can approve and close the day.',
    ],
    whereToFix: 'Cash Denominations / Retail MS & HSD / Daily Summary',
    requiredRole: 'Shift Operator (entry) · Supervisor+ (closing)',
    allowedFixRoles: ['shift_operator', 'supervisor_manager', 'owner', 'admin', 'super_admin'],
    defaultTarget: {
      screen: 'cashDenominations',
      label: 'Open Cash Denominations',
    },
  },

  FV_OPS_TANK_DIP_VARIANCE: {
    code: 'FV_OPS_TANK_DIP_VARIANCE',
    module: 'Tank Stock & Dip Reconciliation',
    category: 'business_rule',
    severity: 'warning',
    title: 'Tank Dip Variance or Capacity Limit Requires Review',
    problem: 'The entered tanker receipt exceeds tank capacity or the physical dip variance exceeds normal operating tolerance.',
    reason: 'Tank safety and wet-stock reconciliation rules prevent silent overfills and require documented exception review for large stock variations.',
    impact: 'Normal posting is paused until the quantity is verified or an exception reason is recorded for Owner/Admin review.',
    fixStepsAuthorized: [
      'Re-verify the dip chart conversion, invoice litres, and selected MS/HSD tank.',
      'Check whether any nozzle readings or tanker receipts for this date are still unapproved.',
      'If genuine, enter a clear exception reason (at least 5 characters) so Owner/Admin can review and approve.',
    ],
    fixStepsUnauthorized: [
      'Double-check the physical dip reading and tanker delivery invoice.',
      'Enter an exception reason (minimum 5 characters) and inform your Supervisor or Owner for review.',
    ],
    whereToFix: 'Tank Stock & Dip → Tanker Receipts / Tank Dip Entry',
    requiredRole: 'Supervisor / Manager or Owner+',
    allowedFixRoles: ['supervisor_manager', 'owner', 'admin', 'super_admin'],
    defaultTarget: {
      screen: 'tankStock',
      label: 'Open Tank Stock & Dip',
    },
  },

  FV_OPS_DUPLICATE_UTR: {
    code: 'FV_OPS_DUPLICATE_UTR',
    module: 'Collections & Bank Settlement',
    category: 'business_rule',
    severity: 'error',
    title: 'Duplicate Bank UTR Reference Detected',
    problem: 'This Bank UTR / settlement reference has already been recorded on another collection or credit settlement.',
    reason: 'FuelVision 360 enforces unique UTR locking across the station so the same bank transfer cannot be counted twice.',
    impact: 'This settlement was blocked to protect cash reconciliation and prevent double-crediting.',
    fixStepsAuthorized: [
      'Check the Bank UTR / Settlement Reference number against the bank statement or UPI/POS slip for typos.',
      'Search existing collections or credit ledger entries to verify whether this transfer was already settled.',
      'Enter the correct unique UTR number and retry, or contact Owner/Admin if a prior wrong entry needs reversal.',
    ],
    fixStepsUnauthorized: [
      'Verify the UTR number on the bank/UPI receipt and check if it was already submitted.',
      'If entered correctly on an earlier entry by mistake, ask an Owner or Admin to review and reverse the incorrect entry.',
    ],
    whereToFix: 'Collections → Digital Settlement / Credit Ledger',
    requiredRole: 'Supervisor+ (settlement) · Owner+ (reversal)',
    allowedFixRoles: ['supervisor_manager', 'owner', 'admin', 'super_admin'],
    defaultTarget: {
      screen: 'collections',
      label: 'Review Collections',
    },
  },

  FV_OPS_DUPLICATE_VOUCHER: {
    code: 'FV_OPS_DUPLICATE_VOUCHER',
    module: 'Idempotency & Duplicate Protection',
    category: 'business_rule',
    severity: 'warning',
    title: 'Duplicate Receipt, Voucher, or Submission Blocked',
    problem: 'A record with the same receipt number, voucher number, or submission key already exists.',
    reason: 'Duplicate submission guards prevent accidental double-posting from retries or reused slip numbers.',
    impact: 'No duplicate financial entry was created; your existing ledger remains intact.',
    fixStepsAuthorized: [
      'Check the table below to confirm whether your previous submission already succeeded.',
      'If this is a separate transaction, enter its distinct receipt or voucher number and save again.',
    ],
    fixStepsUnauthorized: [
      'Check whether the entry is already listed on this screen, or enter a distinct voucher/receipt reference.',
    ],
    whereToFix: 'Current transaction register on this screen',
    requiredRole: 'Current Operator / User',
    allowedFixRoles: ['shift_operator', 'supervisor_manager', 'owner', 'admin', 'super_admin'],
  },

  FV_OPS_OVER_COLLECTION: {
    code: 'FV_OPS_OVER_COLLECTION',
    module: 'Credit Ledger',
    category: 'business_rule',
    severity: 'warning',
    title: 'Settlement Exceeds Customer Outstanding Balance',
    problem: 'The settlement amount entered is greater than the customer’s current posted outstanding balance.',
    reason: 'Credit Ledger blocks unauthorized over-collection so customer balances cannot become negative unintentionally.',
    impact: 'The credit settlement was not posted.',
    fixStepsAuthorized: [
      'Review the customer’s posted credit sales and prior settlements in Credit Ledger.',
      'Reduce the settlement amount to match or stay below the outstanding balance, OR have Owner/Admin authorize an advance adjustment.',
    ],
    fixStepsUnauthorized: [
      'Verify the settlement amount against the customer’s outstanding balance shown on screen.',
      'If the customer is paying an advance, request Owner or Admin approval.',
    ],
    whereToFix: 'Credit Ledger → Customer Balance & Settlement',
    requiredRole: 'Supervisor+ (normal) · Owner+ (over-collection)',
    allowedFixRoles: ['owner', 'admin', 'super_admin'],
    defaultTarget: {
      screen: 'creditLedger',
      label: 'Open Credit Ledger',
    },
  },

  FV_OPS_LOCKED_RECORD: {
    code: 'FV_OPS_LOCKED_RECORD',
    module: 'Approval & Hard-Lock Controls',
    category: 'business_rule',
    severity: 'warning',
    title: 'Record or Business Day Is Locked',
    problem: 'This record is already approved, settled, closed, or verified and cannot be edited directly.',
    reason: 'Once approved or closed, financial records are hard-locked to preserve audit trail integrity.',
    impact: 'Direct edits and deletions are blocked so audited figures cannot be altered silently.',
    fixStepsAuthorized: [
      'To correct an approved shift or closed day, use the audited Unlock / Reopen action (or post an authorized Reversal for settled entries).',
      'Provide a mandatory audit reason explaining the correction.',
      'Re-submit and re-verify once the correction is complete.',
    ],
    fixStepsUnauthorized: [
      'Do not attempt to re-enter a duplicate record.',
      'Contact an Owner, Admin, or Super Admin to perform an audited Unlock, Reopen, or Reversal.',
    ],
    whereToFix: 'Daily Summary (Reopen) or Transaction History (Owner+ Unlock/Reversal)',
    requiredRole: 'Owner, Admin, or Super Admin',
    allowedFixRoles: ['owner', 'admin', 'super_admin'],
    defaultTarget: {
      screen: 'dailySummary',
      label: 'Open Daily Summary',
    },
  },

  FV_OPS_HISTORICAL_DATE_READONLY: {
    code: 'FV_OPS_HISTORICAL_DATE_READONLY',
    module: 'Business Date Control',
    category: 'business_rule',
    severity: 'warning',
    title: 'Selected Business Date Is Read-Only',
    problem: 'Changes cannot be posted to a previous or future business date without authorization.',
    reason: 'Only the current station business date (IST) is open for routine entries; past dates require an audited reopen window.',
    impact: 'The entry was not saved to protect historical financial statements.',
    fixStepsAuthorized: [
      'Verify the Business Date selector in the top header — switch back to today’s date if you intended to post today’s work.',
      'If you genuinely need to update a historical date, open Daily Summary for that date and trigger an audited Historical Reopen with a reason.',
    ],
    fixStepsUnauthorized: [
      'Check the Business Date selector in the top bar and switch to today’s date for regular entries.',
      'If a past day needs correction, ask an Owner, Admin, or Super Admin to reopen that business date in Daily Summary.',
    ],
    whereToFix: 'Top Header Business Date Selector or Daily Summary → Reopen',
    requiredRole: 'Owner, Admin, or Super Admin (for historical reopen)',
    allowedFixRoles: ['owner', 'admin', 'super_admin'],
    defaultTarget: {
      screen: 'dailySummary',
      label: 'Open Daily Summary',
    },
  },

  FV_OPS_INVALID_TRANSITION: {
    code: 'FV_OPS_INVALID_TRANSITION',
    module: 'Approval Workflow & Separation of Duties',
    category: 'business_rule',
    severity: 'warning',
    title: 'Workflow Step or Separation of Duties Rule Blocked Action',
    problem: 'This status change is not permitted from the current state or by the same person who created/submitted the record.',
    reason: 'FuelVision 360 enforces sequential lifecycle transitions (Draft → Submitted → Approved; Open → Submitted → Closed → Verified) and requires a second authorized reviewer for approvals.',
    impact: 'The status was not changed so approval accountability remains audit-compliant.',
    fixStepsAuthorized: [
      'Check the current status badge on the record and ensure prior workflow steps (such as Submit before Approve/Close) are completed first.',
      'If you created or submitted the record, ask another authorized Supervisor, Owner, or Admin to approve/verify it.',
    ],
    fixStepsUnauthorized: [
      'Ensure the record is in Submitted state, then ask another authorized Supervisor, Owner, or Admin to complete the approval.',
    ],
    whereToFix: 'Current workflow actions panel',
    requiredRole: 'Another authorized Supervisor, Owner, Admin, or Super Admin',
    allowedFixRoles: ['supervisor_manager', 'owner', 'admin', 'super_admin'],
  },

  FV_OPS_CONCURRENCY_CONFLICT: {
    code: 'FV_OPS_CONCURRENCY_CONFLICT',
    module: 'Multi-User Sync',
    category: 'business_rule',
    severity: 'warning',
    title: 'Record Was Updated by Another User',
    problem: 'Someone else saved changes to this record after you opened it.',
    reason: 'Optimistic version checks prevent one user from accidentally overwriting another user’s saved work.',
    impact: 'Your older change was not applied so no data was lost.',
    fixStepsAuthorized: [
      'Click the Refresh button in the top header to load the latest saved version.',
      'Review the updated figures and re-apply your change if it is still needed.',
    ],
    fixStepsUnauthorized: [
      'Click Refresh in the top bar to load the latest record version and review before saving again.',
    ],
    whereToFix: 'Top Header → Refresh',
    requiredRole: 'Current Operator / User',
    allowedFixRoles: ['shift_operator', 'supervisor_manager', 'owner', 'admin', 'super_admin'],
  },

  FV_MOD_DISABLED: {
    code: 'FV_MOD_DISABLED',
    module: 'Module Access Control',
    category: 'module_disabled',
    severity: 'warning',
    title: 'This Module Is Currently Disabled',
    problem: 'The requested module is turned off in Station Module Settings.',
    reason: 'Super Admin controls which optional modules (such as Lubricants or Credit Ledger) are active for the station. Disabling a module hides it without deleting historical data.',
    impact: 'Viewing, posting, and exporting for this module are blocked until Super Admin re-enables it.',
    fixStepsAuthorized: [
      'Open Super Admin Console → H. Modules.',
      'Enable the required module toggle and click "Save Module Settings".',
      'Refresh or navigate back to the module — all historical records remain intact.',
    ],
    fixStepsUnauthorized: [
      'This module is currently turned off for your station.',
      'Contact your Super Admin and ask them to enable it under Super Admin Console → H. Modules.',
    ],
    whereToFix: 'Super Admin Console → H. Modules',
    requiredRole: 'Super Admin',
    allowedFixRoles: ['super_admin'],
    defaultTarget: {
      screen: 'superAdmin',
      adminTab: 'modules',
      label: 'Open H. Modules',
    },
  },

  FV_RBAC_PERMISSION_DENIED: {
    code: 'FV_RBAC_PERMISSION_DENIED',
    module: 'Role-Based Access Control',
    category: 'authorization',
    severity: 'warning',
    title: 'Action Restricted to Higher Role',
    problem: 'Your current account role does not have permission to view this section or perform this action.',
    reason: 'FuelVision 360 enforces strict five-role permissions (Shift Operator, Supervisor/Manager, Owner, Admin, Super Admin) across the UI, Cloud Functions, and Firestore rules.',
    impact: 'The restricted action was safely blocked and no changes were made.',
    fixStepsAuthorized: [
      'Verify you are signed in with the right authorized account.',
      'If role access needs adjustment, review Super Admin Console → Roles & Responsibilities or Staff & Audit Log.',
    ],
    fixStepsUnauthorized: [
      'Continue using the modules assigned to your role.',
      'If you need this action performed or require upgraded access, contact your Station Admin or Super Admin.',
    ],
    whereToFix: 'Super Admin Console → Roles & Responsibilities / Staff & Audit Log',
    requiredRole: 'Authorized Admin or Super Admin',
    allowedFixRoles: ['super_admin'],
    defaultTarget: {
      screen: 'superAdmin',
      adminTab: 'rolesPermissions',
      label: 'Open Roles & Responsibilities',
    },
  },

  FV_AUTH_INVALID_CREDENTIALS: {
    code: 'FV_AUTH_INVALID_CREDENTIALS',
    module: 'Authentication',
    category: 'authentication',
    severity: 'error',
    title: 'Sign-In Credentials Were Not Recognized',
    problem: 'The email address or password entered does not match an active account.',
    reason: 'A typo in the email/password, Caps Lock, or using a different sign-in method (Google vs Email/Password) can cause sign-in failure.',
    impact: 'You remain signed out until valid credentials are entered.',
    fixStepsAuthorized: [
      'Re-check your email address and password (verify Caps Lock is off).',
      'If your account was created with Google, click "Continue with Google" instead.',
      'If you do not have an account yet, switch to Create Account or ask your Admin to provision your staff login.',
    ],
    fixStepsUnauthorized: [
      'Verify your email and password and try signing in again, or contact your Station Admin for account help.',
    ],
    whereToFix: 'Sign In Screen',
    requiredRole: 'Account Holder',
    allowedFixRoles: ['shift_operator', 'supervisor_manager', 'owner', 'admin', 'super_admin'],
  },

  FV_AUTH_EMAIL_UNVERIFIED: {
    code: 'FV_AUTH_EMAIL_UNVERIFIED',
    module: 'Authentication',
    category: 'authentication',
    severity: 'warning',
    title: 'Email Verification Required',
    problem: 'Your email address has not been verified yet.',
    reason: 'Firestore security rules require a verified email token before allowing access to financial station records.',
    impact: 'Station screens stay locked until verification is completed.',
    fixStepsAuthorized: [
      'Open your email inbox (and check Spam/Junk) for the FuelVision 360 verification link.',
      'Click the verification link, then return here and click "I Have Verified — Continue".',
      'If you did not receive the email, click "Resend Verification Email".',
    ],
    fixStepsUnauthorized: [
      'Verify your email using the link sent to your inbox, then click "I Have Verified — Continue".',
    ],
    whereToFix: 'Email Verification Screen',
    requiredRole: 'Account Holder',
    allowedFixRoles: ['shift_operator', 'supervisor_manager', 'owner', 'admin', 'super_admin'],
  },

  FV_AUTH_ACCOUNT_DEACTIVATED: {
    code: 'FV_AUTH_ACCOUNT_DEACTIVATED',
    module: 'Authentication & Staff Access',
    category: 'authentication',
    severity: 'error',
    title: 'Account Deactivated or Not Provisioned',
    problem: 'Your login is either deactivated or has not been assigned an active station profile yet.',
    reason: 'Only active staff provisioned by an Admin or Super Admin can access station records.',
    impact: 'Access to station data is blocked to protect station security.',
    fixStepsAuthorized: [
      'Contact your Station Admin or Super Admin to activate your profile under Staff & Audit Log.',
      'Once activated, click Retry or sign in again.',
    ],
    fixStepsUnauthorized: [
      'Contact your Station Admin or Super Admin with your signed-in email address to activate your account.',
    ],
    whereToFix: 'Admin / Super Admin → Staff & Audit Log',
    requiredRole: 'Admin or Super Admin',
    allowedFixRoles: ['admin', 'super_admin'],
  },

  FV_AUTH_PROVIDER_CONFIG: {
    code: 'FV_AUTH_PROVIDER_CONFIG',
    module: 'Authentication Setup',
    category: 'configuration',
    severity: 'error',
    title: 'Sign-In Method or Domain Needs Firebase Authorization',
    problem: 'The chosen Firebase sign-in method is disabled or this web domain is not yet authorized.',
    reason: 'Firebase Authentication blocks providers or domains that are not enabled in the Firebase project console.',
    impact: 'Users cannot sign in using that method until it is enabled or an alternative sign-in option is used.',
    fixStepsAuthorized: [
      'Follow the Firebase Console instructions shown on the Sign In screen to enable the provider or add this domain.',
      'Alternatively, sign in using the other available sign-in option (Email/Password or Google).',
    ],
    fixStepsUnauthorized: [
      'Try the alternative sign-in method (Email/Password or Google), or contact your Super Admin to authorize this domain.',
    ],
    whereToFix: 'Firebase Console → Authentication Settings',
    requiredRole: 'Super Admin / Firebase Project Owner',
    allowedFixRoles: ['super_admin'],
  },

  FV_DB_PERMISSION_DENIED: {
    code: 'FV_DB_PERMISSION_DENIED',
    module: 'Database Security Rules',
    category: 'database',
    severity: 'error',
    title: 'Database Rejected This Operation (Permission Denied)',
    problem: 'Cloud Firestore blocked this read or write request under active security rules.',
    reason: 'This happens when a required module is disabled, the business day is closed/historical, the user role is not allowed, or the latest Firestore rules are not deployed.',
    impact: 'No database record was modified.',
    fixStepsAuthorized: [
      'Check the Business Date in the header (ensure it is today or an authorized reopened date) and confirm the relevant module is enabled in H. Modules.',
      'Verify your staff profile is active with the expected role in Staff & Audit Log.',
      'If this persists on a valid Super Admin/Admin action, ensure the latest firestore.rules are deployed to Firebase.',
    ],
    fixStepsUnauthorized: [
      'Check that you are on today’s Business Date and not editing a locked or closed record.',
      'If the issue continues, share the Error Reference ID with your Station Admin or Super Admin.',
    ],
    whereToFix: 'Super Admin Console → Error Log / H. Modules / Staff & Audit Log',
    requiredRole: 'Admin or Super Admin',
    allowedFixRoles: ['admin', 'super_admin'],
    defaultTarget: {
      screen: 'superAdmin',
      adminTab: 'errorLog',
      label: 'Open System Error Log',
    },
  },

  FV_DB_QUOTA_OR_INDEX: {
    code: 'FV_DB_QUOTA_OR_INDEX',
    module: 'Database Capacity & Indexes',
    category: 'database',
    severity: 'error',
    title: 'Database Query Limit or Missing Index',
    problem: 'Cloud Firestore could not complete the query due to rate limits, quota exhaustion, or a missing composite index.',
    reason: 'High query concurrency or an unbuilt Firestore composite index temporarily prevented results from loading.',
    impact: 'Affected data could not be loaded cleanly.',
    fixStepsAuthorized: [
      'Wait a few seconds and click Refresh in the top header.',
      'If the Error Log mentions a missing composite index, deploy firestore.indexes.json via Firebase CLI.',
      'Check Firebase project quota usage if the issue repeats.',
    ],
    fixStepsUnauthorized: [
      'Wait a few moments and click Refresh.',
      'If the error persists, report the Error Reference ID to your Station Admin or Super Admin.',
    ],
    whereToFix: 'Super Admin Console → Error Log / Firebase Console',
    requiredRole: 'Super Admin',
    allowedFixRoles: ['super_admin'],
    defaultTarget: {
      screen: 'superAdmin',
      adminTab: 'errorLog',
      label: 'Open System Error Log',
    },
  },

  FV_DB_INCOMPLETE_LOAD: {
    code: 'FV_DB_INCOMPLETE_LOAD',
    module: 'Data Integrity Guard',
    category: 'database',
    severity: 'error',
    title: 'Some Station Collections Failed to Load',
    problem: 'One or more Firestore collections could not be retrieved completely.',
    reason: 'FuelVision 360 never treats failed database reads as empty tables, so reports and totals stay truthful.',
    impact: 'Affected charts, summaries, or exports may be paused until full data loads.',
    fixStepsAuthorized: [
      'Check your internet connection and click Refresh in the top header.',
      'Inspect the affected collection names and open System Error Log if a permission or index error persists.',
    ],
    fixStepsUnauthorized: [
      'Check your internet connection and click Refresh in the top header.',
      'If collections still fail to load, share the Error Reference ID with your Admin or Super Admin.',
    ],
    whereToFix: 'Top Header → Refresh / Super Admin Console → Error Log',
    requiredRole: 'Admin or Super Admin (for diagnostics)',
    allowedFixRoles: ['admin', 'super_admin'],
    defaultTarget: {
      screen: 'superAdmin',
      adminTab: 'errorLog',
      label: 'Open System Error Log',
    },
  },

  FV_FN_UNAVAILABLE: {
    code: 'FV_FN_UNAVAILABLE',
    module: 'Trusted Backend Cloud Functions',
    category: 'cloud_function',
    severity: 'error',
    title: 'Backend Service (Cloud Function) Is Unavailable',
    problem: 'The trusted Firebase Cloud Function required for this protected operation could not be reached.',
    reason: 'Protected operations (Module Settings, Role Assignment, Shift Approval, UTR Settlement, Daily Closing, Credit Settlement) must execute on the server — direct client bypass is strictly blocked.',
    impact: 'Your change was NOT saved to protect financial and security integrity.',
    fixStepsAuthorized: [
      'Verify your internet connection and click Retry.',
      'Confirm Firebase Cloud Functions are deployed in region us-central1 (firebase deploy --only functions).',
      'If running locally against emulators, confirm the Functions emulator is running on port 5001.',
    ],
    fixStepsUnauthorized: [
      'Check your internet connection and try again in a moment.',
      'If the error continues, notify your Super Admin and provide the Error Reference ID so they can verify backend Cloud Functions deployment.',
    ],
    whereToFix: 'Firebase Cloud Functions (us-central1) · Super Admin Error Log',
    requiredRole: 'Super Admin / Release Manager',
    allowedFixRoles: ['super_admin'],
    defaultTarget: {
      screen: 'superAdmin',
      adminTab: 'errorLog',
      label: 'View System Error Log',
    },
  },

  FV_CFG_INVALID_STATION_CONFIG: {
    code: 'FV_CFG_INVALID_STATION_CONFIG',
    module: 'Station & Module Configuration',
    category: 'configuration',
    severity: 'warning',
    title: 'Invalid Station Configuration or Module Payload',
    problem: 'The submitted station or module configuration contained an invalid or missing field.',
    reason: 'The server requires a valid station ID and recognized boolean module flags before committing configuration changes.',
    impact: 'No configuration changes were saved. Existing station settings remain intact.',
    fixStepsAuthorized: [
      'Review the error detail above and verify the station ID and selected module toggles.',
      'Click Refresh in the header to reload the latest station configuration, then try saving again.',
    ],
    fixStepsUnauthorized: [
      'Click Refresh and contact your Super Admin to review station configuration settings.',
    ],
    whereToFix: 'Super Admin Console → H. Modules / Station Details',
    requiredRole: 'Super Admin',
    allowedFixRoles: ['super_admin'],
    defaultTarget: {
      screen: 'superAdmin',
      adminTab: 'modules',
      label: 'Open H. Modules',
    },
  },

  FV_AUTH_REQUIRED: {
    code: 'FV_AUTH_REQUIRED',
    module: 'Authentication & Session',
    category: 'authentication',
    severity: 'warning',
    title: 'Authentication Session Expired or Missing',
    problem: 'Your sign-in session could not be verified by the backend service.',
    reason: 'Your authentication token may have expired, been revoked after a role update, or your session is no longer signed in.',
    impact: 'The protected action was blocked until you re-authenticate.',
    fixStepsAuthorized: [
      'Sign out and sign back in with your verified FuelVision 360 account.',
      'After signing back in, retry the action.',
    ],
    fixStepsUnauthorized: [
      'Sign out and sign back in with your verified FuelVision 360 account.',
    ],
    whereToFix: 'Sign Out → Sign In Screen',
    requiredRole: 'Verified Active User',
    allowedFixRoles: ['shift_operator', 'supervisor_manager', 'owner', 'admin', 'super_admin'],
  },

  FV_DB_TRANSACTION_FAILED: {
    code: 'FV_DB_TRANSACTION_FAILED',
    module: 'Cloud Firestore Transaction',
    category: 'database',
    severity: 'error',
    title: 'Database Transaction Could Not Complete',
    problem: 'The Firestore transaction was aborted before changes could be committed.',
    reason: 'Concurrent updates on the same station record or a transient Firestore transaction interruption prevented an atomic write.',
    impact: 'No partial changes were written; existing records remain consistent.',
    fixStepsAuthorized: [
      'Click Refresh to load the latest server version of the record.',
      'Re-apply your change and click Save again.',
      'If this persists, check System Error Log with the Reference ID.',
    ],
    fixStepsUnauthorized: [
      'Click Refresh and retry your action.',
      'If the problem continues, share the Error Reference ID with your Station Admin or Super Admin.',
    ],
    whereToFix: 'Top Header Refresh · Super Admin Error Log',
    requiredRole: 'Current Operator / Super Admin',
    allowedFixRoles: ['shift_operator', 'supervisor_manager', 'owner', 'admin', 'super_admin'],
  },

  FV_FN_INTERNAL_ERROR: {
    code: 'FV_FN_INTERNAL_ERROR',
    module: 'Trusted Backend Cloud Functions',
    category: 'cloud_function',
    severity: 'error',
    title: 'Backend Cloud Function Returned an Internal Error',
    problem: 'The Firebase Cloud Function could not complete the request and returned an internal error (functions/internal).',
    reason: 'This occurs when either (1) the required Cloud Function has not yet been deployed to region us-central1 on the active Firebase project (causing a cross-origin 404 reported as functions/internal), or (2) an unexpected runtime exception occurred inside the Cloud Function.',
    impact: 'No changes were saved. Client-side direct write bypass remains strictly blocked to preserve security and audit integrity.',
    fixStepsAuthorized: [
      'Verify that the Cloud Functions in functions/ are deployed to region us-central1 on the active Firebase project (firebase deploy --only functions).',
      'If the function is already deployed, inspect Firebase Cloud Functions logs using the Error Reference ID.',
      'Retry after confirming the Cloud Function endpoint is active and healthy.',
    ],
    fixStepsUnauthorized: [
      'Retry in a moment.',
      'If the error persists, notify your Super Admin with the Error Reference ID so they can check Cloud Functions deployment and logs.',
    ],
    whereToFix: 'Firebase Cloud Functions (us-central1) · Super Admin Error Log',
    requiredRole: 'Super Admin / Release Manager',
    allowedFixRoles: ['super_admin'],
    defaultTarget: {
      screen: 'superAdmin',
      adminTab: 'errorLog',
      label: 'View System Error Log',
    },
  },

  FV_FN_FAILED: {
    code: 'FV_FN_FAILED',
    module: 'Trusted Backend Cloud Functions',
    category: 'cloud_function',
    severity: 'error',
    title: 'Server Validation Rejected This Operation',
    problem: 'The backend Cloud Function could not complete your request.',
    reason: 'A server-side rule, missing prerequisite record, or transient backend error prevented the transaction from committing.',
    impact: 'No partial changes were written; database integrity remains intact.',
    fixStepsAuthorized: [
      'Review the specific reason shown above and verify prerequisite data (such as active station config, open business day, or enabled module).',
      'Click Refresh to sync the latest server state and retry.',
      'Inspect System Error Log with the Reference ID if the issue repeats.',
    ],
    fixStepsUnauthorized: [
      'Click Refresh and verify your entered details.',
      'If the issue continues, share the Error Reference ID with your Station Admin or Super Admin.',
    ],
    whereToFix: 'Super Admin Console → Error Log',
    requiredRole: 'Admin or Super Admin',
    allowedFixRoles: ['admin', 'super_admin'],
    defaultTarget: {
      screen: 'superAdmin',
      adminTab: 'errorLog',
      label: 'Open System Error Log',
    },
  },

  FV_NET_OFFLINE: {
    code: 'FV_NET_OFFLINE',
    module: 'Network Connectivity',
    category: 'network',
    severity: 'warning',
    title: 'Network Connection Interrupted',
    problem: 'FuelVision 360 could not reach Firebase servers due to an offline or unstable internet connection.',
    reason: 'Your device lost connectivity or the request timed out before reaching Cloud Firestore.',
    impact: 'This action has not been confirmed on the server yet. Your form inputs remain on screen.',
    fixStepsAuthorized: [
      'Check your Wi-Fi or mobile data connection.',
      'Once online, click Retry or Refresh before re-submitting to verify whether the previous save completed.',
    ],
    fixStepsUnauthorized: [
      'Reconnect to the internet, click Refresh, and retry your action.',
    ],
    whereToFix: 'Device Network Connection → Top Header Refresh',
    requiredRole: 'Current Operator / User',
    allowedFixRoles: ['shift_operator', 'supervisor_manager', 'owner', 'admin', 'super_admin'],
  },

  FV_RPT_EXPORT_BLOCKED: {
    code: 'FV_RPT_EXPORT_BLOCKED',
    module: 'Reports & Audit Export',
    category: 'report_export',
    severity: 'warning',
    title: 'Report Generation or Export Was Blocked',
    problem: 'This report cannot be generated or exported with the current filters, approval state, or permissions.',
    reason: 'Reports enforce configured approval gates (e.g., Approved/Closed/Verified day required), allowed export formats, date ranges, and station module toggles.',
    impact: 'No report file was exported until prerequisites are met.',
    fixStepsAuthorized: [
      'Check the selected Date Range (From Date must be on or before To Date) and ensure data exists for the selected period.',
      'Verify the day’s approval/closing status in Daily Summary meets the report’s requirement.',
      'If you are Super Admin, verify the report’s enabled status and allowed formats in Report Configuration (16 Reports).',
    ],
    fixStepsUnauthorized: [
      'Verify the selected Date Range and try a permitted export format.',
      'If the report requires a Closed or Verified day, ask your Supervisor/Owner to finalize the business day first.',
    ],
    whereToFix: 'Reports & Audit / Super Admin → Report Configuration (16 Reports)',
    requiredRole: 'Super Admin (report config) · Owner/Supervisor (day closing)',
    allowedFixRoles: ['super_admin'],
    defaultTarget: {
      screen: 'superAdmin',
      adminTab: 'reportConfig',
      label: 'Open Report Configuration',
    },
  },

  FV_SYS_UNEXPECTED: {
    code: 'FV_SYS_UNEXPECTED',
    module: 'Application Runtime',
    category: 'system',
    severity: 'critical',
    title: 'An Unexpected Application Issue Occurred',
    problem: 'FuelVision 360 encountered an unexpected issue while rendering or processing this view.',
    reason: 'An unforeseen runtime condition interrupted the current screen safely before corrupting saved data.',
    impact: 'Your already-saved Firestore records are completely safe. Unsaved edits on this screen may need to be re-entered after reloading.',
    fixStepsAuthorized: [
      'Click "Reload Application" or "Refresh" to restore a clean working session.',
      'If the issue repeats on the same screen, note the Error Reference ID and review System Error Log.',
    ],
    fixStepsUnauthorized: [
      'Click "Reload Application" to continue working.',
      'If the problem happens again, share the Error Reference ID with your Station Admin or Super Admin.',
    ],
    whereToFix: 'Reload Application · Super Admin Error Log',
    requiredRole: 'Super Admin (for investigation)',
    allowedFixRoles: ['super_admin'],
    defaultTarget: {
      screen: 'superAdmin',
      adminTab: 'errorLog',
      label: 'Open System Error Log',
    },
  },
};

/**
 * Strips credentials, API keys, JWTs, auth headers, passwords, emails, and stack traces
 * so no sensitive data or raw technical traces ever leak into user alerts or diagnostics.
 */
export function sanitizeDiagnosticText(raw: string): string {
  if (!raw) return '';
  let clean = String(raw)
    // Remove multi-line stack traces (lines starting with "at ...")
    .split(/\r?\n/)
    .filter((line) => !/^\s*at\s+/.test(line))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Redact JWTs
  clean = clean.replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[REDACTED_TOKEN]');
  // Redact Google/Firebase API keys
  clean = clean.replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_API_KEY]');
  // Redact Bearer tokens
  clean = clean.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]');
  // Redact key=value secret/password/token patterns
  clean = clean.replace(/(password|passwd|secret|token|apikey|api_key|authorization)\s*[:=]\s*["']?[^\s,"';}]+["']?/gi, '$1=[REDACTED]');
  // Redact email addresses in diagnostic snippets
  clean = clean.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]');
  // Redact long 10+ digit phone numbers
  clean = clean.replace(/\b(?:\+?91[\s-]?)?[6-9]\d{9}\b/g, '[REDACTED_PHONE]');

  return clean.slice(0, 260);
}

export function generateErrorReferenceId(code: string): string {
  const shortCode = code.replace(/^FV_/, '').replace(/_/g, '').slice(0, 8).toUpperCase() || 'ERR';
  const suffix = Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, '0');
  return `FV360-${shortCode}-${suffix}`;
}

function extractRawErrorInfo(error: unknown): { rawCode: string; rawMessage: string } {
  if (typeof error === 'string') {
    return { rawCode: '', rawMessage: error };
  }
  if (error && typeof error === 'object') {
    const rec = error as { code?: unknown; message?: unknown; name?: unknown };
    const rawCode = typeof rec.code === 'string' ? rec.code : typeof rec.name === 'string' ? rec.name : '';
    const rawMessage = typeof rec.message === 'string' ? rec.message : String(error);
    return { rawCode, rawMessage };
  }
  return { rawCode: '', rawMessage: error == null ? '' : String(error) };
}

function classifyErrorCode(error: unknown, rawCode: string, rawMessage: string, ctx: GuidedErrorContext): GuidedErrorCode {
  if (ctx.explicitCode && ERROR_CATALOG[ctx.explicitCode]) {
    return ctx.explicitCode;
  }

  const code = rawCode.toLowerCase();
  const msg = rawMessage.toLowerCase();

  // 1. Network / Offline
  if (
    code.includes('network-request-failed') ||
    (code.includes('unavailable') && (msg.includes('offline') || msg.includes('network') || msg.includes('failed to fetch'))) ||
    msg.includes('network error') ||
    msg.includes('failed to fetch') ||
    msg.includes('client is offline') ||
    msg.includes('internet connection') ||
    msg.includes('err_network')
  ) {
    return 'FV_NET_OFFLINE';
  }

  // 1b. Typed Authentication Required error (explicitly distinct from RBAC permission denied)
  if (error instanceof AuthenticationRequiredError || code === 'functions/unauthenticated') {
    return 'FV_AUTH_REQUIRED';
  }

  // 1c. Typed Cloud Function / Backend transport or transaction errors (explicitly distinct by real code)
  if (error instanceof BackendFunctionError) {
    const fnCode = error.originalCode.toLowerCase();
    if (fnCode === 'network-request-failed') {
      return 'FV_NET_OFFLINE';
    }
    if (fnCode === 'functions/aborted') {
      return msg.includes('concurrency conflict') || msg.includes('expected version')
        ? 'FV_OPS_CONCURRENCY_CONFLICT'
        : 'FV_DB_TRANSACTION_FAILED';
    }
    if (
      fnCode === 'functions/unimplemented' ||
      fnCode === 'functions/not-found' ||
      fnCode === 'functions/unavailable' ||
      fnCode === 'functions/not-configured'
    ) {
      return 'FV_FN_UNAVAILABLE';
    }
    if (
      fnCode === 'functions/internal' ||
      fnCode === 'functions/deadline-exceeded' ||
      fnCode === 'functions/unknown'
    ) {
      return 'FV_FN_INTERNAL_ERROR';
    }
    return 'FV_FN_FAILED';
  }

  // 1d. Typed Invalid Configuration / Argument error (explicitly distinct from state transitions)
  if (error instanceof InvalidConfigurationError) {
    if (
      msg.includes('station') ||
      msg.includes('module') ||
      msg.includes('config') ||
      ctx.operation === 'updateStationModulesSuperAdminOnly'
    ) {
      return 'FV_CFG_INVALID_STATION_CONFIG';
    }
    return 'FV_VAL_INVALID_FORMAT';
  }

  // 2. Nozzle unmapped to tank
  if (
    msg.includes('not mapped to a') ||
    msg.includes('not linked to') ||
    msg.includes('unmapped nozzle') ||
    msg.includes('no tank assigned') ||
    msg.includes('linked tank')
  ) {
    return 'FV_CFG_NOZZLE_UNMAPPED';
  }

  // 3. Disabled Module (Lubricants, Credit Ledger, or any other H. Modules item)
  if (
    msg.includes('module is disabled') ||
    msg.includes('module is currently disabled') ||
    msg.includes('disabled by super admin') ||
    msg.includes('disabled in super admin module settings') ||
    msg.includes('module access disabled') ||
    ctx.targetModule != null
  ) {
    return 'FV_MOD_DISABLED';
  }

  // 4. Duplicate UTR
  if (msg.includes('duplicate utr') || (msg.includes('utr') && (msg.includes('already') || code.includes('already-exists')))) {
    return 'FV_OPS_DUPLICATE_UTR';
  }

  // 5. Duplicate Voucher / Receipt / Idempotency
  if (
    error instanceof DuplicateIdempotencyError ||
    code.includes('already-exists') ||
    msg.includes('duplicate') ||
    msg.includes('idempotency')
  ) {
    return 'FV_OPS_DUPLICATE_VOUCHER';
  }

  // 6. Tank dip variance / capacity exceeded
  if (
    msg.includes('tank capacity') ||
    msg.includes('exceeds capacity') ||
    msg.includes('dip variance') ||
    msg.includes('variance exceeds') ||
    (msg.includes('tolerance') && msg.includes('dip'))
  ) {
    return 'FV_OPS_TANK_DIP_VARIANCE';
  }

  // 7. Over-collection in Credit Ledger
  if (msg.includes('over-collection') || msg.includes('exceeds outstanding balance') || msg.includes('exceeds customer outstanding')) {
    return 'FV_OPS_OVER_COLLECTION';
  }

  // 8. Meter reading validation
  if (
    msg.includes('closing reading') ||
    msg.includes('opening reading') ||
    msg.includes('meter rollover') ||
    msg.includes('testing quantity') ||
    msg.includes('meter difference')
  ) {
    return 'FV_VAL_METER_READING_INVALID';
  }

  // 9. Shift / Daily closing incomplete
  if (
    msg.includes('cash denomination count') ||
    msg.includes('missing closing') ||
    msg.includes('shift closing') ||
    msg.includes('denomination integrity mismatch')
  ) {
    return 'FV_OPS_SHIFT_CLOSING_INCOMPLETE';
  }

  // 10. Historical / Future date read-only
  if (
    msg.includes('previous business date') ||
    msg.includes('historical reopen') ||
    msg.includes('historical date') ||
    msg.includes('future date')
  ) {
    return 'FV_OPS_HISTORICAL_DATE_READONLY';
  }

  // 11. Locked / Approved / Closed / Verified record
  if (
    msg.includes('hard-locked') ||
    msg.includes('is locked') ||
    msg.includes('already approved') ||
    msg.includes('closed or verified') ||
    msg.includes('cannot edit approved') ||
    msg.includes('reopen the business day')
  ) {
    return 'FV_OPS_LOCKED_RECORD';
  }

  // 12. Concurrency conflict vs Firestore transaction abort
  if (msg.includes('concurrency conflict') || msg.includes('expected version')) {
    return 'FV_OPS_CONCURRENCY_CONFLICT';
  }
  if (code === 'functions/aborted' || code === 'aborted' || msg.includes('transaction aborted')) {
    return 'FV_DB_TRANSACTION_FAILED';
  }

  // 13. Cloud Function unavailable / undeployed vs internal error
  if (
    code === 'functions/unimplemented' ||
    code === 'functions/not-found' ||
    code === 'functions/unavailable' ||
    code === 'functions/not-configured' ||
    msg.includes('functions is not configured') ||
    msg.includes('not deployed in region')
  ) {
    return 'FV_FN_UNAVAILABLE';
  }
  if (
    code === 'functions/internal' ||
    code === 'functions/deadline-exceeded' ||
    code === 'functions/unknown'
  ) {
    return 'FV_FN_INTERNAL_ERROR';
  }

  // 14. Firebase Authentication errors
  if (code.startsWith('auth/')) {
    if (
      code === 'auth/invalid-credential' ||
      code === 'auth/wrong-password' ||
      code === 'auth/user-not-found' ||
      code === 'auth/email-already-in-use'
    ) {
      return 'FV_AUTH_INVALID_CREDENTIALS';
    }
    if (
      code === 'auth/operation-not-allowed' ||
      code === 'auth/unauthorized-domain' ||
      code === 'auth/popup-blocked'
    ) {
      return 'FV_AUTH_PROVIDER_CONFIG';
    }
    if (code === 'auth/invalid-email' || code === 'auth/weak-password') {
      return 'FV_VAL_INVALID_FORMAT';
    }
    return 'FV_AUTH_INVALID_CREDENTIALS';
  }
  if (msg.includes('verified email') || msg.includes('verify your email')) {
    return 'FV_AUTH_EMAIL_UNVERIFIED';
  }
  if (msg.includes('deactivated') || msg.includes('not provisioned')) {
    return 'FV_AUTH_ACCOUNT_DEACTIVATED';
  }

  // 15. RBAC / Authorization (checked BEFORE Report/Export so Report Configuration access denials map to RBAC)
  if (
    error instanceof AuthorizationError ||
    code === 'functions/permission-denied' ||
    msg.includes('only super admin') ||
    msg.includes('not authorized') ||
    msg.includes('access denied') ||
    msg.includes('strictly excluded') ||
    msg.includes('requires admin') ||
    msg.includes('requires supervisor') ||
    msg.includes('requires owner')
  ) {
    return 'FV_RBAC_PERMISSION_DENIED';
  }

  // 16. Report / Export blocks
  if (
    ctx.screen === 'reports' ||
    msg.includes('export blocked') ||
    msg.includes('export failed') ||
    msg.includes('failed to generate')
  ) {
    return 'FV_RPT_EXPORT_BLOCKED';
  }

  // 17. Firestore quota / index
  if (
    code.includes('resource-exhausted') ||
    (code.includes('failed-precondition') && msg.includes('index')) ||
    msg.includes('quota') ||
    msg.includes('requires an index')
  ) {
    return 'FV_DB_QUOTA_OR_INDEX';
  }

  // 18. Firestore permission denied
  if (
    code.includes('permission-denied') ||
    msg.includes('missing or insufficient permissions') ||
    msg.includes('permission_denied')
  ) {
    return 'FV_DB_PERMISSION_DENIED';
  }

  // 19. Missing master configuration / invalid station config
  if (
    msg.includes('configure payment modes') ||
    msg.includes('configure active expense categories') ||
    msg.includes('add a credit customer first') ||
    msg.includes('selected shift not found') ||
    msg.includes('select an explicit lubricant sku') ||
    msg.includes('station master configuration has not been initialized')
  ) {
    return msg.includes('not been initialized') ? 'FV_CFG_STATION_UNINITIALIZED' : 'FV_CFG_MISSING_MASTER';
  }
  if (
    code === 'functions/invalid-argument' &&
    (msg.includes('station') || msg.includes('module') || msg.includes('config') || ctx.operation === 'updateStationModulesSuperAdminOnly')
  ) {
    return 'FV_CFG_INVALID_STATION_CONFIG';
  }

  // 20. Invalid state transition / Separation of duties
  if (
    error instanceof StateTransitionError ||
    code === 'functions/failed-precondition' ||
    msg.includes('self-approval') ||
    msg.includes('strict closing lifecycle') ||
    msg.includes('cannot transition') ||
    msg.includes('cannot submit') ||
    msg.includes('cannot approve')
  ) {
    return 'FV_OPS_INVALID_TRANSITION';
  }

  // 21. Cloud Function generic errors
  if (code.startsWith('functions/')) {
    return 'FV_FN_FAILED';
  }

  // 22. Required fields & format validation
  if (
    msg.includes('is required') ||
    msg.includes('are required') ||
    msg.includes('please enter') ||
    msg.includes('mandatory reason') ||
    msg.includes('must be provided') ||
    (ctx.missingFields && ctx.missingFields.length > 0)
  ) {
    return 'FV_VAL_REQUIRED_FIELD';
  }
  if (
    code === 'functions/invalid-argument' ||
    msg.includes('greater than 0') ||
    msg.includes('valid ') ||
    msg.includes('invalid ') ||
    msg.includes('positive ') ||
    msg.includes('cannot be negative')
  ) {
    return 'FV_VAL_INVALID_FORMAT';
  }

  return 'FV_SYS_UNEXPECTED';
}

function resolveAuthorizedNavigationTarget(
  entry: ErrorCatalogEntry,
  ctx: GuidedErrorContext
): GuidedNavigationTarget | undefined {
  const target = entry.defaultTarget;
  if (!target || !ctx.role) return undefined;

  const role = ctx.role;
  // Map superAdmin screen to admin panel if actor is admin & can access the tab
  let screenToOpen: AppScreenId = target.screen;
  if (screenToOpen === 'superAdmin' && role !== 'super_admin') {
    if (
      target.adminTab &&
      canAccessAdminTab(role, target.adminTab, ctx.adminTabVisibility, ctx.roleModuleAccess) &&
      canAccessScreen(role, 'admin', ctx.roleModuleAccess, ctx.adminTabVisibility, ctx.modules)
    ) {
      screenToOpen = 'admin';
    } else {
      return undefined;
    }
  }

  if (target.adminTab) {
    if (!canAccessAdminTab(role, target.adminTab, ctx.adminTabVisibility, ctx.roleModuleAccess)) {
      return undefined;
    }
  }

  if (!canAccessScreen(role, screenToOpen, ctx.roleModuleAccess, ctx.adminTabVisibility, ctx.modules)) {
    return undefined;
  }

  return {
    screen: screenToOpen,
    adminTab: target.adminTab,
    recordId: ctx.recordId,
    label: target.label,
  };
}

/**
 * Centralized, role-aware, RBAC-safe error resolver for all screens, workflows,
 * Firestore queries, Cloud Functions, Auth, Reports, and unexpected runtime failures.
 */
export function resolveGuidedError(error: unknown, ctx: GuidedErrorContext = {}): GuidedError {
  const { rawCode, rawMessage } = extractRawErrorInfo(error);
  const code = classifyErrorCode(error, rawCode, rawMessage, ctx);
  const entry = ERROR_CATALOG[code];
  const role = ctx.role;

  const canCurrentUserFix = role ? entry.allowedFixRoles.includes(role) : true;
  const navigationTarget = resolveAuthorizedNavigationTarget(entry, ctx);
  const sanitizedDetail = sanitizeDiagnosticText(rawMessage);
  const screenName = ctx.screen ? SCREEN_DISPLAY_NAMES[ctx.screen] || ctx.screen : entry.module;

  // Customize problem & steps with contextual record details while keeping wording crystal clear
  let problem = entry.problem;
  let reason = entry.reason;
  const steps = [...(canCurrentUserFix ? entry.fixStepsAuthorized : entry.fixStepsUnauthorized)];

  if (code === 'FV_CFG_NOZZLE_UNMAPPED' && ctx.nozzleLabel) {
    problem = `Nozzle "${ctx.nozzleLabel}" is not linked to an active fuel tank.`;
  } else if (code === 'FV_OPS_DUPLICATE_UTR' && ctx.utrValue) {
    problem = `Bank UTR "${ctx.utrValue}" has already been used on another settled transaction.`;
  } else if (code === 'FV_OPS_TANK_DIP_VARIANCE' && typeof ctx.varianceLitres === 'number') {
    const tol = typeof ctx.maxVarianceLitres === 'number' ? ` (tolerance ±${ctx.maxVarianceLitres} L)` : '';
    problem = `Recorded dip variance of ${ctx.varianceLitres.toFixed(2)} L exceeds normal threshold${tol}.`;
  } else if (code === 'FV_MOD_DISABLED' && ctx.targetModule) {
    const modName = MODULE_DISPLAY_NAMES[ctx.targetModule] || ctx.targetModule;
    problem = `The ${modName} module is currently disabled in Super Admin module settings.`;
  } else if (code === 'FV_VAL_REQUIRED_FIELD' && ctx.missingFields && ctx.missingFields.length > 0) {
    problem = `Please complete the required field(s): ${ctx.missingFields.join(', ')}.`;
  } else if (sanitizedDetail && !sanitizedDetail.toLowerCase().startsWith('firebaseerror:')) {
    // Preserve clear domain-specific detail from custom validation / server messages without raw jargon
    if (
      code === 'FV_CFG_INVALID_STATION_CONFIG' ||
      code === 'FV_VAL_REQUIRED_FIELD' ||
      code === 'FV_VAL_INVALID_FORMAT' ||
      code === 'FV_VAL_METER_READING_INVALID' ||
      code === 'FV_OPS_OVER_COLLECTION' ||
      code === 'FV_OPS_DUPLICATE_UTR' ||
      code === 'FV_OPS_DUPLICATE_VOUCHER' ||
      code === 'FV_OPS_INVALID_TRANSITION' ||
      code === 'FV_OPS_SHIFT_CLOSING_INCOMPLETE' ||
      code === 'FV_DB_TRANSACTION_FAILED' ||
      code === 'FV_RPT_EXPORT_BLOCKED' ||
      code === 'FV_AUTH_INVALID_CREDENTIALS' ||
      code === 'FV_AUTH_REQUIRED' ||
      code === 'FV_FN_FAILED'
    ) {
      problem = sanitizedDetail;
    }
  }

  if (code === 'FV_RBAC_PERMISSION_DENIED' && role) {
    reason = `Your signed-in role (${ROLE_LABELS[role]}) is not permitted to perform this restricted action.`;
  }

  const refId = generateErrorReferenceId(code);
  const technicalCode =
    error instanceof BackendFunctionError
      ? error.originalCode || error.code
      : rawCode || code;
  const diagnosticSummary = sanitizeDiagnosticText(
    [
      `code=${code}`,
      `screen=${ctx.screen || 'global'}`,
      ctx.operation ? `op=${ctx.operation}` : '',
      error instanceof BackendFunctionError ? `fn=${error.functionName}` : '',
      technicalCode ? `rawCode=${technicalCode}` : '',
      sanitizedDetail ? `detail=${sanitizedDetail}` : '',
    ]
      .filter(Boolean)
      .join(' | ')
  );

  return {
    code,
    refId,
    module: entry.module,
    screen: screenName,
    category: entry.category,
    severity: entry.severity,
    title: entry.title,
    problem,
    reason,
    impact: entry.impact,
    steps,
    whereToFix: entry.whereToFix,
    requiredRole: entry.requiredRole,
    canCurrentUserFix,
    navigationTarget,
    technicalCode,
    diagnosticSummary,
    timestamp: new Date().toISOString(),
  };
}
