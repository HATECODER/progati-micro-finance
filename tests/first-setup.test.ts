import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { disburseLoan, startTestServer, type TestApi } from './helpers.ts';

// A real installation: no demo data, set up through the first-time setup page.
process.env.DEMO_MODE = 'false';
process.env.SETUP_TOKEN = 'setup-code-for-tests';

let api: TestApi;
const ADMIN_PASSWORD = 'Shapla-Nodi-4821';

const SETUP = {
  setupCode: 'setup-code-for-tests',
  organization: { name: 'Shapla Unnayan Sangstha', nameBn: 'শাপলা উন্নয়ন সংস্থা', shortCode: 'shp', registrationNo: 'MRA-01234', address: 'Station Road, Tangail', phone: '01711-000111' },
  branch: { name: 'Tangail Sadar', nameBn: 'টাঙ্গাইল সদর', district: 'Tangail', openingCash: 200000 },
  admin: { name: 'Rokeya Begum', nameBn: 'রোকেয়া বেগম', email: 'rokeya@shapla.org', password: ADMIN_PASSWORD },
};

before(async () => {
  api = await startTestServer();
});
after(async () => {
  await api.close();
  process.env.DEMO_MODE = 'true';
  delete process.env.SETUP_TOKEN;
});

const setup = (body: object) => api.call('/api/public/setup', { method: 'POST', body });
const login = async (email: string, password: string) => {
  const r = await api.call('/api/public/login', { method: 'POST', body: { email, password } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.token as string;
};

describe('first-time setup', () => {
  test('a fresh installation is empty and asks for setup', async () => {
    const cfg = await api.call('/api/public/config');
    assert.equal(cfg.data.needsSetup, true);
    assert.equal(cfg.data.demoAccounts, undefined, 'no demo accounts');
    const r = await api.call('/api/public/login', { method: 'POST', body: { email: 'admin@progoti.org', password: 'test-password-123' } });
    assert.equal(r.status, 401, 'no demo users exist');
  });

  test('client-ip shows the address the server uses, and ignores a forged X-Forwarded-For without TRUST_PROXY', async () => {
    const r = await api.call('/api/public/client-ip', { headers: { 'X-Forwarded-For': '203.0.113.9' } });
    assert.equal(r.status, 200);
    assert.equal(r.data.forwardedFor, '203.0.113.9');
    assert.notEqual(r.data.ip, '203.0.113.9', 'a client cannot choose its own address');
    assert.match(r.data.ip, /127\.0\.0\.1|::1/);
    assert.equal(r.headers.get('cache-control'), 'no-store');
  });

  test('refuses a wrong setup code, bad input and a weak password', async () => {
    assert.equal((await setup({ ...SETUP, setupCode: 'guess' })).status, 403);
    assert.equal((await setup({ ...SETUP, organization: { ...SETUP.organization, shortCode: 'P1' } })).status, 400);
    assert.equal((await setup({ ...SETUP, branch: { ...SETUP.branch, openingCash: -5 } })).status, 400);
    assert.equal((await setup({ ...SETUP, extra: true })).status, 400);
    const weak = await setup({ ...SETUP, admin: { ...SETUP.admin, password: 'short' } });
    assert.equal(weak.status, 400);
    assert.match(weak.data.error, /at least 10/);
    assert.equal((await api.call('/api/public/config')).data.needsSetup, true, 'nothing was created');
  });

  test('creates the organization, first branch with its opening cash, and the admin; works once', async () => {
    const r = await setup(SETUP);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal((await setup(SETUP)).status, 409, 'only once');
    assert.equal((await api.call('/api/public/config')).data.needsSetup, false);

    const admin = await login('rokeya@shapla.org', ADMIN_PASSWORD);
    const me = (await api.call('/api/me', { token: admin })).data;
    assert.equal(me.user.role, 'ADMIN');
    assert.equal(me.user.mustChangePassword, false, 'they chose their own password');
    assert.equal(me.org.name, 'Shapla Unnayan Sangstha');
    assert.equal(me.org.code, 'SHP-01');
    assert.deepEqual(me.branches.map((b: any) => [b.code, b.name]), [['BR-01', 'Tangail Sadar']]);
    assert.deepEqual(me.samities, []);
    assert.deepEqual((await api.call('/api/members', { token: admin })).data.members, []);
    assert.deepEqual((await api.call('/api/loan-products', { token: admin })).data.products, []);

    // Opening cash is in the books, and the first day close counts against it.
    const tb = (await api.call('/api/reports/trial-balance', { token: admin })).data;
    assert.ok(tb.balanced);
    const cash = tb.rows.find((x: any) => x.code === '1010');
    assert.equal(cash.debit, 200000);
    const branchId = me.branches[0].id;
    const p = (await api.call(`/api/period-closes/day/preview?branchId=${branchId}&date=${new Date().toISOString().slice(0, 10)}`, { token: admin })).data;
    assert.equal(p.preview.systemCash, 200000);

    const audit = (await api.call('/api/audit', { token: admin })).data;
    assert.ok(JSON.stringify(audit).includes('org.setup'), 'setup is audited');
  });
});

describe('branches and loan products', () => {
  let admin: string;
  let manager: string;
  before(async () => {
    admin = await login('rokeya@shapla.org', ADMIN_PASSWORD);
    const me = (await api.call('/api/me', { token: admin })).data;
    const u = await api.call('/api/users', { method: 'POST', token: admin, body: { name: 'Karim Mia', nameBn: 'করিম মিয়া', email: 'karim@shapla.org', role: 'BRANCH_MANAGER', branchId: me.branches[0].id } });
    assert.equal(u.status, 201, JSON.stringify(u.data));
    const temp = u.data.temporaryPassword;
    const t = await login('karim@shapla.org', temp);
    const c = await api.call('/api/auth/change-password', { method: 'POST', token: t, body: { currentPassword: temp, newPassword: 'Karnaphuli-Ghat-77' } });
    assert.equal(c.status, 200, JSON.stringify(c.data));
    manager = await login('karim@shapla.org', 'Karnaphuli-Ghat-77');
  });

  test('an admin adds a branch with the next code and its opening cash; managers cannot', async () => {
    const body = { name: 'Mirzapur', nameBn: 'মির্জাপুর', district: 'Tangail', openingCash: 50000 };
    assert.equal((await api.call('/api/org/branches', { method: 'POST', token: manager, body })).status, 403);
    assert.equal((await api.call('/api/org/branches', { method: 'POST', token: admin, body: { ...body, code: 'X' } })).status, 400);
    const r = await api.call('/api/org/branches', { method: 'POST', token: admin, body });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.branch.code, 'BR-02');
    const r0 = await api.call('/api/org/branches', { method: 'POST', token: admin, body: { ...body, name: 'Gopalpur', nameBn: 'গোপালপুর', openingCash: 0 } });
    assert.equal(r0.data.branch.code, 'BR-03');
    const me = (await api.call('/api/me', { token: admin })).data;
    assert.equal(me.branches.length, 3);
    const tb = (await api.call('/api/reports/trial-balance', { token: admin })).data;
    assert.equal(tb.rows.find((x: any) => x.code === '1010').debit, 250000);
    assert.ok(tb.balanced);
  });

  test('an admin adds, edits and switches off loan products; switched-off products cannot be used', async () => {
    const product = { name: 'Jagoron', nameBn: 'জাগরণ', interestMethod: 'FLAT', interestRate: 12, frequency: 'WEEKLY', defaultInstallments: 46, minAmount: 5000, maxAmount: 80000, maxInstallments: 52 };
    assert.equal((await api.call('/api/loan-products', { method: 'POST', token: manager, body: product })).status, 403);
    const c = await api.call('/api/loan-products', { method: 'POST', token: admin, body: product });
    assert.equal(c.status, 201, JSON.stringify(c.data));
    assert.equal(c.data.product.active, true);
    const id = c.data.product.id;

    assert.equal((await api.call(`/api/loan-products/${id}`, { method: 'PATCH', token: manager, body: { interestRate: 10 } })).status, 403);
    assert.equal((await api.call(`/api/loan-products/${id}`, { method: 'PATCH', token: admin, body: { minAmount: 90000 } })).status, 400, 'min above max');
    assert.equal((await api.call(`/api/loan-products/${id}`, { method: 'PATCH', token: admin, body: { orgId: 'org-x' } })).status, 400, 'unknown field');
    const e = await api.call(`/api/loan-products/${id}`, { method: 'PATCH', token: admin, body: { interestRate: 11, maxAmount: 100000 } });
    assert.equal(e.status, 200, JSON.stringify(e.data));
    assert.equal(e.data.product.interestRate, 11);

    // Use it end to end on the new organization: samity, member, application, approval, disbursement.
    const me = (await api.call('/api/me', { token: admin })).data;
    const s = await api.call('/api/org/samities', { method: 'POST', token: manager, body: { branchId: me.branches[0].id, name: 'Padma', nameBn: 'পদ্মা', meetingDay: 'Sunday', fieldOfficerName: 'Karim', village: 'Kalihati' } });
    assert.equal(s.status, 201, JSON.stringify(s.data));
    const m = await api.call('/api/members', {
      method: 'POST', token: manager,
      body: { samityId: s.data.samity.id, fullName: 'Amena', fullNameBn: 'আমেনা', guardianName: 'Rahim', phone: '01711-000222', nid: '1990123456789', address: 'Kalihati', occupation: 'Tailor', initialSavings: 500 },
    });
    assert.equal(m.status, 201, JSON.stringify(m.data));
    assert.match(m.data.member.memberCode, /^SHP-/);
    const loan = await disburseLoan(api, { memberId: m.data.member.id, productId: id, purpose: 'Sewing machine', principalAmount: 20000, installmentCount: 46 }, { applicant: manager, approver: admin });
    assert.equal(loan.status, 201, JSON.stringify(loan.data));

    const off = await api.call(`/api/loan-products/${id}`, { method: 'PATCH', token: admin, body: { active: false } });
    assert.equal(off.data.product.active, false);
    const apply = await api.call('/api/loan-applications', { method: 'POST', token: manager, body: { memberId: m.data.member.id, productId: id, purpose: 'More stock', principalAmount: 10000, installmentCount: 20 } });
    assert.ok(apply.status === 400 || apply.status === 409, `${apply.status} ${JSON.stringify(apply.data)}`);
    assert.ok((await api.call('/api/reports/trial-balance', { token: admin })).data.balanced);
  });
});
