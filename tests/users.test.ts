import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, PASSWORD, type TestApi } from './helpers.ts';

let api: TestApi;
let admin: string; // ADMIN, org-progoti (usr-5, branch br-mirpur)
let manager: string; // BRANCH_MANAGER, org-progoti, br-mirpur (usr-1)
let field: string; // FIELD_OFFICER, org-progoti, br-mirpur
let accountant: string; // ACCOUNTANT, org-progoti, br-mirpur
let otherAdmin: string; // ADMIN, org-digonto

const NEW_PASSWORD = 'Shapla-Nodi-4821';
let seq = 0;
const email = (tag: string) => `${tag}-${++seq}@progoti.org`;

before(async () => {
  api = await startTestServer();
  admin = await api.login('admin@progoti.org');
  manager = await api.login('manager@progoti.org');
  field = await api.login('field@progoti.org');
  accountant = await api.login('accounts@progoti.org');
  otherAdmin = await api.login('admin@digonto.org');
});
after(() => api.close());

async function createUser(token: string, body: Record<string, unknown>) {
  return api.call('/api/users', {
    method: 'POST',
    token,
    body: { name: 'Test User', nameBn: 'পরীক্ষা ব্যবহারকারী', role: 'FIELD_OFFICER', branchId: 'br-mirpur', ...body },
  });
}

async function loginWith(address: string, password: string) {
  return api.call('/api/public/login', { method: 'POST', body: { email: address, password } });
}

/** Create a user and complete their first sign-in (password change). Returns the id, email and a usable token. */
async function onboard(token: string, body: Record<string, unknown>) {
  const address = (body.email as string) || email('staff');
  const created = await createUser(token, { ...body, email: address });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const first = await loginWith(address, created.data.temporaryPassword);
  assert.equal(first.status, 200);
  const changed = await api.call('/api/auth/change-password', {
    method: 'POST',
    token: first.data.token,
    body: { currentPassword: created.data.temporaryPassword, newPassword: NEW_PASSWORD },
  });
  assert.equal(changed.status, 200, JSON.stringify(changed.data));
  return { id: created.data.user.id as string, email: address, token: first.data.token as string };
}

describe('creating users and first sign-in', () => {
  test('admin creates a user; the temporary password is shown once and forces a change', async () => {
    const address = email('fo');
    const r = await createUser(admin, { email: address });
    assert.equal(r.status, 201);
    assert.match(r.data.temporaryPassword, /^[A-Za-z0-9]{4}(-[A-Za-z0-9]{4}){3}$/);
    assert.equal(r.data.user.mustChangePassword, true);
    assert.equal(r.data.user.passwordHash, undefined);

    const login = await loginWith(address, r.data.temporaryPassword);
    assert.equal(login.status, 200);
    assert.equal(login.data.user.mustChangePassword, true);
    const token = login.data.token;

    // Until the password is changed, only /me, change-password and logout work.
    const blocked = await api.call('/api/members', { token });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.data.code, 'PASSWORD_CHANGE_REQUIRED');
    assert.equal((await api.call('/api/me', { token })).status, 200);

    const changed = await api.call('/api/auth/change-password', {
      method: 'POST',
      token,
      body: { currentPassword: r.data.temporaryPassword, newPassword: NEW_PASSWORD },
    });
    assert.equal(changed.status, 200);
    assert.equal(changed.data.user.mustChangePassword, false);
    assert.equal((await api.call('/api/members', { token })).status, 200, 'same session now works');
    assert.equal((await loginWith(address, r.data.temporaryPassword)).status, 401, 'temporary password is gone');
    assert.equal((await loginWith(address, NEW_PASSWORD)).status, 200);
  });

  test('weak, reused and email-based passwords are rejected', async () => {
    const address = email('weak');
    const r = await createUser(admin, { email: address });
    const token = (await loginWith(address, r.data.temporaryPassword)).data.token;
    const local = address.split('@')[0];
    for (const newPassword of ['short', 'password123', 'aaaaaaaaaaaa', `${local}-2026!`, r.data.temporaryPassword, 'x'.repeat(129)]) {
      const c = await api.call('/api/auth/change-password', {
        method: 'POST',
        token,
        body: { currentPassword: r.data.temporaryPassword, newPassword },
      });
      assert.equal(c.status, 400, newPassword);
    }
    const wrongCurrent = await api.call('/api/auth/change-password', {
      method: 'POST',
      token,
      body: { currentPassword: 'not-it', newPassword: NEW_PASSWORD },
    });
    assert.equal(wrongCurrent.status, 400);
  });

  test('duplicate email returns 409, including an email used in another organization', async () => {
    assert.equal((await createUser(admin, { email: 'field@progoti.org' })).status, 409);
    assert.equal((await createUser(admin, { email: 'ADMIN@digonto.org' })).status, 409);
  });

  test('mass assignment: orgId, password hash and flags cannot be set on create (strict schema)', async () => {
    for (const extra of [{ orgId: 'org-digonto' }, { passwordHash: 'scrypt$x$y' }, { mustChangePassword: 0 }, { active: 1 }, { id: 'usr-1' }]) {
      const r = await createUser(admin, { email: email('mass'), ...extra });
      assert.equal(r.status, 400, JSON.stringify(extra));
    }
  });

  test('new staff are not listed as demo accounts on the login page', async () => {
    const r = await api.call('/api/public/config');
    const emails = r.data.demoAccounts.map((a: { email: string }) => a.email);
    assert.ok(emails.includes('admin@progoti.org'));
    assert.ok(!emails.some((e: string) => /^(fo|staff|weak)-/.test(e)));
  });
});

