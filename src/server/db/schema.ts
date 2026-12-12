import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// All money columns are integer taka. Dates are 'YYYY-MM-DD' strings.

export const organizations = pgTable('organizations', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  nameBn: text('name_bn').notNull(),
  code: text('code').notNull().unique(),
  registrationNo: text('registration_no').notNull(),
  address: text('address').notNull(),
  phone: text('phone').notNull(),
  defaultInterestRate: doublePrecision('default_interest_rate').notNull(),
  savingsLienRate: doublePrecision('savings_lien_rate').notNull().default(10),
  currency: text('currency').$type<'BDT'>().notNull().default('BDT'),
  /** First month of the fiscal year (7 = July, Bangladesh's July–June year). */
  fiscalYearStartMonth: integer('fiscal_year_start_month').notNull().default(7),
  /**
   * Largest loan exposure (taka) a branch manager may approve for one member; above it an admin must.
   * 0 = every loan needs an admin.
   */
  managerApprovalLimit: integer('manager_approval_limit').notNull().default(100000),
}, (t) => [
  check('organizations_fy_start_month', sql`${t.fiscalYearStartMonth} between 1 and 12`),
  check('organizations_approval_limit_nonneg', sql`${t.managerApprovalLimit} >= 0`),
]);

export const branches = pgTable('branches', {
  id: text('id').primaryKey(),
  orgId: text('org_id').notNull().references(() => organizations.id),
  name: text('name').notNull(),
  nameBn: text('name_bn').notNull(),
  code: text('code').notNull(),
  district: text('district').notNull(),
  /**
   * 1 while the branch is still bringing over its paper registers (existing members' savings and running loans).
   * An admin closes it once that is done; after that no more opening balances can be entered for the branch.
   */
  paperEntryOpen: integer('paper_entry_open').notNull().default(1),
}, (t) => [uniqueIndex('branches_org_code_uq').on(t.orgId, t.code)]);

export const samities = pgTable(
  'samities',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id').notNull().references(() => organizations.id),
    branchId: text('branch_id').notNull().references(() => branches.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    nameBn: text('name_bn').notNull(),
    meetingDay: text('meeting_day').notNull(),
    fieldOfficerName: text('field_officer_name').notNull(),
    village: text('village').notNull(),
  },
  (t) => [uniqueIndex('samities_org_code_uq').on(t.orgId, t.code)],
);

export const users = pgTable('users', {
  id: text('id').primaryKey(),
  orgId: text('org_id').notNull().references(() => organizations.id),
  branchId: text('branch_id').notNull().references(() => branches.id),
  name: text('name').notNull(),
  nameBn: text('name_bn').notNull(),
  email: text('email').notNull().unique(),
  role: text('role').$type<'ADMIN' | 'BRANCH_MANAGER' | 'FIELD_OFFICER' | 'ACCOUNTANT'>().notNull(),
  passwordHash: text('password_hash'),
  active: integer('active').notNull().default(1),
  /** 1 after an admin sets a temporary password: the user must choose their own before doing anything else. */
  mustChangePassword: integer('must_change_password').notNull().default(0),
  passwordChangedAt: timestamp('password_changed_at', { withTimezone: true, mode: 'date' }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
});

export const sessions = pgTable(
  'sessions',
  {
    /** sha256(token) — the raw token is never stored. */
    tokenHash: text('token_hash').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true, mode: 'date' }).notNull(),
    ip: text('ip').notNull(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const members = pgTable(
  'members',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id').notNull().references(() => organizations.id),
    branchId: text('branch_id').notNull().references(() => branches.id),
    samityId: text('samity_id').notNull().references(() => samities.id),
    memberCode: text('member_code').notNull(),
    fullName: text('full_name').notNull(),
    fullNameBn: text('full_name_bn').notNull(),
    guardianName: text('guardian_name').notNull(),
    phone: text('phone').notNull(),
    nid: text('nid').notNull(),
    address: text('address').notNull(),
    occupation: text('occupation').notNull(),
    joinedAt: date('joined_at', { mode: 'string' }).notNull(),
    status: text('status').$type<'ACTIVE' | 'INACTIVE' | 'SUSPENDED'>().notNull(),
    savingsBalance: integer('savings_balance').notNull().default(0),
    gender: text('gender').$type<'F' | 'M' | 'O'>(),
    smsOptIn: integer('sms_opt_in').notNull().default(1),
    createdSeq: integer('created_seq').generatedAlwaysAsIdentity(),
  },
  (t) => [
    uniqueIndex('members_org_code_uq').on(t.orgId, t.memberCode),
    uniqueIndex('members_org_nid_uq').on(t.orgId, t.nid),
    index('members_scope_idx').on(t.orgId, t.branchId),
    check('members_savings_nonneg', sql`${t.savingsBalance} >= 0`),
  ],
);

/** Configurable loan products per organization. */
export const loanProducts = pgTable(
  'loan_products',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id').notNull().references(() => organizations.id),
    name: text('name').notNull(),
    nameBn: text('name_bn').notNull(),
    /** FLAT: rate is % of principal over the whole term. DECLINING: rate is % per annum on the reducing balance. */
    interestMethod: text('interest_method').$type<'FLAT' | 'DECLINING'>().notNull(),
    interestRate: doublePrecision('interest_rate').notNull(),
    frequency: text('frequency').$type<'WEEKLY' | 'MONTHLY'>().notNull(),
    defaultInstallments: integer('default_installments').notNull(),
    minAmount: integer('min_amount').notNull(),
    maxAmount: integer('max_amount').notNull(),
    maxInstallments: integer('max_installments').notNull(),
    active: integer('active').notNull().default(1),
  },
  (t) => [uniqueIndex('loan_products_org_name_uq').on(t.orgId, t.name)],
);

