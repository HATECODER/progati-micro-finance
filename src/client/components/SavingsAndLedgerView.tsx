import React, { useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, Download, Plus, Search, X } from 'lucide-react';
import type { Branch, LedgerEntry, Member, SavingsTransaction } from '../../shared/types.ts';
import { api, useIdempotencyKey } from '../api.ts';
import { toCsv } from '../../shared/csv.ts';
import { COPY, formatBDT, formatDate, type Lang } from '../i18n.ts';
import { ReversalModal } from './ReversalModal.tsx';

interface SavingsViewProps {
  members: Member[];
  transactions: SavingsTransaction[];
  summary: { totalBalance: number; totalDeposits: number; totalWithdrawals: number };
  lang: Lang;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function SavingsView({
  members,
  transactions,
  summary,
  lang,
  onRefresh,
  onNotify,
}: SavingsViewProps) {
  const t = COPY[lang];
  const [showTxModal, setShowTxModal] = useState(false);
  const [txKey, rotateTxKey] = useIdempotencyKey();
  const [submitting, setSubmitting] = useState(false);
  const [form, setForm] = useState({
    memberId: members[0]?.id || '',
    type: 'DEPOSIT' as 'DEPOSIT' | 'WITHDRAWAL',
    amount: '500',
    note: '',
  });

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await api.createSavingsTx({
        memberId: form.memberId || members[0]?.id || '',
        type: form.type,
        amount: Number(form.amount),
        note: form.note || undefined,
      }, txKey);
      rotateTxKey();
      setShowTxModal(false);
      setForm((p) => ({ ...p, note: '' }));
      await onRefresh();
      onNotify(
        lang === 'bn'
          ? `সঞ্চয় লেনদেন সম্পন্ন (রশিদ: ${res.transaction.receiptNo})`
          : `Savings transaction recorded (Receipt: ${res.transaction.receiptNo})`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Transaction failed', true);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* Summary Row */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-[#DCE2DA] bg-white p-5">
          <span className="text-xs font-medium text-[#5B6862] uppercase">{t.totalSavings}</span>
          <p className="font-mono-num mt-2 text-2xl font-semibold text-[#0F5E48]">
            {formatBDT(summary.totalBalance, lang)}
          </p>
        </div>
        <div className="rounded-xl border border-[#DCE2DA] bg-white p-5">
          <span className="text-xs font-medium text-[#5B6862] uppercase">
            {lang === 'bn' ? 'সঞ্চয় জমা (সাম্প্রতিক)' : 'Recent Deposits'}
          </span>
          <p className="font-mono-num mt-2 text-2xl font-semibold text-[#18221E]">
            {formatBDT(summary.totalDeposits, lang)}
          </p>
        </div>
        <div className="flex items-center justify-between rounded-xl border border-[#DCE2DA] bg-white p-5">
          <div>
            <span className="text-xs font-medium text-[#5B6862] uppercase">
              {lang === 'bn' ? 'মোট উত্তোলন' : 'Withdrawals'}
            </span>
            <p className="font-mono-num mt-2 text-2xl font-semibold text-[#B93815]">
              {formatBDT(summary.totalWithdrawals, lang)}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowTxModal(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F5E48] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#0B4A38]"
          >
            <Plus className="h-4 w-4" />
            {t.savingsTx}
          </button>
        </div>
      </div>

      {/* Member Balances + Transaction History */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="rounded-xl border border-[#DCE2DA] bg-white p-5 lg:col-span-5">
          <h3 className="mb-3 text-base font-semibold text-[#18221E]">
            {lang === 'bn' ? 'সদস্যদের সঞ্চয় স্থিতি' : 'Member Savings Balances'}
          </h3>
          <div className="divide-y divide-[#F0F3EE]">
            {members.map((m) => (
              <div key={m.id} className="flex items-center justify-between py-2.5 text-sm">
                <div>
                  <p className="font-medium text-[#18221E]">{lang === 'bn' ? m.fullNameBn : m.fullName}</p>
                  <p className="font-mono-num text-xs text-[#5B6862]">{m.memberCode}</p>
                </div>
                <span className="font-mono-num font-semibold text-[#0F5E48]">
                  {formatBDT(m.savingsBalance, lang)}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-[#DCE2DA] bg-white p-5 lg:col-span-7">
          <h3 className="mb-3 text-base font-semibold text-[#18221E]">
            {lang === 'bn' ? 'সঞ্চয় লেনদেন বিবরণী' : 'Savings Transaction Log'}
          </h3>
          <div className="divide-y divide-[#F0F3EE]">
            {transactions.map((tx) => {
              const member = members.find((m) => m.id === tx.memberId);
              // Effect on the member's savings; a reversal row's negative amount flips the sign.
              const signed = (tx.type === 'DEPOSIT' ? 1 : -1) * tx.amount;
              return (
                <div key={tx.id} className="flex items-center justify-between gap-4 py-3 text-sm">
                  <div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${
                          tx.type === 'DEPOSIT'
                            ? 'bg-[#EAF4F0] text-[#0F5E48]'
                            : 'bg-[#FDECE8] text-[#B93815]'
                        }`}
                      >
                        {tx.type === 'DEPOSIT' ? t.deposit : t.withdrawal}
                      </span>
                      <span className="font-medium text-[#18221E]">
                        {lang === 'bn' ? member?.fullNameBn : member?.fullName}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-[#5B6862]">
                      <span className="font-mono-num">{tx.receiptNo}</span> · {formatDate(tx.transactedAt, lang)}
                      {tx.note ? ` · ${tx.note}` : ''}
                    </p>
                    {tx.reversedBy && (
                      <span className="mt-1 inline-block rounded bg-[#F1F1EF] px-1.5 py-0.5 text-[11px] font-semibold text-[#5B6862]">
                        {lang === 'bn' ? 'বাতিল' : 'Reversed'} · {tx.reversedBy}
                      </span>
                    )}
                    {tx.reversalOf && (
                      <span className="mt-1 inline-block rounded bg-[#FBEAE5] px-1.5 py-0.5 text-[11px] font-semibold text-[#B93815]">
                        {lang === 'bn' ? 'রিভার্সাল' : 'Reversal of'} · {tx.reversalOf}
                      </span>
                    )}
                  </div>
                  <div className="text-right">
                    <p
                      className={`font-mono-num font-semibold ${signed >= 0 ? 'text-[#0F5E48]' : 'text-[#B93815]'} ${
                        tx.reversedBy ? 'line-through' : ''
                      }`}
                    >
                      {signed >= 0 ? '+' : '-'}
                      {formatBDT(Math.abs(signed), lang)}
                    </p>
                    <p className="font-mono-num text-xs text-[#5B6862]">
                      {lang === 'bn' ? 'স্থিতি' : 'Bal'}: {formatBDT(tx.balanceAfter, lang)}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {showTxModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
          <div className="w-full max-w-md rounded-xl border border-[#DCE2DA] bg-white p-6 shadow-xl">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-lg font-semibold text-[#18221E]">{t.savingsTx}</h3>
              <button
                type="button"
                onClick={() => setShowTxModal(false)}
                className="rounded-lg p-1 text-[#5B6862] hover:bg-[#F0F3EE]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-3.5">
              <div>
                <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                  {lang === 'bn' ? 'সদস্য নির্বাচন' : 'Member'}
                </label>
                <select
                  required
                  value={form.memberId || members[0]?.id || ''}
                  onChange={(e) => setForm({ ...form, memberId: e.target.value })}
                  className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                >
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.memberCode} — {lang === 'bn' ? m.fullNameBn : m.fullName} ({formatBDT(m.savingsBalance, lang)})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                    {lang === 'bn' ? 'লেনদেনের ধরন' : 'Type'}
                  </label>
                  <select
                    value={form.type}
                    onChange={(e) => setForm({ ...form, type: e.target.value as 'DEPOSIT' | 'WITHDRAWAL' })}
                    className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                  >
                    <option value="DEPOSIT">{t.deposit}</option>
                    <option value="WITHDRAWAL">{t.withdrawal}</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                    {lang === 'bn' ? 'পরিমাণ (৳)' : 'Amount (৳)'}
                  </label>
                  <input
                    required
                    type="number"
                    min="10"
                    value={form.amount}
                    onChange={(e) => setForm({ ...form, amount: e.target.value })}
                    className="font-mono-num w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                  {lang === 'bn' ? 'বিবরণ' : 'Note'}
                </label>
                <input
                  type="text"
                  value={form.note}
                  onChange={(e) => setForm({ ...form, note: e.target.value })}
                  placeholder={lang === 'bn' ? 'সাপ্তাহিক সঞ্চয় জমা' : 'Weekly mandatory savings'}
                  className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowTxModal(false)}
                  className="rounded-lg border border-[#DCE2DA] px-4 py-2 text-sm font-medium text-[#5B6862]"
                >
                  {lang === 'bn' ? 'বাতিল' : 'Cancel'}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-lg bg-[#0F5E48] px-5 py-2 text-sm font-medium text-white hover:bg-[#0B4A38]"
                >
                  {submitting ? '...' : lang === 'bn' ? 'নিশ্চিত করুন' : 'Confirm'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

interface LedgerViewProps {
  /** Managers and admins may reverse entries (never their own; the server enforces this). */
  canReverse: boolean;
  entries: LedgerEntry[];
  totals: { totalInflow: number; totalOutflow: number; netBalance: number };
  branches: Branch[];
  lang: Lang;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function LedgerView({ canReverse, entries, totals, branches, lang, onRefresh, onNotify }: LedgerViewProps) {
  const [reverseRef, setReverseRef] = useState<string | null>(null);
  const [refToReverse, setRefToReverse] = useState('');
  const t = COPY[lang];
  const [directionFilter, setDirectionFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [showAddModal, setShowAddModal] = useState(false);
  const [entryKey, rotateEntryKey] = useIdempotencyKey();
  const [submitting, setSubmitting] = useState(false);
  const [form, setForm] = useState({
    branchId: branches[0]?.id || '',
    category: 'OPERATING_EXPENSE' as 'OPERATING_EXPENSE' | 'OTHER_INCOME',
    description: '',
    amount: '',
  });

  const filtered = entries.filter((e) => {
    if (directionFilter !== 'ALL' && e.direction !== directionFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return (
        e.description.toLowerCase().includes(q) ||
        e.referenceNo.toLowerCase().includes(q) ||
        e.recordedBy.toLowerCase().includes(q)
      );
    }
    return true;
  });

  function exportCsv() {
    const header = ['Date', 'Reference', 'Direction', 'Category', 'Description', 'Amount', 'RecordedBy'];
    const rows = filtered.map((e) => [e.entryDate, e.referenceNo, e.direction, e.category, e.description, e.amount, e.recordedBy]);
    // BOM so Excel opens Bangla text as UTF-8; toCsv() neutralises formula injection.
    const blob = new Blob(['\uFEFF', toCsv(header, rows)], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `progoti-ledger-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function handleAddEntry(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await api.createLedgerEntry({
        branchId: form.branchId || branches[0]?.id || '',
        direction: form.category === 'OPERATING_EXPENSE' ? 'OUTFLOW' : 'INFLOW',
        category: form.category,
        description: form.description,
        amount: Number(form.amount),
      }, entryKey);
      rotateEntryKey();
      setShowAddModal(false);
      setForm((p) => ({ ...p, description: '', amount: '' }));
      await onRefresh();
      onNotify(lang === 'bn' ? 'লেজার এন্ট্রি যুক্ত হয়েছে।' : 'Ledger entry recorded.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save ledger entry', true);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* Totals */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-[#DCE2DA] bg-white p-5">
          <span className="text-xs font-medium text-[#5B6862] uppercase">{t.inflow}</span>
          <p className="font-mono-num mt-2 text-2xl font-semibold text-[#0F5E48]">
            {formatBDT(totals.totalInflow, lang)}
          </p>
        </div>
        <div className="rounded-xl border border-[#DCE2DA] bg-white p-5">
          <span className="text-xs font-medium text-[#5B6862] uppercase">{t.outflow}</span>
          <p className="font-mono-num mt-2 text-2xl font-semibold text-[#B93815]">
            {formatBDT(totals.totalOutflow, lang)}
          </p>
        </div>
        <div className="rounded-xl border border-[#DCE2DA] bg-white p-5">
          <span className="text-xs font-medium text-[#5B6862] uppercase">{t.netBalance}</span>
          <p className="font-mono-num mt-2 text-2xl font-semibold text-[#18221E]">
            {formatBDT(totals.netBalance, lang)}
          </p>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="flex flex-col gap-3 rounded-xl border border-[#DCE2DA] bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-1 flex-wrap items-center gap-3">
          <div className="relative min-w-[220px] flex-1 sm:max-w-xs">
            <Search className="absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#5B6862]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t.searchPlaceholder}
              className="w-full rounded-lg border border-[#DCE2DA] bg-[#FAFBF9] py-2 pr-3 pl-9 text-sm outline-none focus:border-[#0F5E48]"
            />
          </div>

          <div className="flex gap-1.5">
            {(['ALL', 'INFLOW', 'OUTFLOW'] as const).map((dir) => (
              <button
                key={dir}
                type="button"
                onClick={() => setDirectionFilter(dir)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                  directionFilter === dir
                    ? 'bg-[#0F5E48] text-white'
                    : 'border border-[#DCE2DA] bg-[#FAFBF9] text-[#5B6862]'
                }`}
              >
                {dir === 'ALL' ? (lang === 'bn' ? 'সকল' : 'All') : dir === 'INFLOW' ? t.inflow : t.outflow}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={exportCsv}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#DCE2DA] bg-white px-3.5 py-2 text-sm font-medium text-[#18221E] hover:bg-[#FAFBF9]"
          >
            <Download className="h-4 w-4" />
            {t.exportCsv}
          </button>
          <button
            type="button"
            onClick={() => setShowAddModal(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F5E48] px-4 py-2 text-sm font-medium text-white hover:bg-[#0B4A38]"
          >
            <Plus className="h-4 w-4" />
            {t.addExpense}
          </button>
        </div>
      </div>

      {canReverse && (
        // For entries with no cash-book row here: opening balances brought over from paper (OPN-…, or a loan code).
        <form
          className="flex flex-wrap items-center gap-2 text-xs text-[#5B6862]"
          onSubmit={(e) => {
            e.preventDefault();
            if (refToReverse.trim()) setReverseRef(refToReverse.trim().toUpperCase());
          }}
        >
          <span>{lang === 'bn' ? 'রেফারেন্স নম্বর দিয়ে বাতিল করুন:' : 'Reverse by reference number:'}</span>
          <input
            value={refToReverse}
            onChange={(e) => setRefToReverse(e.target.value)}
            placeholder="RCP-00123 / OPN-00001 / LN-2026-0012"
            className="font-mono-num w-56 rounded-lg border border-[#DCE2DA] px-2.5 py-1.5 text-xs outline-none focus:border-[#0F5E48]"
          />
          <button type="submit" className="rounded-lg border border-[#DCE2DA] px-3 py-1.5 font-medium text-[#B93815] hover:bg-[#FDECE8]">
            {lang === 'bn' ? 'খুঁজুন' : 'Find'}
          </button>
        </form>
      )}

      {/* Ledger Table */}
      <div className="overflow-hidden rounded-xl border border-[#DCE2DA] bg-white">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-[#E7ECE6] bg-[#FAFBF9] text-xs text-[#5B6862]">
                <th className="px-4 py-3 font-medium">{lang === 'bn' ? 'তারিখ ও রেফারেন্স' : 'Date & Ref'}</th>
                <th className="px-4 py-3 font-medium">{lang === 'bn' ? 'খাত / বিবরণ' : 'Category & Description'}</th>
                <th className="px-4 py-3 font-medium">{lang === 'bn' ? 'এন্ট্রিকারী' : 'Recorded By'}</th>
                <th className="px-4 py-3 text-right font-medium">{lang === 'bn' ? 'টাকা (৳)' : 'Amount (৳)'}</th>
                {canReverse && <th className="px-4 py-3" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0F3EE]">
              {filtered.map((entry, idx) => {
                // Cash effect: inflows add, outflows subtract; a reversal row's negative amount flips it.
                const signed = (entry.direction === 'INFLOW' ? 1 : -1) * entry.amount;
                // One "Reverse" per reference (a collection has a principal row and a service-charge row).
                const firstOfRef = filtered.findIndex((e) => e.referenceNo === entry.referenceNo) === idx;
                const reversible = !entry.reversedBy && !entry.reversalOf && firstOfRef;
                return (
                <tr key={entry.id} className={`hover:bg-[#FAFBF9] ${entry.reversedBy ? 'text-[#8A948F]' : ''}`}>
                  <td className="px-4 py-3.5">
                    <p className="text-[#18221E]">{formatDate(entry.entryDate, lang)}</p>
                    <p className="font-mono-num text-xs text-[#5B6862]">{entry.referenceNo}</p>
                    {entry.reversedBy && (
                      <span className="mt-1 inline-block rounded bg-[#F1F1EF] px-1.5 py-0.5 text-[11px] font-semibold text-[#5B6862]">
                        {lang === 'bn' ? 'বাতিল' : 'Reversed'} · {entry.reversedBy}
                      </span>
                    )}
                    {entry.reversalOf && (
                      <span className="mt-1 inline-block rounded bg-[#FBEAE5] px-1.5 py-0.5 text-[11px] font-semibold text-[#B93815]">
                        {lang === 'bn' ? 'রিভার্সাল' : 'Reversal of'} · {entry.reversalOf}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3.5">
                    <div className="flex items-center gap-2">
                      {entry.direction === 'INFLOW' ? (
                        <ArrowDownLeft className="h-4 w-4 text-[#0F5E48]" />
                      ) : (
                        <ArrowUpRight className="h-4 w-4 text-[#B93815]" />
                      )}
                      <span className="font-medium text-[#18221E]">{entry.description}</span>
                    </div>
                    <p className="pl-6 text-xs text-[#5B6862]">{entry.category}</p>
                  </td>
                  <td className="px-4 py-3.5 text-xs text-[#5B6862]">{entry.recordedBy}</td>
                  <td
                    className={`font-mono-num px-4 py-3.5 text-right font-semibold ${signed >= 0 ? 'text-[#0F5E48]' : 'text-[#B93815]'} ${
                      entry.reversedBy ? 'line-through' : ''
                    }`}
                  >
                    {signed >= 0 ? '+' : '-'}
                    {formatBDT(Math.abs(signed), lang)}
                  </td>
                  {canReverse && (
                    <td className="px-4 py-3.5 text-right">
                      {reversible && (
                        <button
                          type="button"
                          onClick={() => setReverseRef(entry.referenceNo)}
                          className="rounded-md border border-[#DCE2DA] px-2.5 py-1 text-xs font-semibold text-[#B93815] hover:bg-[#FBEAE5]"
                        >
                          {lang === 'bn' ? 'বাতিল' : 'Reverse'}
                        </button>
                      )}
                    </td>
                  )}
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {reverseRef && (
        <ReversalModal referenceNo={reverseRef} lang={lang} onClose={() => setReverseRef(null)} onDone={onRefresh} onNotify={onNotify} />
      )}

      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
          <div className="w-full max-w-md rounded-xl border border-[#DCE2DA] bg-white p-6 shadow-xl">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-lg font-semibold text-[#18221E]">{t.addExpense}</h3>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="rounded-lg p-1 text-[#5B6862] hover:bg-[#F0F3EE]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleAddEntry} className="space-y-3.5">
              <div>
                <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                  {lang === 'bn' ? 'শাখা' : 'Branch'}
                </label>
                <select
                  value={form.branchId || branches[0]?.id || ''}
                  onChange={(e) => setForm({ ...form, branchId: e.target.value })}
                  className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                >
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {lang === 'bn' ? b.nameBn : b.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                  {lang === 'bn' ? 'হিসাবের ধরন' : 'Category'}
                </label>
                <select
                  value={form.category}
                  onChange={(e) =>
                    setForm({ ...form, category: e.target.value as 'OPERATING_EXPENSE' | 'OTHER_INCOME' })
                  }
                  className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                >
                  <option value="OPERATING_EXPENSE">{lang === 'bn' ? 'পরিচালন ব্যয় (Outflow)' : 'Operating Expense'}</option>
                  <option value="OTHER_INCOME">{lang === 'bn' ? 'অন্যান্য আয় (Inflow)' : 'Other Income'}</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                  {lang === 'bn' ? 'বিবরণ' : 'Description'}
                </label>
                <input
                  required
                  type="text"
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  placeholder={lang === 'bn' ? 'অফিস স্টেশনারি ক্রয়' : 'Office stationery supplies'}
                  className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                  {lang === 'bn' ? 'টাকার পরিমাণ (৳)' : 'Amount (৳)'}
                </label>
                <input
                  required
                  type="number"
                  min="1"
                  value={form.amount}
                  onChange={(e) => setForm({ ...form, amount: e.target.value })}
                  className="font-mono-num w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="rounded-lg border border-[#DCE2DA] px-4 py-2 text-sm font-medium text-[#5B6862]"
                >
                  {lang === 'bn' ? 'বাতিল' : 'Cancel'}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-lg bg-[#0F5E48] px-5 py-2 text-sm font-medium text-white hover:bg-[#0B4A38]"
                >
                  {submitting ? '...' : lang === 'bn' ? 'সংরক্ষণ করুন' : 'Save Entry'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