describe('who may manage whom', () => {
  test('field officers and accountants cannot list or create users', async () => {
    for (const token of [field, accountant]) {
      assert.equal((await api.call('/api/users', { token })).status, 403);
      assert.equal((await createUser(token, { email: email('nope') })).status, 403);
    }
  });

  test('branch manager: field officers and accountants in own branch only', async () => {
    assert.equal((await createUser(manager, { email: email('bm-fo') })).status, 201);
    assert.equal((await createUser(manager, { email: email('bm-acc'), role: 'ACCOUNTANT' })).status, 201);
    assert.equal((await createUser(manager, { email: email('bm-adm'), role: 'ADMIN' })).status, 403);
    assert.equal((await createUser(manager, { email: email('bm-bm'), role: 'BRANCH_MANAGER' })).status, 403);
    assert.equal((await createUser(manager, { email: email('bm-savar'), branchId: 'br-savar' })).status, 400);
    assert.equal((await createUser(manager, { email: email('bm-bogura'), branchId: 'br-bogura' })).status, 400);
  });

  test('branch manager sees only own-branch users, and cannot edit admins or other managers', async () => {
    const list = await api.call('/api/users', { token: manager });
    assert.equal(list.status, 200);
    assert.ok(list.data.users.every((u: { branchId: string }) => u.branchId === 'br-mirpur'));
    const adminRow = list.data.users.find((u: { email: string }) => u.email === 'admin@progoti.org');
    assert.equal(adminRow.manageable, false);

    assert.equal((await api.call('/api/users/usr-5', { method: 'PATCH', token: manager, body: { active: false } })).status, 403);
    assert.equal((await api.call('/api/users/usr-5/reset-password', { method: 'POST', token: manager })).status, 403);
  });

  test('branch manager cannot promote a field officer or move them to another branch', async () => {
    const fo = await onboard(manager, {});
    assert.equal((await api.call(`/api/users/${fo.id}`, { method: 'PATCH', token: manager, body: { role: 'BRANCH_MANAGER' } })).status, 403);
    assert.equal((await api.call(`/api/users/${fo.id}`, { method: 'PATCH', token: manager, body: { role: 'ADMIN' } })).status, 403);
    assert.equal((await api.call(`/api/users/${fo.id}`, { method: 'PATCH', token: manager, body: { branchId: 'br-savar' } })).status, 400);
    assert.equal((await api.call(`/api/users/${fo.id}`, { method: 'PATCH', token: manager, body: { role: 'ACCOUNTANT' } })).status, 200);
  });

  test('another organization cannot see, edit or reset our users (404, not 403)', async () => {
    const list = await api.call('/api/users', { token: otherAdmin });
    assert.ok(list.data.users.every((u: { email: string }) => u.email.endsWith('@digonto.org')));
    assert.equal((await api.call('/api/users/usr-2', { method: 'PATCH', token: otherAdmin, body: { active: false } })).status, 404);
    assert.equal((await api.call('/api/users/usr-2/reset-password', { method: 'POST', token: otherAdmin })).status, 404);
    assert.equal((await createUser(otherAdmin, { email: email('cross'), branchId: 'br-mirpur' })).status, 400);
  });

  test('nobody can change their own role, branch or status, or reset their own password', async () => {
    for (const body of [{ role: 'FIELD_OFFICER' }, { active: false }, { branchId: 'br-savar' }]) {
      assert.equal((await api.call('/api/users/usr-5', { method: 'PATCH', token: admin, body })).status, 403, JSON.stringify(body));
    }
    assert.equal((await api.call('/api/users/usr-1', { method: 'PATCH', token: manager, body: { role: 'ADMIN' } })).status, 403);
    assert.equal((await api.call('/api/users/usr-5/reset-password', { method: 'POST', token: admin })).status, 400);
    // Editing one's own display name is fine.
    const ok = await api.call('/api/users/usr-5', { method: 'PATCH', token: admin, body: { name: 'Nusrat Jahan' } });
    assert.equal(ok.status, 200);
  });

  test('unknown fields and empty updates are rejected', async () => {
    assert.equal((await api.call('/api/users/usr-2', { method: 'PATCH', token: admin, body: {} })).status, 400);
    assert.equal((await api.call('/api/users/usr-2', { method: 'PATCH', token: admin, body: { email: 'x@y.org' } })).status, 400);
    assert.equal((await api.call('/api/users/usr-2', { method: 'PATCH', token: admin, body: { orgId: 'org-digonto' } })).status, 400);
  });
});