export const loans = pgTable(
  'loans',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id').notNull().references(() => organizations.id),
    branchId: text('branch_id').notNull().references(() => branches.id),
    samityId: text('samity_id').notNull().references(() => samities.id),
    memberId: text('member_id').notNull().references(() => members.id),
    loanCode: text('loan_code').notNull(),
    productName: text('product_name').notNull(),
    purpose: text('purpose').notNull(),
    /** FLAT today; DECLINING reserved for declining-balance products (Phase 3). */
    interestMethod: text('interest_method').$type<'FLAT' | 'DECLINING'>().notNull().default('FLAT'),
    productId: text('product_id').references(() => loanProducts.id),
    /** Effective annual rate (nominal APR, %) implied by the schedule — for disclosure and caps. */
    effectiveRate: doublePrecision('effective_rate'),
    principalAmount: integer('principal_amount').notNull(),
    interestRate: doublePrecision('interest_rate').notNull(),
    serviceCharge: integer('service_charge').notNull(),
    totalPayable: integer('total_payable').notNull(),
    installmentCount: integer('installment_count').notNull(),
    installmentAmount: integer('installment_amount').notNull(),
    frequency: text('frequency').$type<'WEEKLY' | 'MONTHLY'>().notNull(),
    paidAmount: integer('paid_amount').notNull().default(0),
    principalPaid: integer('principal_paid').notNull().default(0),
    serviceChargePaid: integer('service_charge_paid').notNull().default(0),
    paidInstallments: integer('paid_installments').notNull().default(0),
    disbursedAt: date('disbursed_at', { mode: 'string' }).notNull(),
    nextDueDate: date('next_due_date', { mode: 'string' }).notNull(),
    status: text('status').$type<'ACTIVE' | 'OVERDUE' | 'COMPLETED' | 'CANCELLED'>().notNull(),
    /** 1 = a running loan brought over from paper records: no cash was paid out in Progoti. */
    opening: integer('opening').notNull().default(0),
    createdSeq: integer('created_seq').generatedAlwaysAsIdentity(),
  },
  (t) => [
    uniqueIndex('loans_org_code_uq').on(t.orgId, t.loanCode),
    index('loans_scope_idx').on(t.orgId, t.branchId),
    index('loans_member_idx').on(t.memberId),
    check('loans_paid_le_total', sql`${t.paidAmount} <= ${t.totalPayable}`),
    // A cancelled (reversed) disbursement never had anything repaid on it.
    check('loans_cancelled_unpaid', sql`${t.status} <> 'CANCELLED' or ${t.paidAmount} = 0`),
  ],
);

/** One row per installment: the repayment schedule. */
export const loanInstallments = pgTable(
  'loan_installments',
  {
    loanId: text('loan_id').notNull().references(() => loans.id, { onDelete: 'cascade' }),
    installmentNo: integer('installment_no').notNull(),
    dueDate: date('due_date', { mode: 'string' }).notNull(),
    principalDue: integer('principal_due').notNull(),
    serviceChargeDue: integer('service_charge_due').notNull(),
    principalPaid: integer('principal_paid').notNull().default(0),
    serviceChargePaid: integer('service_charge_paid').notNull().default(0),
    paidAt: date('paid_at', { mode: 'string' }),
  },
  (t) => [
    primaryKey({ columns: [t.loanId, t.installmentNo] }),
    index('installments_due_idx').on(t.dueDate),
    check('inst_principal_ok', sql`${t.principalPaid} BETWEEN 0 AND ${t.principalDue}`),
    check('inst_sc_ok', sql`${t.serviceChargePaid} BETWEEN 0 AND ${t.serviceChargeDue}`),
  ],
);

