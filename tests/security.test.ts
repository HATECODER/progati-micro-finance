import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, PASSWORD, type TestApi } from './helpers.ts';
import { csvCell } from '../src/shared/csv.ts';

let api: TestApi;
let manager: string; // BRANCH_MANAGER, org-progoti, br-mirpur
let field: string; // FIELD_OFFICER, org-progoti, br-mirpur
let accountant: string; // ACCOUNTANT, org-progoti, br-mirpur
let progotiAdmin: string; // ADMIN, org-progoti

before(async () => {
  api = await startTestServer();
  manager = await api.login('manager@progoti.org');
  field = await api.login('field@progoti.org');
  accountant = await api.login('accounts@progoti.org');
  progotiAdmin = await api.login('admin@progoti.org');
});
after(() => api.close());

describe('authentication', () => {
  test('login without password is rejected (#1)', async () => {
    for (const body of [{ userId: 'usr-4' }, { email: 'admin@digonto.org' }, {}]) {
      const r = await api.call('/api/public/login', { method: 'POST', body });
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.data.token, undefined);
    }
  });

  test('wrong password is rejected with a generic message', async () => {
    const bad = await api.call('/api/public/login', { method: 'POST', body: { email: 'admin@digonto.org', password: 'nope' } });
    const unknown = await api.call('/api/public/login', { method: 'POST', body: { email: 'ghost@x.org', password: 'nope' } });
    assert.equal(bad.status, 401);
    assert.equal(unknown.status, 401);
    assert.equal(bad.data.error, unknown.data.error);
  });

  test('the old hardcoded backdoor token no longer works (#3)', async () => {
    const r = await api.call('/api/me', { token: 'demo-progoti-manager' });
    assert.equal(r.status, 401);
  });

  test('legacy account-enumeration endpoint is gone (#2)', async () => {
    const r = await api.call('/api/public/orgs');
    assert.equal(r.status, 401); // falls through to auth: not public anymore
  });

  test('logout revokes the token', async () => {
    const t = await api.login('accounts@progoti.org');
    assert.equal((await api.call('/api/me', { token: t })).status, 200);
    await api.call('/api/auth/logout', { method: 'POST', token: t });
    assert.equal((await api.call('/api/me', { token: t })).status, 401);
  });

  test('sessions per user are capped (#9)', async () => {
    const tokens: string[] = [];
    for (let i = 0; i < 7; i++) tokens.push(await api.login('admin@digonto.org'));
    assert.equal((await api.call('/api/me', { token: tokens[0] })).status, 401, 'oldest evicted');
    assert.equal((await api.call('/api/me', { token: tokens[6] })).status, 200);
  });
});

describe('login brute-force protection', () => {
  test('locks an account+IP after 5 failures, even with the right password', async () => {
    const limited = await startTestServer({ rateLimits: true });
    try {
      for (let i = 0; i < 5; i++) {
        const r = await limited.call('/api/public/login', { method: 'POST', body: { email: 'field@progoti.org', password: 'wrong' } });
        assert.equal(r.status, 401);
      }
      const r = await limited.call('/api/public/login', { method: 'POST', body: { email: 'field@progoti.org', password: PASSWORD } });
      assert.equal(r.status, 429);
    } finally {
      await limited.close();
    }
  });

  test('X-Forwarded-For is not trusted by default (#10)', async () => {
    const limited = await startTestServer({ rateLimits: true });
    try {
      for (let i = 0; i < 5; i++) {
        await limited.call('/api/public/login', { method: 'POST', body: { email: 'x@y.org', password: 'wrong' }, headers: { 'X-Forwarded-For': `10.0.0.${i}` } });
      }
      const r = await limited.call('/api/public/login', { method: 'POST', body: { email: 'x@y.org', password: 'wrong' }, headers: { 'X-Forwarded-For': '10.9.9.9' } });
      assert.equal(r.status, 429, 'spoofed header must not reset the limiter');
    } finally {
      await limited.close();
    }
  });
});

