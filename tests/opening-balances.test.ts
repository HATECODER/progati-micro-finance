import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, type TestApi } from './helpers.ts';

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
const isoDaysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

let nid = 8500000000000;
async function newMember(opts: { savings?: number; fromRecords?: boolean; token?: string } = {}) {
  const r = await api.call('/api/members', {
    method: 'POST', token: opts.token ?? manager,
    body: {
      samityId: 'sam-1', fullName: 'Paper Member', fullNameBn: 'কাগজের সদস্য', guardianName: 'Guardian', phone: '01711-777777', nid: String(++nid),
      address: 'Dhaka', occupation: 'Trader', initialSavings: opts.savings ?? 0, savingsFromRecords: opts.fromRecords,
    },
  });
  return r;
}

/** 10,000 at 12% flat over 10 weekly installments of 1,120 (120 charge + 1,000 principal each). */
const existingLoan = (memberId: string, extra: Record<string, unknown> = {}) => ({
  memberId, productName: 'Jagoron', purpose: 'Shop stock', principalAmount: 10000, interestRate: 12, installmentCount: 10, frequency: 'WEEKLY',
  disbursedAt: isoDaysAgo(35), amountRepaid: 3000, ...extra,
});

const account = async (section: 'assets' | 'liabilities' | 'equity', code: string) =>
  (await api.call('/api/reports/balance-sheet', { token: admin })).data[section].find((a: any) => a.code === code).amount as number;
const cashBookRows = async (search: string) => (await api.call(`/api/ledger?search=${encodeURIComponent(search)}`, { token: admin })).data.entries.length as number;
async function assertBooksBalance() {
  const tb = await api.call('/api/reports/trial-balance', { token: admin });
  assert.ok(tb.data.balanced, `trial balance off: ${tb.data.totalDebit} vs ${tb.data.totalCredit}`);
  const bs = await api.call('/api/reports/balance-sheet', { token: admin });
  assert.ok(bs.data.balanced, 'balance sheet off');
}

describe('savings brought over from paper', () => {
  test('sets the balance and the savings liability without touching cash', async () => {
    const cash0 = await account('assets', '1010');
    const sav0 = await account('liabilities', '2100');
    const r = await newMember({ savings: 4500, fromRecords: true });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.member.savingsBalance, 4500);
    assert.equal(await account('assets', '1010'), cash0, 'cash must not change');
    assert.equal(await account('liabilities', '2100'), sav0 + 4500);
    await assertBooksBalance();

    const pb = (await api.call(`/api/members/${r.data.member.id}/passbook`, { token: manager })).data;
    assert.equal(pb.savings.transactions.length, 1);
    assert.match(pb.savings.transactions[0].receiptNo, /^OPN-\d+$/);
    assert.equal(pb.savings.balance, 4500);
  });

  test('ordinary initial savings is still cash received today', async () => {
    const cash0 = await account('assets', '1010');
    const r = await newMember({ savings: 700 });
    assert.equal(r.status, 201);
    assert.equal(await account('assets', '1010'), cash0 + 700);
  });

  test('field officers cannot enter savings from paper records', async () => {
    const r = await newMember({ savings: 4500, fromRecords: true, token: field });
    assert.equal(r.status, 403, JSON.stringify(r.data));
    // Without the flag they can still register a member with a cash deposit.
    assert.equal((await newMember({ savings: 100, token: field })).status, 201);
  });

  test('are not counted as deposits in the MIS report', async () => {
    const today = isoDaysAgo(0);
    const mis = async () => (await api.call(`/api/reports/mis?from=${today}&to=${today}`, { token: admin })).data.rows.find((x: any) => x.branch.includes('Mirpur'));
    const before = (await mis()).savingsDeposits;
    assert.equal((await newMember({ savings: 2500, fromRecords: true })).status, 201);
    assert.equal((await mis()).savingsDeposits, before);
  });

  test('can be reversed by another manager or admin, with no cash', async () => {
    const m = (await newMember({ savings: 1200, fromRecords: true })).data.member;
    const opn = (await api.call(`/api/members/${m.id}/passbook`, { token: admin })).data.savings.transactions[0].receiptNo;
    const own = await post('/api/reversals', { referenceNo: opn, reason: 'Wrong amount' }, manager);
    assert.equal(own.status, 403, JSON.stringify(own.data));
    const cash0 = await account('assets', '1010');
    const r = await post('/api/reversals', { referenceNo: opn, reason: 'Wrong amount' }, admin);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.balanceAfter, 0);
    assert.equal(await account('assets', '1010'), cash0);
    await assertBooksBalance();
  });
});

