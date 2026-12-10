import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { disburseLoan, startTestServer, type TestApi } from './helpers.ts';

let api: TestApi;
let admin: string; // ADMIN, org-progoti (usr-5)
let manager: string; // BRANCH_MANAGER, br-mirpur (usr-1)
let field: string; // FIELD_OFFICER, br-mirpur (usr-2)
let accountant: string; // ACCOUNTANT, br-mirpur (usr-3)
let otherOrg: string; // ADMIN, org-digonto

before(async () => {
  process.env.SMS_PROVIDER = 'console';
  api = await startTestServer();
  [admin, manager, field, accountant, otherOrg] = await Promise.all(
    ['admin@progoti.org', 'manager@progoti.org', 'field@progoti.org', 'accounts@progoti.org', 'admin@digonto.org'].map((e) => api.login(e)),
  );
});
after(() => api.close());

const post = (path: string, body: object, token: string, key = api.key()) =>
  api.call(path, { method: 'POST', token, body, headers: { 'Idempotency-Key': key } });
const reverse = (referenceNo: string, token = manager, reason = 'Posted to the wrong member', key = api.key()) =>
  post('/api/reversals', { referenceNo, reason }, token, key);

let nidSeq = 8100000000000;
async function newMember(samityId = 'sam-1', token = manager, initialSavings = 1000) {
  const r = await api.call('/api/members', {
    method: 'POST', token,
    body: { samityId, fullName: 'Reversal Test', fullNameBn: 'রিভার্সাল টেস্ট', guardianName: 'Guardian', phone: '01711-555555', nid: String(++nidSeq), address: 'Dhaka', occupation: 'Trader', initialSavings },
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

const collect = async (loanId: string, amount: number, token = field) => {
  const r = await post(`/api/loans/${loanId}/collect`, { amount }, token);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data;
};
const schedule = async (loanId: string) => (await api.call(`/api/loans/${loanId}/schedule`, { token: admin })).data;
const cashBalance = async () => (await api.call('/api/reports/balance-sheet', { token: admin })).data.assets.find((a: any) => a.code === '1010').amount as number;
const savingsOf = async (memberId: string) =>
  (await api.call('/api/members', { token: admin })).data.members.find((m: any) => m.id === memberId).savingsBalance as number;

async function assertBooksBalance() {
  const tb = await api.call('/api/reports/trial-balance', { token: admin });
  assert.ok(tb.data.balanced, `trial balance off: ${tb.data.totalDebit} vs ${tb.data.totalCredit}`);
  const bs = await api.call('/api/reports/balance-sheet', { token: admin });
  assert.ok(bs.data.balanced, 'balance sheet off');
}

describe('reversing a loan collection', () => {
  test('restores the loan, its schedule and cash exactly; books balance', async () => {
    const loan = await newLoan(await newMember());
    const before = await schedule(loan.id);
    const cashBefore = await cashBalance();

    const c = await collect(loan.id, 3000); // installments 1–2 in full, part of 3
    assert.equal(c.loan.paidInstallments, 2);

    const r = await reverse(c.collection.receiptNo);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.match(r.data.reversal.reversalReference, /^REV-\d+$/);
    assert.equal(r.data.reversal.amount, 3000);
    assert.equal(r.data.outstandingAfter, 11200);

    const after = await schedule(loan.id);
    assert.deepEqual(
      after.installments.map((i: any) => [i.principalPaid, i.serviceChargePaid, i.paidAt]),
      before.installments.map((i: any) => [i.principalPaid, i.serviceChargePaid, i.paidAt]),
    );
    assert.equal(after.loan.paidAmount, 0);
    assert.equal(after.loan.paidInstallments, 0);
    assert.equal(after.loan.nextDueDate, before.loan.nextDueDate);
    assert.equal(await cashBalance(), cashBefore);
    await assertBooksBalance();
  });

  test('a reversed final payment re-opens a completed loan', async () => {
    const loan = await newLoan(await newMember());
    const c = await collect(loan.id, 11200);
    assert.equal(c.loan.status, 'COMPLETED');
    assert.equal((await reverse(c.collection.receiptNo)).status, 201);
    const s = await schedule(loan.id);
    assert.equal(s.loan.status, 'ACTIVE');
    assert.equal(s.loan.outstandingAmount, 11200);
  });

  test('only the latest collection on a loan can be reversed (then the one before it)', async () => {
    const loan = await newLoan(await newMember());
    const first = await collect(loan.id, 1500);
    const second = await collect(loan.id, 700);
    const blocked = await reverse(first.collection.receiptNo);
    assert.equal(blocked.status, 409);
    assert.match(blocked.data.error, new RegExp(second.collection.receiptNo));
    assert.equal((await reverse(second.collection.receiptNo)).status, 201);
    assert.equal((await reverse(first.collection.receiptNo)).status, 201);
    assert.equal((await schedule(loan.id)).loan.paidAmount, 0);
    // The loan can be collected on again normally afterwards.
    const again = await collect(loan.id, 1120);
    assert.equal(again.loan.paidInstallments, 1);
    await assertBooksBalance();
  });

  test('the cash book shows negative rows linked both ways; totals net to zero', async () => {
    const loan = await newLoan(await newMember());
    const c = await collect(loan.id, 2240);
    const r = await reverse(c.collection.receiptNo);
    const rev = r.data.reversal.reversalReference;
    // Searching the receipt number also finds the reversal rows (their description quotes it); keep the originals.
    const ledger = (await api.call(`/api/ledger?search=${c.collection.receiptNo}`, { token: admin })).data.entries.filter((e: any) => e.referenceNo === c.collection.receiptNo);
    assert.ok(ledger.length >= 1 && ledger.every((e: any) => e.reversedBy === rev));
    const revRows = (await api.call(`/api/ledger?search=${rev}`, { token: admin })).data;
    assert.ok(revRows.entries.every((e: any) => e.amount < 0 && e.reversalOf === c.collection.receiptNo));
    assert.equal(revRows.entries.reduce((s: number, e: any) => s + e.amount, 0), -2240);
  });
});

describe('reversing savings and ledger entries', () => {
  test('a deposit reversal takes the money back out', async () => {
    const memberId = await newMember();
    const d = await post('/api/savings/transaction', { memberId, type: 'DEPOSIT', amount: 500 }, field);
    assert.equal(await savingsOf(memberId), 1500);
    const r = await reverse(d.data.transaction.receiptNo);
    assert.equal(r.status, 201);
    assert.equal(r.data.balanceAfter, 1000);
    assert.equal(await savingsOf(memberId), 1000);
    const list = (await api.call('/api/savings', { token: admin })).data.transactions;
    assert.equal(list.find((t: any) => t.receiptNo === d.data.transaction.receiptNo).reversedBy, r.data.reversal.reversalReference);
    await assertBooksBalance();
  });

  test('a deposit cannot be reversed once the savings have been withdrawn below it', async () => {
    const memberId = await newMember(undefined, undefined, 0);
    const d = await post('/api/savings/transaction', { memberId, type: 'DEPOSIT', amount: 800 }, field);
    assert.equal((await post('/api/savings/transaction', { memberId, type: 'WITHDRAWAL', amount: 500 }, accountant)).status, 201);
    const r = await reverse(d.data.transaction.receiptNo);
    assert.equal(r.status, 409);
    assert.equal(await savingsOf(memberId), 300, 'nothing changed');
  });

  test('a withdrawal reversal puts the money back', async () => {
    const memberId = await newMember();
    const w = await post('/api/savings/transaction', { memberId, type: 'WITHDRAWAL', amount: 400 }, accountant);
    assert.equal(w.status, 201);
    assert.equal((await reverse(w.data.transaction.receiptNo)).status, 201);
    assert.equal(await savingsOf(memberId), 1000);
  });

  test('a manual expense reversal cancels the expense in the income statement', async () => {
    const e = await post('/api/ledger/entry', { branchId: 'br-mirpur', category: 'OPERATING_EXPENSE', description: 'Mistyped stationery bill', amount: 4321 }, accountant);
    assert.equal(e.status, 201);
    const today = new Date().toISOString().slice(0, 10);
    const expenses = async () => (await api.call(`/api/reports/income-statement?from=${today}&to=${today}`, { token: admin })).data.totalExpenses as number;
    const withExpense = await expenses();
    assert.equal((await reverse(e.data.entry.referenceNo)).status, 201);
    assert.equal(await expenses(), withExpense - 4321);
    await assertBooksBalance();
  });

  test('reversals themselves cannot be reversed', async () => {
    const memberId = await newMember();
    const d = await post('/api/savings/transaction', { memberId, type: 'DEPOSIT', amount: 100 }, field);
    const r = await reverse(d.data.transaction.receiptNo);
    assert.equal((await reverse(r.data.reversal.reversalReference, admin)).status, 400);
  });
});

describe('reversing a loan disbursement', () => {
  const loanById = async (id: string) => (await api.call('/api/loans', { token: admin })).data.loans.find((l: any) => l.id === id);
  const memberById = async (id: string) => (await api.call('/api/members', { token: admin })).data.members.find((m: any) => m.id === id);
  const kpis = async () => (await api.call('/api/dashboard', { token: admin })).data.kpis;

  test('cancels a loan nothing was repaid on: cash, portfolio and member totals return to before', async () => {
    const memberId = await newMember();
    const cash0 = await cashBalance();
    const k0 = await kpis();
    const loan = await newLoan(memberId); // disbursed by the admin
    assert.equal(await cashBalance(), cash0 - 10000);
    assert.equal((await memberById(memberId)).totalOutstanding, 11200);

    const p = await api.call(`/api/reversals/preview?referenceNo=${loan.loanCode}`, { token: manager });
    assert.equal(p.status, 200, JSON.stringify(p.data));
    assert.equal(p.data.preview.kind, 'LOAN_DISBURSEMENT');
    assert.deepEqual(p.data.preview.blockers, []);

    const r = await reverse(loan.loanCode, manager, 'Disbursed to the wrong member');
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.reversal.kind, 'LOAN_DISBURSEMENT');
    assert.equal(r.data.reversal.amount, 10000);
    assert.equal(r.data.outstandingAfter, 0);

    const after = await loanById(loan.id);
    assert.equal(after.status, 'CANCELLED');
    assert.equal(after.outstandingAmount, 0);
    assert.equal(await cashBalance(), cash0);
    const m = await memberById(memberId);
    assert.equal(m.totalOutstanding, 0);
    assert.equal(m.activeLoanCount, 0);
    const k1 = await kpis();
    assert.equal(k1.totalOutstanding, k0.totalOutstanding);
    assert.equal(k1.activeLoans, k0.activeLoans);
    assert.equal(k1.totalDisbursed, k0.totalDisbursed);
    const par = (await api.call('/api/reports/par', { token: admin })).data;
    assert.ok(!par.loans.some((l: any) => l.id === loan.id));

    // A cancelled loan takes no payments, and stays cancelled.
    const c = await post(`/api/loans/${loan.id}/collect`, { amount: 1120 }, field);
    assert.equal(c.status, 409, JSON.stringify(c.data));
    assert.equal((await reverse(loan.loanCode, admin)).status, 409, 'twice');
    const { refreshOverdueStatuses } = await import('../src/server/jobs.ts');
    await refreshOverdueStatuses('2099-01-01');
    assert.equal((await loanById(loan.id)).status, 'CANCELLED', 'the overdue job leaves it alone');
    const sheet = await api.call('/api/collection-sheet?samityId=sam-1', { token: field });
    assert.equal(sheet.status, 200, JSON.stringify(sheet.data));
    assert.ok(JSON.stringify(sheet.data).includes('loanCode'), 'the sheet lists other loans');
    assert.ok(!JSON.stringify(sheet.data).includes(loan.loanCode), 'not on the collection sheet');
    await assertBooksBalance();
  });

  test('blocked while any collection stands; allowed once the collections are reversed', async () => {
    const loan = await newLoan(await newMember());
    const c1 = await collect(loan.id, 1120);
    const c2 = await collect(loan.id, 500);
    const blocked = await reverse(loan.loanCode, manager);
    assert.equal(blocked.status, 409);
    assert.match(blocked.data.error, new RegExp(`Repayments have been collected.*${c2.collection.receiptNo}`));

    assert.equal((await reverse(c2.collection.receiptNo)).status, 201);
    assert.equal((await reverse(loan.loanCode, manager)).status, 409, 'one collection still stands');
    assert.equal((await reverse(c1.collection.receiptNo)).status, 201);
    const r = await reverse(loan.loanCode, manager);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal((await loanById(loan.id)).status, 'CANCELLED');
    await assertBooksBalance();
  });

  test('maker-checker and roles: the disburser, field officers and accountants cannot cancel', async () => {
    const loan = await newLoan(await newMember());
    const own = await reverse(loan.loanCode, admin);
    assert.equal(own.status, 403);
    assert.equal((await reverse(loan.loanCode, field)).status, 403);
    assert.equal((await reverse(loan.loanCode, accountant)).status, 403);
    assert.equal((await reverse(loan.loanCode, otherOrg)).status, 404);
    assert.equal((await loanById(loan.id)).status, 'ACTIVE');
  });

  test('the database refuses a repayment on a cancelled loan', async () => {
    const loan = await newLoan(await newMember());
    assert.equal((await reverse(loan.loanCode, manager)).status, 201);
    const { getDb } = await import('../src/server/db/client.ts');
    const { sql } = await import('drizzle-orm');
    await assert.rejects(
      getDb().execute(sql`update loans set paid_amount = 100 where id = ${loan.id}`),
      (e: any) => /loans_cancelled_unpaid/.test(String(e?.cause?.message ?? e?.message) + String(e?.cause?.constraint ?? '')),
    );
  });
});

describe('controls', () => {
  test('field officers and accountants cannot reverse', async () => {
    const memberId = await newMember();
    const d = await post('/api/savings/transaction', { memberId, type: 'DEPOSIT', amount: 100 }, accountant);
    assert.equal((await reverse(d.data.transaction.receiptNo, field)).status, 403);
    assert.equal((await reverse(d.data.transaction.receiptNo, accountant)).status, 403);
  });

  test('nobody can reverse their own entry; someone else can', async () => {
    const loan = await newLoan(await newMember());
    const c = await collect(loan.id, 1120, manager);
    const own = await reverse(c.collection.receiptNo, manager);
    assert.equal(own.status, 403);
    assert.equal((await reverse(c.collection.receiptNo, admin)).status, 201);
  });

  test('the database refuses a self-reversal even if the API check were bypassed', async () => {
    const { getDb } = await import('../src/server/db/client.ts');
    const { reversals } = await import('../src/server/db/schema.ts');
    await assert.rejects(
      getDb().insert(reversals).values({
        id: 'rev-test', orgId: 'org-progoti', branchId: 'br-mirpur', kind: 'LEDGER_ENTRY', originalReference: 'EXP-TEST', reversalReference: 'REV-TEST',
        amount: 1, reason: 'test', originalDate: '2026-01-01', originalRecordedById: 'usr-1', originalRecordedBy: 'x', reversedById: 'usr-1', reversedByName: 'x',
      }),
    );
  });

  test('a reason is required', async () => {
    const memberId = await newMember();
    const d = await post('/api/savings/transaction', { memberId, type: 'DEPOSIT', amount: 100 }, field);
    for (const reason of ['', 'oops']) {
      assert.equal((await reverse(d.data.transaction.receiptNo, manager, reason)).status, 400, reason);
    }
  });

  test('each entry is reversed once: a second attempt, and two at the same time, fail', async () => {
    const memberId = await newMember();
    const d1 = await post('/api/savings/transaction', { memberId, type: 'DEPOSIT', amount: 100 }, field);
    assert.equal((await reverse(d1.data.transaction.receiptNo)).status, 201);
    assert.equal((await reverse(d1.data.transaction.receiptNo, admin)).status, 409);

    const d2 = await post('/api/savings/transaction', { memberId, type: 'DEPOSIT', amount: 200 }, field);
    const both = await Promise.all([reverse(d2.data.transaction.receiptNo, manager), reverse(d2.data.transaction.receiptNo, admin)]);
    assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
    assert.equal(await savingsOf(memberId), 1000, 'the 200 was taken back once, not twice');
  });

  test('a retry with the same idempotency key replays the first result', async () => {
    const memberId = await newMember();
    const d = await post('/api/savings/transaction', { memberId, type: 'DEPOSIT', amount: 100 }, field);
    const key = api.key();
    const a = await reverse(d.data.transaction.receiptNo, manager, 'Duplicate deposit', key);
    const b = await reverse(d.data.transaction.receiptNo, manager, 'Duplicate deposit', key);
    assert.equal(a.status, 201);
    assert.equal(b.data.reversal.id, a.data.reversal.id);
  });

  test('scope: another organization and another branch get 404', async () => {
    const memberId = await newMember();
    const d = await post('/api/savings/transaction', { memberId, type: 'DEPOSIT', amount: 100 }, field);
    assert.equal((await reverse(d.data.transaction.receiptNo, otherOrg)).status, 404);

    const savar = await newMember('sam-3', admin);
    const s = await post('/api/savings/transaction', { memberId: savar, type: 'DEPOSIT', amount: 100 }, admin);
    assert.equal((await reverse(s.data.transaction.receiptNo, manager)).status, 404);
  });

  test('unknown and malformed reference numbers', async () => {
    assert.equal((await reverse('RCP-99999')).status, 404);
    assert.equal((await reverse("RCP-1' OR 1=1")).status, 400);
    assert.equal((await post('/api/reversals', { referenceNo: 'RCP-1', reason: 'valid reason', amount: 5 }, manager)).status, 400, 'strict schema');
  });

  test('preview explains what would happen and what blocks it', async () => {
    const loan = await newLoan(await newMember());
    const first = await collect(loan.id, 1000);
    await collect(loan.id, 500);
    const p = await api.call(`/api/reversals/preview?referenceNo=${first.collection.receiptNo}`, { token: manager });
    assert.equal(p.status, 200);
    assert.equal(p.data.preview.kind, 'LOAN_COLLECTION');
    assert.equal(p.data.preview.amount, 1000);
    assert.ok(p.data.preview.blockers.some((b: string) => /latest/.test(b)));
    assert.equal((await api.call(`/api/reversals/preview?referenceNo=${first.collection.receiptNo}`, { token: field })).status, 403);
  });
});

describe('records', () => {
  test('a reprinted receipt shows it was cancelled; the member is told by SMS; it is audited', async () => {
    const memberId = await newMember();
    const d = await post('/api/savings/transaction', { memberId, type: 'DEPOSIT', amount: 250 }, field);
    const receiptNo = d.data.transaction.receiptNo;
    const r = await reverse(receiptNo, manager, 'Cash was never received');
    const rev = r.data.reversal.reversalReference;

    const receipt = await api.call(`/api/receipts/${receiptNo}`, { token: manager });
    assert.equal(receipt.data.reversal.reversalNo, rev);
    assert.equal(receipt.data.reversal.reason, 'Cash was never received');
    assert.equal((await api.call(`/api/receipts/${rev}`, { token: manager })).status, 404, 'a reversal is not a receipt');

    const sms = (await api.call('/api/sms/outbox?limit=500', { token: admin })).data.messages;
    assert.ok(sms.some((m: any) => m.body.includes(receiptNo) && m.body.includes(rev)));

    const audit = (await api.call('/api/audit?limit=500', { token: admin })).data.entries;
    const entry = audit.find((e: any) => e.action === 'txn.reverse' && e.details.originalReference === receiptNo);
    assert.equal(entry.details.reason, 'Cash was never received');

    const list = (await api.call('/api/reversals', { token: accountant })).data.reversals;
    assert.ok(list.some((x: any) => x.reversalReference === rev && x.reversedByName === 'Tariqul Hasan'));
  });
});