describe('access changes take effect immediately', () => {
  test('deactivating a user ends their sessions and blocks sign-in; reactivating restores sign-in', async () => {
    const u = await onboard(admin, {});
    assert.equal((await api.call('/api/members', { token: u.token })).status, 200);
    assert.equal((await api.call(`/api/users/${u.id}`, { method: 'PATCH', token: admin, body: { active: false } })).status, 200);
    assert.equal((await api.call('/api/members', { token: u.token })).status, 401);
    assert.equal((await loginWith(u.email, NEW_PASSWORD)).status, 401);
    assert.equal((await api.call(`/api/users/${u.id}`, { method: 'PATCH', token: admin, body: { active: true } })).status, 200);
    assert.equal((await loginWith(u.email, NEW_PASSWORD)).status, 200);
  });

  test('a role change signs the user out; the new session carries the new role', async () => {
    const u = await onboard(admin, {});
    assert.equal((await api.call('/api/ledger/entry', { method: 'POST', token: u.token, body: {} })).status, 403);
    assert.equal((await api.call(`/api/users/${u.id}`, { method: 'PATCH', token: admin, body: { role: 'ACCOUNTANT' } })).status, 200);
    assert.equal((await api.call('/api/me', { token: u.token })).status, 401);
    const again = await loginWith(u.email, NEW_PASSWORD);
    assert.equal(again.data.user.role, 'ACCOUNTANT');
  });

  test('password reset: old password and sessions stop working; the new temporary one forces a change', async () => {
    const u = await onboard(admin, {});
    const reset = await api.call(`/api/users/${u.id}/reset-password`, { method: 'POST', token: admin });
    assert.equal(reset.status, 200);
    assert.equal((await api.call('/api/me', { token: u.token })).status, 401);
    assert.equal((await loginWith(u.email, NEW_PASSWORD)).status, 401);
    const login = await loginWith(u.email, reset.data.temporaryPassword);
    assert.equal(login.data.user.mustChangePassword, true);
    assert.equal((await api.call('/api/loans', { token: login.data.token })).status, 403);
  });

  test('changing your password keeps this session and signs out the others', async () => {
    const u = await onboard(admin, {});
    const second = (await loginWith(u.email, NEW_PASSWORD)).data.token;
    const r = await api.call('/api/auth/change-password', {
      method: 'POST',
      token: u.token,
      body: { currentPassword: NEW_PASSWORD, newPassword: 'Karnaphuli-Ghat-77' },
    });
    assert.equal(r.status, 200);
    assert.equal((await api.call('/api/me', { token: u.token })).status, 200);
    assert.equal((await api.call('/api/me', { token: second })).status, 401);
  });

  test('two admins demoting each other at the same time: at most one succeeds', async () => {
    const a = await onboard(admin, { role: 'ADMIN' });
    const b = await onboard(admin, { role: 'ADMIN' });
    // Leave a and b as the only active admins of the organization.
    assert.equal((await api.call('/api/users/usr-5', { method: 'PATCH', token: a.token, body: { active: false } })).status, 200);
    const [ab, ba] = await Promise.all([
      api.call(`/api/users/${b.id}`, { method: 'PATCH', token: a.token, body: { role: 'ACCOUNTANT' } }),
      api.call(`/api/users/${a.id}`, { method: 'PATCH', token: b.token, body: { role: 'ACCOUNTANT' } }),
    ]);
    const statuses = [ab.status, ba.status].sort();
    assert.ok(statuses[0] === 200 && statuses[1] !== 200, `got ${statuses}`);
    // Restore the seeded admin for any later test (whichever of a/b is still admin does it).
    const survivor = ab.status === 200 ? a : b;
    const relogin = (await loginWith(survivor.email, NEW_PASSWORD)).data.token;
    assert.equal((await api.call('/api/users/usr-5', { method: 'PATCH', token: relogin, body: { active: true } })).status, 200);
    // Deactivation ended the seeded admin's session; sign in again for the remaining tests.
    admin = await api.login('admin@progoti.org');
  });

  test('user changes are in the audit log, without passwords', async () => {
    const r = await api.call('/api/audit?limit=500', { token: admin });
    const actions = new Set(r.data.entries.map((e: { action: string }) => e.action));
    for (const a of ['user.create', 'user.update', 'user.password_reset', 'auth.password_changed', 'auth.password_change_failed']) {
      assert.ok(actions.has(a), a);
    }
    const text = JSON.stringify(r.data.entries);
    assert.ok(!text.includes(NEW_PASSWORD) && !text.includes('scrypt$'));
  });
});

describe('change-password brute force', () => {
  let limited: TestApi;
  before(async () => {
    limited = await startTestServer({ rateLimits: true });
  });
  after(() => limited.close());

  test('5 wrong current passwords lock the endpoint for that user', async () => {
    const token = await limited.login('field@progoti.org');
    const attempt = (currentPassword: string) =>
      limited.call('/api/auth/change-password', { method: 'POST', token, body: { currentPassword, newPassword: NEW_PASSWORD } });
    for (let i = 0; i < 5; i++) assert.equal((await attempt(`wrong-${i}`)).status, 400);
    assert.equal((await attempt(PASSWORD)).status, 429, 'even the right password is refused while locked');
  });
});
