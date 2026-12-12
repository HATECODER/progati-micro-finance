export type UserRole = 'ADMIN' | 'BRANCH_MANAGER' | 'FIELD_OFFICER' | 'ACCOUNTANT';

export interface Organization {
  id: string;
  name: string;
  nameBn: string;
  code: string;
  registrationNo: string;
  address: string;
  phone: string;
  defaultInterestRate: number;
  /** % of a member's outstanding loan that must stay in savings (withdrawal lien). */
  savingsLienRate: number;
  currency: 'BDT';
  /** First month of the fiscal year (7 = July). */
  fiscalYearStartMonth: number;
  /** Largest loan exposure per member a branch manager may approve; above it an admin must. */
  managerApprovalLimit: number;
}

export interface Branch {
  id: string;
  orgId: string;
  name: string;
  nameBn: string;
  code: string;
  district: string;
  /** 1 while existing members' savings and running loans can still be brought over from paper; 0 once closed. */
  paperEntryOpen: number;
}

export interface Samity {
  id: string;
  orgId: string;
  branchId: string;
  code: string;
  name: string;
  nameBn: string;
  meetingDay: string;
  fieldOfficerName: string;
  village: string;
}

export interface AuthUser {
  id: string;
  orgId: string;
  branchId: string;
  name: string;
  nameBn: string;
  email: string;
  role: UserRole;
  /** The user signed in with a temporary password and must set their own before doing anything else. */
  mustChangePassword: boolean;
}

/** A staff account as shown on the user-management screen (never includes the password hash). */
export interface StaffUser {
  id: string;
  branchId: string;
  name: string;
  nameBn: string;
  email: string;
  role: UserRole;
  active: boolean;
  mustChangePassword: boolean;
  passwordChangedAt: string | null;
  createdAt: string;
  /** Whether the signed-in user may edit this account or reset its password. */
  manageable: boolean;
}

export type MemberStatus = 'ACTIVE' | 'INACTIVE' | 'SUSPENDED';

export interface Member {
  id: string;
  orgId: string;
  branchId: string;
  samityId: string;
  memberCode: string;
  fullName: string;
  fullNameBn: string;
  guardianName: string;
  phone: string;
  nid: string;
  address: string;
  occupation: string;
  joinedAt: string;
  status: MemberStatus;
  savingsBalance: number;
  gender?: 'F' | 'M' | 'O' | null;
  /** 1 = receives SMS receipts and reminders. */
  smsOptIn?: number;
  activeLoanCount: number;
  totalOutstanding: number;
}

/** CANCELLED: the disbursement was reversed before anything was repaid. */
export type LoanStatus = 'ACTIVE' | 'OVERDUE' | 'COMPLETED' | 'CANCELLED';
export type InstallmentFrequency = 'WEEKLY' | 'MONTHLY';

export interface Loan {
  id: string;
  orgId: string;
  branchId: string;
  samityId: string;
  memberId: string;
  loanCode: string;
  productName: string;
  purpose: string;
  principalAmount: number;
  interestRate: number;
  serviceCharge: number;
  totalPayable: number;
  installmentCount: number;
  paidInstallments: number;
  installmentAmount: number;
  frequency: InstallmentFrequency;
  paidAmount: number;
  outstandingAmount: number;
  disbursedAt: string;
  nextDueDate: string;
  status: LoanStatus;
  /** A running loan brought over from paper records (no cash paid out in Progoti). */
  opening?: boolean;
}

export type LoanApplicationStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'DISBURSED';

/** A loan application: apply → approve (by a different person) → disburse. */
export interface LoanApplication {
  id: string;
  branchId: string;
  samityId: string;
  memberId: string;
  memberCode: string;
  memberName: string;
  memberNameBn: string;
  applicationNo: string;
  status: LoanApplicationStatus;
  productId: string | null;
  productName: string;
  interestMethod: 'FLAT' | 'DECLINING';
  interestRate: number;
  frequency: InstallmentFrequency;
  principalAmount: number;
  installmentCount: number;
  purpose: string;
  serviceCharge: number;
  totalPayable: number;
  installmentAmount: number;
  effectiveRate: number;
  appliedById: string;
  appliedByName: string;
  appliedAt: string;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  disbursedAt: string | null;
  loanId: string | null;
  /** Date after which an approval lapses and must be given again (APPROVED only). */
  approvalExpiresAt: string | null;
  /**
   * For a pending application: the member's exposure if it were approved (this principal, plus principal
   * still owed on open loans, plus other approved applications not yet disbursed).
   */
  exposure?: number;
  /** For a pending application: the exposure is above the manager approval limit, so an admin must approve. */
  requiresAdminApproval?: boolean;
}

export interface InstallmentCollection {
  id: string;
  orgId: string;
  loanId: string;
  memberId: string;
  installmentNo: number;
  amount: number;
  principalPortion: number;
  serviceChargePortion: number;
  collectedAt: string;
  collectedBy: string;
  receiptNo: string;
  note?: string;
}

export type SavingsTxType = 'DEPOSIT' | 'WITHDRAWAL';