/**
 * Loan applications: apply → approve (a different person) → disburse. Disbursement is the only step
 * that creates a loan and moves money. The terms are a snapshot taken when the application is made,
 * so the approver signs off on exactly what will be disbursed.
 */
export const loanApplications = pgTable(
  'loan_applications',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id').notNull().references(() => organizations.id),
    branchId: text('branch_id').notNull().references(() => branches.id),
    samityId: text('samity_id').notNull().references(() => samities.id),
    memberId: text('member_id').notNull().references(() => members.id),
    applicationNo: text('application_no').notNull(),
    status: text('status').$type<'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'DISBURSED'>().notNull(),
    // Requested terms (snapshot)
    productId: text('product_id').references(() => loanProducts.id),
    productName: text('product_name').notNull(),
    interestMethod: text('interest_method').$type<'FLAT' | 'DECLINING'>().notNull(),
    interestRate: doublePrecision('interest_rate').notNull(),
    frequency: text('frequency').$type<'WEEKLY' | 'MONTHLY'>().notNull(),
    principalAmount: integer('principal_amount').notNull(),
    installmentCount: integer('installment_count').notNull(),
    purpose: text('purpose').notNull(),
    serviceCharge: integer('service_charge').notNull(),
    totalPayable: integer('total_payable').notNull(),
    installmentAmount: integer('installment_amount').notNull(),
    effectiveRate: doublePrecision('effective_rate').notNull(),
    // Who did what, and when
    appliedById: text('applied_by_id').notNull().references(() => users.id),
    appliedByName: text('applied_by_name').notNull(),
    appliedAt: timestamp('applied_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    decidedById: text('decided_by_id').references(() => users.id),
    decidedByName: text('decided_by_name'),
    decidedAt: timestamp('decided_at', { withTimezone: true, mode: 'date' }),
    decisionNote: text('decision_note'),
    cancelledById: text('cancelled_by_id').references(() => users.id),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true, mode: 'date' }),
    disbursedById: text('disbursed_by_id').references(() => users.id),
    disbursedAt: timestamp('disbursed_at', { withTimezone: true, mode: 'date' }),
    loanId: text('loan_id').references(() => loans.id),
    createdSeq: integer('created_seq').generatedAlwaysAsIdentity(),
  },
  (t) => [
    uniqueIndex('loan_apps_org_no_uq').on(t.orgId, t.applicationNo),
    // At most one open application per member; concurrent duplicates fail on this index.
    uniqueIndex('loan_apps_one_open_per_member_uq')
      .on(t.memberId)
      .where(sql`${t.status} in ('PENDING', 'APPROVED')`),
    index('loan_apps_scope_idx').on(t.orgId, t.branchId, t.status),
    // Maker–checker, enforced by the database as well as the API.
    check('loan_apps_checker_differs', sql`${t.decidedById} is null or ${t.decidedById} <> ${t.appliedById}`),
    check('loan_apps_disbursed_has_loan', sql`${t.status} <> 'DISBURSED' or ${t.loanId} is not null`),
  ],
);

export const installmentCollections = pgTable('installment_collections', {
  id: text('id').primaryKey(),
  orgId: text('org_id').notNull().references(() => organizations.id),
  branchId: text('branch_id').notNull().references(() => branches.id),
  loanId: text('loan_id').notNull().references(() => loans.id),
  memberId: text('member_id').notNull().references(() => members.id),
  installmentNo: integer('installment_no').notNull(),
  amount: integer('amount').notNull(),
  principalPortion: integer('principal_portion').notNull(),
  serviceChargePortion: integer('service_charge_portion').notNull(),
  collectedAt: date('collected_at', { mode: 'string' }).notNull(),
  collectedBy: text('collected_by').notNull(),
  collectedById: text('collected_by_id'),
  receiptNo: text('receipt_no').notNull(),
  note: text('note'),
  outstandingAfter: integer('outstanding_after'),
  /** Set on the negative row a reversal writes; null on ordinary collections. */
  reversalId: text('reversal_id').references((): AnyPgColumn => reversals.id),
  /** Insertion order: only the latest collection on a loan can be reversed. */
  createdSeq: integer('created_seq').generatedAlwaysAsIdentity(),
});

