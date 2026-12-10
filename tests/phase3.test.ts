import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { disburseLoan, startTestServer, type TestApi } from './helpers.ts';
import { buildDecliningSchedule, buildSchedule, effectiveAnnualRate } from '../src/server/loans/schedule.ts';
import { normalizeBdMobile } from '../src/server/sms/index.ts';

let api: TestApi;
let manager: string;
let field: string;
let admin: string;

before(async () => {
  process.env.SMS_PROVIDER = 'console';
  api = await startTestServer();
  manager = await api.login('manager@progoti.org');
  field = await api.login('field@progoti.org');
  admin = await api.login('admin@progoti.org');
});
after(() => api.close());

const post = (path: string, body: object, token = manager, key = api.key()) =>
  api.call(path, { method: 'POST', token, body, headers: { 'Idempotency-Key': key } });

describe('declining-balance maths', () => {
  test('annuity schedule amortises exactly and matches its stated rate', () => {
    const rows = buildDecliningSchedule({ principal: 100000, annualRate: 24, count: 12, frequency: 'MONTHLY', firstDueDate: '2027-01-15' });
    assert.equal(rows.reduce((s, r) => s + r.principalDue, 0), 100000);
    assert.ok(rows[0].serviceChargeDue > rows[11].serviceChargeDue, 'interest declines');
    assert.equal(rows[0].serviceChargeDue, 2000); // 100000 × 2%
    assert.ok(Math.abs(effectiveAnnualRate(100000, rows, 'MONTHLY') - 24) < 0.05);
  });

  test('flat 12% over 40 weeks is ~29% effective — above a 24% declining ceiling', () => {
    const s = buildSchedule({ method: 'FLAT', principal: 40000, rate: 12, count: 40, frequency: 'WEEKLY', firstDueDate: '2027-01-01' });
    assert.ok(s.effectiveRate > 29 && s.effectiveRate < 30, String(s.effectiveRate));
  });

  test('zero-rate loans', () => {
    const s = buildSchedule({ method: 'DECLINING', principal: 1000, rate: 0, count: 3, frequency: 'WEEKLY', firstDueDate: '2027-01-01' });
    assert.equal(s.totalPayable, 1000);
    assert.equal(s.effectiveRate, 0);
  });
});

describe('loan products', () => {
  test('products are listed with their typical effective rate', async () => {
    const r = await api.call('/api/loan-products', { token: field });
    assert.equal(r.status, 200);
    assert.ok(r.data.products.length >= 3);
    const agrosor = r.data.products.find((p: any) => p.interestMethod === 'DECLINING' && p.interestRate === 24);
    assert.ok(Math.abs(agrosor.typicalEffectiveRate - 24) < 0.1);
  });

  test('only admins create products', async () => {
    const body = { name: 'Test Product', nameBn: 'টেস্ট', interestMethod: 'DECLINING', interestRate: 20, frequency: 'MONTHLY', defaultInstallments: 12, minAmount: 5000, maxAmount: 50000, maxInstallments: 24 };
    assert.equal((await api.call('/api/loan-products', { method: 'POST', token: manager, body })).status, 403);
    assert.equal((await api.call('/api/loan-products', { method: 'POST', token: admin, body })).status, 201);
    assert.equal((await api.call('/api/loan-products', { method: 'POST', token: admin, body })).status, 409);
  });

  test('preview shows schedule, effective rate and a warning above 24%', async () => {
    const r = await api.call('/api/loans/preview', { method: 'POST', token: manager, body: { productName: 'Flat', interestRate: 12, frequency: 'WEEKLY', principalAmount: 40000, installmentCount: 40 } });
    assert.equal(r.status, 200);
    assert.equal(r.data.installments.length, 40);
    assert.ok(r.data.effectiveRate > 29);
    assert.equal(r.data.warnings.length, 1);
  });

  test('disbursing a declining product creates a declining schedule and enforces limits', async () => {
    const products = (await api.call('/api/loan-products', { token: manager })).data.products;
    const p = products.find((x: any) => x.name === 'Agrosor Agriculture');
    const lend = (body: Record<string, unknown>) => disburseLoan(api, body, { applicant: manager, approver: admin });
    const tooBig = await lend({ memberId: 'mem-5', productId: p.id, purpose: 'cattle', principalAmount: p.maxAmount + 1, installmentCount: 12 });
    assert.equal(tooBig.status, 400);
    const r = await lend({ memberId: 'mem-5', productId: p.id, purpose: 'cattle', principalAmount: 60000, installmentCount: 12 });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.loan.effectiveRate, 24);
    const sched = (await api.call(`/api/loans/${r.data.loan.id}/schedule`, { token: manager })).data;
    assert.equal(sched.installments[0].serviceChargeDue, 1200); // 60000 × 2%
    assert.ok(sched.installments[11].serviceChargeDue < 1200);
  });
});