export interface SavingsTransaction {
  id: string;
  orgId: string;
  branchId: string;
  memberId: string;
  type: SavingsTxType;
  amount: number;
  balanceAfter: number;
  transactedAt: string;
  recordedBy: string;
  receiptNo: string;
  note?: string;
  /** REV number that cancelled this transaction, if any. */
  reversedBy?: string;
  /** For a reversal row: the receipt number it cancels. */
  reversalOf?: string;
}

/** Day-end close of one branch. */
export interface DayClose {
  id: string;
  branchId: string;
  fromDate: string | null;
  closeDate: string;
  systemCash: number;
  countedCash: number;
  /** countedCash − systemCash: positive = over, negative = short. */
  difference: number;
  note: string | null;
  status: 'CLOSED' | 'REOPENED';
  closedByName: string;
  closedAt: string;
  reopenedByName: string | null;
  reopenedAt: string | null;
  reopenReason: string | null;
}

export interface MonthCloseSnapshot {
  trialBalance: { totalDebit: number; totalCredit: number; balanced: boolean };
  incomeStatement: { totalIncome: number; totalExpenses: number; netSurplus: number };
  branchCash: Array<{ branchId: string; cash: number }>;
}

/** Month-end close of an organization (final). */
export interface MonthClose {
  id: string;
  month: string;
  endDate: string;
  closedByName: string;
  closedAt: string;
  snapshot: MonthCloseSnapshot;
}

export interface FiscalYearSnapshot {
  branches: Array<{ branchId: string; income: number; expenses: number; surplus: number }>;
  totalIncome: number;
  totalExpenses: number;
  /** Carried to Accumulated Surplus (negative = deficit). */
  surplus: number;
}

/** Fiscal-year close of an organization (final). */
export interface FiscalYearClose {
  id: string;
  label: string;
  startDate: string;
  endDate: string;
  closedByName: string;
  closedAt: string;
  snapshot: FiscalYearSnapshot;
}

export interface FiscalYearPreview {
  /** Calendar year the fiscal year ends in. */
  endYear: number;
  label: string;
  startDate: string;
  endDate: string;
  blockers: string[];
  snapshot: FiscalYearSnapshot;
}

export interface BranchCloseStatus {
  branchId: string;
  branchName: string;
  branchNameBn: string;
  /** Last day-closed date (null = never closed). */
  closedThrough: string | null;
  /** Last date that can no longer be posted to (day or month close, whichever is later). */
  lockDate: string | null;
}

export interface DayClosePreview {
  branchId: string;
  fromDate: string | null;
  closeDate: string;
  /** Cash in hand per the books as of closeDate. */
  systemCash: number;
  inflow: number;
  outflow: number;
  entries: number;
  blockers: string[];
}

export interface MonthClosePreview {
  month: string;
  endDate: string;
  blockers: string[];
  snapshot: MonthCloseSnapshot;
}

export type ReversalKind = 'LOAN_COLLECTION' | 'SAVINGS' | 'LEDGER_ENTRY' | 'LOAN_DISBURSEMENT';

/** A posted reversal (the original entry stays; negative rows cancel it). */
export interface Reversal {
  id: string;
  branchId: string;
  kind: ReversalKind;
  originalReference: string;
  reversalReference: string;
  amount: number;
  reason: string;
  memberId: string | null;
  loanId: string | null;
  originalDate: string;
  originalRecordedBy: string;
  reversedByName: string;
  reversedAt: string;
}

/** What a reversal would do, and whether this user may make it. */
export interface ReversalPreview {
  kind: ReversalKind;
  referenceNo: string;
  date: string;
  amount: number;
  description: string;
  recordedBy: string;
  memberName: string | null;
  /** Empty when the reversal is allowed. */
  blockers: string[];
}

export type LedgerDirection = 'INFLOW' | 'OUTFLOW';
export type LedgerCategory =
  | 'LOAN_DISBURSEMENT'
  | 'LOAN_REPAYMENT_PRINCIPAL'
  | 'SERVICE_CHARGE_INCOME'
  | 'SAVINGS_DEPOSIT'
  | 'SAVINGS_WITHDRAWAL'
  | 'OPERATING_EXPENSE'
  | 'OTHER_INCOME';

export interface LedgerEntry {
  id: string;
  orgId: string;
  branchId: string;
  entryDate: string;
  referenceNo: string;
  direction: LedgerDirection;
  category: LedgerCategory;
  description: string;
  amount: number;
  memberId?: string;
  loanId?: string;
  recordedBy: string;
  /** REV number that cancelled this entry, if any. */
  reversedBy?: string;
  /** For a reversal row: the reference number it cancels. */
  reversalOf?: string;
}

export interface DashboardSummary {
  kpis: {
    activeMembers: number;
    totalMembers: number;
    activeLoans: number;
    overdueLoans: number;
    totalDisbursed: number;
    totalOutstanding: number;
    overdueAmount: number;
    totalSavings: number;
    todayCollection: number;
    collectionRate: number;
  };
  samityBreakdown: Array<{
    samityId: string;
    samityName: string;
    samityNameBn: string;
    meetingDay: string;
    memberCount: number;
    outstanding: number;
    savings: number;
    overdueCount: number;
  }>;
  monthlySeries: Array<{
    month: string;
    disbursed: number;
    collected: number;
    savingsNet: number;
  }>;
  recentLedger: LedgerEntry[];
}

