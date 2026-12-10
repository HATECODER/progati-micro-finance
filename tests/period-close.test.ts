import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { disburseLoan, startTestServer, type TestApi } from './helpers.ts';

let api: TestApi;
let admin: string; // ADMIN, org-progoti
let manager: string; // BRANCH_MANAGER, br-mirpur
let field: string; // FIELD_OFFICER, br-mirpur
let accountant: string; // ACCOUNTANT, br-mirpur
let otherOrg: string; // ADMIN, org-digonto

const isoDay = (offset: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};
const today = isoDay(0);
/** The month before the current one, and its last day. */
const prevMonth = (() => {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
})();
const prevMonthEnd = (() => {
  const d = new Date();
  d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
})();

before(async () => {
  process.env.SMS_PROVIDER = 'console';
  api = await startTestServer();
  [admin, manager, field, accountant, otherOrg] = await Promise.all(
    ['admin@progoti.org', 'manager@progoti.org', 'field@progoti.org', 'accounts@progoti.org', 'admin@digonto.org'].map((e) => api.login(e)),
  );
});
after(() => api.close());

const post = (path: string, body: object, token: string) => api.call(path, { method: 'POST', token, body, headers: { 'Idempotency-Key': api.key() } });
const preview = (branchId: string, date: string, token = manager) => api.call(`/api/period-closes/day/preview?branchId=${branchId}&date=${date}`, { token });
const closeDay = (body: object, token = manager) => post('/api/period-closes/day', body, token);
const ledger = (entryDate: string, branchId = 'br-mirpur', token = admin) =>
  post('/api/ledger/entry', { branchId, category: 'OPERATING_EXPENSE', description: 'Stationery', amount: 100, entryDate }, token);

/** Close a day with exactly the system cash. */
async function closeExact(branchId: string, date: string, token = manager) {
  const p = await preview(branchId, date, token);
  assert.equal(p.status, 200, JSON.stringify(p.data));
  assert.deepEqual(p.data.preview.blockers, []);
  const r = await closeDay({ branchId, closeDate: date, countedCash: p.data.preview.systemCash }, token);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.dayClose;
}

describe('business date', () => {
  test('todayIso uses the business time zone, not UTC', async () => {
    const { todayIso } = await import('../src/server/security.ts');
    const saved = process.env.BUSINESS_TIMEZONE;
    try {
      process.env.BUSINESS_TIMEZONE = 'Asia/Dhaka';
      // 20:00 UTC on 1 March is 02:00 on 2 March in Dhaka (UTC+6).
      assert.equal(todayIso(new Date('2026-03-01T20:00:00Z')), '2026-03-02');
      assert.equal(todayIso(new Date('2026-03-01T17:59:00Z')), '2026-03-01');
    } finally {
      process.env.BUSINESS_TIMEZONE = saved;
    }
  });
});

describe('who may close', () => {
  test('field officers and accountants cannot close; managers only their own branch; other orgs see nothing', async () => {
    for (const t of [field, accountant]) {
      assert.equal((await closeDay({ branchId: 'br-mirpur', closeDate: isoDay(-2), countedCash: 0 }, t)).status, 403);
    }
    assert.equal((await preview('br-savar', isoDay(-2))).status, 404);
    assert.equal((await closeDay({ branchId: 'br-savar', closeDate: isoDay(-2), countedCash: 0 })).status, 404);
    assert.equal((await preview('br-mirpur', isoDay(-2), otherOrg)).status, 404);
    assert.equal((await post('/api/period-closes/month', { month: prevMonth }, manager)).status, 403);
    assert.equal((await closeDay({ branchId: 'br-mirpur', closeDate: isoDay(1), countedCash: 0 })).status, 409, 'future day');
    assert.equal((await closeDay({ branchId: 'br-mirpur', closeDate: '2026-02-30', countedCash: 0 })).status, 400);
    assert.equal((await closeDay({ branchId: 'br-mirpur', closeDate: isoDay(-2), countedCash: -1 })).status, 400);
  });
});

