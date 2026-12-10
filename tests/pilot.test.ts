/**
 * Simulated pilot: eight weeks of branch operations against the real API, with the clock moved
 * forward day by day. An independent model tracks every taka the simulation moves; after each day
 * the books, loan balances, savings, overdue statuses, PAR, SMS and (at the end) the MIS report
 * must agree with the model.
 *
 * Members behave differently: on-time payers, partial payers, members who skip meetings and catch
 * up, and a defaulter. Field officers lose signal and retry submissions with the same key.
 */
import { after, before, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { disburseLoan, startTestServer, type TestApi } from './helpers.ts';

const DAY = 86_400_000;
const START = Date.parse('2027-01-03T06:00:00Z'); // a Sunday: Shapla samity meets on Sundays
const WEEKS = 8;

// Deterministic randomness so a failure can be replayed.
let seed = 20270103;
const rand = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
const round10 = (n: number) => Math.max(0, Math.round(n / 10) * 10);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

type Profile = 'ontime' | 'partial' | 'skipper' | 'defaulter';

let api: TestApi;
let tokens: { admin: string; manager: string; field: string; accountant: string };
const relogin = async () => {
  // Sessions have a 12h absolute lifetime and the clock jumps a day at a time.
  const [admin, manager, field, accountant] = await Promise.all(
    ['admin@progoti.org', 'manager@progoti.org', 'field@progoti.org', 'accounts@progoti.org'].map((e) => api.login(e)),
  );
  tokens = { admin, manager, field, accountant };
};

// ---- the independent model -------------------------------------------------------------------
const flows: Array<{ date: string; kind: 'collect' | 'deposit' | 'withdraw' | 'disburse' | 'expense'; amount: number }> = [];
const paid = new Map<string, number>(); // loanId -> paidAmount
const savings = new Map<string, number>(); // memberId -> balance
const receipts: Array<{ receiptNo: string; amount: number; memberId: string }> = [];
let lienRate = 0;
let baseline: { cash: number; receivable: number; income: number };

const post = (path: string, body: unknown, token: string, key = api.key()) =>
  api.call(path, { method: 'POST', token, body, headers: { 'Idempotency-Key': key } });

async function accounts() {
  const tb = (await api.call('/api/reports/trial-balance', { token: tokens.admin })).data;
  const bal = (code: string) => {
    const r = tb.rows.find((x: any) => x.code === code);
    return r ? r.debit - r.credit : 0;
  };
  return { tb, cash: bal('1010'), receivable: bal('1200'), savingsLiability: -bal('2100'), income: -bal('4100') };
}

async function allLoans() {
  return (await api.call('/api/loans', { token: tokens.admin })).data.loans as any[];
}
async function allMembers() {
  return (await api.call('/api/members', { token: tokens.admin })).data.members as any[];
}

before(async () => {
  process.env.SMS_PROVIDER = 'console';
  mock.timers.enable({ apis: ['Date'], now: START });
  api = await startTestServer();
  await relogin();
  const me = (await api.call('/api/me', { token: tokens.admin })).data;
  lienRate = me.org.savingsLienRate ?? 0;
  for (const l of await allLoans()) paid.set(l.id, l.paidAmount);
  for (const m of await allMembers()) savings.set(m.id, m.savingsBalance);
  const a = await accounts();
  baseline = { cash: a.cash, receivable: a.receivable, income: a.income };
});
after(async () => {
  mock.timers.reset(); // restore the real clock first: the HTTP server's idle-connection timers need it
  api.server.closeAllConnections();
  await api.close();
  // PGlite armed its internal timers against the simulated 2027 clock; close it so they are cleared.
  const { closeDb } = await import('../src/server/db/client.ts');
  await closeDb();
});

test(`pilot: ${WEEKS} weeks of operations keep the books, balances and reports consistent`, async () => {
  const { refreshOverdueStatuses } = await import('../src/server/jobs.ts');
  const { processSmsOutbox, queueRepaymentReminders } = await import('../src/server/sms/index.ts');
  const smsSent: string[] = [];
  const recordingProvider = { name: 'pilot', send: async (to: string) => (smsSent.push(to), { ok: true, ref: 'pilot' }) };

  // ---- day 0 / 2: onboarding and disbursement --------------------------------------------------
  const profiles = new Map<string, Profile>([
    ['mem-1', 'ontime'], ['mem-2', 'partial'], ['mem-3', 'skipper'], ['mem-4', 'ontime'], ['mem-5', 'ontime'],
  ]);
  const newMembers: Array<{ samityId: string; profile: Profile; phone: string; smsOptIn: boolean }> = [
    { samityId: 'sam-1', profile: 'ontime', phone: '01711-000101', smsOptIn: true },
    { samityId: 'sam-1', profile: 'defaulter', phone: '01811-000102', smsOptIn: true },
    { samityId: 'sam-1', profile: 'partial', phone: '01911-000103', smsOptIn: false }, // opted out
    { samityId: 'sam-2', profile: 'skipper', phone: '01511-000104', smsOptIn: true },
    { samityId: 'sam-2', profile: 'ontime', phone: '01212-000105', smsOptIn: true }, // invalid operator prefix
  ];
  const optedIn = new Map<string, boolean>([['mem-1', true], ['mem-2', true], ['mem-3', true], ['mem-4', true], ['mem-5', true], ['mem-6', true]]);
  const meetingDay: Record<string, number> = { 'sam-1': 0, 'sam-2': 2 }; // Sunday, Tuesday (UTC day)
  let disbursedLoans = 0;

  async function onboard(samityId: string) {
    let i = 0;
    for (const nm of newMembers.filter((x) => x.samityId === samityId)) {
      i += 1;
      const r = await api.call('/api/members', {
        method: 'POST', token: tokens.manager,
        body: {
          samityId, fullName: `Pilot Member ${samityId}-${i}`, fullNameBn: `পাইলট সদস্য ${i}`, guardianName: 'Guardian Name',
          phone: nm.phone, nid: `19900000${samityId.slice(-1)}${String(i).padStart(5, '0')}`, address: 'Pilot village', occupation: 'Small trade',
          gender: i % 2 ? 'F' : 'M', smsOptIn: nm.smsOptIn, initialSavings: 500,
        },
      });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      const id = r.data.member.id as string;
      profiles.set(id, nm.profile);
      optedIn.set(id, nm.smsOptIn);
      savings.set(id, 500);
      flows.push({ date: iso(Date.now()), kind: 'deposit', amount: 500 });

      // Alternate a flat weekly loan and a declining weekly loan (custom terms: weekly meetings).
      const terms = i % 2
        ? { productName: 'Pilot Flat Weekly', interestMethod: 'FLAT', interestRate: 12, frequency: 'WEEKLY', principalAmount: 20000, installmentCount: 20 }
        : { productName: 'Pilot Declining Weekly', interestMethod: 'DECLINING', interestRate: 24, frequency: 'WEEKLY', principalAmount: 15000, installmentCount: 16 };
      const preview = await api.call('/api/loans/preview', { method: 'POST', token: tokens.manager, body: terms });
      // The field officer applies; the branch manager approves and disburses.
      const l = await disburseLoan(api, { ...terms, memberId: id, purpose: 'Pilot working capital' }, { applicant: tokens.field, approver: tokens.manager });
      assert.equal(l.status, 201, JSON.stringify(l.data));
      assert.equal(l.data.loan.totalPayable, preview.data.totalPayable, 'preview matches disbursement');
      paid.set(l.data.loan.id, 0);
      flows.push({ date: iso(Date.now()), kind: 'disburse', amount: terms.principalAmount });
      disbursedLoans += 1;
    }
  }

  const meetingsHeld = new Map<string, number>();
  let replays = 0;
  let rejectedWithdrawals = 0;
  let reminders = 0;

  for (let day = 0; day < WEEKS * 7; day += 1) {
    mock.timers.setTime(START + day * DAY);
    const today = iso(Date.now());
    await relogin();
    if (day === 0) await onboard('sam-1');
    if (day === 2) await onboard('sam-2');

    // ---- samity meetings -----------------------------------------------------------------------
    for (const [samityId, wd] of Object.entries(meetingDay)) {
      if (new Date(Date.now()).getUTCDay() !== wd) continue;
      const n = (meetingsHeld.get(samityId) ?? 0) + 1;
      meetingsHeld.set(samityId, n);
      const sheet = (await api.call(`/api/collection-sheet?samityId=${samityId}`, { token: tokens.field })).data;
      const entries: any[] = [];
      for (const row of sheet.rows) {
        const profile = profiles.get(row.member.id) ?? 'ontime';
        const skip = (profile === 'skipper' && n % 3 === 0) || (profile === 'defaulter' && n > 3);
        if (skip) continue;
        const sav = round10(rand() * 200);
        const loanRow = row.loans[0];
        let loanAmount = 0;
        if (loanRow && loanRow.dueNow > 0) {
          loanAmount = profile === 'partial' ? round10(loanRow.dueNow * 0.6) : loanRow.dueNow;
          loanAmount = Math.min(loanAmount, loanRow.outstanding);
        }
        if (loanAmount <= 0 && sav <= 0) continue;
        entries.push({
          memberId: row.member.id,
          ...(loanAmount > 0 ? { loanId: loanRow.id, loanAmount } : {}),
          ...(sav > 0 ? { savingsAmount: sav } : {}),
        });
      }
      if (entries.length === 0) continue;
      const key = api.key();
      const body = { samityId, entries };
      const r = await post('/api/collection-sheet/submit', body, tokens.field, key);
      assert.equal(r.status, 201, `${today} ${samityId}: ${JSON.stringify(r.data)}`);
      if (rand() < 0.35) {
        // Signal dropped before the response arrived: the offline queue re-sends the same key.
        const again = await post('/api/collection-sheet/submit', body, tokens.field, key);
        assert.equal(again.headers.get('idempotent-replayed'), 'true');
        assert.deepEqual(again.data, r.data);
        replays += 1;
      }
      for (const e of entries) {
        if (e.loanAmount) {
          paid.set(e.loanId, (paid.get(e.loanId) ?? 0) + e.loanAmount);
          flows.push({ date: today, kind: 'collect', amount: e.loanAmount });
        }
        if (e.savingsAmount) {
          savings.set(e.memberId, (savings.get(e.memberId) ?? 0) + e.savingsAmount);
          flows.push({ date: today, kind: 'deposit', amount: e.savingsAmount });
        }
      }
      for (const rc of r.data.receipts) receipts.push(rc);
    }

    // ---- mid-week: a withdrawal request and an office expense -----------------------------------
    if (new Date(Date.now()).getUTCDay() === 3) {
      const loansNow = await allLoans();
      const memberIds = [...savings.keys()].filter((id) => !['mem-6', 'mem-7'].includes(id));
      const memberId = pick(memberIds);
      const amount = round10(500 + rand() * 4000);
      const outstanding = loansNow.filter((l) => l.memberId === memberId && l.status !== 'COMPLETED').reduce((s, l) => s + l.outstandingAmount, 0);
      const available = Math.max(0, (savings.get(memberId) ?? 0) - Math.ceil((outstanding * lienRate) / 100));
      const r = await post('/api/savings/transaction', { memberId, type: 'WITHDRAWAL', amount }, tokens.accountant);
      if (amount <= available) {
        assert.equal(r.status, 201, `withdrawal within lien refused: ${JSON.stringify(r.data)}`);
        savings.set(memberId, (savings.get(memberId) ?? 0) - amount);
        flows.push({ date: today, kind: 'withdraw', amount });
        receipts.push({ receiptNo: r.data.transaction.receiptNo, amount, memberId });
      } else {
        assert.equal(r.status, 400, `withdrawal beyond lien allowed (amount ${amount}, available ${available})`);
        rejectedWithdrawals += 1;
      }
      const exp = round10(300 + rand() * 1200);
      const e = await post('/api/ledger/entry', { branchId: 'br-mirpur', direction: 'OUTFLOW', category: 'OPERATING_EXPENSE', description: 'Pilot office expense', amount: exp }, tokens.manager);
      assert.equal(e.status, 201, JSON.stringify(e.data));
      flows.push({ date: today, kind: 'expense', amount: exp });
    }

    // ---- nightly jobs ---------------------------------------------------------------------------
    await refreshOverdueStatuses(today);
    const queued = await queueRepaymentReminders(today);
    assert.equal(await queueRepaymentReminders(today), 0, 'reminders are not queued twice');
    reminders += queued;
    await processSmsOutbox(recordingProvider, 500);

    // ---- invariants -----------------------------------------------------------------------------
    const sum = (k: string) => flows.filter((f) => f.kind === k).reduce((s, f) => s + f.amount, 0);
    const a = await accounts();
    assert.ok(a.tb.balanced, `${today}: trial balance out of balance`);
    const bs = (await api.call('/api/reports/balance-sheet', { token: tokens.admin })).data;
    assert.ok(bs.balanced, `${today}: balance sheet out of balance`);

    const expectedCash = baseline.cash + sum('collect') + sum('deposit') - sum('withdraw') - sum('disburse') - sum('expense');
    assert.equal(a.cash, expectedCash, `${today}: cash`);
    // Δ receivable = disbursed − principal repaid; Δ income = service charge repaid; both repaid = collections.
    assert.equal(sum('disburse') - (a.receivable - baseline.receivable) + (a.income - baseline.income), sum('collect'), `${today}: loan accounts vs collections`);

    const loansNow = await allLoans();
    const membersNow = await allMembers();
    for (const l of loansNow) {
      assert.equal(l.paidAmount, paid.get(l.id), `${today}: paid on ${l.loanCode}`);
      assert.equal(l.status === 'COMPLETED', l.outstandingAmount === 0, `${today}: completion of ${l.loanCode}`);
    }
    for (const m of membersNow) assert.equal(m.savingsBalance, savings.get(m.id), `${today}: savings of ${m.memberCode}`);
    assert.equal(a.savingsLiability, membersNow.reduce((s, m) => s + m.savingsBalance, 0), `${today}: savings liability`);

    const par = (await api.call('/api/reports/par', { token: tokens.admin })).data;
    assert.equal(a.receivable, par.totalPrincipalOutstanding, `${today}: receivable vs PAR principal`);
    assert.equal(par.buckets.reduce((s: number, b: any) => s + b.principalOutstanding, 0), par.totalPrincipalOutstanding);
    assert.ok(par.par30 <= par.par1 + 1e-9 && par.par90 <= par.par30 + 1e-9, `${today}: PAR ordering`);
    for (const pl of par.loans) {
      const l = loansNow.find((x) => x.id === pl.id)!;
      assert.equal(l.status === 'OVERDUE', pl.daysPastDue > 0, `${today}: ${l.loanCode} status ${l.status} but ${pl.daysPastDue} days past due`);
    }
  }

  // ---- end of pilot ----------------------------------------------------------------------------
  const end = iso(Date.now());
  const loansEnd = await allLoans();
  const par = (await api.call('/api/reports/par', { token: tokens.admin })).data;

  // The defaulter's loan must have aged into PAR; on-time payers must not be overdue.
  const overdue = loansEnd.filter((l) => l.status === 'OVERDUE');
  assert.ok(overdue.length >= 1, 'the defaulter shows up as overdue');
  assert.ok(par.par30 > 0, 'PAR > 30 days is non-zero after the defaulter stops paying for 5 weeks');
  for (const [memberId, p] of profiles) {
    if (p !== 'ontime') continue;
    const l = loansEnd.find((x) => x.memberId === memberId && x.status !== 'COMPLETED');
    if (l) assert.notEqual(l.status, 'OVERDUE', `on-time payer ${memberId} marked overdue`);
  }

  // Every receipt resolves with the right amount.
  for (const r of receipts) {
    const rec = await api.call(`/api/receipts/${r.receiptNo}`, { token: tokens.admin });
    assert.equal(rec.status, 200, r.receiptNo);
    assert.equal(rec.data.amount, r.amount, r.receiptNo);
  }

  // SMS: one receipt message per receipt for opted-in members; invalid numbers are skipped, never sent.
  const sms = (await api.call('/api/sms/outbox?limit=500', { token: tokens.admin })).data.messages as any[];
  const receiptSms = sms.filter((m) => m.kind === 'RECEIPT');
  const expectedReceiptSms = receipts.filter((r) => optedIn.get(r.memberId)).length;
  assert.equal(receiptSms.length, expectedReceiptSms, 'receipt SMS count');
  assert.ok(receiptSms.every((m) => m.status === 'SENT' || (m.status === 'SKIPPED' && m.lastError === 'invalid mobile number')));
  assert.ok(sms.some((m) => m.status === 'SKIPPED'), 'the invalid number was skipped');
  assert.ok(!smsSent.some((to) => to.startsWith('88012')), 'nothing sent to the invalid number');
  assert.ok(sms.every((m) => m.status !== 'PENDING' && m.status !== 'SENDING'), 'outbox drained');
  // The reminder job covers every organisation: count Digonto's notices too.
  const digonto = (await api.call('/api/sms/outbox?limit=500', { token: await api.login('admin@digonto.org') })).data.messages as any[];
  const notices = [...sms, ...digonto].filter((m) => m.kind === 'REMINDER' || m.kind === 'OVERDUE');
  assert.equal(notices.length, reminders, 'reminder + overdue notices match what the job reported');
  assert.ok(sms.length < 500, 'SMS log not truncated');

  // MIS for the pilot period (day 1 onwards, after day-0 onboarding).
  const from = iso(START + DAY);
  const inPeriod = (k: string) => flows.filter((f) => f.kind === k && f.date >= from).reduce((s, f) => s + f.amount, 0);
  const mis = (await api.call(`/api/reports/mis?from=${from}&to=${end}`, { token: tokens.admin })).data;
  assert.equal(mis.total.amountDisbursed, inPeriod('disburse'), 'MIS disbursed');
  assert.equal(mis.total.collectedInPeriod, inPeriod('collect'), 'MIS collected');
  assert.equal(mis.total.savingsDeposits, inPeriod('deposit'), 'MIS deposits');
  assert.equal(mis.total.savingsWithdrawals, inPeriod('withdraw'), 'MIS withdrawals');
  assert.ok(mis.total.otrPercent > 0 && mis.total.otrPercent < 100, `OTR ${mis.total.otrPercent} reflects partial and missed payments`);

  const a = await accounts();
  console.log(
    JSON.stringify({
      pilot: { weeks: WEEKS, start: iso(START), end, newMembers: newMembers.length, loansDisbursed: disbursedLoans },
      activity: {
        meetings: Object.fromEntries(meetingsHeld), receipts: receipts.length, offlineReplays: replays, rejectedWithdrawals,
        collected: flows.filter((f) => f.kind === 'collect').reduce((s, f) => s + f.amount, 0),
        deposits: flows.filter((f) => f.kind === 'deposit').reduce((s, f) => s + f.amount, 0),
        withdrawals: flows.filter((f) => f.kind === 'withdraw').reduce((s, f) => s + f.amount, 0),
      },
      endState: {
        cash: a.cash, loansReceivable: a.receivable, overdueLoans: overdue.map((l) => l.loanCode), par1: par.par1, par30: par.par30,
        otr: mis.total.otrPercent, smsSent: smsSent.length, smsSkipped: sms.filter((m) => m.status === 'SKIPPED').length, reminders,
      },
    }),
  );
});
