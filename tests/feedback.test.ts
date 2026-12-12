import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, type TestApi } from './helpers.ts';

let api: TestApi;
let admin: string;
let manager: string;
let field: string;
let otherOrg: string;

before(async () => {
  api = await startTestServer();
  [admin, manager, field, otherOrg] = await Promise.all(
    ['admin@progoti.org', 'manager@progoti.org', 'field@progoti.org', 'admin@digonto.org'].map((e) => api.login(e)),
  );
});
after(() => api.close());

const send = (token: string, body: object) => api.call('/api/feedback', { method: 'POST', token, body });

test('any staff member can send feedback; it records who, role, branch and page', async () => {
  const r = await send(field, { kind: 'CONFUSING', message: 'সঞ্চয় ঘরটা কোথায় বুঝিনি', page: 'collection' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.feedback.role, 'FIELD_OFFICER');
  assert.equal(r.data.feedback.branchId, 'br-mirpur');
  assert.equal(r.data.feedback.page, 'collection');
  assert.equal(r.data.feedback.status, 'NEW');
  assert.equal((await send(manager, { kind: 'WISH', message: 'Print all sheets at once' })).status, 201);
});

test('rejects empty or unknown input', async () => {
  assert.equal((await send(field, { kind: 'PROBLEM', message: '  ' })).status, 400);
  assert.equal((await send(field, { kind: 'BUG', message: 'something broke' })).status, 400);
  assert.equal((await send(field, { kind: 'PROBLEM', message: 'x'.repeat(2001) })).status, 400);
  assert.equal((await api.call('/api/feedback', { method: 'POST', body: { kind: 'PROBLEM', message: 'no login' } })).status, 401);
});

test('only admins read and triage it, and only for their own organization', async () => {
  assert.equal((await api.call('/api/feedback', { token: manager })).status, 403);
  assert.equal((await api.call('/api/feedback', { token: field })).status, 403);

  const list = await api.call('/api/feedback', { token: admin });
  assert.equal(list.status, 200);
  assert.ok(list.data.feedback.length >= 2);
  assert.ok(list.data.feedback.every((f: any) => !('orgId' in f)));
  const item = list.data.feedback.find((f: any) => f.kind === 'CONFUSING');

  assert.equal((await api.call('/api/feedback', { token: otherOrg })).data.feedback.length, 0);
  const foreign = await api.call(`/api/feedback/${item.id}`, { method: 'PATCH', token: otherOrg, body: { status: 'DONE' } });
  assert.equal(foreign.status, 404);
  assert.equal((await api.call(`/api/feedback/${item.id}`, { method: 'PATCH', token: manager, body: { status: 'DONE' } })).status, 403);

  const done = await api.call(`/api/feedback/${item.id}`, { method: 'PATCH', token: admin, body: { status: 'DONE' } });
  assert.equal(done.status, 200, JSON.stringify(done.data));
  assert.equal(done.data.feedback.status, 'DONE');
  assert.ok(done.data.feedback.statusChangedAt);
  assert.equal((await api.call(`/api/feedback/${item.id}`, { method: 'PATCH', token: admin, body: { status: 'GONE' } })).status, 400);
});
