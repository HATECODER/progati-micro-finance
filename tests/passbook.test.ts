import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { disburseLoan, startTestServer, type TestApi } from './helpers.ts';

let api: TestApi;
let admin: string; // ADMIN, org-progoti
let manager: string; // BRANCH_MANAGER, br-mirpur
let field: string; // FIELD_OFFICER, br-mirpur
let otherOrg: string; // ADMIN, org-digonto

before(async () => {
  api = await startTestServer();
  [admin, manager, field, otherOrg] = await Promise.all(
    ['admin@progoti.org', 'manager@progoti.org', 'field@progoti.org', 'admin@digonto.org'].map((e) => api.login(e)),
  );
});
after(() => api.close());

const post = (path: string, body: object, token: string) =>
  api.call(path, { method: 'POST', token, body, headers: { 'Idempotency-Key': api.key() } });
const passbook = (memberId: string, token = manager) => api.call(`/api/members/${memberId}/passbook`, { token });

let nid = 8300000000000;
async function newMember(initialSavings = 500) {
  const r = await api.call('/api/members', {
    method: 'POST', token: manager,
    body: { samityId: 'sam-1', fullName: 'Passbook Test', fullNameBn: 'পাসবই টেস্ট', guardianName: 'Guardian', phone: '01711-666666', nid: String(++nid), address: 'Dhaka', occupation: 'Tailor', initialSavings },
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.member.id as string;
}

/** 10,000 at 12% flat over 10 weekly installments of 1,120. */
async function newLoan(memberId: string) {
  const r = await disburseLoan(api, { memberId, productName: 'Jagoron', purpose: 'stock', principalAmount: 10000, interestRate: 12, installmentCount: 10, frequency: 'WEEKLY' }, { applicant: manager, approver: admin });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.loan;
}

describe('member passbook', () => {
  test('shows savings history, the loan schedule and every payment, oldest first', async () => {
    const memberId = await newMember(500);
    assert.equal((await post('/api/savings/transaction', { memberId, type: 'DEPOSIT', amount: 200 }, field)).status, 201);
    assert.equal((await post('/api/savings/transaction', { memberId, type: 'WITHDRAWAL', amount: 100 }, manager)).status, 201);
    const loan = await newLoan(memberId);
    const c1 = await post(`/api/loans/${loan.id}/collect`, { amount: 1120 }, field);
    const c2 = await post(`/api/loans/${loan.id}/collect`, { amount: 2000 }, field);
    assert.equal(c2.status, 201);

    const r = await passbook(memberId);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const p = r.data;
    assert.equal(p.member.fullName, 'Passbook Test');
    assert.equal(p.member.samityName, 'Shapla Mohila Samity');
    assert.ok(p.member.branchName);
    assert.ok(p.org.name);

    assert.deepEqual(
      p.savings.transactions.map((t: any) => [t.type, t.amount, t.balanceAfter]),
      [['DEPOSIT', 500, 500], ['DEPOSIT', 200, 700], ['WITHDRAWAL', 100, 600]],
    );
    assert.equal(p.savings.balance, 600);
    assert.equal(p.savings.totalDeposits, 700);
    assert.equal(p.savings.totalWithdrawals, 100);
    assert.equal(p.savings.openingBalance, 0);

    assert.equal(p.loans.length, 1);
    const l = p.loans[0];
    assert.equal(l.loan.loanCode, loan.loanCode);
    assert.equal(l.installments.length, 10);
    assert.deepEqual(l.installments.slice(0, 3).map((i: any) => i.status), ['PAID', 'PAID', 'PARTIAL']);
    assert.deepEqual(l.payments.map((x: any) => [x.receiptNo, x.amount, x.outstandingAfter]), [
      [c1.data.collection.receiptNo, 1120, 10080],
      [c2.data.collection.receiptNo, 2000, 8080],
    ]);
    assert.equal(l.loan.outstandingAmount, 8080);
    assert.equal(l.cancelled, undefined);
    assert.equal(l.paidBeforeRecords, 0);
  });

  test('balances from before Progoti show as opening amounts, so the figures add up', async () => {
    // mem-6 (demo data) has savings and a part-repaid loan with no transaction history behind them.
    const p = (await passbook('mem-6', admin)).data;
    assert.equal(p.savings.transactions.length, 0);
    assert.equal(p.savings.openingBalance, p.savings.balance);
    assert.ok(p.savings.balance > 0);
    const l = p.loans[0];
    assert.equal(l.payments.length, 0);
    assert.ok(l.loan.paidAmount > 0);
    assert.equal(l.paidBeforeRecords, l.loan.paidAmount);
  });

  test('cancelled entries stay visible, linked to the reversal that cancelled them', async () => {
    const memberId = await newMember(0);
    const d = await post('/api/savings/transaction', { memberId, type: 'DEPOSIT', amount: 300 }, field);
    const rs = await post('/api/reversals', { referenceNo: d.data.transaction.receiptNo, reason: 'Wrong member' }, manager);
    assert.equal(rs.status, 201, JSON.stringify(rs.data));

    const paidLoan = await newLoan(memberId);
    const c = await post(`/api/loans/${paidLoan.id}/collect`, { amount: 1120 }, field);
    const rc = await post('/api/reversals', { referenceNo: c.data.collection.receiptNo, reason: 'Counted twice' }, manager);
    assert.equal(rc.status, 201, JSON.stringify(rc.data));
    const rd = await post('/api/reversals', { referenceNo: paidLoan.loanCode, reason: 'Disbursed by mistake' }, manager);
    assert.equal(rd.status, 201, JSON.stringify(rd.data));

    const p = (await passbook(memberId)).data;
    const [orig, rev] = p.savings.transactions;
    assert.equal(orig.reversedBy, rs.data.reversal.reversalReference);
    assert.equal(rev.reversalOf, d.data.transaction.receiptNo);
    assert.equal(rev.amount, -300);
    assert.equal(p.savings.balance, 0);
    assert.equal(p.savings.totalDeposits, 0);

    const l = p.loans[0];
    assert.equal(l.loan.status, 'CANCELLED');
    assert.equal(l.cancelled.reversalNo, rd.data.reversal.reversalReference);
    assert.equal(l.cancelled.reason, 'Disbursed by mistake');
    assert.equal(l.payments.length, 2);
    assert.equal(l.payments[0].reversedBy, rc.data.reversal.reversalReference);
    assert.equal(l.payments[1].amount, -1120);
    assert.equal(l.payments[1].reversalOf, c.data.collection.receiptNo);
    assert.equal(l.arrears, 0);
  });

  test('a member with no loans and no savings still gets a passbook', async () => {
    const p = (await passbook(await newMember(0))).data;
    assert.deepEqual(p.savings.transactions, []);
    assert.deepEqual(p.loans, []);
  });

  test('field officers see the NID masked; other branches and organizations get 404', async () => {
    const memberId = await newMember();
    const full = (await passbook(memberId, admin)).data.member.nid;
    assert.match(full, /^\d{13}$/);
    const masked = (await passbook(memberId, field)).data.member.nid;
    assert.notEqual(masked, full);
    assert.ok(masked.endsWith(full.slice(-4)));

    assert.equal((await passbook('mem-6', manager)).status, 404); // Savar branch member, Mirpur manager
    assert.equal((await passbook('mem-6', admin)).status, 200);
    assert.equal((await passbook(memberId, otherOrg)).status, 404);
    assert.equal((await api.call(`/api/members/${memberId}/passbook`)).status, 401);
  });
});