describe('authorization (RBAC) (#4)', () => {
  test('field officer cannot approve or disburse loans, post ledger entries, withdraw, or suspend', async () => {
    // A field officer may apply, but the application then needs someone else to approve and disburse it.
    const app = await api.call('/api/loan-applications', {
      method: 'POST', token: field,
      body: { memberId: 'mem-5', productName: 'Test product', purpose: 'test', principalAmount: 500000, interestRate: 0, installmentCount: 12, frequency: 'MONTHLY' },
    });
    assert.equal(app.status, 201);
    const id = app.data.application.id;
    const approve = await api.call(`/api/loan-applications/${id}/approve`, { method: 'POST', token: field, body: {} });
    const disburse = await api.call(`/api/loan-applications/${id}/disburse`, { method: 'POST', token: field, headers: { 'Idempotency-Key': api.key() } });
    assert.deepEqual([approve.status, disburse.status], [403, 403]);
    await api.call(`/api/loan-applications/${id}/cancel`, { method: 'POST', token: field, body: {} });
    const loan = await api.call('/api/loans', {
      method: 'POST', token: field, headers: { 'Idempotency-Key': api.key() },
      body: { memberId: 'mem-5', productName: 'X', purpose: 'test', principalAmount: 500000, interestRate: 0, installmentCount: 12, frequency: 'MONTHLY' },
    });
    const ledger = await api.call('/api/ledger/entry', {
      method: 'POST', token: field, headers: { 'Idempotency-Key': api.key() },
      body: { branchId: 'br-mirpur', category: 'OPERATING_EXPENSE', description: 'test expense', amount: 999 },
    });
    const wd = await api.call('/api/savings/transaction', {
      method: 'POST', token: field, headers: { 'Idempotency-Key': api.key() },
      body: { memberId: 'mem-5', type: 'WITHDRAWAL', amount: 10 },
    });
    const sus = await api.call('/api/members/mem-1', { method: 'PATCH', token: field, body: { status: 'SUSPENDED' } });
    assert.deepEqual([loan.status, ledger.status, wd.status, sus.status], [410, 403, 403, 403]);
  });

  test('field officer can still deposit savings', async () => {
    const r = await api.call('/api/savings/transaction', {
      method: 'POST', token: field, headers: { 'Idempotency-Key': api.key() },
      body: { memberId: 'mem-5', type: 'DEPOSIT', amount: 50 },
    });
    assert.equal(r.status, 201);
  });

  test('accountant cannot apply for, approve or disburse loans', async () => {
    const r = await api.call('/api/loan-applications', {
      method: 'POST', token: accountant,
      body: { memberId: 'mem-5', productName: 'X', purpose: 'test', principalAmount: 5000, interestRate: 10, installmentCount: 5, frequency: 'WEEKLY' },
    });
    assert.equal(r.status, 403);
    assert.equal((await api.call('/api/loan-applications/any/approve', { method: 'POST', token: accountant, body: {} })).status, 403);
    assert.equal((await api.call('/api/loan-applications/any/disburse', { method: 'POST', token: accountant, headers: { 'Idempotency-Key': api.key() } })).status, 403);
  });

  test('branch staff only see their own branch; org admin sees all', async () => {
    const mgr = await api.call('/api/members', { token: manager });
    const adm = await api.call('/api/members', { token: progotiAdmin });
    assert.ok(mgr.data.members.every((m: any) => m.branchId === 'br-mirpur'));
    assert.ok(adm.data.members.some((m: any) => m.branchId === 'br-savar'));
    const otherBranchLoan = await api.call('/api/loans/loan-6/collect', {
      method: 'POST', token: manager, headers: { 'Idempotency-Key': api.key() }, body: { amount: 100 },
    });
    assert.equal(otherBranchLoan.status, 404);
  });

  test('tenants are isolated', async () => {
    const r = await api.call('/api/members', { token: progotiAdmin });
    assert.ok(r.data.members.every((m: any) => m.orgId === 'org-progoti'));
  });
});