export const savingsTransactions = pgTable(
  'savings_transactions',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id').notNull().references(() => organizations.id),
    branchId: text('branch_id').notNull().references(() => branches.id),
    memberId: text('member_id').notNull().references(() => members.id),
    type: text('type').$type<'DEPOSIT' | 'WITHDRAWAL'>().notNull(),
    amount: integer('amount').notNull(),
    balanceAfter: integer('balance_after').notNull(),
    transactedAt: date('transacted_at', { mode: 'string' }).notNull(),
    recordedBy: text('recorded_by').notNull(),
    recordedById: text('recorded_by_id'),
    receiptNo: text('receipt_no').notNull(),
    note: text('note'),
    /** Set on the negative row a reversal writes; null on ordinary transactions. */
    reversalId: text('reversal_id').references((): AnyPgColumn => reversals.id),
    /** 1 = a savings balance brought over from paper records (and its reversal): no cash changed hands. */
    opening: integer('opening').notNull().default(0),
    createdSeq: integer('created_seq').generatedAlwaysAsIdentity(),
  },
  (t) => [index('savings_scope_idx').on(t.orgId, t.branchId)],
);

/** Cash book shown in the UI. Every row is mirrored by a balanced journal entry. */
export const ledgerEntries = pgTable(
  'ledger_entries',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id').notNull().references(() => organizations.id),
    branchId: text('branch_id').notNull().references(() => branches.id),
    entryDate: date('entry_date', { mode: 'string' }).notNull(),
    referenceNo: text('reference_no').notNull(),
    direction: text('direction').$type<'INFLOW' | 'OUTFLOW'>().notNull(),
    category: text('category')
      .$type<
        | 'LOAN_DISBURSEMENT'
        | 'LOAN_REPAYMENT_PRINCIPAL'
        | 'SERVICE_CHARGE_INCOME'
        | 'SAVINGS_DEPOSIT'
        | 'SAVINGS_WITHDRAWAL'
        | 'OPERATING_EXPENSE'
        | 'OTHER_INCOME'
      >()
      .notNull(),
    description: text('description').notNull(),
    amount: integer('amount').notNull(),
    memberId: text('member_id'),
    loanId: text('loan_id'),
    recordedBy: text('recorded_by').notNull(),
    recordedById: text('recorded_by_id'),
    /** Set on the negative rows a reversal writes; null on ordinary entries. */
    reversalId: text('reversal_id').references((): AnyPgColumn => reversals.id),
    createdSeq: integer('created_seq').generatedAlwaysAsIdentity(),
  },
  (t) => [index('ledger_scope_idx').on(t.orgId, t.branchId, t.entryDate)],
);

// ---------- Double-entry accounting ----------

export const accounts = pgTable(
  'accounts',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id').notNull().references(() => organizations.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    nameBn: text('name_bn').notNull(),
    type: text('type').$type<'ASSET' | 'LIABILITY' | 'EQUITY' | 'INCOME' | 'EXPENSE'>().notNull(),
  },
  (t) => [uniqueIndex('accounts_org_code_uq').on(t.orgId, t.code)],
);

/**
 * Reversals. Nothing posted is ever edited or deleted: a reversal writes negative rows (same category)
 * to the cash book and the source table, and a mirror-image journal entry, all dated the day it is made.
 */
export const reversals = pgTable(
  'reversals',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id').notNull().references(() => organizations.id),
    branchId: text('branch_id').notNull().references(() => branches.id),
    kind: text('kind').$type<'LOAN_COLLECTION' | 'SAVINGS' | 'LEDGER_ENTRY' | 'LOAN_DISBURSEMENT'>().notNull(),
    /** Receipt or voucher number of what was reversed. */
    originalReference: text('original_reference').notNull(),
    /** REV-xxxxx: the reference of the reversal's own cash-book and journal rows. */
    reversalReference: text('reversal_reference').notNull(),
    amount: integer('amount').notNull(),
    reason: text('reason').notNull(),
    memberId: text('member_id').references(() => members.id),
    loanId: text('loan_id').references(() => loans.id),
    originalDate: date('original_date', { mode: 'string' }).notNull(),
    originalRecordedById: text('original_recorded_by_id'),
    originalRecordedBy: text('original_recorded_by').notNull(),
    reversedById: text('reversed_by_id').notNull().references(() => users.id),
    reversedByName: text('reversed_by_name').notNull(),
    reversedAt: timestamp('reversed_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    createdSeq: integer('created_seq').generatedAlwaysAsIdentity(),
  },
  (t) => [
    // Each entry can be reversed once; concurrent attempts fail on this index.
    uniqueIndex('reversals_org_original_uq').on(t.orgId, t.originalReference),
    uniqueIndex('reversals_org_reference_uq').on(t.orgId, t.reversalReference),
    index('reversals_scope_idx').on(t.orgId, t.branchId),
    check('reversals_amount_positive', sql`${t.amount} > 0`),
    // Nobody reverses their own entry: enforced by the database as well as the API.
    check('reversals_not_own_entry', sql`${t.originalRecordedById} is null or ${t.originalRecordedById} <> ${t.reversedById}`),
  ],
);

