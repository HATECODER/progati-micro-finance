import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CalendarCheck, Lock, RotateCcw, X } from 'lucide-react';
import type { BranchCloseStatus, DayClose, DayClosePreview, FiscalYearPreview, MonthClosePreview, UserRole } from '../../shared/types.ts';
import { api, type PeriodCloseList } from '../api.ts';
import { formatBDT, formatDate, type Lang } from '../i18n.ts';

const NOTE_MIN = 10;

interface PeriodClosePanelProps {
  role: UserRole;
  lang: Lang;
  /** Reload the workspace after a close changes what can be posted. */
  onChanged: () => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
}

function previousMonth(today: string): string {
  const [y, m] = today.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

function errorText(err: unknown, fallback: string) {
  return err instanceof Error ? err.message : fallback;
}

/** Day-end cash count and close per branch, reopen (admin) and month-end close (admin). */
export function PeriodClosePanel({ role, lang, onChanged, onNotify }: PeriodClosePanelProps) {
  const bn = lang === 'bn';
  const [data, setData] = useState<PeriodCloseList | null>(null);
  const [closing, setClosing] = useState<BranchCloseStatus | null>(null);
  const [reopening, setReopening] = useState<DayClose | null>(null);
  const [monthOpen, setMonthOpen] = useState(false);
  const [yearOpen, setYearOpen] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const canClose = role === 'ADMIN' || role === 'BRANCH_MANAGER';
  const isAdmin = role === 'ADMIN';

  const load = useCallback(async () => {
    try {
      setData(await api.listPeriodCloses());
    } catch (err) {
      onNotify(errorText(err, 'Failed to load closes'), true);
    }
  }, [onNotify]);

  useEffect(() => {
    void load();
  }, [load]);

  async function done(msg: string) {
    onNotify(msg);
    await load();
    await onChanged();
  }

  if (!data) return null;
  const branchName = (id: string) => {
    const b = data.branches.find((x) => x.branchId === id);
    return b ? (bn ? b.branchNameBn : b.branchName) : id;
  };
  const latestClosedId = new Map<string, string>();
  for (const d of data.dayCloses) if (d.status === 'CLOSED' && !latestClosedId.has(d.branchId)) latestClosedId.set(d.branchId, d.id);
  const lastMonth = data.monthCloses[0];
  const lastYear = data.yearCloses[0];

  return (
    <div className="rounded-xl border border-[#DCE2DA] bg-white p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Lock className="h-4 w-4 text-[#0F5E48]" />
          <h3 className="text-sm font-semibold text-[#18221E]">{bn ? 'দিন ও মাস শেষ বন্ধ' : 'Day-end and month-end close'}</h3>
          {lastMonth && (
            <span className="rounded-full bg-[#E7F1EC] px-2 py-0.5 text-xs text-[#0F5E48]">
              {bn ? `মাস বন্ধ: ${lastMonth.month}` : `Month closed: ${lastMonth.month}`}
            </span>
          )}
          {lastYear && (
            <span className="rounded-full bg-[#EEF1ED] px-2 py-0.5 text-xs text-[#18221E]">
              {bn ? `অর্থবছর বন্ধ: ${lastYear.label}` : `Fiscal year closed: ${lastYear.label}`}
            </span>
          )}
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={() => setShowHistory((v) => !v)} className="rounded-lg border border-[#DCE2DA] px-3 py-1.5 text-xs font-medium text-[#5B6862] hover:bg-[#FAFBF9]">
            {showHistory ? (bn ? 'ইতিহাস লুকান' : 'Hide history') : bn ? 'ইতিহাস' : 'History'}
          </button>
          {isAdmin && (
            <button type="button" onClick={() => setYearOpen(true)} className="rounded-lg border border-[#18221E] px-3 py-1.5 text-xs font-semibold text-[#18221E] hover:bg-[#FAFBF9]">
              {bn ? 'অর্থবছর বন্ধ করুন' : 'Close fiscal year'}
            </button>
          )}
          {isAdmin && (
            <button type="button" onClick={() => setMonthOpen(true)} className="rounded-lg bg-[#18221E] px-3 py-1.5 text-xs font-semibold text-white hover:bg-black">
              {bn ? 'মাস বন্ধ করুন' : 'Close a month'}
            </button>
          )}
        </div>
      </div>

      <div className="divide-y divide-[#EEF1EC]">
        {data.branches.map((b) => (
          <div key={b.branchId} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <span className="font-medium text-[#18221E]">{bn ? b.branchNameBn : b.branchName}</span>
            <span className="text-[#5B6862]">
              {b.lockDate
                ? bn ? `${formatDate(b.lockDate, lang)} পর্যন্ত বন্ধ` : `Closed through ${formatDate(b.lockDate, lang)}`
                : bn ? 'এখনো কোনো দিন বন্ধ হয়নি' : 'No day closed yet'}
            </span>
            {canClose && (
              <button type="button" onClick={() => setClosing(b)} className="inline-flex items-center gap-1 rounded-lg bg-[#0F5E48] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0B4A39]">
                <CalendarCheck className="h-3.5 w-3.5" />
                {bn ? 'দিন বন্ধ করুন' : 'Close day'}
              </button>
            )}
          </div>
        ))}
      </div>

      {showHistory && (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-[#5B6862]">
              <tr>
                <th className="py-1.5 pr-3">{bn ? 'শাখা' : 'Branch'}</th>
                <th className="py-1.5 pr-3">{bn ? 'সময়কাল' : 'Period'}</th>
                <th className="py-1.5 pr-3 text-right">{bn ? 'হিসাবে নগদ' : 'Book cash'}</th>
                <th className="py-1.5 pr-3 text-right">{bn ? 'গণনা' : 'Counted'}</th>
                <th className="py-1.5 pr-3 text-right">{bn ? 'পার্থক্য' : 'Difference'}</th>
                <th className="py-1.5 pr-3">{bn ? 'বন্ধকারী' : 'Closed by'}</th>
                <th className="py-1.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EEF1EC]">
              {data.dayCloses.map((d) => (
                <tr key={d.id} className={d.status === 'REOPENED' ? 'text-[#8A958F] line-through decoration-[#C9D0C6]' : ''}>
                  <td className="py-1.5 pr-3">{branchName(d.branchId)}</td>
                  <td className="py-1.5 pr-3">
                    {d.fromDate && d.fromDate !== d.closeDate ? `${formatDate(d.fromDate, lang)} – ` : ''}
                    {formatDate(d.closeDate, lang)}
                  </td>
                  <td className="font-mono-num py-1.5 pr-3 text-right">{formatBDT(d.systemCash, lang)}</td>
                  <td className="font-mono-num py-1.5 pr-3 text-right">{formatBDT(d.countedCash, lang)}</td>
                  <td className={`font-mono-num py-1.5 pr-3 text-right ${d.difference < 0 ? 'text-[#B93815]' : d.difference > 0 ? 'text-[#0F5E48]' : ''}`} title={d.note ?? undefined}>
                    {d.difference === 0 ? '—' : `${d.difference > 0 ? '+' : '−'}${formatBDT(Math.abs(d.difference), lang)}`}
                  </td>
                  <td className="py-1.5 pr-3" title={d.reopenReason ? `${bn ? 'পুনরায় খোলা' : 'Reopened'}: ${d.reopenReason} (${d.reopenedByName})` : undefined}>
                    {d.closedByName}
                  </td>
                  <td className="py-1.5 text-right">
                    {isAdmin && latestClosedId.get(d.branchId) === d.id && (
                      <button type="button" onClick={() => setReopening(d)} className="inline-flex items-center gap-1 text-[#B93815] hover:underline">
                        <RotateCcw className="h-3 w-3" />
                        {bn ? 'পুনরায় খুলুন' : 'Reopen'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {data.dayCloses.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-3 text-center text-[#5B6862]">{bn ? 'কোনো রেকর্ড নেই' : 'No closes yet'}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {closing && <CloseDayModal branch={closing} today={data.today} lang={lang} onClose={() => setClosing(null)} onDone={done} onNotify={onNotify} />}
      {reopening && <ReopenModal close={reopening} branch={branchName(reopening.branchId)} lang={lang} onClose={() => setReopening(null)} onDone={done} onNotify={onNotify} />}
      {yearOpen && <YearCloseModal next={data.nextFiscalYear.endYear} branchName={branchName} lang={lang} onClose={() => setYearOpen(false)} onDone={done} onNotify={onNotify} />}
      {monthOpen && <MonthCloseModal suggested={previousMonth(data.today)} lang={lang} onClose={() => setMonthOpen(false)} onDone={done} onNotify={onNotify} />}
    </div>
  );
}

interface ModalShellProps {
  title: string;
  lang: Lang;
  onClose: () => void;
  children: React.ReactNode;
}

function ModalShell({ title, lang, onClose, children }: ModalShellProps) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4" role="dialog" aria-modal="true">
      <div className="relative w-full max-w-md rounded-xl border border-[#DCE2DA] bg-white p-6 shadow-xl">
        <button type="button" onClick={onClose} aria-label={lang === 'bn' ? 'বন্ধ' : 'Close'} className="absolute top-4 right-4 text-[#5B6862] hover:text-[#18221E]">
          <X className="h-4 w-4" />
        </button>
        <h3 className="mb-4 text-lg font-semibold text-[#18221E]">{title}</h3>
        {children}
      </div>
    </div>
  );
}

function Blockers({ items }: { items: string[] }) {
  return (
    <div className="space-y-1.5">
      {items.map((b) => (
        <p key={b} className="flex items-start gap-1.5 rounded-lg bg-[#FBEAE5] p-2 text-sm text-[#B93815]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          {b}
        </p>
      ))}
    </div>
  );
}

const inputCls = 'w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]';
const labelCls = 'mb-1 block text-xs font-semibold text-[#5B6862]';

interface ActionModalProps {
  lang: Lang;
  onClose: () => void;
  onDone: (msg: string) => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
}

function CloseDayModal({ branch, today, lang, onClose, onDone, onNotify }: ActionModalProps & { branch: BranchCloseStatus; today: string }) {
  const bn = lang === 'bn';
  const [date, setDate] = useState(today);
  const [preview, setPreview] = useState<DayClosePreview | null>(null);
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setPreview(null);
    api
      .previewDayClose(branch.branchId, date)
      .then((r) => setPreview(r.preview))
      .catch((err) => onNotify(errorText(err, 'Failed to load'), true));
  }, [branch.branchId, date, onNotify]);

  const countedNum = counted === '' ? null : Number(counted);
  const difference = preview && countedNum !== null && Number.isFinite(countedNum) ? countedNum - preview.systemCash : null;
  const needsNote = difference !== null && difference !== 0;
  const ready = !!preview && preview.blockers.length === 0 && difference !== null && countedNum! >= 0 && (!needsNote || note.trim().length >= NOTE_MIN);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!ready) return;
    setSubmitting(true);
    try {
      await api.closeDay({ branchId: branch.branchId, closeDate: date, countedCash: countedNum!, note: note.trim() || undefined });
      onClose();
      await onDone(bn ? `${formatDate(date, lang)} পর্যন্ত দিন বন্ধ হয়েছে।` : `Day closed through ${formatDate(date, lang)}.`);
    } catch (err) {
      onNotify(errorText(err, 'Close failed'), true);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <ModalShell title={`${bn ? 'দিন বন্ধ' : 'Close day'} — ${bn ? branch.branchNameBn : branch.branchName}`} lang={lang} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <label className="block">
          <span className={labelCls}>{bn ? 'যে তারিখ পর্যন্ত বন্ধ হবে' : 'Close through'}</span>
          <input type="date" required max={today} value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} />
        </label>
        {!preview && <p className="text-sm text-[#5B6862]">{bn ? 'লোড হচ্ছে...' : 'Loading...'}</p>}
        {preview && preview.blockers.length > 0 && <Blockers items={preview.blockers} />}
        {preview && preview.blockers.length === 0 && (
          <>
            <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-1 rounded-lg bg-[#FAFBF9] p-3 text-sm">
              <dt className="text-[#5B6862]">{bn ? 'সময়কাল' : 'Covers'}</dt>
              <dd>{preview.fromDate ? `${formatDate(preview.fromDate, lang)} – ${formatDate(date, lang)}` : bn ? `শুরু থেকে ${formatDate(date, lang)}` : `Everything through ${formatDate(date, lang)}`}</dd>
              <dt className="text-[#5B6862]">{bn ? 'নগদ জমা / খরচ' : 'Cash in / out'}</dt>
              <dd className="font-mono-num">{formatBDT(preview.inflow, lang)} / {formatBDT(preview.outflow, lang)} ({preview.entries})</dd>
              <dt className="text-[#5B6862]">{bn ? 'হিসাব অনুযায়ী নগদ' : 'Cash per the books'}</dt>
              <dd className="font-mono-num font-semibold">{formatBDT(preview.systemCash, lang)}</dd>
            </dl>
            <label className="block">
              <span className={labelCls}>{bn ? 'গণনাকৃত নগদ (ভল্ট + ক্যাশ বাক্স)' : 'Cash counted (vault + till)'}</span>
              <input type="number" required min={0} step={1} inputMode="numeric" value={counted} onChange={(e) => setCounted(e.target.value)} className={`${inputCls} font-mono-num`} />
            </label>
            {difference !== null && (
              <p className={`rounded-lg px-3 py-2 text-sm font-medium ${difference === 0 ? 'bg-[#E7F1EC] text-[#0F5E48]' : 'bg-[#FBEAE5] text-[#B93815]'}`}>
                {difference === 0
                  ? bn ? 'হিসাব মিলেছে।' : 'Cash agrees with the books.'
                  : difference > 0
                    ? bn ? `বেশি: ${formatBDT(difference, lang)}` : `Over by ${formatBDT(difference, lang)}`
                    : bn ? `কম: ${formatBDT(-difference, lang)}` : `Short by ${formatBDT(-difference, lang)}`}
              </p>
            )}
            {needsNote && (
              <label className="block">
                <span className={labelCls}>{bn ? `পার্থক্যের ব্যাখ্যা (কমপক্ষে ${NOTE_MIN} অক্ষর)` : `Explain the difference (at least ${NOTE_MIN} characters)`}</span>
                <textarea required minLength={NOTE_MIN} maxLength={500} rows={2} value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} />
              </label>
            )}
            <p className="text-xs text-[#5B6862]">
              {bn
                ? 'বন্ধ করার পর এই তারিখ বা আগের তারিখে কোনো লেনদেন পোস্ট করা যাবে না। ভুল সংশোধন আজকের তারিখে রিভার্সাল হিসেবে করতে হবে।'
                : 'After closing, nothing can be posted on or before this date. Corrections go in the current day, for example as a reversal.'}
            </p>
          </>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="rounded-lg border border-[#DCE2DA] px-4 py-2 text-sm font-medium text-[#5B6862] hover:bg-[#FAFBF9]">
            {bn ? 'বাতিল' : 'Cancel'}
          </button>
          <button type="submit" disabled={!ready || submitting} className="rounded-lg bg-[#0F5E48] px-4 py-2 text-sm font-semibold text-white hover:bg-[#0B4A39] disabled:opacity-50">
            {submitting ? (bn ? 'প্রক্রিয়াধীন...' : 'Processing...') : bn ? 'দিন বন্ধ করুন' : 'Close day'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

function ReopenModal({ close, branch, lang, onClose, onDone, onNotify }: ActionModalProps & { close: DayClose; branch: string }) {
  const bn = lang === 'bn';
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await api.reopenDay(close.id, reason.trim());
      onClose();
      await onDone(bn ? `${formatDate(close.closeDate, lang)} পুনরায় খোলা হয়েছে।` : `${formatDate(close.closeDate, lang)} reopened.`);
    } catch (err) {
      onNotify(errorText(err, 'Reopen failed'), true);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <ModalShell title={`${bn ? 'দিন পুনরায় খুলুন' : 'Reopen day'} — ${branch}`} lang={lang} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <p className="text-sm text-[#5B6862]">
          {bn
            ? `${formatDate(close.closeDate, lang)} এর বন্ধ বাতিল হবে এবং ওই দিনে আবার পোস্ট করা যাবে। কারণ অডিট লগে থাকবে।`
            : `The close of ${formatDate(close.closeDate, lang)} is undone and the day accepts postings again. The reason is kept in the audit log.`}
        </p>
        <label className="block">
          <span className={labelCls}>{bn ? 'কারণ (আবশ্যক)' : 'Reason (required)'}</span>
          <textarea required minLength={5} maxLength={500} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} className={inputCls} />
        </label>
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="rounded-lg border border-[#DCE2DA] px-4 py-2 text-sm font-medium text-[#5B6862] hover:bg-[#FAFBF9]">
            {bn ? 'বাতিল' : 'Cancel'}
          </button>
          <button type="submit" disabled={submitting || reason.trim().length < 5} className="rounded-lg bg-[#B93815] px-4 py-2 text-sm font-semibold text-white hover:bg-[#9A2E10] disabled:opacity-50">
            {submitting ? (bn ? 'প্রক্রিয়াধীন...' : 'Processing...') : bn ? 'পুনরায় খুলুন' : 'Reopen'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

function MonthCloseModal({ suggested, lang, onClose, onDone, onNotify }: ActionModalProps & { suggested: string }) {
  const bn = lang === 'bn';
  const [month, setMonth] = useState(suggested);
  const [preview, setPreview] = useState<MonthClosePreview | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setPreview(null);
    setConfirm(false);
    if (!/^\d{4}-\d{2}$/.test(month)) return;
    api
      .previewMonthClose(month)
      .then((r) => setPreview(r.preview))
      .catch((err) => onNotify(errorText(err, 'Failed to load'), true));
  }, [month, onNotify]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await api.closeMonth(month);
      onClose();
      await onDone(bn ? `${month} মাস বন্ধ হয়েছে।` : `${month} closed.`);
    } catch (err) {
      onNotify(errorText(err, 'Month close failed'), true);
    } finally {
      setSubmitting(false);
    }
  }

  const s = preview?.snapshot;
  return (
    <ModalShell title={bn ? 'মাস শেষ বন্ধ' : 'Month-end close'} lang={lang} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <label className="block">
          <span className={labelCls}>{bn ? 'মাস' : 'Month'}</span>
          <input type="month" required value={month} onChange={(e) => setMonth(e.target.value)} className={inputCls} />
        </label>
        {!preview && <p className="text-sm text-[#5B6862]">{bn ? 'লোড হচ্ছে...' : 'Loading...'}</p>}
        {preview && s && (
          <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-1 rounded-lg bg-[#FAFBF9] p-3 text-sm">
            <dt className="text-[#5B6862]">{bn ? 'মাসের শেষ দিন' : 'Month end'}</dt>
            <dd>{formatDate(preview.endDate, lang)}</dd>
            <dt className="text-[#5B6862]">{bn ? 'মোট আয়' : 'Income'}</dt>
            <dd className="font-mono-num">{formatBDT(s.incomeStatement.totalIncome, lang)}</dd>
            <dt className="text-[#5B6862]">{bn ? 'মোট ব্যয়' : 'Expenses'}</dt>
            <dd className="font-mono-num">{formatBDT(s.incomeStatement.totalExpenses, lang)}</dd>
            <dt className="text-[#5B6862]">{bn ? 'উদ্বৃত্ত' : 'Net surplus'}</dt>
            <dd className="font-mono-num font-semibold">{formatBDT(s.incomeStatement.netSurplus, lang)}</dd>
            <dt className="text-[#5B6862]">{bn ? 'রেওয়ামিল' : 'Trial balance'}</dt>
            <dd>{s.trialBalance.balanced ? (bn ? 'মিলেছে' : 'Balanced') : bn ? 'মেলেনি' : 'Not balanced'}</dd>
          </dl>
        )}
        {preview && preview.blockers.length > 0 && <Blockers items={preview.blockers} />}
        {preview && preview.blockers.length === 0 && (
          <label className="flex items-start gap-2 text-sm text-[#18221E]">
            <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} className="mt-0.5" />
            {bn
              ? 'আমি বুঝি যে মাস বন্ধ চূড়ান্ত: এই মাসে আর কিছু পোস্ট করা বা কোনো দিন পুনরায় খোলা যাবে না।'
              : 'I understand a month close is final: nothing can be posted into this month and its days cannot be reopened.'}
          </label>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="rounded-lg border border-[#DCE2DA] px-4 py-2 text-sm font-medium text-[#5B6862] hover:bg-[#FAFBF9]">
            {bn ? 'বাতিল' : 'Cancel'}
          </button>
          <button
            type="submit"
            disabled={!preview || preview.blockers.length > 0 || !confirm || submitting}
            className="rounded-lg bg-[#18221E] px-4 py-2 text-sm font-semibold text-white hover:bg-black disabled:opacity-50"
          >
            {submitting ? (bn ? 'প্রক্রিয়াধীন...' : 'Processing...') : bn ? 'মাস বন্ধ করুন' : 'Close month'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

function YearCloseModal({ next, branchName, lang, onClose, onDone, onNotify }: ActionModalProps & { next: number; branchName: (id: string) => string }) {
  const bn = lang === 'bn';
  const [preview, setPreview] = useState<FiscalYearPreview | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    api
      .previewYearClose(next)
      .then((r) => setPreview(r.preview))
      .catch((err) => onNotify(errorText(err, 'Failed to load'), true));
  }, [next, onNotify]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!preview) return;
    setSubmitting(true);
    try {
      await api.closeYear(next);
      onClose();
      await onDone(bn ? `অর্থবছর ${preview.label} বন্ধ হয়েছে।` : `Fiscal year ${preview.label} closed.`);
    } catch (err) {
      onNotify(errorText(err, 'Fiscal year close failed'), true);
    } finally {
      setSubmitting(false);
    }
  }

  const s = preview?.snapshot;
  return (
    <ModalShell title={bn ? `অর্থবছর বন্ধ${preview ? ` — ${preview.label}` : ''}` : `Close fiscal year${preview ? ` ${preview.label}` : ''}`} lang={lang} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        {!preview && <p className="text-sm text-[#5B6862]">{bn ? 'লোড হচ্ছে...' : 'Loading...'}</p>}
        {preview && s && (
          <>
            <p className="text-sm text-[#5B6862]">
              {formatDate(preview.startDate, lang)} – {formatDate(preview.endDate, lang)}
            </p>
            <table className="w-full text-left text-xs">
              <thead className="text-[#5B6862]">
                <tr>
                  <th className="py-1 pr-2">{bn ? 'শাখা' : 'Branch'}</th>
                  <th className="py-1 pr-2 text-right">{bn ? 'আয়' : 'Income'}</th>
                  <th className="py-1 pr-2 text-right">{bn ? 'ব্যয়' : 'Expenses'}</th>
                  <th className="py-1 text-right">{bn ? 'উদ্বৃত্ত' : 'Surplus'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF1EC]">
                {s.branches.map((b) => (
                  <tr key={b.branchId}>
                    <td className="py-1 pr-2">{branchName(b.branchId)}</td>
                    <td className="font-mono-num py-1 pr-2 text-right">{formatBDT(b.income, lang)}</td>
                    <td className="font-mono-num py-1 pr-2 text-right">{formatBDT(b.expenses, lang)}</td>
                    <td className={`font-mono-num py-1 text-right ${b.surplus < 0 ? 'text-[#B93815]' : ''}`}>{formatBDT(b.surplus, lang)}</td>
                  </tr>
                ))}
                <tr className="font-semibold">
                  <td className="py-1 pr-2">{bn ? 'মোট' : 'Total'}</td>
                  <td className="font-mono-num py-1 pr-2 text-right">{formatBDT(s.totalIncome, lang)}</td>
                  <td className="font-mono-num py-1 pr-2 text-right">{formatBDT(s.totalExpenses, lang)}</td>
                  <td className={`font-mono-num py-1 text-right ${s.surplus < 0 ? 'text-[#B93815]' : ''}`}>{formatBDT(s.surplus, lang)}</td>
                </tr>
              </tbody>
            </table>
          </>
        )}
        {preview && preview.blockers.length > 0 && <Blockers items={preview.blockers} />}
        {preview && preview.blockers.length === 0 && (
          <label className="flex items-start gap-2 text-sm text-[#18221E]">
            <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} className="mt-0.5" />
            {bn
              ? 'আয় ও ব্যয়ের হিসাব শূন্য করে উদ্বৃত্ত "সঞ্চিত উদ্বৃত্ত" হিসাবে স্থানান্তর হবে। এটি চূড়ান্ত।'
              : 'Income and expense accounts are closed into Accumulated Surplus (3200). This is final.'}
          </label>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="rounded-lg border border-[#DCE2DA] px-4 py-2 text-sm font-medium text-[#5B6862] hover:bg-[#FAFBF9]">
            {bn ? 'বাতিল' : 'Cancel'}
          </button>
          <button
            type="submit"
            disabled={!preview || preview.blockers.length > 0 || !confirm || submitting}
            className="rounded-lg bg-[#18221E] px-4 py-2 text-sm font-semibold text-white hover:bg-black disabled:opacity-50"
          >
            {submitting ? (bn ? 'প্রক্রিয়াধীন...' : 'Processing...') : bn ? 'অর্থবছর বন্ধ করুন' : 'Close fiscal year'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}
