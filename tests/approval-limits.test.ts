import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, type TestApi } from './helpers.ts';

let api: TestApi;
let admin: string; // ADMIN, org-progoti (usr-5)
let manager: string; // BRANCH_MANAGER, br-mirpur (usr-1)
let field: string; // FIELD_OFFICER, br-mirpur (usr-2)
let otherOrg: string; // ADMIN, org-digonto

before(async () => {
  process.env.SMS_PROVIDER = 'console';
  api = await startTestServer();
  [admin, manager, field, otherOrg] = await Promise.all(
    ['admin@progoti.org', 'manager@progoti.org', 'field@progoti.org', 'admin@digonto.org'].map((e) => api.login(e)),
  );
});
after(() => api.close());

const terms = (principalAmount: number) => ({ productName: 'Jagoron', purpose: 'Shop stock', principalAmount, interestRate: 12, installmentCount: 20, frequency: 'WEEKLY' });
const setLimit = (managerApprovalLimit: number, token = admin) => api.call('/api/org/settings', { method: 'PATCH', token, body: { managerApprovalLimit } });

let nid = 8300000000000;
async function newMember() {
  const r = await api.call('/api/members', {
    method: 'POST', token: field,
    body: { samityId: 'sam-1', fullName: 'Limit Test', fullNameBn: 'লিমিট টেস্ট', guardianName: 'Guardian', phone: '01711-555557', nid: String(++nid), address: 'Dhaka', occupation: 'Trader', initialSavings: 1000 },
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.member.id as string;
}
async function apply(memberId: string, principal: number) {
  const r = await api.call('/api/loan-applications', { method: 'POST', token: field, body: { memberId, ...terms(principal) } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.application.id as string;
}
const approve = (id: string, token: string) => api.call(`/api/loan-applications/${id}/approve`, { method: 'POST', token, body: {} });
const disburse = (id: string, token = admin) => api.call(`/api/loan-applications/${id}/disburse`, { method: 'POST', token, headers: { 'Idempotency-Key': api.key() } });
const pending = async (id: string) => (await api.call('/api/loan-applications?status=PENDING', { token: manager })).data.applications.find((a: any) => a.id === id);

describe('organization settings', () => {
  test('only an admin changes the approval limit; the change is audited and per organization', async () => {
    const me = (await api.call('/api/me', { token: manager })).data;
    assert.equal(me.org.managerApprovalLimit, 100000, 'default');
    assert.equal((await setLimit(50000, manager)).status, 403);
    assert.equal((await setLimit(-1)).status, 400);
    assert.equal((await api.call('/api/org/settings', { method: 'PATCH', token: admin, body: { managerApprovalLimit: 50000, name: 'Hacked' } })).status, 400, 'only known settings');

    const r = await setLimit(50000);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.org.managerApprovalLimit, 50000);
    const audit = (await api.call('/api/audit', { token: admin })).data;
    const entry = (audit.entries ?? audit.audit ?? audit).find?.((e: any) => e.action === 'org.settings');
    assert.ok(entry, 'audited');
    assert.equal((await api.call('/api/me', { token: otherOrg })).data.org.managerApprovalLimit, 100000, 'other org unchanged');
  });
});

describe('approval limit', () => {
  test('at or below the limit a manager approves; above it only an admin', async () => {
    await setLimit(50000);
    const atLimit = await apply(await newMember(), 50000);
    assert.equal((await pending(atLimit)).requiresAdminApproval, false);
    assert.equal((await approve(atLimit, manager)).status, 200);

    const above = await apply(await newMember(), 50001);
    const p = await pending(above);
    assert.equal(p.requiresAdminApproval, true);
    assert.equal(p.exposure, 50001);
    const refused = await approve(above, manager);
    assert.equal(refused.status, 403);
    assert.match(refused.data.error, /above the manager approval limit of 50000/);
    const ok = await approve(above, admin);
    assert.equal(ok.status, 200, JSON.stringify(ok.data));

    // A manager may still reject one above the limit: saying no needs no extra authority.
    const another = await apply(await newMember(), 60000);
    const rejected = await api.call(`/api/loan-applications/${another}/reject`, { method: 'POST', token: manager, body: { note: 'Too large for this member' } });
    assert.equal(rejected.status, 200, JSON.stringify(rejected.data));
  });

  test('exposure counts principal still owed on open loans, so splitting does not get around it', async () => {
    await setLimit(50000);
    const memberId = await newMember();
    const first = await apply(memberId, 30000);
    assert.equal((await approve(first, manager)).status, 200);
    const d = await disburse(first);
    assert.equal(d.status, 201, JSON.stringify(d.data));

    // A second 30,000 would take the member to 60,000.
    const second = await apply(memberId, 30000);
    assert.equal((await pending(second)).exposure, 60000);
    assert.equal((await approve(second, manager)).status, 403);

    // Repaid principal no longer counts: after 10,000+ of principal comes back, a manager may approve.
    const loanId = d.data.loan.id;
    const pay = await api.call(`/api/loans/${loanId}/collect`, { method: 'POST', token: field, body: { amount: 12000 }, headers: { 'Idempotency-Key': api.key() } });
    assert.equal(pay.status, 201, JSON.stringify(pay.data));
    const exposure = (await pending(second)).exposure;
    assert.ok(exposure <= 50000, `exposure ${exposure}`);
    assert.equal((await approve(second, manager)).status, 200);
  });

  test('the limit can be 0 (every loan needs an admin), and raising it lets managers approve again', async () => {
    await setLimit(0);
    const a = await apply(await newMember(), 5000);
    assert.equal((await approve(a, manager)).status, 403);
    await setLimit(100000);
    assert.equal((await approve(a, manager)).status, 200);
  });

  test('the database refuses a manager approval above the limit even if the API is bypassed', async () => {
    await setLimit(50000);
    const id = await apply(await newMember(), 80000);
    const { getDb } = await import('../src/server/db/client.ts');
    const { sql } = await import('drizzle-orm');
    const db = getDb();
    await assert.rejects(
      db.execute(sql`update loan_applications set status = 'APPROVED', decided_by_id = 'usr-1', decided_by_name = 'x', decided_at = now() where id = ${id}`),
      (e: any) => /approval limit/.test(String(e?.cause?.message ?? e?.message)),
    );
    await db.execute(sql`update loan_applications set status = 'APPROVED', decided_by_id = 'usr-5', decided_by_name = 'x', decided_at = now() where id = ${id}`);
    await setLimit(100000);
  });
});
