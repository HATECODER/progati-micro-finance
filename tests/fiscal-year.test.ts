import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, type TestApi } from './helpers.ts';
import { fiscalEndYearOf, fiscalYear } from '../src/server/fiscalYear.ts';

let api: TestApi;
let admin: string; // ADMIN, org-progoti
let manager: string; // BRANCH_MANAGER, br-mirpur
let otherOrg: string; // ADMIN, org-digonto

const isoDay = (offset: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};
const today = isoDay(0);
/** With the fiscal year starting this month, the last one that ended closes at the end of last month. */
const startMonth = new Date().getUTCMonth() + 1;
const yearEnd = (() => {
  const d = new Date();
  d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
})();
const endYear = fiscalEndYearOf(startMonth, yearEnd);
const fy = fiscalYear(startMonth, endYear);
const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

before(async () => {
  process.env.SMS_PROVIDER = 'console';
  api = await startTestServer();
  [admin, manager, otherOrg] = await Promise.all(['admin@progoti.org', 'manager@progoti.org', 'admin@digonto.org'].map((e) => api.login(e)));
  const { getDb } = await import('../src/server/db/client.ts');
  const { sql } = await import('drizzle-orm');
  await getDb().execute(sql`update organizations set fiscal_year_start_month = ${startMonth} where id = 'org-progoti'`);
});
after(() => api.close());

const post = (path: string, body: object, token: string) => api.call(path, { method: 'POST', token, body, headers: { 'Idempotency-Key': api.key() } });
const ledger = (branchId: string, category: 'OTHER_INCOME' | 'OPERATING_EXPENSE', amount: number, entryDate: string) =>
  post('/api/ledger/entry', { branchId, category, description: 'Fiscal test', amount, entryDate }, admin);
const closeYear = (year: number, token = admin) => post('/api/period-closes/year', { endYear: year }, token);
const yearPreview = (year: number, token = admin) => api.call(`/api/period-closes/year/preview?endYear=${year}`, { token });
const incomeStatement = async (from: string, to: string) => (await api.call(`/api/reports/income-statement?from=${from}&to=${to}`, { token: admin })).data;
const balanceSheet = async (asOf?: string) => (await api.call(`/api/reports/balance-sheet${asOf ? `?asOf=${asOf}` : ''}`, { token: admin })).data;
const trialBalance = async (asOf?: string) => (await api.call(`/api/reports/trial-balance${asOf ? `?asOf=${asOf}` : ''}`, { token: admin })).data;

async function closeDayExact(branchId: string, date: string) {
  const p = await api.call(`/api/period-closes/day/preview?branchId=${branchId}&date=${date}`, { token: admin });
  const r = await post('/api/period-closes/day', { branchId, closeDate: date, countedCash: p.data.preview.systemCash }, admin);
  assert.equal(r.status, 201, JSON.stringify(r.data));
}

describe('fiscal year dates', () => {
  test('July–June and calendar years', () => {
    assert.deepEqual(fiscalYear(7, 2026), { label: '2025-26', startDate: '2025-07-01', endDate: '2026-06-30' });
    assert.deepEqual(fiscalYear(1, 2026), { label: '2026', startDate: '2026-01-01', endDate: '2026-12-31' });
    assert.deepEqual(fiscalYear(3, 2025), { label: '2024-25', startDate: '2024-03-01', endDate: '2025-02-28' });
    assert.equal(fiscalEndYearOf(7, '2026-06-30'), 2026);
    assert.equal(fiscalEndYearOf(7, '2026-07-01'), 2027);
    assert.equal(fiscalEndYearOf(1, '2026-07-01'), 2026);
  });
});