describe('running loans brought over from paper', () => {
  test('creates the loan with its real schedule and repayments, books the principal owed, moves no cash', async () => {
    const m = (await newMember()).data.member;
    const cash0 = await account('assets', '1010');
    const loans0 = await account('assets', '1200');

    const r = await post('/api/loans/existing', existingLoan(m.id), manager);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const loan = r.data.loan;
    assert.equal(loan.opening, true);
    assert.equal(loan.disbursedAt, isoDaysAgo(35));
    assert.equal(loan.paidAmount, 3000);
    assert.equal(loan.outstandingAmount, 8200);
    assert.equal(loan.paidInstallments, 2);
    // Due: 4 installments before today (4,480); repaid 3,000.
    assert.equal(r.data.arrears, 1480);
    assert.equal(loan.status, 'OVERDUE');

    // 3,000 = two installments (2,240) + 760 of the third (120 charge first, then 640 principal): 2,640 principal repaid.
    assert.equal(await account('assets', '1200'), loans0 + 7360);
    assert.equal(await account('assets', '1010'), cash0, 'cash must not change');
    assert.equal(await cashBookRows(loan.loanCode), 0, 'no cash-book rows');
    await assertBooksBalance();

    const s = (await api.call(`/api/loans/${loan.id}/schedule`, { token: manager })).data;
    assert.equal(s.installments[0].dueDate, isoDaysAgo(28));
    assert.deepEqual(s.installments.slice(0, 4).map((i: any) => i.status), ['PAID', 'PAID', 'OVERDUE', 'OVERDUE']);
    assert.equal(s.installments[0].paidAt, null, 'the dates of paper repayments are unknown');

    const pb = (await api.call(`/api/members/${m.id}/passbook`, { token: manager })).data;
    assert.equal(pb.loans[0].paidBeforeRecords, 3000);
    assert.equal(pb.loans[0].payments.length, 0);
  });

  test('is collected like any other loan afterwards', async () => {
    const m = (await newMember()).data.member;
    const loan = (await post('/api/loans/existing', existingLoan(m.id), manager)).data.loan;
    const cash0 = await account('assets', '1010');
    const c = await post(`/api/loans/${loan.id}/collect`, { amount: 1480 }, field);
    assert.equal(c.status, 201, JSON.stringify(c.data));
    assert.equal(c.data.loan.outstandingAmount, 8200 - 1480);
    assert.equal(c.data.loan.status, 'ACTIVE', 'arrears cleared');
    assert.equal(await account('assets', '1010'), cash0 + 1480);
    await assertBooksBalance();
  });

  test('rejects dates from today on, a loan already repaid, and bad input', async () => {
    const m = (await newMember()).data.member;
    const bad = async (extra: Record<string, unknown>) => (await post('/api/loans/existing', existingLoan(m.id, extra), manager)).status;
    assert.equal(await bad({ disbursedAt: isoDaysAgo(0) }), 400);
    assert.equal(await bad({ disbursedAt: isoDaysAgo(-7) }), 400);
    assert.equal(await bad({ disbursedAt: '2026-02-30' }), 400);
    assert.equal(await bad({ amountRepaid: 11200 }), 400);
    assert.equal(await bad({ amountRepaid: -1 }), 400);
    assert.equal(await bad({ purpose: '' }), 400);
    // Fully repaid on the schedule's own terms is fine just below the total.
    assert.equal(await bad({ amountRepaid: 11199 }), 201);
  });

  test('only managers and admins, only for members they can see', async () => {
    const m = (await newMember()).data.member;
    assert.equal((await post('/api/loans/existing', existingLoan(m.id), field)).status, 403);
    assert.equal((await post('/api/loans/existing', existingLoan('mem-6'), manager)).status, 404); // Savar member
    assert.equal((await post('/api/loans/existing', existingLoan(m.id), otherOrg)).status, 404);
    assert.equal((await post('/api/loans/existing', existingLoan('mem-6'), admin)).status, 201);
  });

  test('a mistake is reversed by someone else: the loan is cancelled and the books return to before', async () => {
    const m = (await newMember()).data.member;
    const loans0 = await account('assets', '1200');
    const cash0 = await account('assets', '1010');
    const loan = (await post('/api/loans/existing', existingLoan(m.id), manager)).data.loan;

    const p = await api.call(`/api/reversals/preview?referenceNo=${loan.loanCode}`, { token: admin });
    assert.equal(p.status, 200, JSON.stringify(p.data));
    assert.equal(p.data.preview.kind, 'LOAN_DISBURSEMENT');
    assert.equal(p.data.preview.amount, 7360);
    assert.deepEqual(p.data.preview.blockers, []);

    assert.equal((await post('/api/reversals', { referenceNo: loan.loanCode, reason: 'Wrong principal' }, manager)).status, 403);
    const r = await post('/api/reversals', { referenceNo: loan.loanCode, reason: 'Wrong principal' }, admin);
    assert.equal(r.status, 201, JSON.stringify(r.data));

    const after = (await api.call(`/api/loans?memberId=${m.id}`, { token: admin })).data.loans[0];
    assert.equal(after.status, 'CANCELLED');
    assert.equal(after.paidAmount, 0);
    assert.equal(after.outstandingAmount, 0);
    assert.equal(await account('assets', '1200'), loans0);
    assert.equal(await account('assets', '1010'), cash0);
    await assertBooksBalance();
  });

  test('cannot be reversed while a collection made in Progoti stands', async () => {
    const m = (await newMember()).data.member;
    const loan = (await post('/api/loans/existing', existingLoan(m.id), manager)).data.loan;
    const c = await post(`/api/loans/${loan.id}/collect`, { amount: 500 }, field);
    const blocked = await post('/api/reversals', { referenceNo: loan.loanCode, reason: 'Wrong' }, admin);
    assert.equal(blocked.status, 409, JSON.stringify(blocked.data));
    assert.equal((await post('/api/reversals', { referenceNo: c.data.collection.receiptNo, reason: 'Wrong' }, admin)).status, 201);
    assert.equal((await post('/api/reversals', { referenceNo: loan.loanCode, reason: 'Wrong' }, admin)).status, 201);
    await assertBooksBalance();
  });
});

