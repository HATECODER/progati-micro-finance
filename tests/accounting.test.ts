import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { disburseLoan, startTestServer, type TestApi } from './helpers.ts';

let api: TestApi;
let admin: string; // ADMIN org-progoti (sees both branches)
let manager: string;
let field: string;

before(async () => {
  api = await startTestServer();
  admin = await api.login('admin@progoti.org');
  manager = await api.login('manager@progoti.org');
  field = await api.login('field@progoti.org');
});
after(() => api.close());

const post = (path: string, body: object, token = manager) =>
  api.call(path, { method: 'POST', token, body, headers: { 'Idempotency-Key': api.key() } });

async function assertBooksReconcile(token: string) {
  const tb = await api.call('/api/reports/trial-balance', { token });
  assert.equal(tb.status, 200);
  assert.ok(tb.data.balanced, `trial balance off: ${tb.data.totalDebit} vs ${tb.data.totalCredit}`);

  const bs = await api.call('/api/reports/balance-sheet', { token });
  assert.ok(bs.data.balanced, 'balance sheet must balance');

  // Sub-ledgers reconcile with the general ledger.
  const loans = (await api.call('/api/loans', { token })).data.loans;
  const members = (await api.call('/api/members', { token })).data.members;
  const sched = await Promise.all(loans.map((l: any) => api.call(`/api/loans/${l.id}/schedule`, { token })));
  const principalOutstanding = sched.reduce((s, r) => s + r.data.loan.principalAmount - r.data.summary.principalPaid, 0);
  const savings = members.reduce((s: number, m: any) => s + m.savingsBalance, 0);
  const acct = (code: string) => bs.data.assets.concat(bs.data.liabilities).find((a: any) => a.code === code).amount;
  assert.equal(acct('1200'), principalOutstanding, 'loans receivable = sum of principal outstanding');
  assert.equal(acct('2100'), savings, 'savings liability = sum of member savings');
}

describe('double-entry accounting', () => {
  test('seeded books balance and reconcile', async () => {
    await assertBooksReconcile(admin);
    await assertBooksReconcile(manager);
  });

  test('books still reconcile after every kind of transaction', async () => {
    const m = await api.call('/api/members', {
      method: 'POST', token: manager,
      body: { samityId: 'sam-1', fullName: 'Ledger Test', fullNameBn: 'লেজার টেস্ট', guardianName: 'Guardian', phone: '01700-111111', nid: '9999999999001', address: 'Dhaka', occupation: 'Trader', initialSavings: 2000 },
    });
    assert.equal(m.status, 201);
    const loan = (await disburseLoan(api, { memberId: m.data.member.id, productName: 'Product', purpose: 'purpose', principalAmount: 12345, interestRate: 12.5, installmentCount: 7, frequency: 'WEEKLY' }, { applicant: manager, approver: admin })).data.loan;
    assert.equal((await post(`/api/loans/${loan.id}/collect`, { amount: 777 })).status, 201);
    assert.equal((await post(`/api/loans/${loan.id}/collect`, { amount: 5000 })).status, 201);
    assert.equal((await post('/api/savings/transaction', { memberId: m.data.member.id, type: 'DEPOSIT', amount: 300 })).status, 201);
    assert.equal((await post('/api/savings/transaction', { memberId: 'mem-4', type: 'WITHDRAWAL', amount: 100 })).status, 201);
    assert.equal((await post('/api/ledger/entry', { branchId: 'br-mirpur', category: 'OPERATING_EXPENSE', description: 'Stationery', amount: 450 })).status, 201);
    assert.equal((await post('/api/ledger/entry', { branchId: 'br-mirpur', category: 'OTHER_INCOME', description: 'Form fees', amount: 200 })).status, 201);
    await assertBooksReconcile(admin);
    await assertBooksReconcile(manager);
  });

  test('income statement reflects service charge and expenses for the period', async () => {
    const is = await api.call('/api/reports/income-statement', { token: manager });
    assert.equal(is.status, 200);
    const sc = is.data.income.find((a: any) => a.code === '4100').amount;
    const exp = is.data.expenses.find((a: any) => a.code === '5100').amount;
    assert.ok(sc > 0 && exp >= 450);
    assert.equal(is.data.netSurplus, is.data.totalIncome - is.data.totalExpenses);
  });

  test('accounting reports are restricted to admin/manager/accountant', async () => {
    assert.equal((await api.call('/api/reports/trial-balance', { token: field })).status, 403);
    assert.equal((await api.call('/api/reports/balance-sheet?asOf=bogus', { token: manager })).status, 400);
  });
});

describe('repayment schedule & PAR', () => {
  test('schedule endpoint returns installments that sum to the loan total', async () => {
    const r = await api.call('/api/loans/loan-1/schedule', { token: manager });
    assert.equal(r.status, 200);
    assert.equal(r.data.installments.length, 40);
    assert.equal(r.data.installments.reduce((s: number, i: any) => s + i.totalDue, 0), r.data.loan.totalPayable);
    assert.equal(r.data.installments.filter((i: any) => i.status === 'PAID').length, 20);
  });

  test('PAR report ages overdue loans and computes provisioning', async () => {
    const r = await api.call('/api/reports/par', { token: field });
    assert.equal(r.status, 200);
    const late = r.data.loans.find((l: any) => l.id === 'loan-3');
    assert.ok(late, 'loan-3 is 7 days overdue');
    assert.equal(late.daysPastDue, 7);
    assert.equal(late.bucket, '1-30');
    assert.ok(late.arrears > 0);
    const sumBuckets = r.data.buckets.reduce((s: number, b: any) => s + b.principalOutstanding, 0);
    assert.equal(sumBuckets, r.data.totalPrincipalOutstanding);
    assert.ok(r.data.par1 > 0 && r.data.par30 === 0);
  });

  test('concurrent collections on one loan are serialised correctly', async () => {
    const before = (await api.call('/api/loans/loan-2/schedule', { token: manager })).data.loan.paidAmount;
    const results = await Promise.all(Array.from({ length: 8 }, () => post('/api/loans/loan-2/collect', { amount: 100 })));
    assert.ok(results.every((r) => r.status === 201));
    const after = (await api.call('/api/loans/loan-2/schedule', { token: manager })).data;
    assert.equal(after.loan.paidAmount, before + 800);
    assert.equal(after.installments.reduce((s: number, i: any) => s + i.totalPaid, 0), after.loan.paidAmount);
    const receipts = new Set(results.map((r) => r.data.collection.receiptNo));
    assert.equal(receipts.size, 8, 'receipt numbers unique');
  });
});

describe('overdue job', () => {
  test('re-classifies loans for a given date', async () => {
    const { refreshOverdueStatuses } = await import('../src/server/jobs.ts');
    const changed = await refreshOverdueStatuses('2099-01-01');
    assert.ok(changed > 0);
    const r = await api.call('/api/loans?status=ACTIVE', { token: admin });
    assert.equal(r.data.loans.length, 0, 'everything open is overdue in 2099');
    await refreshOverdueStatuses(); // restore for today
  });
});
