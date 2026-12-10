import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { disburseLoan, startTestServer, type TestApi } from './helpers.ts';

let api: TestApi;
let admin: string; // ADMIN, org-progoti
let manager: string; // BRANCH_MANAGER, br-mirpur
let field: string; // FIELD_OFFICER, br-mirpur
let accountant: string; // ACCOUNTANT, br-mirpur
let otherOrg: string; // ADMIN, org-digonto

before(async () => {
  api = await startTestServer();
  [admin, manager, field, accountant, otherOrg] = await Promise.all(
    ['admin@progoti.org', 'manager@progoti.org', 'field@progoti.org', 'accounts@progoti.org', 'admin@digonto.org'].map((e) => api.login(e)),
  );
});
after(() => api.close());

let nidSeq = 7000000000000;
async function newMember(samityId = 'sam-1', token = manager) {
  const r = await api.call('/api/members', {
    method: 'POST', token,
    body: { samityId, fullName: 'Applicant', fullNameBn: 'আবেদনকারী', guardianName: 'Guardian', phone: '01700-222222', nid: String(++nidSeq), address: 'Dhaka', occupation: 'Trader', initialSavings: 1000 },
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.member.id as string;
}

const TERMS = { productName: 'Jagoron', purpose: 'Shop stock', principalAmount: 10000, interestRate: 12, installmentCount: 10, frequency: 'WEEKLY' };

const apply = (memberId: string, token = field, extra: Record<string, unknown> = {}) =>
  api.call('/api/loan-applications', { method: 'POST', token, body: { ...TERMS, memberId, ...extra } });
const act = (id: string, action: 'approve' | 'reject' | 'cancel', token: string, body: object = {}) =>
  api.call(`/api/loan-applications/${id}/${action}`, { method: 'POST', token, body });
const disburse = (id: string, token = manager, key = api.key(), body?: object) =>
  api.call(`/api/loan-applications/${id}/disburse`, { method: 'POST', token, headers: { 'Idempotency-Key': key }, body });

/** Direct database access, to simulate what the API cannot do (time passing, a product edited, a bypassed check). */
async function dbHandle() {
  const { getDb } = await import('../src/server/db/client.ts');
  const schema = await import('../src/server/db/schema.ts');
  return { db: getDb(), ...schema };
}

describe('the workflow', () => {
  test('field officer applies → manager approves → manager disburses; books balance', async () => {
    const memberId = await newMember();
    const a = await apply(memberId);
    assert.equal(a.status, 201, JSON.stringify(a.data));
    const app = a.data.application;
    assert.equal(app.status, 'PENDING');
    assert.match(app.applicationNo, /^LA-\d{4}-\d{4}$/);
    assert.equal(app.totalPayable, 11200);
    assert.equal(app.appliedByName, 'Rafiqul Islam');

    // Nothing has been lent yet.
    const before = (await api.call(`/api/loans?memberId=${memberId}`, { token: admin })).data.loans.filter((l: any) => l.memberId === memberId);
    assert.equal(before.length, 0);

    const ap = await act(app.id, 'approve', manager, { note: 'Visited the shop' });
    assert.equal(ap.status, 200);
    assert.equal(ap.data.application.status, 'APPROVED');
    assert.ok(ap.data.application.approvalExpiresAt);

    const d = await disburse(app.id);
    assert.equal(d.status, 201, JSON.stringify(d.data));
    assert.equal(d.data.loan.principalAmount, 10000);
    assert.equal(d.data.loan.totalPayable, 11200);
    assert.equal(d.data.application.status, 'DISBURSED');
    assert.equal(d.data.application.loanId, d.data.loan.id);

    const tb = await api.call('/api/reports/trial-balance', { token: admin });
    assert.ok(tb.data.balanced);
  });

  test('the old one-step endpoint is gone (410)', async () => {
    const memberId = await newMember();
    const r = await api.call('/api/loans', { method: 'POST', token: admin, headers: { 'Idempotency-Key': api.key() }, body: { ...TERMS, memberId } });
    assert.equal(r.status, 410);
    assert.equal(r.data.code, 'USE_LOAN_APPLICATIONS');
  });

  test('the applicant may disburse once someone else approved', async () => {
    const memberId = await newMember();
    const r = await disburseLoan(api, { ...TERMS, memberId }, { applicant: manager, approver: admin, disburser: manager });
    assert.equal(r.status, 201, JSON.stringify(r.data));
  });

  test('field officers can preview terms before applying', async () => {
    const { purpose: _p, ...terms } = TERMS;
    const r = await api.call('/api/loans/preview', { method: 'POST', token: field, body: terms });
    assert.equal(r.status, 200);
    assert.equal(r.data.totalPayable, 11200);
  });
});

describe('maker–checker', () => {
  test('nobody can approve or reject their own application', async () => {
    const memberId = await newMember();
    const a = await apply(memberId, manager);
    assert.equal((await act(a.data.application.id, 'approve', manager)).status, 403);
    assert.equal((await act(a.data.application.id, 'reject', manager, { note: 'nope' })).status, 403);
    assert.equal((await act(a.data.application.id, 'approve', admin)).status, 200);
  });

  test('the database refuses a self-approval even if the API check were bypassed', async () => {
    const memberId = await newMember();
    const a = await apply(memberId, manager);
    const { db, loanApplications } = await dbHandle();
    await assert.rejects(
      db.update(loanApplications).set({ status: 'APPROVED', decidedById: 'usr-1', decidedAt: new Date() }).where(eq(loanApplications.id, a.data.application.id)),
    );
  });

  test('field officers and accountants cannot approve; accountants cannot apply', async () => {
    const memberId = await newMember();
    const a = await apply(memberId, manager);
    assert.equal((await act(a.data.application.id, 'approve', field)).status, 403);
    assert.equal((await act(a.data.application.id, 'approve', accountant)).status, 403);
    assert.equal((await apply(await newMember(), accountant)).status, 403);
  });
});


describe('state machine', () => {
  test('a pending application cannot be disbursed', async () => {
    const a = await apply(await newMember());
    assert.equal((await disburse(a.data.application.id)).status, 409);
  });

  test('rejecting needs a reason; a rejected application cannot be approved or disbursed', async () => {
    const a = await apply(await newMember());
    const id = a.data.application.id;
    assert.equal((await act(id, 'reject', manager)).status, 400);
    const rj = await act(id, 'reject', manager, { note: 'Existing arrears' });
    assert.equal(rj.status, 200);
    assert.equal(rj.data.application.decisionNote, 'Existing arrears');
    assert.equal((await act(id, 'approve', admin)).status, 409);
    assert.equal((await disburse(id)).status, 409);
  });

  test('a disbursed application cannot be disbursed again; a retry with the same key replays', async () => {
    const memberId = await newMember();
    const a = await apply(memberId);
    const id = a.data.application.id;
    await act(id, 'approve', manager);
    const key = api.key();
    const first = await disburse(id, manager, key);
    const replay = await disburse(id, manager, key);
    assert.equal(first.status, 201);
    assert.equal(replay.data.loan.id, first.data.loan.id, 'same key replays the first result');
    assert.equal((await disburse(id, manager, api.key())).status, 409, 'a new key cannot disburse twice');
    const loans = (await api.call('/api/loans', { token: admin })).data.loans.filter((l: any) => l.memberId === memberId);
    assert.equal(loans.length, 1);
  });

  test('two disbursements of one approval racing with different keys: exactly one succeeds', async () => {
    const memberId = await newMember();
    const a = await apply(memberId);
    await act(a.data.application.id, 'approve', manager);
    const results = await Promise.all([disburse(a.data.application.id, manager), disburse(a.data.application.id, admin)]);
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
    const loans = (await api.call('/api/loans', { token: admin })).data.loans.filter((l: any) => l.memberId === memberId);
    assert.equal(loans.length, 1);
  });

  test('one open application per member, even when two are submitted at once', async () => {
    const memberId = await newMember();
    const results = await Promise.all([apply(memberId), apply(memberId, manager)]);
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
    assert.equal((await apply(memberId)).status, 409);
  });

  test('cancel: the applicant or an approver may cancel; then the member can apply again', async () => {
    const memberId = await newMember();
    const a = await apply(memberId);
    assert.equal((await act(a.data.application.id, 'cancel', accountant)).status, 403);
    const c = await act(a.data.application.id, 'cancel', field, { note: 'Member changed their mind' });
    assert.equal(c.status, 200);
    assert.equal(c.data.application.status, 'CANCELLED');
    assert.equal((await act(a.data.application.id, 'cancel', field)).status, 409);

    const again = await apply(memberId);
    assert.equal(again.status, 201);
    await act(again.data.application.id, 'approve', manager);
    assert.equal((await act(again.data.application.id, 'cancel', manager)).status, 200, 'an approved application can be cancelled');
    assert.equal((await disburse(again.data.application.id)).status, 409);
  });
});

describe('re-checks at approval and disbursement', () => {
  test('an approval older than 30 days has lapsed', async () => {
    const a = await apply(await newMember());
    await act(a.data.application.id, 'approve', manager);
    const { db, loanApplications } = await dbHandle();
    await db.update(loanApplications).set({ decidedAt: new Date(Date.now() - 31 * 86_400_000) }).where(eq(loanApplications.id, a.data.application.id));
    const d = await disburse(a.data.application.id);
    assert.equal(d.status, 409);
    assert.match(d.data.error, /expired/);
  });

  test('a member suspended after approval cannot be disbursed to', async () => {
    const memberId = await newMember();
    const a = await apply(memberId);
    await act(a.data.application.id, 'approve', manager);
    await api.call(`/api/members/${memberId}`, { method: 'PATCH', token: manager, body: { status: 'SUSPENDED' } });
    assert.equal((await disburse(a.data.application.id)).status, 409);
  });

  test('if the product rate changes after approval, disbursement is refused', async () => {
    const product = await api.call('/api/loan-products', {
      method: 'POST', token: admin,
      body: { name: 'Rate Change Test', nameBn: 'হার পরিবর্তন', interestMethod: 'FLAT', interestRate: 10, frequency: 'WEEKLY', defaultInstallments: 10, minAmount: 1000, maxAmount: 50000, maxInstallments: 20 },
    });
    assert.equal(product.status, 201);
    const memberId = await newMember();
    const a = await api.call('/api/loan-applications', {
      method: 'POST', token: field, body: { memberId, productId: product.data.product.id, purpose: 'stock', principalAmount: 10000, installmentCount: 10 },
    });
    assert.equal(a.status, 201);
    await act(a.data.application.id, 'approve', manager);
    const { db, loanProducts } = await dbHandle();
    await db.update(loanProducts).set({ interestRate: 18 }).where(eq(loanProducts.id, product.data.product.id));
    const d = await disburse(a.data.application.id);
    assert.equal(d.status, 409);
    assert.match(d.data.error, /changed/);
  });

  test('a deactivated product blocks approval', async () => {
    const product = await api.call('/api/loan-products', {
      method: 'POST', token: admin,
      body: { name: 'Retired Product', nameBn: 'বন্ধ পণ্য', interestMethod: 'FLAT', interestRate: 10, frequency: 'WEEKLY', defaultInstallments: 10, minAmount: 1000, maxAmount: 50000, maxInstallments: 20 },
    });
    const memberId = await newMember();
    const a = await api.call('/api/loan-applications', {
      method: 'POST', token: field, body: { memberId, productId: product.data.product.id, purpose: 'stock', principalAmount: 10000, installmentCount: 10 },
    });
    const { db, loanProducts } = await dbHandle();
    await db.update(loanProducts).set({ active: 0 }).where(eq(loanProducts.id, product.data.product.id));
    assert.equal((await act(a.data.application.id, 'approve', manager)).status, 409);
  });
});

describe('tampering and scope', () => {
  test('nothing can be changed at disbursement', async () => {
    const a = await apply(await newMember());
    await act(a.data.application.id, 'approve', manager);
    for (const body of [{ principalAmount: 999999 }, { interestRate: 0 }, { memberId: 'mem-1' }]) {
      assert.equal((await disburse(a.data.application.id, manager, api.key(), body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await disburse(a.data.application.id)).status, 201);
  });

  test('status, applicant and organization cannot be set on apply (strict schema)', async () => {
    const memberId = await newMember();
    for (const extra of [{ status: 'APPROVED' }, { appliedById: 'usr-5' }, { orgId: 'org-digonto' }, { decidedById: 'usr-5' }, { loanId: 'loan-1' }]) {
      assert.equal((await apply(memberId, field, extra)).status, 400, JSON.stringify(extra));
    }
  });

  test('another organization sees nothing and cannot act (404)', async () => {
    const a = await apply(await newMember());
    const id = a.data.application.id;
    const list = await api.call('/api/loan-applications', { token: otherOrg });
    assert.ok(!list.data.applications.some((x: any) => x.id === id));
    assert.equal((await act(id, 'approve', otherOrg)).status, 404);
    assert.equal((await act(id, 'cancel', otherOrg)).status, 404);
    assert.equal((await disburse(id, otherOrg)).status, 404);
    // And cannot apply for our members.
    assert.equal((await apply('mem-1', otherOrg)).status, 404);
  });

  test("a branch manager cannot see or approve another branch's application", async () => {
    const savarMember = await newMember('sam-3', admin);
    const a = await apply(savarMember, admin);
    assert.equal(a.status, 201);
    const list = await api.call('/api/loan-applications', { token: manager });
    assert.ok(list.data.applications.every((x: any) => x.branchId === 'br-mirpur'));
    assert.equal((await act(a.data.application.id, 'approve', manager)).status, 404);
    assert.equal((await apply(savarMember, manager)).status, 404, 'cannot apply for a member outside the branch');
  });

  test('list filter validates the status', async () => {
    assert.equal((await api.call('/api/loan-applications?status=BOGUS', { token: manager })).status, 400);
    const pending = await api.call('/api/loan-applications?status=PENDING', { token: manager });
    assert.ok(pending.data.applications.every((x: any) => x.status === 'PENDING'));
  });

  test('every step is in the audit log; the disbursement names applicant and approver', async () => {
    const entries = (await api.call('/api/audit?limit=500', { token: admin })).data.entries;
    const actions = new Set(entries.map((e: any) => e.action));
    for (const a of ['loan_application.create', 'loan_application.approve', 'loan_application.reject', 'loan_application.cancel', 'loan.disburse']) {
      assert.ok(actions.has(a), a);
    }
    const d = entries.find((e: any) => e.action === 'loan.disburse');
    assert.ok(d.details.applicationNo && d.details.appliedBy && d.details.approvedBy);
    assert.notEqual(d.details.appliedBy, d.details.approvedBy);
  });
});
