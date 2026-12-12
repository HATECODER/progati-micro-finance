import type {
  AuthUser,
  Branch,
  BranchCloseStatus,
  DayClose,
  DayClosePreview,
  FiscalYearClose,
  FiscalYearPreview,
  MonthClose,
  MonthClosePreview,
  DashboardSummary,
  FeedbackItem,
  FeedbackKind,
  FeedbackStatus,
  LedgerEntry,
  Loan,
  LoanApplication,
  LoanApplicationStatus,
  Member,
  MemberPassbook,
  BalanceSheetReport,
  IncomeStatementReport,
  LoanSchedule,
  Organization,
  ParReport,
  PublicConfig,
  Reversal,
  ReversalPreview,
  Samity,
  TrialBalanceReport,
  SavingsTransaction,
  StaffUser,
  UserRole,
} from '../shared/types.ts';
import { useCallback, useState } from 'react';

const TOKEN_STORAGE_KEY = 'progoti_auth_token';

export interface PeriodCloseList {
  today: string;
  fiscalYearStartMonth: number;
  /** The next fiscal year to close. */
  nextFiscalYear: { endYear: number; label: string; startDate: string; endDate: string };
  branches: BranchCloseStatus[];
  dayCloses: DayClose[];
  monthCloses: MonthClose[];
  yearCloses: FiscalYearClose[];
}

export function getStoredToken(): string {
  return localStorage.getItem(TOKEN_STORAGE_KEY) || '';
}

export function setStoredToken(token: string): void {
  if (token) localStorage.setItem(TOKEN_STORAGE_KEY, token);
  else localStorage.removeItem(TOKEN_STORAGE_KEY);
}

/** Called when the server rejects the session (expired / revoked), so the app can show the login screen. */
let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null): void {
  onUnauthorized = fn;
}

export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

/**
 * One key per form submission: retries of the same submission reuse it (the server replays
 * the first result instead of posting twice); call rotate() after a successful submit.
 */
export function useIdempotencyKey(): [string, () => void] {
  const [key, setKey] = useState(newIdempotencyKey);
  const rotate = useCallback(() => setKey(newIdempotencyKey()), []);
  return [key, rotate];
}

/** An HTTP error response from the API (network failures reject with TypeError instead). */
export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Long enough for a sleeping free server to wake up (30-60 s) on a slow connection. */
export const SUBMIT_TIMEOUT_MS = 45_000;

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options?.headers as Record<string, string> | undefined),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const response = await fetch(path, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 && token && !path.startsWith('/api/public/')) {
    setStoredToken('');
    onUnauthorized?.();
  }
  if (!response.ok) {
    throw new ApiError(data.error || `Request failed (${response.status})`, response.status);
  }
  return data as T;
}

export type Frequency = 'WEEKLY' | 'MONTHLY';
export type InterestMethod = 'FLAT' | 'DECLINING';

export interface LoanProduct {
  id: string;
  name: string;
  nameBn: string;
  interestMethod: InterestMethod;
  interestRate: number;
  frequency: Frequency;
  defaultInstallments: number;
  minAmount: number;
  maxAmount: number;
  maxInstallments: number;
  active: boolean;
  typicalEffectiveRate: number;
}

export type LoanProductPayload = Omit<LoanProduct, 'id' | 'active' | 'typicalEffectiveRate'>;

export interface BranchPayload {
  name: string;
  nameBn: string;
  district: string;
  /** Cash in hand when the branch starts using Progoti. */
  openingCash: number;
}

export interface SetupPayload {
  setupCode: string;
  organization: { name: string; nameBn: string; shortCode: string; registrationNo: string; address: string; phone: string };
  branch: BranchPayload;
  admin: { name: string; nameBn: string; email: string; password: string };
}

export interface LoanTerms {
  productId?: string;
  productName?: string;
  interestMethod?: InterestMethod;
  interestRate?: number;
  frequency?: Frequency;
  principalAmount: number;
  installmentCount: number;
}