/**
 * Day-end close of one branch: the cash count is reconciled with the books, and nothing can then be posted
 * to that branch dated on or before closeDate. Only the latest close can be reopened (by an admin).
 */
export const branchDayCloses = pgTable(
  'branch_day_closes',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id').notNull().references(() => organizations.id),
    branchId: text('branch_id').notNull().references(() => branches.id),
    /** First day this close covers (the day after the previous close); null for a branch's first close. */
    fromDate: date('from_date', { mode: 'string' }),
    closeDate: date('close_date', { mode: 'string' }).notNull(),
    /** Cash in hand per the journal, as of closeDate. */
    systemCash: integer('system_cash').notNull(),
    countedCash: integer('counted_cash').notNull(),
    /** countedCash − systemCash: positive = cash over, negative = cash short. */
    difference: integer('difference').notNull(),
    note: text('note'),
    status: text('status').$type<'CLOSED' | 'REOPENED'>().notNull(),
    closedById: text('closed_by_id').notNull().references(() => users.id),
    closedByName: text('closed_by_name').notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    reopenedById: text('reopened_by_id').references(() => users.id),
    reopenedByName: text('reopened_by_name'),
    reopenedAt: timestamp('reopened_at', { withTimezone: true, mode: 'date' }),
    reopenReason: text('reopen_reason'),
    createdSeq: integer('created_seq').generatedAlwaysAsIdentity(),
  },
  (t) => [
    uniqueIndex('day_closes_one_per_date_uq').on(t.branchId, t.closeDate).where(sql`${t.status} = 'CLOSED'`),
    index('day_closes_branch_idx').on(t.branchId, t.status, t.closeDate),
    check('day_closes_difference', sql`${t.difference} = ${t.countedCash} - ${t.systemCash}`),
    check('day_closes_counted_nonneg', sql`${t.countedCash} >= 0`),
    // A cash difference must be explained.
    check('day_closes_difference_explained', sql`${t.difference} = 0 or coalesce(length(${t.note}), 0) >= 10`),
  ],
);

/**
 * Month-end close of a whole organization. Final: it cannot be reopened. Corrections to a closed month are
 * posted in the current period (e.g. as reversals).
 */
export const monthCloses = pgTable(
  'month_closes',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id').notNull().references(() => organizations.id),
    /** YYYY-MM */
    month: text('month').notNull(),
    endDate: date('end_date', { mode: 'string' }).notNull(),
    closedById: text('closed_by_id').notNull().references(() => users.id),
    closedByName: text('closed_by_name').notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    /** Trial balance, income statement and branch cash at the close, frozen for the record. */
    snapshot: jsonb('snapshot').notNull(),
  },
  (t) => [uniqueIndex('month_closes_org_month_uq').on(t.orgId, t.month)],
);

/**
 * Fiscal year close: closing journal entries (one per branch, dated the year end) move every income and
 * expense balance into Accumulated Surplus (3200). Final, once per year, in order.
 */
export const fiscalYearCloses = pgTable(
  'fiscal_year_closes',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id').notNull().references(() => organizations.id),
    /** e.g. 2025-26 */
    label: text('label').notNull(),
    startDate: date('start_date', { mode: 'string' }).notNull(),
    endDate: date('end_date', { mode: 'string' }).notNull(),
    closedById: text('closed_by_id').notNull().references(() => users.id),
    closedByName: text('closed_by_name').notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    /** Income, expenses and surplus carried, per branch and in total. */
    snapshot: jsonb('snapshot').notNull(),
  },
  (t) => [uniqueIndex('fiscal_year_closes_org_end_uq').on(t.orgId, t.endDate)],
);