describe('fiscal year close', () => {
  test('needs every month of the year closed first; only admins close', async () => {
    // Income in one branch and an expense in the other, inside the fiscal year.
    assert.equal((await ledger('br-mirpur', 'OTHER_INCOME', 5000, addDays(yearEnd, -5))).status, 201);
    assert.equal((await ledger('br-savar', 'OPERATING_EXPENSE', 2000, addDays(yearEnd, -3))).status, 201);

    const list = (await api.call('/api/period-closes', { token: admin })).data;
    assert.equal(list.fiscalYearStartMonth, startMonth);
    assert.equal(list.nextFiscalYear.endYear, endYear);
    assert.equal(list.nextFiscalYear.endDate, yearEnd);

    const p = await yearPreview(endYear);
    assert.equal(p.status, 200, JSON.stringify(p.data));
    assert.ok(p.data.preview.blockers.some((b: string) => /Close every month/.test(b)), JSON.stringify(p.data.preview.blockers));
    assert.equal((await closeYear(endYear)).status, 409);
    assert.equal((await closeYear(endYear, manager)).status, 403);
    assert.equal((await yearPreview(endYear, manager)).status, 403);
    assert.equal((await closeYear(endYear + 1)).status, 409, 'has not ended');
  });

  test('carries every branch\'s income and expenses into Accumulated Surplus; reports stay right', async () => {
    await closeDayExact('br-mirpur', yearEnd);
    await closeDayExact('br-savar', yearEnd);
    const m = await post('/api/period-closes/month', { month: yearEnd.slice(0, 7) }, admin);
    assert.equal(m.status, 201, JSON.stringify(m.data));

    const isBefore = await incomeStatement(fy.startDate, fy.endDate);
    const allTimeBefore = await incomeStatement('2000-01-01', yearEnd);
    const bsBefore = await balanceSheet();
    assert.ok(isBefore.totalIncome >= 5000 && isBefore.totalExpenses >= 2000);

    const p = (await yearPreview(endYear)).data.preview;
    assert.deepEqual(p.blockers, []);
    assert.equal(p.label, fy.label);
    // Everything not yet closed through the year end is carried (earlier years included, on the first close).
    assert.equal(p.snapshot.totalIncome, allTimeBefore.totalIncome);
    assert.equal(p.snapshot.totalExpenses, allTimeBefore.totalExpenses);
    assert.equal(p.snapshot.surplus, allTimeBefore.netSurplus);

    const r = await closeYear(endYear);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.yearClose.label, fy.label);
    assert.equal(r.data.yearClose.endDate, yearEnd);
    const mirpur = r.data.yearClose.snapshot.branches.find((b: any) => b.branchId === 'br-mirpur');
    const savar = r.data.yearClose.snapshot.branches.find((b: any) => b.branchId === 'br-savar');
    assert.ok(mirpur.income >= 5000);
    assert.ok(savar.expenses >= 2000);

    // The year's income statement is unchanged: closing entries are not income or expenses.
    assert.deepEqual(await incomeStatement(fy.startDate, fy.endDate), isBefore);
    // At the year end, income and expense accounts are zero and the surplus sits in 3200.
    const tb = await trialBalance(yearEnd);
    assert.ok(tb.balanced);
    for (const row of tb.rows.filter((x: any) => x.type === 'INCOME' || x.type === 'EXPENSE')) {
      assert.equal(row.debit + row.credit, 0, `${row.code} not closed`);
    }
    const bsAtEnd = await balanceSheet(yearEnd);
    assert.ok(bsAtEnd.balanced);
    assert.equal(bsAtEnd.equity.find((e: any) => e.code === '3200').amount, p.snapshot.surplus);
    assert.equal(bsAtEnd.equity.find((e: any) => e.code === 'RS').amount, 0);
    // Today's balance sheet: same equity in total, now split between 3200 and the current year.
    const bsAfter = await balanceSheet();
    assert.ok(bsAfter.balanced);
    assert.equal(bsAfter.totalEquity, bsBefore.totalEquity);
    assert.equal(bsAfter.totalAssets, bsBefore.totalAssets);
  });

  test('once only, in order, final; postings after the year end carry on', async () => {
    assert.equal((await closeYear(endYear)).status, 409, 'twice');
    assert.equal((await closeYear(endYear - 1)).status, 409, 'an earlier year');
    const list = (await api.call('/api/period-closes', { token: admin })).data;
    assert.equal(list.yearCloses[0].label, fy.label);
    assert.equal(list.nextFiscalYear.endYear, endYear + 1);

    const before = await incomeStatement(addDays(yearEnd, 1), today);
    assert.equal((await ledger('br-mirpur', 'OTHER_INCOME', 700, today)).status, 201);
    const after = await incomeStatement(addDays(yearEnd, 1), today);
    assert.equal(after.totalIncome, before.totalIncome + 700);
    assert.ok((await trialBalance()).balanced);

    // Other organizations see none of it.
    const theirs = (await api.call('/api/period-closes', { token: otherOrg })).data;
    assert.deepEqual(theirs.yearCloses, []);
  });

  test('the database only lets closing entries into a closed period with a matching year close', async () => {
    const { getDb } = await import('../src/server/db/client.ts');
    const { sql } = await import('drizzle-orm');
    const db = getDb();
    const msg = (e: any) => String(e?.cause?.message ?? e?.message);
    await assert.rejects(
      db.execute(sql`insert into journal_entries (id, org_id, branch_id, entry_date, reference_no, description, source_type, source_id, created_by)
        values ('je-fake-close', 'org-progoti', 'br-mirpur', ${yearEnd}, 'FYC-X', 'sneaky', 'year_close', 'fyc-nope', 'test')`),
      (e: any) => /no matching fiscal year close/.test(msg(e)),
    );
    await assert.rejects(db.execute(sql`update fiscal_year_closes set label = 'x'`), (e: any) => /append-only/.test(msg(e)));
    await assert.rejects(db.execute(sql`delete from month_closes`), (e: any) => /append-only/.test(msg(e)));
  });
});