export interface LoanPreview {
  method: InterestMethod;
  rate: number;
  frequency: Frequency;
  productName: string;
  serviceCharge: number;
  totalPayable: number;
  installmentAmount: number;
  effectiveRate: number;
  warnings: string[];
  installments: Array<{ installmentNo: number; dueDate: string; principalDue: number; serviceChargeDue: number }>;
}

export interface CollectionSheetLoan {
  id: string;
  loanCode: string;
  productName: string;
  installmentAmount: number;
  status: string;
  nextDueDate: string;
  outstanding: number;
  dueNow: number;
  arrears: number;
}

export interface CollectionSheet {
  samity: Samity;
  branch: { id: string; name: string; nameBn: string } | null;
  date: string;
  rows: Array<{ member: Member; loans: CollectionSheetLoan[] }>;
  totals: { members: number; borrowers: number; dueNow: number; arrears: number; savings: number };
}

export interface CollectionEntry {
  memberId: string;
  loanId?: string;
  loanAmount?: number;
  savingsAmount?: number;
}

export interface CollectionSubmitResult {
  receipts: Array<{ memberId: string; kind: 'LOAN' | 'SAVINGS'; receiptNo: string; amount: number }>;
  total: number;
}

export interface Receipt {
  kind: 'LOAN' | 'SAVINGS';
  receiptNo: string;
  date: string;
  amount: number;
  collectedBy: string;
  org: { name: string; nameBn: string; address: string; phone: string; registrationNo: string };
  member: { memberCode: string; fullName: string; fullNameBn: string; samityName: string; samityNameBn: string } | null;
  loan?: {
    loanCode: string;
    productName: string;
    installmentNo: number;
    principalPortion: number;
    serviceChargePortion: number;
    outstandingAfter: number;
  };
  savings?: { type: 'DEPOSIT' | 'WITHDRAWAL'; balanceAfter: number; note?: string | null };
  /** Present when the receipt was cancelled by a reversal. */
  reversal?: { reversalNo: string; reason: string; date: string };
}

export interface MisRow {
  branch: string;
  branchBn: string;
  members: number;
  activeMembers: number;
  femaleMembers: number;
  newMembers: number;
  borrowers: number;
  loansDisbursed: number;
  amountDisbursed: number;
  collectedInPeriod: number;
  dueInPeriod: number;
  paidOnTime: number;
  otrPercent: number | null;
  cumulativeRecoveryPercent: number | null;
  principalOutstanding: number;
  arrears: number;
  par30Percent: number;
  savingsBalance: number;
  savingsDeposits: number;
  savingsWithdrawals: number;
}

export interface MisReport {
  from: string;
  to: string;
  rows: MisRow[];
  total?: MisRow;
  notes?: string[];
}

export interface SmsMessage {
  id: string;
  kind: string;
  phone: string;
  body: string;
  status: 'PENDING' | 'SENDING' | 'SENT' | 'FAILED' | 'SKIPPED';
  attempts: number;
  lastError: string | null;
  createdAt: string;
  sentAt: string | null;
}

export interface SessionPayload {
  token?: string;
  user: AuthUser;
  org: Organization;
  branches: Branch[];
  samities: Samity[];
}