describe('collection sheet', () => {
  test('lists members with amounts due, including arrears', async () => {
    const r = await api.call('/api/collection-sheet?samityId=sam-1', { token: field });
    assert.equal(r.status, 200);
    const rasheda = r.data.rows.find((x: any) => x.member.id === 'mem-3');
    assert.ok(rasheda.loans[0].arrears > 0, 'loan-3 is overdue');
    assert.ok(rasheda.loans[0].dueNow >= rasheda.loans[0].arrears);
    assert.equal((await api.call('/api/collection-sheet?samityId=sam-3', { token: field })).status, 404, 'other branch');
  });

  test('batch submit posts all entries atomically and is replay-safe', async () => {
    const before = (await api.call('/api/collection-sheet?samityId=sam-1', { token: field })).data;
    const amena = before.rows.find((x: any) => x.member.id === 'mem-1');
    const key = api.key();
    const body = {
      samityId: 'sam-1',
      entries: [
        { memberId: 'mem-1', loanId: amena.loans[0].id, loanAmount: 1120, savingsAmount: 100 },
        { memberId: 'mem-2', savingsAmount: 50 },
      ],
    };
    const r1 = await post('/api/collection-sheet/submit', body, field, key);
    assert.equal(r1.status, 201, JSON.stringify(r1.data));
    assert.equal(r1.data.receipts.length, 3);
    assert.equal(r1.data.total, 1270);
    const r2 = await post('/api/collection-sheet/submit', body, field, key); // offline retry
    assert.equal(r2.headers.get('idempotent-replayed'), 'true');
    const after = (await api.call('/api/members?search=PRG-1001', { token: manager })).data.members[0];
    assert.equal(after.savingsBalance, 14500 + 100, 'posted exactly once');
  });

  test('one bad entry rolls back the whole batch', async () => {
    const savingsBefore = (await api.call('/api/members?search=PRG-1002', { token: manager })).data.members[0].savingsBalance;
    const r = await post('/api/collection-sheet/submit', {
      samityId: 'sam-1',
      entries: [{ memberId: 'mem-2', savingsAmount: 500 }, { memberId: 'mem-4', savingsAmount: 10 }], // mem-4 is in sam-2
    }, field);
    assert.equal(r.status, 400);
    const savingsAfter = (await api.call('/api/members?search=PRG-1002', { token: manager })).data.members[0].savingsBalance;
    assert.equal(savingsAfter, savingsBefore);
  });

  test('books still balance after batch collections', async () => {
    const tb = await api.call('/api/reports/trial-balance', { token: admin });
    assert.ok(tb.data.balanced);
  });
});

describe('receipts', () => {
  test('loan and savings receipts resolve with org, member and balances', async () => {
    const r = await post('/api/loans/loan-2/collect', { amount: 1400 });
    const rec = await api.call(`/api/receipts/${r.data.collection.receiptNo}`, { token: field });
    assert.equal(rec.status, 200);
    assert.equal(rec.data.kind, 'LOAN');
    assert.equal(rec.data.amount, 1400);
    assert.equal(rec.data.loan.outstandingAfter, r.data.loan.outstandingAmount);
    assert.ok(rec.data.org.nameBn && rec.data.member.fullNameBn);

    const s = await post('/api/savings/transaction', { memberId: 'mem-2', type: 'DEPOSIT', amount: 75 });
    const srec = await api.call(`/api/receipts/${s.data.transaction.receiptNo}`, { token: manager });
    assert.equal(srec.data.kind, 'SAVINGS');
    assert.equal(srec.data.savings.balanceAfter, s.data.member.savingsBalance);
    assert.equal((await api.call('/api/receipts/NOPE-1', { token: manager })).status, 404);
  });
});