describe('closing entry from paper records', () => {
  const setPaper = (open: unknown, token: string, branch = 'br-mirpur') =>
    api.call(`/api/org/branches/${branch}/paper-entry`, { method: 'PATCH', token, body: { open } });

  test('only an admin of the same organization can switch it', async () => {
    assert.equal((await setPaper(false, manager)).status, 403);
    assert.equal((await setPaper(false, otherOrg)).status, 404);
    assert.equal((await setPaper('no', admin)).status, 400);
  });

  test('once closed, no opening savings or running loans; ordinary work goes on', async () => {
    const m = (await newMember({ savings: 0 })).data.member;
    const closed = await setPaper(false, admin);
    assert.equal(closed.status, 200, JSON.stringify(closed.data));
    assert.equal(closed.data.branch.paperEntryOpen, 0);
    try {
      const sav = await newMember({ savings: 900, fromRecords: true });
      assert.equal(sav.status, 409, JSON.stringify(sav.data));
      const loan = await post('/api/loans/existing', existingLoan(m.id), manager);
      assert.equal(loan.status, 409, JSON.stringify(loan.data));
      assert.equal((await newMember({ savings: 300 })).status, 201, 'a normal registration with cash still works');
      await assertBooksBalance();
    } finally {
      assert.equal((await setPaper(true, admin)).status, 200);
    }
    assert.equal((await newMember({ savings: 900, fromRecords: true })).status, 201, 'reopened');
    const audit = (await api.call('/api/audit?limit=50', { token: admin })).data.entries.map((e: any) => e.action);
    assert.ok(audit.includes('branch.paper_entry_close') && audit.includes('branch.paper_entry_open'));
  });
});