export const api = {
  getConfig: () => request<PublicConfig>('/api/public/config'),
  login: async (payload: { email: string; password: string }) => {
    const res = await request<SessionPayload & { token: string }>('/api/public/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    setStoredToken(res.token);
    return res;
  },
  logout: async () => {
    try {
      await request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
    } finally {
      setStoredToken('');
    }
  },
  getMe: () => request<SessionPayload>('/api/me'),
  getDashboard: () => request<DashboardSummary>('/api/dashboard'),
  getMembers: (params?: { samityId?: string; status?: string; search?: string }) => {
    const q = new URLSearchParams();
    if (params?.samityId) q.set('samityId', params.samityId);
    if (params?.status) q.set('status', params.status);
    if (params?.search) q.set('search', params.search);
    const qs = q.toString();
    return request<{ members: Member[] }>(`/api/members${qs ? `?${qs}` : ''}`);
  },
  createMember: (payload: {
    samityId: string;
    fullName: string;
    fullNameBn: string;
    guardianName: string;
    phone: string;
    nid: string;
    address: string;
    occupation: string;
    gender?: 'F' | 'M' | 'O';
    smsOptIn?: boolean;
    initialSavings?: number;
    /** initialSavings is a balance brought over from paper records, not cash received today (managers and admins). */
    savingsFromRecords?: boolean;
  }) =>
    request<{ member: Member }>('/api/members', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateMemberStatus: (id: string, status: Member['status']) =>
    request<{ member: Member }>(`/api/members/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),
  updateMember: (id: string, patch: { status?: Member['status']; phone?: string; address?: string; occupation?: string; gender?: 'F' | 'M' | 'O'; smsOptIn?: boolean }) =>
    request<{ member: Member }>(`/api/members/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  getLoans: (params?: { status?: string; samityId?: string; search?: string }) => {
    const q = new URLSearchParams();
    if (params?.status) q.set('status', params.status);
    if (params?.samityId) q.set('samityId', params.samityId);
    if (params?.search) q.set('search', params.search);
    const qs = q.toString();
    return request<{ loans: Loan[] }>(`/api/loans${qs ? `?${qs}` : ''}`);
  },
  // ---------- Loan applications: apply → approve (someone else) → disburse ----------
  listLoanApplications: (status?: LoanApplicationStatus) =>
    request<{ applications: LoanApplication[] }>(`/api/loan-applications${status ? `?status=${status}` : ''}`),
  applyForLoan: (payload: LoanTerms & { memberId: string; purpose: string }) =>
    request<{ application: LoanApplication; warnings: string[] }>('/api/loan-applications', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  approveLoanApplication: (id: string, note?: string) =>
    request<{ application: LoanApplication; warnings: string[] }>(`/api/loan-applications/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      body: JSON.stringify(note ? { note } : {}),
    }),
  rejectLoanApplication: (id: string, note: string) =>
    request<{ application: LoanApplication }>(`/api/loan-applications/${encodeURIComponent(id)}/reject`, {
      method: 'POST',
      body: JSON.stringify({ note }),
    }),
  cancelLoanApplication: (id: string, note?: string) =>
    request<{ application: LoanApplication }>(`/api/loan-applications/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      body: JSON.stringify(note ? { note } : {}),
    }),
  disburseLoanApplication: (id: string, idempotencyKey: string) =>
    request<{ loan: Loan; application: LoanApplication; warnings: string[] }>(`/api/loan-applications/${encodeURIComponent(id)}/disburse`, {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
    }),
  collectInstallment: (loanId: string, payload: { amount: number; note?: string }, idempotencyKey: string) =>
    request<{ loan: Loan; member?: Member; collection: { receiptNo: string; installmentNo: number } }>(
      `/api/loans/${encodeURIComponent(loanId)}/collect`,
      {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(payload),
      },
    ),
  getSavings: () =>
    request<{
      transactions: SavingsTransaction[];
      summary: { totalBalance: number; totalDeposits: number; totalWithdrawals: number };
    }>('/api/savings'),
  createSavingsTx: (payload: {
    memberId: string;
    type: 'DEPOSIT' | 'WITHDRAWAL';
    amount: number;
    note?: string;
  }, idempotencyKey: string) =>
    request<{ transaction: SavingsTransaction; member: Member }>('/api/savings/transaction', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(payload),
    }),
  getLedger: (params?: { direction?: string; category?: string; search?: string }) => {
    const q = new URLSearchParams();
    if (params?.direction) q.set('direction', params.direction);
    if (params?.category) q.set('category', params.category);
    if (params?.search) q.set('search', params.search);
    const qs = q.toString();
    return request<{
      entries: LedgerEntry[];
      totals: { totalInflow: number; totalOutflow: number; netBalance: number };
    }>(`/api/ledger${qs ? `?${qs}` : ''}`);
  },
  createLedgerEntry: (payload: {
    branchId: string;
    direction: 'INFLOW' | 'OUTFLOW';
    category: 'OPERATING_EXPENSE' | 'OTHER_INCOME';
    description: string;
    amount: number;
  }, idempotencyKey: string) =>
    request<{ entry: LedgerEntry }>('/api/ledger/entry', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(payload),
    }),
  createSamity: (payload: {
    branchId: string;
    name: string;
    nameBn: string;
    meetingDay: string;
    fieldOfficerName: string;
    village: string;
  }) =>
    request<{ samity: Samity }>('/api/org/samities', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getLoanProducts: () => request<{ products: LoanProduct[] }>('/api/loan-products'),
  /** A loan disbursed on paper that is still being repaid (no cash moves). Managers and admins. */
  createExistingLoan: (
    payload: LoanTerms & { memberId: string; purpose: string; disbursedAt: string; amountRepaid: number },
    idempotencyKey: string,
  ) =>
    request<{ loan: Loan; arrears: number; warnings: string[] }>('/api/loans/existing', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(payload),
    }),
  previewLoan: (terms: LoanTerms) =>
    request<LoanPreview>('/api/loans/preview', { method: 'POST', body: JSON.stringify(terms) }),
  getCollectionSheet: (samityId: string, date?: string) => {
    const q = new URLSearchParams({ samityId });
    if (date) q.set('date', date);
    return request<CollectionSheet>(`/api/collection-sheet?${q}`);
  },
  /**
   * Gives up after SUBMIT_TIMEOUT_MS on a weak connection, so the sheet can be kept offline and
   * sent again later. Safe: the idempotency key makes the server record it only once.
   */
  submitCollectionSheet: (payload: { samityId: string; entries: CollectionEntry[] }, idempotencyKey: string) =>
    request<CollectionSubmitResult>('/api/collection-sheet/submit', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(payload),
      signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(SUBMIT_TIMEOUT_MS) : undefined,
    }),
  getReceipt: (receiptNo: string) => request<Receipt>(`/api/receipts/${encodeURIComponent(receiptNo)}`),
  getMisReport: (from?: string, to?: string) => {
    const q = new URLSearchParams();
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    const qs = q.toString();
    return request<MisReport>(`/api/reports/mis${qs ? `?${qs}` : ''}`);
  },
  getSmsOutbox: (limit = 100) => request<{ messages: SmsMessage[] }>(`/api/sms/outbox?limit=${limit}`),
  getMemberPassbook: (memberId: string) => request<MemberPassbook>(`/api/members/${encodeURIComponent(memberId)}/passbook`),
  getLoanSchedule: (loanId: string) => request<LoanSchedule>(`/api/loans/${encodeURIComponent(loanId)}/schedule`),
  getParReport: () => request<ParReport>('/api/reports/par'),
  getTrialBalance: (asOf?: string) =>
    request<TrialBalanceReport>(`/api/reports/trial-balance${asOf ? `?asOf=${encodeURIComponent(asOf)}` : ''}`),
  getIncomeStatement: (from?: string, to?: string) => {
    const q = new URLSearchParams();
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    const qs = q.toString();
    return request<IncomeStatementReport>(`/api/reports/income-statement${qs ? `?${qs}` : ''}`);
  },
  getBalanceSheet: (asOf?: string) =>
    request<BalanceSheetReport>(`/api/reports/balance-sheet${asOf ? `?asOf=${encodeURIComponent(asOf)}` : ''}`),

  // ---------- Reversals ----------
  previewReversal: (referenceNo: string) =>
    request<{ preview: ReversalPreview }>(`/api/reversals/preview?referenceNo=${encodeURIComponent(referenceNo)}`),
  reverseEntry: (payload: { referenceNo: string; reason: string }, idempotencyKey: string) =>
    request<{ reversal: Reversal; outstandingAfter?: number; balanceAfter?: number }>('/api/reversals', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(payload),
    }),
  listReversals: () => request<{ reversals: Reversal[] }>('/api/reversals'),

  // ---------- First-time setup ----------
  runSetup: (payload: SetupPayload) => request<{ ok: boolean; email: string }>('/api/public/setup', { method: 'POST', body: JSON.stringify(payload) }),

  // ---------- Feedback from staff ----------
  sendFeedback: (payload: { kind: FeedbackKind; message: string; page: string }) =>
    request<{ feedback: FeedbackItem }>('/api/feedback', { method: 'POST', body: JSON.stringify(payload) }),
  getFeedback: () => request<{ feedback: FeedbackItem[] }>('/api/feedback'),
  setFeedbackStatus: (id: string, status: FeedbackStatus) =>
    request<{ feedback: FeedbackItem }>(`/api/feedback/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status }) }),

  // ---------- Branches and loan products (admin) ----------
  createBranch: (payload: BranchPayload) => request<{ branch: Branch }>('/api/org/branches', { method: 'POST', body: JSON.stringify(payload) }),
  setPaperEntry: (branchId: string, open: boolean) =>
    request<{ branch: Branch }>(`/api/org/branches/${encodeURIComponent(branchId)}/paper-entry`, { method: 'PATCH', body: JSON.stringify({ open }) }),
  createLoanProduct: (payload: LoanProductPayload) =>
    request<{ product: LoanProduct }>('/api/loan-products', { method: 'POST', body: JSON.stringify(payload) }),
  updateLoanProduct: (id: string, changes: Partial<LoanProductPayload> & { active?: boolean }) =>
    request<{ product: LoanProduct }>(`/api/loan-products/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(changes) }),

  // ---------- Organization settings ----------
  updateOrgSettings: (payload: { managerApprovalLimit: number }) =>
    request<{ org: Organization }>('/api/org/settings', { method: 'PATCH', body: JSON.stringify(payload) }),

  // ---------- Day-end and month-end close ----------
  listPeriodCloses: () =>
    request<PeriodCloseList>('/api/period-closes'),
  previewDayClose: (branchId: string, date: string) =>
    request<{ preview: DayClosePreview }>(`/api/period-closes/day/preview?branchId=${encodeURIComponent(branchId)}&date=${encodeURIComponent(date)}`),
  closeDay: (payload: { branchId: string; closeDate: string; countedCash: number; note?: string }) =>
    request<{ dayClose: DayClose }>('/api/period-closes/day', { method: 'POST', body: JSON.stringify(payload) }),
  reopenDay: (id: string, reason: string) =>
    request<{ dayClose: DayClose }>(`/api/period-closes/day/${encodeURIComponent(id)}/reopen`, { method: 'POST', body: JSON.stringify({ reason }) }),
  previewMonthClose: (month: string) =>
    request<{ preview: MonthClosePreview }>(`/api/period-closes/month/preview?month=${encodeURIComponent(month)}`),
  closeMonth: (month: string) =>
    request<{ monthClose: MonthClose }>('/api/period-closes/month', { method: 'POST', body: JSON.stringify({ month }) }),
  previewYearClose: (endYear: number) => request<{ preview: FiscalYearPreview }>(`/api/period-closes/year/preview?endYear=${endYear}`),
  closeYear: (endYear: number) =>
    request<{ yearClose: FiscalYearClose }>('/api/period-closes/year', { method: 'POST', body: JSON.stringify({ endYear }) }),

  // ---------- Staff accounts ----------
  changePassword: (payload: { currentPassword: string; newPassword: string }) =>
    request<{ ok: boolean; user: AuthUser }>('/api/auth/change-password', { method: 'POST', body: JSON.stringify(payload) }),
  listUsers: () => request<{ users: StaffUser[] }>('/api/users'),
  createUser: (payload: { name: string; nameBn: string; email: string; role: UserRole; branchId: string }) =>
    request<{ user: StaffUser; temporaryPassword: string }>('/api/users', { method: 'POST', body: JSON.stringify(payload) }),
  updateUser: (id: string, changes: Partial<{ name: string; nameBn: string; role: UserRole; branchId: string; active: boolean }>) =>
    request<{ user: StaffUser }>(`/api/users/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(changes) }),
  resetUserPassword: (id: string) =>
    request<{ temporaryPassword: string }>(`/api/users/${encodeURIComponent(id)}/reset-password`, { method: 'POST' }),
};
