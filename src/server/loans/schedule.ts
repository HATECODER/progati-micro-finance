import type { InstallmentFrequency, LoanStatus } from '../../shared/types.ts';
import { addIntervals, daysBetween } from '../finance.ts';

export interface ScheduleRow {
  installmentNo: number;
  dueDate: string;
  principalDue: number;
  serviceChargeDue: number;
  principalPaid: number;
  serviceChargePaid: number;
  paidAt: string | null;
}

export const rowDue = (r: ScheduleRow) => r.principalDue + r.serviceChargeDue;
export const rowPaid = (r: ScheduleRow) => r.principalPaid + r.serviceChargePaid;
export const rowOwed = (r: ScheduleRow) => rowDue(r) - rowPaid(r);
export const rowSettled = (r: ScheduleRow) => rowOwed(r) === 0;

/**
 * Flat-rate schedule: principal and service charge are spread evenly; the last
 * installment absorbs the rounding remainder so the totals are exact.
 */
export function buildFlatSchedule(input: {
  principal: number;
  serviceCharge: number;
  count: number;
  frequency: InstallmentFrequency;
  firstDueDate: string;
}): ScheduleRow[] {
  const { principal, serviceCharge, count, frequency, firstDueDate } = input;
  const p = Math.floor(principal / count);
  const s = Math.floor(serviceCharge / count);
  return Array.from({ length: count }, (_, i) => {
    const last = i === count - 1;
    return {
      installmentNo: i + 1,
      dueDate: addIntervals(firstDueDate, frequency, i),
      principalDue: last ? principal - p * (count - 1) : p,
      serviceChargeDue: last ? serviceCharge - s * (count - 1) : s,
      principalPaid: 0,
      serviceChargePaid: 0,
      paidAt: null,
    };
  });
}

export interface Allocation {
  installmentNo: number;
  principal: number;
  serviceCharge: number;
}

/**
 * Apply a payment to the oldest unsettled installments first. Within each installment the
 * service charge is settled before principal. Mutates `rows`; returns what changed.
 */
export function allocatePayment(rows: ScheduleRow[], amount: number, paidAt: string) {
  let remaining = amount;
  const allocations: Allocation[] = [];
  for (const r of [...rows].sort((a, b) => a.installmentNo - b.installmentNo)) {
    if (remaining <= 0) break;
    if (rowSettled(r)) continue;
    const sc = Math.min(r.serviceChargeDue - r.serviceChargePaid, remaining);
    remaining -= sc;
    const pr = Math.min(r.principalDue - r.principalPaid, remaining);
    remaining -= pr;
    if (sc === 0 && pr === 0) continue;
    r.serviceChargePaid += sc;
    r.principalPaid += pr;
    if (rowSettled(r)) r.paidAt = paidAt;
    allocations.push({ installmentNo: r.installmentNo, principal: pr, serviceCharge: sc });
  }
  return {
    allocations,
    principal: allocations.reduce((s, a) => s + a.principal, 0),
    serviceCharge: allocations.reduce((s, a) => s + a.serviceCharge, 0),
    unallocated: remaining,
  };
}

/**
 * Undo the most recent payment of `amount`: the exact inverse of allocatePayment. allocatePayment
 * fills installments oldest first, service charge before principal; so the last money in sits in the
 * latest touched installment, principal before service charge. Removing in that order restores the
 * schedule exactly as it was, provided no later payment was made (the caller enforces that).
 */
export function unallocatePayment(rows: ScheduleRow[], amount: number) {
  let remaining = amount;
  const allocations: Allocation[] = [];
  for (const r of [...rows].sort((a, b) => b.installmentNo - a.installmentNo)) {
    if (remaining <= 0) break;
    const pr = Math.min(r.principalPaid, remaining);
    remaining -= pr;
    const sc = Math.min(r.serviceChargePaid, remaining);
    remaining -= sc;
    if (sc === 0 && pr === 0) continue;
    r.principalPaid -= pr;
    r.serviceChargePaid -= sc;
    if (!rowSettled(r)) r.paidAt = null;
    allocations.push({ installmentNo: r.installmentNo, principal: pr, serviceCharge: sc });
  }
  return {
    allocations: allocations.reverse(),
    principal: allocations.reduce((s, a) => s + a.principal, 0),
    serviceCharge: allocations.reduce((s, a) => s + a.serviceCharge, 0),
    unallocated: remaining,
  };
}

export interface LoanState {
  paidAmount: number;
  principalPaid: number;
  serviceChargePaid: number;
  paidInstallments: number;
  nextDueDate: string;
  status: LoanStatus;
  /** Amount due on installments whose due date has passed but are unpaid. */
  arrears: number;
  daysPastDue: number;
}

