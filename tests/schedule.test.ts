import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { allocatePayment, buildFlatSchedule, deriveLoanState, rowDue } from '../src/server/loans/schedule.ts';
import { cashJournalLines } from '../src/server/accounting.ts';

describe('flat schedule', () => {
  test('totals are exact and the last installment absorbs rounding', () => {
    const rows = buildFlatSchedule({ principal: 10001, serviceCharge: 1201, count: 3, frequency: 'MONTHLY', firstDueDate: '2026-01-31' });
    assert.equal(rows.reduce((s, r) => s + r.principalDue, 0), 10001);
    assert.equal(rows.reduce((s, r) => s + r.serviceChargeDue, 0), 1201);
    assert.deepEqual(rows.map((r) => r.principalDue), [3333, 3333, 3335]);
    assert.deepEqual(rows.map((r) => r.dueDate), ['2026-01-31', '2026-03-03', '2026-03-31']);
  });

  test('weekly due dates step by 7 days', () => {
    const rows = buildFlatSchedule({ principal: 1000, serviceCharge: 0, count: 3, frequency: 'WEEKLY', firstDueDate: '2026-12-30' });
    assert.deepEqual(rows.map((r) => r.dueDate), ['2026-12-30', '2027-01-06', '2027-01-13']);
  });
});

describe('payment allocation', () => {
  const fresh = () => buildFlatSchedule({ principal: 1000, serviceCharge: 100, count: 4, frequency: 'WEEKLY', firstDueDate: '2026-01-07' });

  test('oldest installment first, service charge before principal', () => {
    const rows = fresh();
    const a = allocatePayment(rows, 30, '2026-01-07');
    assert.deepEqual(a.allocations, [{ installmentNo: 1, principal: 5, serviceCharge: 25 }]);
    assert.equal(rows[0].paidAt, null);
  });

  test('advance payment settles several installments', () => {
    const rows = fresh();
    const a = allocatePayment(rows, 275 * 2 + 10, '2026-01-07');
    assert.equal(a.allocations.length, 3);
    assert.equal(rows[0].paidAt, '2026-01-07');
    assert.equal(rows[1].paidAt, '2026-01-07');
    assert.equal(a.principal + a.serviceCharge, 560);
    assert.equal(a.unallocated, 0);
  });

  test('overpayment is reported as unallocated', () => {
    const rows = fresh();
    assert.equal(allocatePayment(rows, 2000, '2026-01-07').unallocated, 900);
  });
});

describe('loan state', () => {
  test('overdue when the earliest unsettled installment is past due', () => {
    const rows = buildFlatSchedule({ principal: 1000, serviceCharge: 100, count: 4, frequency: 'WEEKLY', firstDueDate: '2026-01-07' });
    allocatePayment(rows, rowDue(rows[0]), '2026-01-07');
    const s = deriveLoanState(rows, '2026-01-20');
    assert.equal(s.status, 'OVERDUE');
    assert.equal(s.nextDueDate, '2026-01-14');
    assert.equal(s.daysPastDue, 6);
    assert.equal(s.arrears, 275);
    assert.equal(s.paidInstallments, 1);
  });

  test('completed when everything is paid', () => {
    const rows = buildFlatSchedule({ principal: 1000, serviceCharge: 100, count: 2, frequency: 'WEEKLY', firstDueDate: '2026-01-07' });
    allocatePayment(rows, 1100, '2026-01-07');
    assert.equal(deriveLoanState(rows, '2030-01-01').status, 'COMPLETED');
  });
});

describe('cash journal lines', () => {
  test('a collection debits cash once and credits receivable + income', () => {
    const lines = cashJournalLines([
      { category: 'LOAN_REPAYMENT_PRINCIPAL', amount: 1000 },
      { category: 'SERVICE_CHARGE_INCOME', amount: 120 },
    ]);
    assert.deepEqual(lines, [{ code: '1010', debit: 1120 }, { code: '1200', credit: 1000 }, { code: '4100', credit: 120 }]);
  });
});