export interface AuditEntry {
  id: string;
  at: string;
  orgId: string;
  userId: string;
  userName: string;
  action: string;
  entityType: string;
  entityId?: string;
  ip: string;
  details?: Record<string, unknown>;
}

export interface PublicConfig {
  demoMode: boolean;
  /** A real installation with no organization yet: show the first-time setup page. */
  needsSetup?: boolean;
  demoPassword?: string;
  demoAccounts?: Array<{ email: string; name: string; nameBn: string; role: UserRole; orgCode: string }>;
}

// ---------- Reports & schedules ----------

export interface ScheduleInstallment {
  installmentNo: number;
  dueDate: string;
  principalDue: number;
  serviceChargeDue: number;
  principalPaid: number;
  serviceChargePaid: number;
  totalDue: number;
  totalPaid: number;
  paidAt: string | null;
  status: 'PAID' | 'PARTIAL' | 'DUE' | 'OVERDUE';
}

export interface LoanSchedule {
  loan: Loan;
  installments: ScheduleInstallment[];
  summary: { arrears: number; daysPastDue: number; principalPaid: number; serviceChargePaid: number };
}

/** One member's passbook: savings history, each loan's schedule and every payment, oldest first. */
export interface MemberPassbook {
  asOf: string;
  org: { name: string; nameBn: string; address: string; phone: string; registrationNo: string };
  member: {
    memberCode: string; fullName: string; fullNameBn: string; guardianName: string; phone: string; nid: string; address: string;
    joinedAt: string; status: Member['status']; samityName: string; samityNameBn: string; branchName: string; branchNameBn: string;
  };
  savings: {
    balance: number;
    /** Savings held before the first recorded transaction (e.g. brought over from paper records). */
    openingBalance: number;
    totalDeposits: number;
    totalWithdrawals: number;
    transactions: PassbookSavingsRow[];
  };
  loans: PassbookLoan[];
}

export interface PassbookSavingsRow {
  date: string;
  receiptNo: string;
  type: 'DEPOSIT' | 'WITHDRAWAL';
  /** Negative on the row that cancels an earlier one. */
  amount: number;
  balanceAfter: number;
  recordedBy: string;
  note?: string;
  /** Set on an entry that was later cancelled: the reversal's reference. */
  reversedBy?: string;
  /** Set on the cancelling row: the receipt it cancels. */
  reversalOf?: string;
}

export interface PassbookLoanPayment {
  date: string;
  receiptNo: string;
  installmentNo: number;
  amount: number;
  principalPortion: number;
  serviceChargePortion: number;
  outstandingAfter: number | null;
  collectedBy: string;
  reversedBy?: string;
  reversalOf?: string;
}

export interface PassbookLoan {
  loan: Loan;
  installments: ScheduleInstallment[];
  payments: PassbookLoanPayment[];
  /** Repaid before the first recorded payment (e.g. a loan brought over from paper records). */
  paidBeforeRecords: number;
  arrears: number;
  /** Set when the disbursement itself was reversed. */
  cancelled?: { reversalNo: string; reason: string; date: string };
}

export interface ParReport {
  asOf: string;
  totalPrincipalOutstanding: number;
  par1: number;
  par30: number;
  par90: number;
  totalProvisionRequired: number;
  buckets: Array<{
    key: string; label: string; labelBn: string; classification: string; provisionRate: number;
    loanCount: number; principalOutstanding: number; arrears: number; provisionRequired: number; share: number;
  }>;
  loans: Array<{
    id: string; loanCode: string; memberCode: string; memberName: string; memberNameBn: string;
    principalOutstanding: number; totalOutstanding: number; daysPastDue: number; arrears: number; bucket: string; nextDueDate: string;
  }>;
  note: string;
}

export interface ReportLine { code: string; name: string; nameBn: string; amount: number }

export interface TrialBalanceReport {
  asOf: string;
  rows: Array<{ code: string; name: string; nameBn: string; type: string; debit: number; credit: number }>;
  totalDebit: number;
  totalCredit: number;
  balanced: boolean;
}

export interface IncomeStatementReport {
  from: string; to: string; income: ReportLine[]; expenses: ReportLine[];
  totalIncome: number; totalExpenses: number; netSurplus: number;
}

export interface BalanceSheetReport {
  asOf: string; assets: ReportLine[]; liabilities: ReportLine[]; equity: ReportLine[];
  totalAssets: number; totalLiabilities: number; totalEquity: number; balanced: boolean;
}

export type FeedbackKind = 'PROBLEM' | 'CONFUSING' | 'WISH';
export type FeedbackStatus = 'NEW' | 'SEEN' | 'DONE';

/** One piece of feedback sent from the app. */
export interface FeedbackItem {
  id: string;
  branchId: string;
  userId: string;
  userName: string;
  role: UserRole;
  kind: FeedbackKind;
  message: string;
  page: string;
  status: FeedbackStatus;
  createdAt: string;
  statusChangedAt: string | null;
}
