import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { disburseLoan, startTestServer, type TestApi } from './helpers.ts';

let api: TestApi;
let manager: string;
let admin: string;

before(async () => {
  api = await startTestServer();
  manager = await api.login('manager@progoti.org');
  admin = await api.login('admin@progoti.org');
});
after(() => api.close());

const post = (path: string, body: object) =>
  api.call(path, { method: 'POST', token: manager, body, headers: { 'Idempotency-Key': api.key() } });
/** Manager applies, admin approves and disburses. */
const lend = (body: object) => disburseLoan(api, body as Record<string, unknown>, { applicant: manager, approver: admin });

async function newMember(nid: string) {
  const r = await api.call('/api/members', {
    method: 'POST', token: manager,
    body: { samityId: 'sam-1', fullName: 'Test Member', fullNameBn: 'টেস্ট সদস্য', guardianName: 'Guardian', phone: '01700-000000', nid, address: 'Dhaka', occupation: 'Tailor', initialSavings: 1000 },
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.member;
}

describe('loans', () => {
  test('disbursement computes flat service charge and installments', async () => {
    const m = await newMember('1111111111111');
    const r = await lend({ memberId: m.id, productName: 'Jagoron', purpose: 'stock', principalAmount: 10000, interestRate: 12, installmentCount: 10, frequency: 'WEEKLY' });
    assert.equal(r.status, 201);
    const l = r.data.loan;
    assert.equal(l.serviceCharge, 1200);
    assert.equal(l.totalPayable, 11200);
    assert.equal(l.installmentAmount, 1120);
    assert.match(l.loanCode, /^LN-\d{4}-\d{4}$/);
  });

  test('partial payment does not count as a full installment; advance covers several (#14)', async () => {
    const m = await newMember('2222222222222');
    const l = (await lend({ memberId: m.id, productName: 'Product', purpose: 'purpose', principalAmount: 10000, interestRate: 12, installmentCount: 10, frequency: 'WEEKLY' })).data.loan;

    const p1 = await post(`/api/loans/${l.id}/collect`, { amount: 1 });
    assert.equal(p1.status, 201);
    assert.equal(p1.data.loan.paidInstallments, 0);
    assert.equal(p1.data.loan.nextDueDate, l.nextDueDate, 'due date unchanged by partial payment');
    assert.equal(p1.data.collection.installmentNo, 1);

    const p2 = await post(`/api/loans/${l.id}/collect`, { amount: 1120 * 3 - 1 });
    assert.equal(p2.data.loan.paidInstallments, 3);
    assert.equal(p2.data.collection.principalPortion + p2.data.collection.serviceChargePortion, 3359);
  });

  test('overpayment is rejected; full repayment completes the loan', async () => {
    const m = await newMember('3333333333333');
    const l = (await lend({ memberId: m.id, productName: 'Product', purpose: 'purpose', principalAmount: 5000, interestRate: 10, installmentCount: 5, frequency: 'MONTHLY' })).data.loan;
    assert.equal((await post(`/api/loans/${l.id}/collect`, { amount: l.totalPayable + 1 })).status, 400);
    const done = await post(`/api/loans/${l.id}/collect`, { amount: l.totalPayable });
    assert.equal(done.data.loan.status, 'COMPLETED');
    assert.equal(done.data.loan.paidInstallments, 5);
    assert.equal(done.data.member.activeLoanCount, 0);
    assert.equal((await post(`/api/loans/${l.id}/collect`, { amount: 1 })).status, 400);
  });

  test('suspended members cannot apply for a loan', async () => {
    const m = await newMember('4444444444444');
    await api.call(`/api/members/${m.id}`, { method: 'PATCH', token: manager, body: { status: 'SUSPENDED' } });
    const r = await lend({ memberId: m.id, productName: 'Product', purpose: 'purpose', principalAmount: 5000, interestRate: 10, installmentCount: 5, frequency: 'WEEKLY' });
    assert.equal(r.status, 400);
  });

  test('fractional amounts are rejected (integer taka)', async () => {
    const r = await post('/api/loans/loan-1/collect', { amount: 10.5 });
    assert.equal(r.status, 400);
  });

  test('overdue status is computed from due date', async () => {
    const r = await api.call('/api/loans?status=OVERDUE', { token: manager });
    assert.ok(r.data.loans.some((l: any) => l.id === 'loan-3'));
  });
});

describe('savings', () => {
  test('withdrawal respects balance and loan lien', async () => {
    const m = await newMember('5555555555555'); // savings 1000
    await lend({ memberId: m.id, productName: 'Product', purpose: 'purpose', principalAmount: 5000, interestRate: 0, installmentCount: 5, frequency: 'WEEKLY' });
    // lien = 10% of 5000 = 500 -> only 500 withdrawable
    assert.equal((await post('/api/savings/transaction', { memberId: m.id, type: 'WITHDRAWAL', amount: 501 })).status, 400);
    const ok = await post('/api/savings/transaction', { memberId: m.id, type: 'WITHDRAWAL', amount: 500 });
    assert.equal(ok.status, 201);
    assert.equal(ok.data.member.savingsBalance, 500);
  });

  test('receipt numbers are sequential and unique', async () => {
    const a = await post('/api/savings/transaction', { memberId: 'mem-1', type: 'DEPOSIT', amount: 10 });
    const b = await post('/api/savings/transaction', { memberId: 'mem-1', type: 'DEPOSIT', amount: 10 });
    const n = (s: string) => Number(s.split('-')[1]);
    assert.equal(n(b.data.transaction.receiptNo), n(a.data.transaction.receiptNo) + 1);
  });

  test('duplicate NID is rejected', async () => {
    const r = await api.call('/api/members', {
      method: 'POST', token: manager,
      body: { samityId: 'sam-1', fullName: 'Dup', fullNameBn: 'ডুপ', guardianName: 'Guardian', phone: '01700-000001', nid: '1988269451203', address: 'Dhaka', occupation: 'Tailor' },
    });
    assert.equal(r.status, 409);
  });
});

describe('dashboard', () => {
  test('monthly series is computed from the ledger (6 months, no hardcoded values)', async () => {
    const r = await api.call('/api/dashboard', { token: manager });
    assert.equal(r.status, 200);
    assert.equal(r.data.monthlySeries.length, 6);
    assert.ok(!r.data.monthlySeries.some((m: any) => m.disbursed === 120000 && m.collected === 88000));
  });
});