export function deriveLoanState(rows: ScheduleRow[], today: string): LoanState {
  const sorted = [...rows].sort((a, b) => a.installmentNo - b.installmentNo);
  const firstOpen = sorted.find((r) => !rowSettled(r));
  const overdue = !!firstOpen && firstOpen.dueDate < today;
  return {
    paidAmount: sorted.reduce((s, r) => s + rowPaid(r), 0),
    principalPaid: sorted.reduce((s, r) => s + r.principalPaid, 0),
    serviceChargePaid: sorted.reduce((s, r) => s + r.serviceChargePaid, 0),
    paidInstallments: sorted.filter(rowSettled).length,
    nextDueDate: firstOpen ? firstOpen.dueDate : sorted[sorted.length - 1].dueDate,
    status: !firstOpen ? 'COMPLETED' : overdue ? 'OVERDUE' : 'ACTIVE',
    arrears: sorted.filter((r) => r.dueDate < today).reduce((s, r) => s + rowOwed(r), 0),
    daysPastDue: overdue ? daysBetween(firstOpen.dueDate, today) : 0,
  };
}

export const periodsPerYear = (f: InstallmentFrequency) => (f === 'WEEKLY' ? 52 : 12);

/**
 * Declining-balance (equal-installment / annuity) schedule. `annualRate` is % per annum on the
 * reducing balance; interest each period = balance × rate / periods-per-year. The installment is
 * rounded up to whole taka; the final installment clears the remaining balance.
 */
export function buildDecliningSchedule(input: {
  principal: number;
  annualRate: number;
  count: number;
  frequency: InstallmentFrequency;
  firstDueDate: string;
}): ScheduleRow[] {
  const { principal, annualRate, count, frequency, firstDueDate } = input;
  const i = annualRate / 100 / periodsPerYear(frequency);
  const installment = i === 0 ? Math.ceil(principal / count) : Math.ceil((principal * i) / (1 - (1 + i) ** -count));
  let balance = principal;
  const rows: ScheduleRow[] = [];
  for (let k = 0; k < count; k++) {
    const interest = Math.round(balance * i);
    const last = k === count - 1;
    const principalPart = last ? balance : Math.min(balance, Math.max(0, installment - interest));
    balance -= principalPart;
    rows.push({
      installmentNo: k + 1,
      dueDate: addIntervals(firstDueDate, frequency, k),
      principalDue: principalPart,
      serviceChargeDue: interest,
      principalPaid: 0,
      serviceChargePaid: 0,
      paidAt: null,
    });
  }
  return rows;
}

/**
 * Effective annual rate (nominal APR, % p.a., reducing-balance equivalent) of a schedule:
 * the periodic IRR of [-principal, installment₁ … installmentₙ] × periods per year.
 * Lets a flat-rate loan be compared with a declining-balance cap.
 */
export function effectiveAnnualRate(principal: number, rows: ScheduleRow[], frequency: InstallmentFrequency): number {
  const flows = [...rows].sort((a, b) => a.installmentNo - b.installmentNo).map(rowDue);
  const npv = (r: number) => flows.reduce((s, cf, k) => s + cf / (1 + r) ** (k + 1), -principal);
  if (npv(0) <= 0) return 0;
  let lo = 0;
  let hi = 1; // 100% per period is far above any real loan
  for (let iter = 0; iter < 200; iter++) {
    const mid = (lo + hi) / 2;
    if (npv(mid) > 0) lo = mid;
    else hi = mid;
  }
  return Math.round(((lo + hi) / 2) * periodsPerYear(frequency) * 100 * 100) / 100;
}

export interface LoanTerms {
  method: 'FLAT' | 'DECLINING';
  principal: number;
  /** FLAT: % of principal over the term. DECLINING: % per annum. */
  rate: number;
  count: number;
  frequency: InstallmentFrequency;
  firstDueDate: string;
}

/** Build the schedule for either method and summarise it. */
export function buildSchedule(terms: LoanTerms) {
  const rows =
    terms.method === 'DECLINING'
      ? buildDecliningSchedule({ principal: terms.principal, annualRate: terms.rate, count: terms.count, frequency: terms.frequency, firstDueDate: terms.firstDueDate })
      : buildFlatSchedule({ principal: terms.principal, serviceCharge: Math.round((terms.principal * terms.rate) / 100), count: terms.count, frequency: terms.frequency, firstDueDate: terms.firstDueDate });
  const serviceCharge = rows.reduce((s, r) => s + r.serviceChargeDue, 0);
  return {
    rows,
    serviceCharge,
    totalPayable: terms.principal + serviceCharge,
    installmentAmount: rowDue(rows[0]),
    effectiveRate: effectiveAnnualRate(terms.principal, rows, terms.frequency),
  };
}