describe('day close', () => {
  test('locks the closed days: backdated postings are refused, later days still post', async () => {
    const before = await preview('br-mirpur', isoDay(-2));
    assert.equal(before.data.preview.fromDate, null);
    assert.ok(before.data.preview.systemCash > 0);

    const c = await closeExact('br-mirpur', isoDay(-2));
    assert.equal(c.difference, 0);
    assert.equal(c.status, 'CLOSED');

    for (const d of [isoDay(-2), isoDay(-3)]) {
      const r = await ledger(d);
      assert.equal(r.status, 409, JSON.stringify(r.data));
      assert.match(r.data.error, /closed through/);
    }
    assert.equal((await ledger(isoDay(-1))).status, 201);
    // Another branch is not affected.
    assert.equal((await ledger(isoDay(-3), 'br-savar')).status, 201);

    assert.equal((await closeDay({ branchId: 'br-mirpur', closeDate: isoDay(-2), countedCash: c.countedCash })).status, 409, 'same day twice');
    assert.equal((await closeDay({ branchId: 'br-mirpur', closeDate: isoDay(-3), countedCash: c.countedCash })).status, 409, 'earlier day');
    assert.deepEqual((await preview('br-mirpur', isoDay(-2))).data.preview.blockers.length, 1);
  });

  test('a cash difference must be explained, and is recorded', async () => {
    const p = (await preview('br-mirpur', isoDay(-1))).data.preview;
    assert.equal(p.fromDate, isoDay(-1));
    assert.equal(p.outflow, 100, 'the stationery posted after the last close');
    const short = { branchId: 'br-mirpur', closeDate: isoDay(-1), countedCash: p.systemCash - 100 };
    const r1 = await closeDay(short);
    assert.equal(r1.status, 400);
    assert.match(r1.data.error, /short by 100/);
    assert.equal((await closeDay({ ...short, note: 'too short' })).status, 400);
    const r2 = await closeDay({ ...short, note: 'Torn note returned to the bank' });
    assert.equal(r2.status, 201, JSON.stringify(r2.data));
    assert.equal(r2.data.dayClose.difference, -100);
    assert.equal(r2.data.dayClose.systemCash, p.systemCash);
  });

  test('only an admin reopens, only the latest close; the day then accepts corrections', async () => {
    const list = (await api.call('/api/period-closes', { token: admin })).data;
    const [latest, older] = list.dayCloses.filter((d: any) => d.branchId === 'br-mirpur');
    assert.equal(latest.closeDate, isoDay(-1));
    const reopen = (id: string, token = admin, reason = 'Late receipt found') => post(`/api/period-closes/day/${id}/reopen`, { reason }, token);

    assert.equal((await reopen(latest.id, manager)).status, 403);
    assert.equal((await reopen(latest.id, otherOrg)).status, 404);
    assert.equal((await reopen(older.id)).status, 409, 'not the latest');
    assert.equal((await reopen(latest.id, admin, 'x')).status, 400, 'reason required');

    const r = await reopen(latest.id);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.dayClose.status, 'REOPENED');
    assert.equal(r.data.dayClose.reopenReason, 'Late receipt found');
    assert.equal((await reopen(latest.id)).status, 409, 'twice');

    assert.equal((await ledger(isoDay(-1))).status, 201, 'reopened day accepts the correction');
    assert.equal((await ledger(isoDay(-2))).status, 409, 'the earlier close still holds');
    const again = await closeExact('br-mirpur', isoDay(-1));
    assert.equal(again.fromDate, isoDay(-1));
  });

  test('the close list shows per-branch status within scope', async () => {
    const mine = (await api.call('/api/period-closes', { token: accountant })).data;
    assert.deepEqual(mine.branches.map((b: any) => [b.branchId, b.closedThrough]), [['br-mirpur', isoDay(-1)]]);
    assert.ok(mine.dayCloses.every((d: any) => d.branchId === 'br-mirpur'));
    assert.equal((await api.call('/api/period-closes', { token: field })).status, 403);
    const theirs = (await api.call('/api/period-closes', { token: otherOrg })).data;
    assert.deepEqual(theirs.dayCloses, []);
    assert.deepEqual(theirs.branches.map((b: any) => b.branchId), ['br-bogura']);
  });
});

describe('the database enforces the lock and append-only books', () => {
  test('a direct insert into a closed day fails; journal and cash rows cannot be changed or deleted', async () => {
    const { getDb } = await import('../src/server/db/client.ts');
    const { sql } = await import('drizzle-orm');
    const db = getDb();
    await assert.rejects(
      db.execute(sql`insert into journal_entries (id, org_id, branch_id, entry_date, reference_no, description, source_type, created_by)
        values ('je-test', 'org-progoti', 'br-mirpur', ${isoDay(-2)}, 'X-1', 'sneaky', 'manual', 'test')`),
      (e: any) => /period closed/.test(String(e?.cause?.message ?? e?.message)),
    );
    await assert.rejects(db.execute(sql`update journal_entries set description = 'edited' where id = (select id from journal_entries limit 1)`), (e: any) => /append-only/.test(String(e?.cause?.message ?? e?.message)));
    await assert.rejects(db.execute(sql`delete from journal_lines where id = (select id from journal_lines limit 1)`), (e: any) => /append-only/.test(String(e?.cause?.message ?? e?.message)));
    await assert.rejects(db.execute(sql`update ledger_entries set amount = 1 where id = (select id from ledger_entries limit 1)`), (e: any) => /append-only/.test(String(e?.cause?.message ?? e?.message)));
  });
});