describe('data integrity', () => {
  test('ledger entry rejects other-tenant branch and invalid/backdated/future dates (#6)', async () => {
    const base = { category: 'OTHER_INCOME', description: 'test income', amount: 10 };
    const post = (body: object) =>
      api.call('/api/ledger/entry', { method: 'POST', token: manager, headers: { 'Idempotency-Key': api.key() }, body: { ...base, ...body } });
    assert.equal((await post({ branchId: 'br-bogura' })).status, 400);
    assert.equal((await post({ branchId: 'br-mirpur', entryDate: '1999-01-01; DROP' })).status, 400);
    assert.equal((await post({ branchId: 'br-mirpur', entryDate: '2001-01-01' })).status, 400);
    assert.equal((await post({ branchId: 'br-mirpur', entryDate: '2999-01-01' })).status, 400);
    assert.equal((await post({ branchId: 'br-mirpur', direction: 'OUTFLOW' })).status, 400, 'income cannot be an outflow');
    assert.equal((await post({ branchId: 'br-mirpur' })).status, 201);
  });

  test('money endpoints require an Idempotency-Key and replay duplicates (#7)', async () => {
    const body = { memberId: 'mem-2', type: 'DEPOSIT', amount: 100 };
    const none = await api.call('/api/savings/transaction', { method: 'POST', token: manager, body });
    assert.equal(none.status, 400);

    const key = api.key();
    const r1 = await api.call('/api/savings/transaction', { method: 'POST', token: manager, body, headers: { 'Idempotency-Key': key } });
    const r2 = await api.call('/api/savings/transaction', { method: 'POST', token: manager, body, headers: { 'Idempotency-Key': key } });
    assert.equal(r1.status, 201);
    assert.equal(r2.status, 201);
    assert.equal(r2.headers.get('idempotent-replayed'), 'true');
    assert.equal(r1.data.transaction.id, r2.data.transaction.id);
    assert.equal(r1.data.member.savingsBalance, r2.data.member.savingsBalance);
  });

  test('a failed request with a key can be corrected and retried with the same key', async () => {
    const key = api.key();
    const bad = await api.call('/api/savings/transaction', { method: 'POST', token: manager, headers: { 'Idempotency-Key': key }, body: { memberId: 'mem-2', type: 'DEPOSIT', amount: -5 } });
    const good = await api.call('/api/savings/transaction', { method: 'POST', token: manager, headers: { 'Idempotency-Key': key }, body: { memberId: 'mem-2', type: 'DEPOSIT', amount: 5 } });
    assert.equal(bad.status, 400);
    assert.equal(good.status, 201);
  });

  test('NID is masked for roles without PII permission (#13)', async () => {
    const f = await api.call('/api/members', { token: field });
    const m = await api.call('/api/members', { token: manager });
    assert.match(f.data.members[0].nid, /^•+\d{4}$/);
    assert.match(m.data.members[0].nid, /^\d+$/);
    const byNid = await api.call('/api/members?search=1988269451203', { token: field });
    assert.equal(byNid.data.members.length, 0, 'field officer cannot search by NID');
  });

  test('actions are written to the audit log', async () => {
    const r = await api.call('/api/audit', { token: manager });
    assert.equal(r.status, 200);
    const actions = new Set(r.data.entries.map((e: any) => e.action));
    for (const a of ['auth.login', 'savings.deposit', 'ledger.entry']) assert.ok(actions.has(a), a);
    assert.equal((await api.call('/api/audit', { token: field })).status, 403);
  });
});

describe('HTTP hardening', () => {
  test('security headers present, x-powered-by removed (#11)', async () => {
    const r = await api.call('/api/health');
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    assert.match(r.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);
    assert.equal(r.headers.get('x-powered-by'), null);
    assert.equal(r.headers.get('cache-control'), 'no-store');
  });

  test('oversized bodies are rejected with 413 (#12)', async () => {
    const r = await api.call('/api/public/login', { method: 'POST', body: JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(200_000) }) });
    assert.equal(r.status, 413);
  });

  test('malformed JSON returns 400 JSON, not a stack trace', async () => {
    const r = await api.call('/api/public/login', { method: 'POST', body: '{"email":' });
    assert.equal(r.status, 400);
    assert.equal(typeof r.data.error, 'string');
  });
});

describe('CSV export (#8)', () => {
  test('formula triggers are neutralised and quotes escaped', () => {
    assert.equal(csvCell('=HYPERLINK("http://evil","x")'), `"'=HYPERLINK(""http://evil"",""x"")"`);
    for (const p of ['+1', '-1', '@SUM(A1)', '\tx', '\rx']) assert.ok(csvCell(p).startsWith(`"'`), p);
    assert.equal(csvCell('plain'), '"plain"');
    assert.equal(csvCell(1200), '"1200"');
  });
});
