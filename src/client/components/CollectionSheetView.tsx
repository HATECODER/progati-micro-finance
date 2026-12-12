import { useCallback, useEffect, useMemo, useState } from 'react';
import { CloudOff, Printer, RefreshCw, Send, Trash2, WifiOff } from 'lucide-react';
import type { Samity, UserRole } from '../../shared/types.ts';
import { api, newIdempotencyKey, type CollectionEntry, type CollectionSheet } from '../api.ts';
import { flushQueue, isNetworkError, offlineQueue, sheetCache, type QueuedSubmission } from '../offlineQueue.ts';
import { formatBDT, formatDate, type Lang } from '../i18n.ts';
import { NoSamityNotice } from './NoSamityNotice.tsx';
import { ReceiptModal } from './ReceiptModal.tsx';

interface CollectionSheetViewProps {
  userId: string;
  samities: Samity[];
  role: UserRole;
  lang: Lang;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
  /** Opens the samity page; given only to staff who may add a samity. */
  onGoToSamities?: () => void;
}

type Amounts = Record<string, { loan: string; savings: string }>;

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Row key: one row per member-loan pair, or per member when they have no loan. */
const rowKey = (memberId: string, loanId?: string) => `${memberId}:${loanId ?? ''}`;

export function CollectionSheetView({ userId, samities, role, lang, onRefresh, onNotify, onGoToSamities }: CollectionSheetViewProps) {
  const bn = lang === 'bn';
  const canCollect = role !== 'ACCOUNTANT';
  const [samityId, setSamityId] = useState(samities[0]?.id ?? '');
  const [date, setDate] = useState(today);
  const [sheet, setSheet] = useState<CollectionSheet | null>(null);
  const [cachedAt, setCachedAt] = useState<string | null>(null);
  const [amounts, setAmounts] = useState<Amounts>({});
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submissionKey, setSubmissionKey] = useState(newIdempotencyKey);
  const [receiptNos, setReceiptNos] = useState<string[] | null>(null);
  const [queue, setQueue] = useState<QueuedSubmission[]>(() => offlineQueue.list(userId));
  const [online, setOnline] = useState(navigator.onLine);

  useEffect(() => offlineQueue.subscribe(() => setQueue(offlineQueue.list(userId))), [userId]);
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);

  const applySheet = useCallback((s: CollectionSheet) => {
    setSheet(s);
    const next: Amounts = {};
    for (const r of s.rows) {
      if (r.loans.length === 0) next[rowKey(r.member.id)] = { loan: '', savings: '' };
      r.loans.forEach((l) => {
        next[rowKey(r.member.id, l.id)] = { loan: l.dueNow > 0 ? String(l.dueNow) : '', savings: '' };
      });
    }
    setAmounts(next);
    setSubmissionKey(newIdempotencyKey());
  }, []);

  const load = useCallback(async () => {
    if (!samityId) return;
    setLoading(true);
    try {
      const s = await api.getCollectionSheet(samityId, date);
      sheetCache.save(s);
      setCachedAt(null);
      applySheet(s);
    } catch (err) {
      const cached = sheetCache.load(samityId);
      if (isNetworkError(err) && cached) {
        setCachedAt(cached.savedAt);
        applySheet(cached.sheet);
        onNotify(bn ? 'অফলাইন: সংরক্ষিত শিট দেখানো হচ্ছে।' : 'Offline: showing the saved sheet.', true);
      } else {
        setSheet(null);
        onNotify(err instanceof Error ? err.message : 'Failed to load sheet', true);
      }
    } finally {
      setLoading(false);
    }
  }, [samityId, date, applySheet, onNotify, bn]);

  useEffect(() => {
    void load();
  }, [load]);

  const entries = useMemo<CollectionEntry[]>(() => {
    if (!sheet) return [];
    const out: CollectionEntry[] = [];
    for (const r of sheet.rows) {
      const keys = r.loans.length ? r.loans.map((l) => rowKey(r.member.id, l.id)) : [rowKey(r.member.id)];
      keys.forEach((k, i) => {
        const a = amounts[k];
        const loanAmount = Math.round(Number(a?.loan) || 0);
        const savingsAmount = Math.round(Number(a?.savings) || 0);
        if (loanAmount <= 0 && savingsAmount <= 0) return;
        out.push({
          memberId: r.member.id,
          ...(r.loans[i] && loanAmount > 0 ? { loanId: r.loans[i].id, loanAmount } : {}),
          ...(savingsAmount > 0 ? { savingsAmount } : {}),
        });
      });
    }
    return out;
  }, [sheet, amounts]);

  const enteredLoan = entries.reduce((s, e) => s + (e.loanAmount ?? 0), 0);
  const enteredSavings = entries.reduce((s, e) => s + (e.savingsAmount ?? 0), 0);
  const samityLabel = sheet ? `${bn ? sheet.samity.nameBn : sheet.samity.name} · ${sheet.date}` : '';

  function setAmount(key: string, field: 'loan' | 'savings', value: string) {
    setAmounts((prev) => ({ ...prev, [key]: { ...(prev[key] ?? { loan: '', savings: '' }), [field]: value } }));
  }

  function queueOffline() {
    offlineQueue.enqueue({
      idempotencyKey: submissionKey,
      userId,
      samityId,
      samityLabel,
      entries,
      total: enteredLoan + enteredSavings,
    });
    setSubmissionKey(newIdempotencyKey());
    onNotify(
      bn ? 'অফলাইনে সংরক্ষিত। নেটওয়ার্ক ফিরলে স্বয়ংক্রিয়ভাবে জমা হবে।' : 'Saved offline. It will be sent automatically when back online.',
    );
  }

  async function submit() {
    if (!sheet || entries.length === 0) return;
    const msg = bn
      ? `${entries.length}টি এন্ট্রি, মোট ${formatBDT(enteredLoan + enteredSavings, lang)} জমা দেবেন?`
      : `Post ${entries.length} entries totalling ${formatBDT(enteredLoan + enteredSavings, lang)}?`;
    if (!window.confirm(msg)) return;
    if (!navigator.onLine) return queueOffline();
    setSubmitting(true);
    try {
      const res = await api.submitCollectionSheet({ samityId, entries }, submissionKey);
      setSubmissionKey(newIdempotencyKey());
      setReceiptNos(res.receipts.map((r) => r.receiptNo));
      onNotify(bn ? `${res.receipts.length}টি রশিদ তৈরি হয়েছে।` : `${res.receipts.length} receipts issued.`);
      await Promise.all([load(), onRefresh()]);
    } catch (err) {
      if (isNetworkError(err)) queueOffline();
      else onNotify(err instanceof Error ? err.message : 'Submit failed', true);
    } finally {
      setSubmitting(false);
    }
  }

  async function syncNow() {
    const r = await flushQueue(userId);
    if (r.sent.length) {
      onNotify(bn ? `${r.sent.length}টি অফলাইন শিট জমা হয়েছে।` : `${r.sent.length} offline sheet(s) sent.`);
      await Promise.all([load(), onRefresh()]);
    } else if (r.failed) {
      onNotify(bn ? 'কিছু শিট সার্ভার গ্রহণ করেনি।' : 'Some sheets were rejected by the server.', true);
    }
  }

  const inputCls =
    'font-mono-num w-24 rounded border border-[#DCE2DA] px-2 py-1 text-right text-sm outline-none focus:border-[#0F5E48] disabled:bg-[#F6F7F4]';

  // Larger on phones (16px text also stops the browser zooming in on focus).
  const phoneInputCls =
    'font-mono-num w-32 rounded-lg border border-[#DCE2DA] bg-white px-3 py-2 text-right text-base outline-none focus:border-[#0F5E48] disabled:bg-[#F6F7F4]';

  if (samities.length === 0) return <NoSamityNotice lang={lang} onGoToSamities={onGoToSamities} />;

  return (
    <div className="space-y-4">
      {/* Controls */}
      <div className="no-print flex flex-wrap items-end gap-3 rounded-xl border border-[#DCE2DA] bg-white p-4">
        <label className="text-xs text-[#5B6862]">
          {bn ? 'সমিতি' : 'Samity'}
          <select
            value={samityId}
            onChange={(e) => setSamityId(e.target.value)}
            className="mt-1 block rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm text-[#18221E] outline-none focus:border-[#0F5E48]"
          >
            {samities.map((s) => (
              <option key={s.id} value={s.id}>
                {bn ? s.nameBn : s.name} ({s.meetingDay})
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs text-[#5B6862]">
          {bn ? 'বৈঠকের তারিখ' : 'Meeting date'}
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="mt-1 block rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm text-[#18221E] outline-none focus:border-[#0F5E48]"
          />
        </label>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm text-[#5B6862] hover:text-[#18221E] disabled:opacity-50"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          {bn ? 'রিফ্রেশ' : 'Refresh'}
        </button>
        <button
          type="button"
          onClick={() => window.print()}
          disabled={!sheet}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm text-[#5B6862] hover:text-[#18221E] disabled:opacity-50"
        >
          <Printer className="h-4 w-4" />
          {bn ? 'শিট প্রিন্ট' : 'Print sheet'}
        </button>
        {!online && (
          <span className="inline-flex items-center gap-1.5 rounded-lg bg-[#FFF4E5] px-3 py-2 text-xs font-medium text-[#8A4B00]">
            <WifiOff className="h-4 w-4" />
            {bn ? 'অফলাইন' : 'Offline'}
          </span>
        )}
      </div>

      {/* Offline queue */}
      {queue.length > 0 && (
        <div className="no-print rounded-xl border border-[#F2C98A] bg-[#FFF9EF] p-4 text-sm">
          <div className="mb-2 flex items-center justify-between">
            <p className="flex items-center gap-2 font-semibold text-[#8A4B00]">
              <CloudOff className="h-4 w-4" />
              {bn ? `জমা হয়নি এমন শিট: ${queue.length}` : `Sheets waiting to be sent: ${queue.length}`}
            </p>
            <button
              type="button"
              onClick={() => void syncNow()}
              disabled={!online}
              className="rounded-lg bg-[#0F5E48] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            >
              {bn ? 'এখন পাঠান' : 'Send now'}
            </button>
          </div>
          <ul className="space-y-1">
            {queue.map((q) => (
              <li key={q.idempotencyKey} className="flex items-center justify-between gap-3 text-xs">
                <span className="text-[#18221E]">
                  {q.samityLabel} · {q.entries.length} {bn ? 'এন্ট্রি' : 'entries'} ·{' '}
                  <span className="font-mono-num">{formatBDT(q.total, lang)}</span>
                  {q.lastError && <span className="ml-2 text-[#B93815]">— {q.lastError}</span>}
                </span>
                {q.lastError && (
                  <button
                    type="button"
                    onClick={() => {
                      if (window.confirm(bn ? 'এই শিটটি বাতিল করবেন?' : 'Discard this sheet?')) offlineQueue.discard(q.idempotencyKey);
                    }}
                    className="rounded p-1 text-[#B93815] hover:bg-[#FDECE8]"
                    aria-label="Discard"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {cachedAt && (
        <p className="no-print rounded-lg bg-[#FFF4E5] p-3 text-xs text-[#8A4B00]">
          {bn ? 'অফলাইন কপি, সংরক্ষিত: ' : 'Offline copy saved at '}
          {new Date(cachedAt).toLocaleString(bn ? 'bn-BD' : 'en-GB')}
          {bn ? '। বকেয়ার পরিমাণ পুরনো হতে পারে।' : '. Amounts due may be out of date.'}
        </p>
      )}

      {sheet && (
        <div className={`${receiptNos ? '' : 'print-area'} overflow-hidden rounded-xl border border-[#DCE2DA] bg-white`}>
          <div className="border-b border-[#E7ECE6] p-4">
            <h2 className="text-base font-semibold text-[#18221E]">
              {bn ? 'আদায় শিট' : 'Collection Sheet'} — {bn ? sheet.samity.nameBn : sheet.samity.name}
            </h2>
            <p className="text-xs text-[#5B6862]">
              {sheet.branch && (bn ? sheet.branch.nameBn : sheet.branch.name)} · {formatDate(sheet.date, lang)} ·{' '}
              {bn ? 'মাঠকর্মী' : 'Field officer'}: {sheet.samity.fieldOfficerName}
            </p>
            <p className="mt-1 text-xs text-[#5B6862]">
              {bn ? 'সদস্য' : 'Members'}: {sheet.totals.members} · {bn ? 'ঋণগ্রহীতা' : 'Borrowers'}: {sheet.totals.borrowers} ·{' '}
              {bn ? 'আজ আদায়যোগ্য' : 'Due today'}: <span className="font-mono-num">{formatBDT(sheet.totals.dueNow, lang)}</span>
              {sheet.totals.arrears > 0 && (
                <>
                  {' '}
                  · <span className="text-[#B93815]">{bn ? 'বকেয়া' : 'Arrears'}: {formatBDT(sheet.totals.arrears, lang)}</span>
                </>
              )}
            </p>
          </div>
          {/* Phones: one card per member, so nothing needs a sideways scroll. The table below is for wider screens and print. */}
          <ul className="divide-y divide-[#E7ECE6] sm:hidden print:hidden">
            {sheet.rows.map((r) => {
              const lines = r.loans.length ? r.loans : [null];
              const savingsKey = rowKey(r.member.id, lines[0]?.id);
              return (
                <li key={r.member.id} className="space-y-2 p-4">
                  <div>
                    <p className="font-medium text-[#18221E]">{bn ? r.member.fullNameBn : r.member.fullName}</p>
                    <p className="font-mono-num text-[11px] text-[#5B6862]">
                      {r.member.memberCode} · {bn ? 'সঞ্চয়' : 'Savings'} {formatBDT(r.member.savingsBalance, lang)}
                    </p>
                  </div>
                  {r.loans.map((l) => {
                    const key = rowKey(r.member.id, l.id);
                    return (
                      <div key={key} className="rounded-lg bg-[#FAFBF9] p-2.5">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span>
                            <span className="font-mono-num font-semibold text-[#0F5E48]">{l.loanCode}</span>
                            {l.status === 'OVERDUE' && (
                              <span className="ml-1 rounded bg-[#FDECE8] px-1 text-[10px] text-[#B93815]">{bn ? 'খেলাপি' : 'Overdue'}</span>
                            )}
                          </span>
                          <span className="text-[#5B6862]">
                            {bn ? 'আদায়যোগ্য' : 'Due'} <span className="font-mono-num font-semibold text-[#18221E]">{formatBDT(l.dueNow, lang)}</span>
                          </span>
                        </div>
                        <p className="font-mono-num mt-1 text-[11px] text-[#5B6862]">
                          {bn ? 'কিস্তি' : 'Inst.'} {formatBDT(l.installmentAmount, lang)}
                          {l.arrears > 0 && (
                            <span className="text-[#B93815]">
                              {' '}· {bn ? 'বকেয়া' : 'Arrears'} {formatBDT(l.arrears, lang)}
                            </span>
                          )}{' '}
                          · {bn ? 'স্থিতি' : 'Outstanding'} {formatBDT(l.outstanding, lang)}
                        </p>
                        <label className="mt-2 flex items-center justify-between gap-3 text-sm text-[#18221E]">
                          {bn ? 'ঋণ আদায়' : 'Loan paid'}
                          <input
                            type="number"
                            min="0"
                            max={l.outstanding}
                            inputMode="numeric"
                            disabled={!canCollect}
                            value={amounts[key]?.loan ?? ''}
                            onChange={(e) => setAmount(key, 'loan', e.target.value)}
                            className={phoneInputCls}
                          />
                        </label>
                      </div>
                    );
                  })}
                  <label className="flex items-center justify-between gap-3 px-2.5 text-sm text-[#18221E]">
                    {bn ? 'সঞ্চয় জমা' : 'Savings'}
                    <input
                      type="number"
                      min="0"
                      inputMode="numeric"
                      disabled={!canCollect}
                      value={amounts[savingsKey]?.savings ?? ''}
                      onChange={(e) => setAmount(savingsKey, 'savings', e.target.value)}
                      className={phoneInputCls}
                    />
                  </label>
                </li>
              );
            })}
            <li className="flex items-center justify-between bg-[#FAFBF9] p-4 text-sm font-semibold">
              <span>{bn ? 'মোট আদায়' : 'Total collected'}</span>
              <span className="font-mono-num text-right">
                <span className="block text-[11px] font-normal text-[#5B6862]">
                  {bn ? 'ঋণ' : 'Loan'} {formatBDT(enteredLoan, lang)} · {bn ? 'সঞ্চয়' : 'Savings'} {formatBDT(enteredSavings, lang)}
                </span>
                <span className="text-[#0F5E48]">{formatBDT(enteredLoan + enteredSavings, lang)}</span>
              </span>
            </li>
          </ul>
          <div className="hidden overflow-x-auto sm:block print:block">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-[#E7ECE6] bg-[#FAFBF9] text-xs text-[#5B6862]">
                  <th className="px-3 py-2 font-medium">{bn ? 'সদস্য' : 'Member'}</th>
                  <th className="px-3 py-2 font-medium">{bn ? 'ঋণ' : 'Loan'}</th>
                  <th className="px-3 py-2 text-right font-medium">{bn ? 'কিস্তি' : 'Inst.'}</th>
                  <th className="px-3 py-2 text-right font-medium">{bn ? 'বকেয়া' : 'Arrears'}</th>
                  <th className="px-3 py-2 text-right font-medium">{bn ? 'আদায়যোগ্য' : 'Due'}</th>
                  <th className="px-3 py-2 text-right font-medium">{bn ? 'ঋণ আদায়' : 'Loan paid'}</th>
                  <th className="px-3 py-2 text-right font-medium">{bn ? 'সঞ্চয় জমা' : 'Savings'}</th>
                  <th className="px-3 py-2 text-right font-medium">{bn ? 'ঋণ স্থিতি' : 'Outstanding'}</th>
                  <th className="hidden px-3 py-2 font-medium print:table-cell">{bn ? 'স্বাক্ষর' : 'Signature'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F0F3EE]">
                {sheet.rows.flatMap((r) => {
                  const lines = r.loans.length ? r.loans : [null];
                  return lines.map((l, i) => {
                    const key = rowKey(r.member.id, l?.id);
                    const a = amounts[key] ?? { loan: '', savings: '' };
                    return (
                      <tr key={key} className="break-inside-avoid">
                        <td className="px-3 py-2">
                          {i === 0 && (
                            <>
                              <p className="font-medium text-[#18221E]">{bn ? r.member.fullNameBn : r.member.fullName}</p>
                              <p className="font-mono-num text-[11px] text-[#5B6862]">
                                {r.member.memberCode} · {bn ? 'সঞ্চয়' : 'Savings'} {formatBDT(r.member.savingsBalance, lang)}
                              </p>
                            </>
                          )}
                        </td>
                        <td className="px-3 py-2 text-xs">
                          {l ? (
                            <>
                              <span className="font-mono-num font-semibold text-[#0F5E48]">{l.loanCode}</span>
                              {l.status === 'OVERDUE' && (
                                <span className="ml-1 rounded bg-[#FDECE8] px-1 text-[10px] text-[#B93815]">{bn ? 'খেলাপি' : 'Overdue'}</span>
                              )}
                            </>
                          ) : (
                            <span className="text-[#9AA7A0]">—</span>
                          )}
                        </td>
                        <td className="font-mono-num px-3 py-2 text-right text-xs">{l ? formatBDT(l.installmentAmount, lang) : ''}</td>
                        <td className={`font-mono-num px-3 py-2 text-right text-xs ${l && l.arrears > 0 ? 'text-[#B93815]' : ''}`}>
                          {l && l.arrears > 0 ? formatBDT(l.arrears, lang) : ''}
                        </td>
                        <td className="font-mono-num px-3 py-2 text-right text-xs font-semibold">{l ? formatBDT(l.dueNow, lang) : ''}</td>
                        <td className="px-3 py-2 text-right">
                          {l && (
                            <input
                              type="number"
                              min="0"
                              max={l.outstanding}
                              inputMode="numeric"
                              disabled={!canCollect}
                              value={a.loan}
                              onChange={(e) => setAmount(key, 'loan', e.target.value)}
                              className={inputCls}
                              aria-label={`${r.member.memberCode} loan`}
                            />
                          )}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {i === 0 && (
                            <input
                              type="number"
                              min="0"
                              inputMode="numeric"
                              disabled={!canCollect}
                              value={a.savings}
                              onChange={(e) => setAmount(key, 'savings', e.target.value)}
                              className={inputCls}
                              aria-label={`${r.member.memberCode} savings`}
                            />
                          )}
                        </td>
                        <td className="font-mono-num px-3 py-2 text-right text-xs">{l ? formatBDT(l.outstanding, lang) : ''}</td>
                        <td className="hidden w-28 border-b border-dotted border-[#9AA7A0] print:table-cell" />
                      </tr>
                    );
                  });
                })}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-[#DCE2DA] bg-[#FAFBF9] text-sm font-semibold">
                  <td className="px-3 py-2" colSpan={5}>
                    {bn ? 'মোট আদায়' : 'Total collected'}
                  </td>
                  <td className="font-mono-num px-3 py-2 text-right">{formatBDT(enteredLoan, lang)}</td>
                  <td className="font-mono-num px-3 py-2 text-right">{formatBDT(enteredSavings, lang)}</td>
                  <td className="font-mono-num px-3 py-2 text-right text-[#0F5E48]">{formatBDT(enteredLoan + enteredSavings, lang)}</td>
                  <td className="hidden print:table-cell" />
                </tr>
              </tfoot>
            </table>
          </div>
          {canCollect && (
            <div className="no-print flex items-center justify-end gap-3 border-t border-[#E7ECE6] p-4">
              <span className="text-xs text-[#5B6862]">
                {entries.length} {bn ? 'এন্ট্রি' : 'entries'}
              </span>
              <button
                type="button"
                onClick={() => void submit()}
                disabled={submitting || entries.length === 0}
                className="inline-flex items-center gap-2 rounded-lg bg-[#0F5E48] px-5 py-2 text-sm font-medium text-white hover:bg-[#0B4A38] disabled:opacity-50"
              >
                <Send className="h-4 w-4" />
                {submitting ? (bn ? 'জমা হচ্ছে...' : 'Posting...') : online ? (bn ? 'শিট জমা দিন' : 'Post sheet') : bn ? 'অফলাইনে সংরক্ষণ' : 'Save offline'}
              </button>
            </div>
          )}
        </div>
      )}

      {receiptNos && <ReceiptModal receiptNos={receiptNos} lang={lang} onClose={() => setReceiptNos(null)} />}
    </div>
  );
}