describe('SMS', () => {
  test('Bangladeshi mobile numbers are normalised', () => {
    assert.equal(normalizeBdMobile('01712-345601'), '8801712345601');
    assert.equal(normalizeBdMobile('+880 1815 778802'), '8801815778802');
    assert.equal(normalizeBdMobile('8801911234903'), '8801911234903');
    assert.equal(normalizeBdMobile('01212345678'), null);
    assert.equal(normalizeBdMobile('12345'), null);
  });

  test('payments queue receipt SMS and the worker sends them', async () => {
    const out = (await api.call('/api/sms/outbox', { token: manager })).data.messages;
    assert.ok(out.some((m: any) => m.kind === 'RECEIPT' && m.status === 'PENDING'));
    const { processSmsOutbox } = await import('../src/server/sms/index.ts');
    const stats = await processSmsOutbox();
    assert.ok(stats.sent > 0);
    const after = (await api.call('/api/sms/outbox', { token: manager })).data.messages;
    assert.ok(after.filter((m: any) => m.kind === 'RECEIPT').every((m: any) => m.status === 'SENT'));
    assert.match(after[0].body, /রশিদ/);
  });

  test('a failing gateway retries, then marks FAILED', async () => {
    await post('/api/savings/transaction', { memberId: 'mem-1', type: 'DEPOSIT', amount: 10 });
    const { processSmsOutbox } = await import('../src/server/sms/index.ts');
    const broken = { name: 'broken', send: async () => ({ ok: false, error: 'gateway down' }) };
    for (let i = 0; i < 5; i++) await processSmsOutbox(broken);
    const msgs = (await api.call('/api/sms/outbox', { token: manager })).data.messages;
    assert.equal(msgs[0].status, 'FAILED');
    assert.equal(msgs[0].attempts, 5);
  });

  test('members who opt out get no SMS', async () => {
    await api.call('/api/members/mem-5', { method: 'PATCH', token: manager, body: { smsOptIn: false } });
    const before = (await api.call('/api/sms/outbox', { token: manager })).data.messages.length;
    await post('/api/savings/transaction', { memberId: 'mem-5', type: 'DEPOSIT', amount: 10 });
    const after = (await api.call('/api/sms/outbox', { token: manager })).data.messages.length;
    assert.equal(after, before);
  });

  test('reminders are queued once per installment', async () => {
    const { queueRepaymentReminders } = await import('../src/server/sms/index.ts');
    // loan-4's next installment is due in 3 days: run the job as of 2 days from now.
    const d = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    const first = await queueRepaymentReminders(d);
    assert.ok(first >= 1);
    const count = async () => (await api.call('/api/sms/outbox?limit=500', { token: manager })).data.messages.filter((m: any) => m.kind === 'REMINDER').length;
    const n1 = await count();
    await queueRepaymentReminders(d);
    assert.equal(await count(), n1, 'dedupe prevents a second reminder');
  });

  test('field officers cannot read the SMS log', async () => {
    assert.equal((await api.call('/api/sms/outbox', { token: field })).status, 403);
  });
});

describe('MIS report', () => {
  test('branch rows and totals are consistent', async () => {
    const r = await api.call('/api/reports/mis', { token: admin });
    assert.equal(r.status, 200);
    assert.equal(r.data.rows.length, 2);
    const sum = (k: string) => r.data.rows.reduce((s: number, x: any) => s + x[k], 0);
    for (const k of ['members', 'femaleMembers', 'principalOutstanding', 'savingsBalance', 'amountDisbursed']) {
      assert.equal(r.data.total[k], sum(k), k);
    }
    assert.ok(r.data.total.femaleMembers >= 4);
    assert.equal((await api.call('/api/reports/mis', { token: field })).status, 403);
  });
});

describe('SMS log scoping', () => {
  test('branch managers only see SMS to their own branch members', async () => {
    // mem-6 belongs to the Savar branch; the manager is in Mirpur.
    await post('/api/savings/transaction', { memberId: 'mem-6', type: 'DEPOSIT', amount: 20 }, admin);
    const all = (await api.call('/api/sms/outbox?limit=500', { token: admin })).data.messages;
    const mine = (await api.call('/api/sms/outbox?limit=500', { token: manager })).data.messages;
    assert.ok(all.some((m: any) => m.memberId === 'mem-6'));
    assert.ok(!mine.some((m: any) => m.memberId === 'mem-6'));
    assert.ok(mine.length > 0 && mine.length < all.length);
  });
});
