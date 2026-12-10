import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { allocatePayment, buildDecliningSchedule, buildFlatSchedule, deriveLoanState, rowDue, unallocatePayment } from '../src/server/loans/schedule.ts';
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

describe('undoing payments (reversals)', () => {
  // Deterministic pseudo-random numbers so a failure is reproducible.
  function rng(seed: number) {
    return () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
  }

  test('undoing payments newest first restores every earlier state exactly (300 random loans)', () => {
    const rand = rng(42);
    for (let loanNo = 0; loanNo < 300; loanNo++) {
      const count = 3 + Math.floor(rand() * 20);
      const rows = loanNo % 2
        ? buildFlatSchedule({ principal: 5000 + Math.floor(rand() * 50000), serviceCharge: Math.floor(rand() * 6000), count, frequency: 'WEEKLY', firstDueDate: '2026-01-05' })
        : buildDecliningSchedule({ principal: 5000 + Math.floor(rand() * 50000), annualRate: 24, count, frequency: 'MONTHLY', firstDueDate: '2026-01-31' });
      const total = rows.reduce((s, r) => s + rowDue(r), 0);
      const snapshots: string[] = [JSON.stringify(rows)];
      const payments: Array<{ amount: number; principal: number; serviceCharge: number }> = [];
      let paid = 0;
      while (paid < total && payments.length < 40) {
        const amount = Math.min(total - paid, 1 + Math.floor(rand() * rowDue(rows[0]) * 2.5));
        const a = allocatePayment(rows, amount, `2026-02-${String(1 + (payments.length % 28)).padStart(2, '0')}`);
        payments.push({ amount, principal: a.principal, serviceCharge: a.serviceCharge });
        paid += amount;
        snapshots.push(JSON.stringify(rows));
      }
      for (let i = payments.length - 1; i >= 0; i--) {
        const u = unallocatePayment(rows, payments[i].amount);
        assert.equal(u.unallocated, 0);
        assert.equal(u.principal, payments[i].principal, `loan ${loanNo} payment ${i}: principal`);
        assert.equal(u.serviceCharge, payments[i].serviceCharge, `loan ${loanNo} payment ${i}: service charge`);
        assert.equal(JSON.stringify(rows), snapshots[i], `loan ${loanNo}: state after undoing payment ${i}`);
      }
    }
  });
});