export const journalEntries = pgTable(
  'journal_entries',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id').notNull().references(() => organizations.id),
    branchId: text('branch_id').notNull().references(() => branches.id),
    entryDate: date('entry_date', { mode: 'string' }).notNull(),
    referenceNo: text('reference_no').notNull(),
    description: text('description').notNull(),
    sourceType: text('source_type').notNull(),
    sourceId: text('source_id'),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [index('journal_scope_idx').on(t.orgId, t.entryDate)],
);

export const journalLines = pgTable(
  'journal_lines',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    entryId: text('entry_id').notNull().references(() => journalEntries.id, { onDelete: 'cascade' }),
    accountId: text('account_id').notNull().references(() => accounts.id),
    debit: integer('debit').notNull().default(0),
    credit: integer('credit').notNull().default(0),
  },
  (t) => [
    index('journal_lines_entry_idx').on(t.entryId),
    index('journal_lines_account_idx').on(t.accountId),
    check('journal_line_one_side', sql`(${t.debit} >= 0 AND ${t.credit} >= 0) AND (${t.debit} = 0 OR ${t.credit} = 0)`),
  ],
);

// ---------- Platform ----------

export const auditLog = pgTable(
  'audit_log',
  {
    id: text('id').primaryKey(),
    at: timestamp('at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    orgId: text('org_id').notNull(),
    userId: text('user_id').notNull(),
    userName: text('user_name').notNull(),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    ip: text('ip').notNull(),
    details: jsonb('details').$type<Record<string, unknown>>(),
    seq: integer('seq').generatedAlwaysAsIdentity(),
  },
  (t) => [index('audit_org_idx').on(t.orgId, t.seq)],
);

export const idempotencyKeys = pgTable('idempotency_keys', {
  scopedKey: text('scoped_key').primaryKey(),
  /** sha256 of the request body: a reused key with a different body is refused. */
  requestHash: text('request_hash'),
  status: integer('status'),
  body: jsonb('body'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
});

export const counters = pgTable('counters', {
  key: text('key').primaryKey(),
  value: integer('value').notNull(),
});

/** Outbox of SMS notifications, written in the same transaction as the event that triggers them. */
export const smsOutbox = pgTable(
  'sms_outbox',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id').notNull().references(() => organizations.id),
    memberId: text('member_id').references(() => members.id),
    phone: text('phone').notNull(),
    kind: text('kind').$type<'RECEIPT' | 'REMINDER' | 'OVERDUE'>().notNull(),
    body: text('body').notNull(),
    status: text('status').$type<'PENDING' | 'SENDING' | 'SENT' | 'FAILED' | 'SKIPPED'>().notNull().default('PENDING'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    providerRef: text('provider_ref'),
    /** Prevents duplicate reminders, e.g. reminder:<loanId>:<dueDate>. */
    dedupeKey: text('dedupe_key').unique(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    sentAt: timestamp('sent_at', { withTimezone: true, mode: 'string' }),
    claimedAt: timestamp('claimed_at', { withTimezone: true, mode: 'string' }),
    seq: integer('seq').generatedAlwaysAsIdentity(),
  },
  (t) => [index('sms_outbox_status_idx').on(t.status, t.seq), index('sms_outbox_org_idx').on(t.orgId, t.seq)],
);

/** Feedback from staff during the pilot: a problem, something confusing, or a wish. Reviewed by an admin. */
export const feedback = pgTable(
  'feedback',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id').notNull().references(() => organizations.id),
    branchId: text('branch_id').notNull(),
    userId: text('user_id').notNull(),
    userName: text('user_name').notNull(),
    role: text('role').notNull(),
    kind: text('kind').$type<'PROBLEM' | 'CONFUSING' | 'WISH'>().notNull(),
    message: text('message').notNull(),
    /** The screen the person was on when they wrote it. */
    page: text('page').notNull(),
    status: text('status').$type<'NEW' | 'SEEN' | 'DONE'>().notNull().default('NEW'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    statusChangedAt: timestamp('status_changed_at', { withTimezone: true, mode: 'string' }),
    statusChangedBy: text('status_changed_by'),
    seq: integer('seq').generatedAlwaysAsIdentity(),
  },
  (t) => [
    index('feedback_org_idx').on(t.orgId, t.seq),
    check('feedback_kind', sql`${t.kind} in ('PROBLEM', 'CONFUSING', 'WISH')`),
    check('feedback_status', sql`${t.status} in ('NEW', 'SEEN', 'DONE')`),
  ],
);