describe('month close', () => {
  test('needs every branch day-closed through the month end; then locks the month for good', async () => {
    const pv = await api.call(`/api/period-closes/month/preview?month=${prevMonth}`, { token: admin });
    assert.equal(pv.status, 200, JSON.stringify(pv.data));
    assert.ok(pv.data.preview.blockers.some((b: string) => b.includes('Savar')), JSON.stringify(pv.data.preview.blockers));
    assert.equal((await post('/api/period-closes/month', { month: prevMonth }, admin)).status, 409);

    // Savar closes exactly at the month end, so its latest close lies inside the month being closed.
    const savar = await closeExact('br-savar', prevMonthEnd, admin);

    const notEnded = await post('/api/period-closes/month', { month: today.slice(0, 7) }, admin);
    assert.equal(notEnded.status, 409);
    assert.match(notEnded.data.error, /not ended/);
    assert.equal((await post('/api/period-closes/month', { month: '2026-13' }, admin)).status, 400);

    const r = await post('/api/period-closes/month', { month: prevMonth }, admin);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.monthClose.endDate, prevMonthEnd);
    assert.equal(r.data.monthClose.snapshot.trialBalance.balanced, true);
    assert.deepEqual(r.data.monthClose.snapshot.branchCash.map((b: any) => b.branchId), ['br-mirpur', 'br-savar']);

    assert.equal((await post('/api/period-closes/month', { month: prevMonth }, admin)).status, 409, 'twice');
    const reopen = await post(`/api/period-closes/day/${savar.id}/reopen`, { reason: 'Late receipt found' }, admin);
    assert.equal(reopen.status, 409);
    assert.match(reopen.data.error, /month-closed/);

    const list = (await api.call('/api/period-closes', { token: admin })).data;
    assert.equal(list.monthCloses[0].month, prevMonth);
    assert.equal(list.branches.find((b: any) => b.branchId === 'br-savar').lockDate, prevMonthEnd);
    assert.equal((await ledger(prevMonthEnd, 'br-savar')).status, 409);
    assert.equal((await ledger(today, 'br-savar')).status, 201);
  });
});

describe('closing today', () => {
  test('refuses collections, savings, ledger entries and reversals for the branch until tomorrow', async () => {
    const m = await api.call('/api/members', {
      method: 'POST', token: manager,
      body: { samityId: 'sam-1', fullName: 'Close Test', fullNameBn: 'ক্লোজ টেস্ট', guardianName: 'Guardian', phone: '01711-555556', nid: '8200000000001', address: 'Dhaka', occupation: 'Trader', initialSavings: 1000 },
    });
    assert.equal(m.status, 201, JSON.stringify(m.data));
    const memberId = m.data.member.id;
    const loan = await disburseLoan(api, { memberId, productName: 'Jagoron', purpose: 'stock', principalAmount: 10000, interestRate: 12, installmentCount: 10, frequency: 'WEEKLY' }, { applicant: manager, approver: admin });
    assert.equal(loan.status, 201, JSON.stringify(loan.data));
    const loanId = loan.data.loan.id;
    const c = await post(`/api/loans/${loanId}/collect`, { amount: 1120 }, field);
    assert.equal(c.status, 201);

    const closed = await closeExact('br-mirpur', today);
    assert.equal(closed.fromDate, today);

    const tries = {
      collection: await post(`/api/loans/${loanId}/collect`, { amount: 1120 }, field),
      savings: await post('/api/savings/transaction', { memberId, type: 'DEPOSIT', amount: 500 }, field),
      ledger: await ledger(today),
      reversal: await post('/api/reversals', { referenceNo: c.data.collection.receiptNo, reason: 'Posted to the wrong member' }, manager),
    };
    for (const [what, r] of Object.entries(tries)) {
      assert.equal(r.status, 409, `${what}: ${JSON.stringify(r.data)}`);
      assert.match(r.data.error, /closed/, what);
    }
    // The other organization is untouched.
    assert.equal((await ledger(today, 'br-bogura', otherOrg)).status, 201);

    const tb = await api.call('/api/reports/trial-balance', { token: admin });
    assert.ok(tb.data.balanced);
  });
});
