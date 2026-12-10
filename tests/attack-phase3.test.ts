/**
 * Adversarial tests for the Phase 3 surface: collection sheets, receipts, SMS log, loan products,
 * loan preview and the MIS report. Each test is an attack that must fail safely.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, type TestApi } from './helpers.ts';

let api: TestApi;
let manager: string; // Progoti, Mirpur branch
let field: string; // Progoti, Mirpur branch
let accountant: string; // Progoti, Mirpur branch
let admin: string; // Progoti, whole org
let otherOrg: string; // Digonto admin

before(async () => {
  api = await startTestServer();
  [manager, field, accountant, admin, otherOrg] = await Promise.all(
    ['manager@progoti.org', 'field@progoti.org', 'accounts@progoti.org', 'admin@progoti.org', 'admin@digonto.org'].map((e) => api.login(e)),
  );
});
after(() => api.close());

const submit = (body: unknown, token = field, key = api.key()) =>
  api.call('/api/collection-sheet/submit', { method: 'POST', token, body, headers: { 'Idempotency-Key': key } });
const savingsOf = async (code: string) =>
  (await api.call(`/api/members?search=${code}`, { token: admin })).data.members[0].savingsBalance as number;
const loan = async (id: string) => (await api.call('/api/loans', { token: admin })).data.loans.find((l: any) => l.id === id);

describe('collection sheet: cross-tenant and cross-branch', () => {
  test('another organisation cannot read or post to a samity', async () => {
    assert.equal((await api.call('/api/collection-sheet?samityId=sam-1', { token: otherOrg })).status, 404);
    const r = await submit({ samityId: 'sam-1', entries: [{ memberId: 'mem-1', savingsAmount: 10 }] }, otherOrg);
    assert.equal(r.status, 404);
  });

  test("own-org samity, other org's member and loan are rejected", async () => {
    const before = await loan('loan-7');
    const r = await submit({ samityId: 'sam-1', entries: [{ memberId: 'mem-7', loanId: 'loan-7', loanAmount: 100 }] });
    assert.equal(r.status, 400);
    assert.equal((await loan('loan-7'))?.paidAmount, before?.paidAmount);
  });

  test("a loan belonging to a different member of the same samity is rejected", async () => {
    const r = await submit({ samityId: 'sam-1', entries: [{ memberId: 'mem-1', loanId: 'loan-2', loanAmount: 100 }] });
    assert.equal(r.status, 400);
  });

  test('a field officer cannot post to another branch, even as an admin-visible samity', async () => {
    assert.equal((await submit({ samityId: 'sam-3', entries: [{ memberId: 'mem-6', savingsAmount: 10 }] })).status, 404);
  });

  test('accountants cannot submit sheets', async () => {
    assert.equal((await submit({ samityId: 'sam-1', entries: [{ memberId: 'mem-1', savingsAmount: 10 }] }, accountant)).status, 403);
  });
});

describe('collection sheet: amount tampering', () => {
  const bad: Array<[string, unknown]> = [
    ['negative loan amount', { memberId: 'mem-1', loanId: 'loan-1', loanAmount: -500 }],
    ['negative savings', { memberId: 'mem-1', savingsAmount: -1 }],
    ['fractional taka', { memberId: 'mem-1', savingsAmount: 10.5 }],
    ['string amount', { memberId: 'mem-1', savingsAmount: '100' }],
    ['huge savings', { memberId: 'mem-1', savingsAmount: 1e12 }],
    ['NaN-like', { memberId: 'mem-1', savingsAmount: null }],
  ];
  for (const [name, entry] of bad) {
    test(`rejects ${name}`, async () => {
      const r = await submit({ samityId: 'sam-1', entries: [entry] });
      assert.equal(r.status, 400, JSON.stringify(r.data));
    });
  }

  test('overpaying a loan is rejected and nothing in the batch is posted', async () => {
    const s = await savingsOf('PRG-1001');
    const r = await submit({
      samityId: 'sam-1',
      entries: [{ memberId: 'mem-1', savingsAmount: 100 }, { memberId: 'mem-1', loanId: 'loan-1', loanAmount: 10_000_00 }],
    });
    assert.equal(r.status, 400);
    assert.equal(await savingsOf('PRG-1001'), s);
  });

  test('paying the same loan twice in one batch cannot exceed the outstanding balance', async () => {
    const l = await loan('loan-3');
    const r = await submit({
      samityId: 'sam-1',
      entries: [
        { memberId: 'mem-3', loanId: 'loan-3', loanAmount: l.outstandingAmount },
        { memberId: 'mem-3', loanId: 'loan-3', loanAmount: 1 },
      ],
    });
    assert.equal(r.status, 400);
    assert.equal((await loan('loan-3')).paidAmount, l.paidAmount);
  });

  test('a completed loan cannot be paid again', async () => {
    const r = await submit({ samityId: 'sam-2', entries: [{ memberId: 'mem-5', loanId: 'loan-5', loanAmount: 100 }] }, manager);
    assert.equal(r.status, 400);
  });

  test('empty, all-zero and oversized batches are rejected', async () => {
    assert.equal((await submit({ samityId: 'sam-1', entries: [] })).status, 400);
    assert.equal((await submit({ samityId: 'sam-1', entries: [{ memberId: 'mem-1', savingsAmount: 0 }] })).status, 400);
    const many = Array.from({ length: 301 }, () => ({ memberId: 'mem-1', savingsAmount: 1 }));
    assert.equal((await submit({ samityId: 'sam-1', entries: many })).status, 400);
  });

  test('unknown fields cannot smuggle a different collector or date', async () => {
    const r = await submit({ samityId: 'sam-1', entries: [{ memberId: 'mem-2', savingsAmount: 5, collectedBy: 'someone else', transactedAt: '2020-01-01' }] });
    assert.equal(r.status, 201);
    const rec = await api.call(`/api/receipts/${r.data.receipts[0].receiptNo}`, { token: field });
    assert.notEqual(rec.data.collectedBy, 'someone else');
    assert.notEqual(rec.data.date.slice(0, 4), '2020');
  });
});

describe('idempotency key abuse', () => {
  test('reusing a key with a different body is refused, not silently replayed', async () => {
    const key = api.key();
    const first = await submit({ samityId: 'sam-1', entries: [{ memberId: 'mem-2', savingsAmount: 11 }] }, field, key);
    assert.equal(first.status, 201);
    const s = await savingsOf('PRG-1002');
    const second = await submit({ samityId: 'sam-1', entries: [{ memberId: 'mem-2', savingsAmount: 999 }] }, field, key);
    assert.equal(second.status, 422, `got ${second.status} ${JSON.stringify(second.data)}`);
    assert.equal(await savingsOf('PRG-1002'), s);
  });

  test("one user's key cannot replay another user's response", async () => {
    const key = api.key();
    const mine = await submit({ samityId: 'sam-1', entries: [{ memberId: 'mem-2', savingsAmount: 12 }] }, field, key);
    assert.equal(mine.status, 201);
    const theirs = await submit({ samityId: 'sam-1', entries: [{ memberId: 'mem-2', savingsAmount: 12 }] }, manager, key);
    assert.equal(theirs.headers.get('idempotent-replayed'), null, 'keys are scoped per user');
  });

  test('concurrent duplicates post exactly once', async () => {
    const key = api.key();
    const s = await savingsOf('PRG-1002');
    const body = { samityId: 'sam-1', entries: [{ memberId: 'mem-2', savingsAmount: 7 }] };
    const rs = await Promise.all(Array.from({ length: 5 }, () => submit(body, field, key)));
    assert.ok(rs.every((r) => r.status === 201 || r.status === 409), rs.map((r) => r.status).join(','));
    assert.equal(await savingsOf('PRG-1002'), s + 7);
  });

  test('malformed keys are rejected', async () => {
    for (const k of ['', 'short', 'a'.repeat(200), 'has spaces in it', '../../etc/passwd']) {
      const r = await api.call('/api/collection-sheet/submit', {
        method: 'POST', token: field, headers: k ? { 'Idempotency-Key': k } : {},
        body: { samityId: 'sam-1', entries: [{ memberId: 'mem-2', savingsAmount: 1 }] },
      });
      assert.equal(r.status, 400, k);
    }
  });
});

describe('receipts', () => {
  let loanReceipt = '';
  let savarReceipt = '';
  before(async () => {
    const a = await submit({ samityId: 'sam-1', entries: [{ memberId: 'mem-1', loanId: 'loan-1', loanAmount: 50 }] });
    loanReceipt = a.data.receipts[0].receiptNo;
    const b = await api.call('/api/savings/transaction', { method: 'POST', token: admin, body: { memberId: 'mem-6', type: 'DEPOSIT', amount: 30 }, headers: { 'Idempotency-Key': api.key() } });
    savarReceipt = b.data.transaction.receiptNo;
  });

  test('another organisation cannot read a receipt', async () => {
    assert.equal((await api.call(`/api/receipts/${loanReceipt}`, { token: otherOrg })).status, 404);
  });

  test('another branch cannot read a receipt (loan or savings)', async () => {
    assert.equal((await api.call(`/api/receipts/${savarReceipt}`, { token: field })).status, 404);
    assert.equal((await api.call(`/api/receipts/${savarReceipt}`, { token: manager })).status, 404);
    assert.equal((await api.call(`/api/receipts/${savarReceipt}`, { token: admin })).status, 200);
  });

  test('receipt numbers are not injectable or enumerable via errors', async () => {
    for (const p of ["RCP-1' OR '1'='1", '%00', '..%2F..%2Fetc', 'X'.repeat(500)]) {
      const r = await api.call(`/api/receipts/${encodeURIComponent(p)}`, { token: field });
      assert.equal(r.status, 404, p);
      assert.deepEqual(Object.keys(r.data), ['error']);
    }
  });

  test('receipts require a session', async () => {
    assert.equal((await api.call(`/api/receipts/${loanReceipt}`)).status, 401);
  });
});

describe('SMS log', () => {
  test('field officers and accountants are refused; other orgs see nothing of ours', async () => {
    assert.equal((await api.call('/api/sms/outbox', { token: field })).status, 403);
    assert.equal((await api.call('/api/sms/outbox', { token: accountant })).status, 403);
    const theirs = (await api.call('/api/sms/outbox?limit=500', { token: otherOrg })).data.messages;
    const ours = new Set((await api.call('/api/sms/outbox?limit=500', { token: admin })).data.messages.map((m: any) => m.id));
    assert.ok(theirs.every((m: any) => !ours.has(m.id)));
  });

  test('limit parameter cannot be abused', async () => {
    for (const l of ['-1', '0', 'abc', '1e9', '999999']) {
      const r = await api.call(`/api/sms/outbox?limit=${l}`, { token: admin });
      assert.equal(r.status, 200, l);
      assert.ok(r.data.messages.length <= 500);
    }
  });
});

describe('loan products and preview', () => {
  test("another org's product cannot be used to disburse or preview", async () => {
    const theirs = (await api.call('/api/loan-products', { token: otherOrg })).data.products[0];
    assert.ok(theirs, 'Digonto has products');
    const p = await api.call('/api/loans/preview', { method: 'POST', token: manager, body: { productId: theirs.id, principalAmount: 10000, installmentCount: 10 } });
    assert.equal(p.status, 400);
    const d = await api.call('/api/loan-applications', { method: 'POST', token: manager, body: { memberId: 'mem-5', purpose: 'test', productId: theirs.id, principalAmount: 10000, installmentCount: 10 } });
    assert.equal(d.status, 400);
  });

  test('product limits cannot be bypassed by also sending explicit terms', async () => {
    const mine = (await api.call('/api/loan-products', { token: manager })).data.products.find((p: any) => p.interestMethod === 'DECLINING');
    const r = await api.call('/api/loans/preview', {
      method: 'POST', token: manager,
      body: { productId: mine.id, interestRate: 0, interestMethod: 'FLAT', frequency: 'WEEKLY', principalAmount: mine.minAmount, installmentCount: mine.defaultInstallments },
    });
    assert.equal(r.status, 200);
    assert.equal(r.data.rate, mine.interestRate, 'product rate wins');
    assert.equal(r.data.method, mine.interestMethod);
  });

  test('field officers can preview terms (they apply for loans) but cannot create products', async () => {
    assert.equal((await api.call('/api/loans/preview', { method: 'POST', token: field, body: { productName: 'x y', interestRate: 10, frequency: 'WEEKLY', principalAmount: 10000, installmentCount: 10 } })).status, 200);
    const product = { name: 'FO Product', nameBn: 'মাঠ পণ্য', interestMethod: 'FLAT', interestRate: 0, frequency: 'WEEKLY', defaultInstallments: 10, minAmount: 1000, maxAmount: 50000, maxInstallments: 20 };
    assert.equal((await api.call('/api/loan-products', { method: 'POST', token: field, body: product })).status, 403);
  });

  test('invalid product definitions are rejected', async () => {
    const base = { name: 'Bad Product', nameBn: 'খারাপ', interestMethod: 'FLAT', interestRate: 10, frequency: 'WEEKLY', defaultInstallments: 10, minAmount: 5000, maxAmount: 50000, maxInstallments: 20 };
    for (const patch of [{ minAmount: 60000 }, { defaultInstallments: 30 }, { interestRate: 99 }, { interestRate: -1 }, { maxAmount: 1e9 }, { interestMethod: 'COMPOUND' }]) {
      const r = await api.call('/api/loan-products', { method: 'POST', token: admin, body: { ...base, ...patch } });
      assert.equal(r.status, 400, JSON.stringify(patch));
    }
  });
});

describe('MIS report', () => {
  test('branch managers only see their branch; other orgs see none of ours', async () => {
    const m = (await api.call('/api/reports/mis', { token: manager })).data;
    assert.equal(m.rows.length, 1);
    const o = (await api.call('/api/reports/mis', { token: otherOrg })).data;
    assert.ok(o.rows.every((r: any) => !/Mirpur|Savar/.test(r.branch)));
  });

  test('bad date ranges are rejected', async () => {
    for (const q of ['from=2026-13-01', 'from=2026-02-30', 'to=yesterday', 'from=2026-12-01&to=2026-01-01', "from=2026-01-01'--"]) {
      assert.equal((await api.call(`/api/reports/mis?${q}`, { token: admin })).status, 400, q);
    }
  });
});

describe('member SMS opt-in', () => {
  test('field officers cannot change opt-in (member:update)', async () => {
    assert.equal((await api.call('/api/members/mem-1', { method: 'PATCH', token: field, body: { smsOptIn: false } })).status, 403);
  });
});
