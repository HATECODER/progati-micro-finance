import React, { useEffect, useState } from 'react';
import { AlertTriangle, Banknote, CalendarDays, CheckCircle2, Plus, Search, X } from 'lucide-react';
import type { AuthUser, Loan, Member, Samity } from '../../shared/types.ts';
import { api, useIdempotencyKey, type LoanPreview, type LoanProduct, type LoanTerms } from '../api.ts';
import { LoanApplicationsPanel } from './LoanApplicationsPanel.tsx';
import { COPY, formatBDT, formatDate, type Lang } from '../i18n.ts';
import { LoanScheduleModal } from './LoanScheduleModal.tsx';
import { ExistingLoanModal } from './ExistingLoanModal.tsx';
import { ReceiptModal } from './ReceiptModal.tsx';

interface LoansViewProps {
  user: AuthUser;
  /** Branches where this user may still bring over running loans from paper (managers and admins). */
  paperEntryBranchIds: string[];
  loans: Loan[];
  members: Member[];
  samities: Samity[];
  defaultInterestRate: number;
  lang: Lang;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function LoansView({
  user,
  paperEntryBranchIds,
  loans,
  members,
  samities,
  defaultInterestRate,
  lang,
  onRefresh,
  onNotify,
}: LoansViewProps) {
  const t = COPY[lang];
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [showDisburseModal, setShowDisburseModal] = useState(false);
  const [collectLoan, setCollectLoan] = useState<Loan | null>(null);
  const [scheduleLoanId, setScheduleLoanId] = useState<string | null>(null);
  const [collectAmount, setCollectAmount] = useState('');
  const [collectNote, setCollectNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [applicationsReload, setApplicationsReload] = useState(0);
  const canApply = user.role !== 'ACCOUNTANT';
  const canEnterOpening = paperEntryBranchIds.length > 0;
  const [showExisting, setShowExisting] = useState(false);
  const [collectKey, rotateCollectKey] = useIdempotencyKey();

  const [receiptNo, setReceiptNo] = useState<string | null>(null);
  const [products, setProducts] = useState<LoanProduct[]>([]);
  const [preview, setPreview] = useState<LoanPreview | null>(null);
  const [previewError, setPreviewError] = useState('');

  const [loanForm, setLoanForm] = useState({
    memberId: members[0]?.id || '',
    /** '' = custom terms entered by hand. */
    productId: '',
    interestMethod: 'FLAT' as 'FLAT' | 'DECLINING',
    productName: 'ক্ষুদ্র ব্যবসা ঋণ (Jagoron)',
    purpose: '',
    principalAmount: '30000',
    interestRate: String(defaultInterestRate || 12),
    installmentCount: '30',
    frequency: 'WEEKLY' as 'WEEKLY' | 'MONTHLY',
  });

  const filteredLoans = loans.filter((l) => {
    if (statusFilter !== 'ALL' && l.status !== statusFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      const member = members.find((m) => m.id === l.memberId);
      return (
        l.loanCode.toLowerCase().includes(q) ||
        l.productName.toLowerCase().includes(q) ||
        (member &&
          (member.fullName.toLowerCase().includes(q) ||
            member.fullNameBn.toLowerCase().includes(q) ||
            member.memberCode.toLowerCase().includes(q)))
      );
    }
    return true;
  });

  const selectedProduct = products.find((p) => p.id === loanForm.productId);

  // Configured loan products (rate, method and limits are set by the head office).
  useEffect(() => {
    if (!showDisburseModal || products.length > 0) return;
    api
      .getLoanProducts()
      .then((r) => setProducts(r.products.filter((p) => p.active)))
      .catch(() => setProducts([]));
  }, [showDisburseModal, products.length]);

  function selectProduct(productId: string) {
    const p = products.find((x) => x.id === productId);
    setLoanForm((prev) =>
      p
        ? {
            ...prev,
            productId,
            productName: p.nameBn ? `${p.nameBn} (${p.name})` : p.name,
            interestMethod: p.interestMethod,
            interestRate: String(p.interestRate),
            frequency: p.frequency,
            installmentCount: String(p.defaultInstallments),
            principalAmount: String(Math.min(Math.max(Number(prev.principalAmount) || p.minAmount, p.minAmount), p.maxAmount)),
          }
        : { ...prev, productId: '' },
    );
  }

  function currentTerms(): LoanTerms {
    const base = {
      principalAmount: Number(loanForm.principalAmount),
      installmentCount: Number(loanForm.installmentCount),
    };
    return loanForm.productId
      ? { ...base, productId: loanForm.productId }
      : {
          ...base,
          productName: loanForm.productName,
          interestMethod: loanForm.interestMethod,
          interestRate: Number(loanForm.interestRate),
          frequency: loanForm.frequency,
        };
  }

  // Server-side preview: the same schedule maths as disbursement, plus the effective annual rate.
  useEffect(() => {
    if (!showDisburseModal) return;
    const terms = currentTerms();
    if (!(terms.principalAmount >= 1000) || !(terms.installmentCount >= 1)) {
      setPreview(null);
      return;
    }
    const handle = window.setTimeout(() => {
      api
        .previewLoan(terms)
        .then((p) => {
          setPreview(p);
          setPreviewError('');
        })
        .catch((err) => {
          setPreview(null);
          setPreviewError(err instanceof Error ? err.message : 'Preview failed');
        });
    }, 300);
    return () => window.clearTimeout(handle);
  }, [
    showDisburseModal,
    loanForm.productId,
    loanForm.productName,
    loanForm.interestMethod,
    loanForm.interestRate,
    loanForm.frequency,
    loanForm.principalAmount,
    loanForm.installmentCount,
  ]);

  async function handleDisburse(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      // Applying moves no money: a different manager or admin must approve before anyone can disburse.
      const res = await api.applyForLoan({ ...currentTerms(), memberId: loanForm.memberId || members[0]?.id || '', purpose: loanForm.purpose });
      setShowDisburseModal(false);
      setLoanForm((prev) => ({ ...prev, purpose: '' }));
      setApplicationsReload((n) => n + 1);
      onNotify(
        (lang === 'bn'
          ? `আবেদন ${res.application.applicationNo} জমা হয়েছে। অনুমোদনের পর বিতরণ করা যাবে।`
          : `Application ${res.application.applicationNo} submitted. It can be disbursed once approved.`) +
          (res.warnings?.length ? ` ⚠ ${res.warnings.join(' ')}` : ''),
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Loan application failed', true);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCollect(e: React.FormEvent) {
    e.preventDefault();
    if (!collectLoan) return;
    setSubmitting(true);
    try {
      const res = await api.collectInstallment(collectLoan.id, {
        amount: Number(collectAmount),
        note: collectNote || undefined,
      }, collectKey);
      rotateCollectKey();
      setCollectLoan(null);
      setCollectNote('');
      setReceiptNo(res.collection.receiptNo);
      await onRefresh();
      onNotify(
        lang === 'bn'
          ? `কিস্তি #${res.collection.installmentNo} আদায় হয়েছে (রশিদ: ${res.collection.receiptNo})`
          : `Installment #${res.collection.installmentNo} collected (Receipt: ${res.collection.receiptNo})`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Collection failed', true);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="flex flex-col gap-3 rounded-xl border border-[#DCE2DA] bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-1 flex-wrap items-center gap-3">
          <div className="relative min-w-[220px] flex-1 sm:max-w-xs">
            <Search className="absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#5B6862]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t.searchPlaceholder}
              className="w-full rounded-lg border border-[#DCE2DA] bg-[#FAFBF9] py-2 pr-3 pl-9 text-sm text-[#18221E] outline-none focus:border-[#0F5E48]"
            />
          </div>

          <div className="flex flex-wrap gap-1.5">
            {(['ALL', 'ACTIVE', 'OVERDUE', 'COMPLETED', 'CANCELLED'] as const).map((status) => (
              <button
                key={status}
                type="button"
                onClick={() => setStatusFilter(status)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  statusFilter === status
                    ? 'bg-[#0F5E48] text-white'
                    : 'border border-[#DCE2DA] bg-[#FAFBF9] text-[#5B6862] hover:text-[#18221E]'
                }`}
              >
                {status === 'ALL'
                  ? lang === 'bn'
                    ? 'সকল ঋণ'
                    : 'All'
                  : status === 'ACTIVE'
                    ? t.active
                    : status === 'OVERDUE'
                      ? t.overdue
                      : status === 'CANCELLED'
                        ? lang === 'bn' ? 'বাতিল' : 'Cancelled'
                        : t.completed}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          {canEnterOpening && (
            <button
              type="button"
              onClick={() => setShowExisting(true)}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-[#0F5E48] px-4 py-2 text-sm font-medium text-[#0F5E48] transition hover:bg-[#EAF4F0]"
            >
              <Plus className="h-4 w-4" />
              {lang === 'bn' ? 'চলমান ঋণ (কাগজ থেকে)' : 'Existing loan (from paper)'}
            </button>
          )}
          {canApply && (
            <button
              type="button"
              onClick={() => setShowDisburseModal(true)}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#0F5E48] px-4 py-2 text-sm font-medium text-white transition hover:bg-[#0B4A38]"
            >
              <Plus className="h-4 w-4" />
              {t.applyLoan}
            </button>
          )}
        </div>
      </div>

      {showExisting && (
        <ExistingLoanModal members={members.filter((m) => paperEntryBranchIds.includes(m.branchId))} lang={lang} onClose={() => setShowExisting(false)} onSaved={onRefresh} onNotify={onNotify} />
      )}

      <LoanApplicationsPanel lang={lang} user={user} reloadSignal={applicationsReload} onDisbursed={onRefresh} onNotify={onNotify} />

      {/* Loans Table */}
      <div className="overflow-hidden rounded-xl border border-[#DCE2DA] bg-white">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-[#E7ECE6] bg-[#FAFBF9] text-xs text-[#5B6862]">
                <th className="px-4 py-3 font-medium">{lang === 'bn' ? 'ঋণ কোড ও সদস্য' : 'Loan & Member'}</th>
                <th className="px-4 py-3 font-medium">{lang === 'bn' ? 'প্রোডাক্ট ও কিস্তি' : 'Product & Progress'}</th>
                <th className="px-4 py-3 text-right font-medium">{lang === 'bn' ? 'মোট প্রদেয়' : 'Total Payable'}</th>
                <th className="px-4 py-3 text-right font-medium">{lang === 'bn' ? 'বকেয়া স্থিতি' : 'Outstanding'}</th>
                <th className="px-4 py-3 font-medium">{lang === 'bn' ? 'পরবর্তী তারিখ' : 'Next Due'}</th>
                <th className="px-4 py-3 text-right font-medium">{lang === 'bn' ? 'কার্যক্রম' : 'Action'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0F3EE]">
              {filteredLoans.map((loan) => {
                const member = members.find((m) => m.id === loan.memberId);
                const samity = samities.find((s) => s.id === loan.samityId);
                const progressPct = Math.min(100, Math.round((loan.paidAmount / loan.totalPayable) * 100));
                return (
                  <tr key={loan.id} className="hover:bg-[#FAFBF9]">
                    <td className="px-4 py-3.5">
                      <div className="flex items-center gap-2">
                        <span className="font-mono-num text-xs font-semibold text-[#0F5E48]">{loan.loanCode}</span>
                        {loan.opening && (
                          <span
                            className="rounded bg-[#F3EEE2] px-1.5 py-0.5 text-[11px] font-medium text-[#7A5A12]"
                            title={lang === 'bn' ? 'কাগজের খাতা থেকে আনা ঋণ' : 'Brought over from paper records'}
                          >
                            {lang === 'bn' ? 'কাগজ থেকে' : 'From paper'}
                          </span>
                        )}
                        <span
                          className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${
                            loan.status === 'OVERDUE'
                              ? 'bg-[#FDECE8] text-[#B93815]'
                              : loan.status === 'COMPLETED' || loan.status === 'CANCELLED'
                                ? 'bg-[#EEF1ED] text-[#5B6862]'
                                : 'bg-[#EAF4F0] text-[#0F5E48]'
                          }`}
                        >
                          {loan.status === 'OVERDUE'
                            ? t.overdue
                            : loan.status === 'COMPLETED'
                              ? t.completed
                              : loan.status === 'CANCELLED'
                                ? lang === 'bn' ? 'বাতিল' : 'Cancelled'
                                : t.active}
                        </span>
                      </div>
                      <p className="mt-0.5 font-medium text-[#18221E]">
                        {lang === 'bn' ? member?.fullNameBn : member?.fullName}
                      </p>
                      <p className="text-xs text-[#5B6862]">
                        {lang === 'bn' ? samity?.nameBn : samity?.name}
                      </p>
                    </td>
                    <td className="px-4 py-3.5">
                      <p className="text-[#18221E]">{loan.productName}</p>
                      <div className="mt-1.5 flex items-center gap-2">
                        <div className="h-1.5 w-24 overflow-hidden rounded-full bg-[#E7ECE6]">
                          <div className="h-full bg-[#0F5E48]" style={{ width: `${progressPct}%` }} />
                        </div>
                        <span className="font-mono-num text-xs text-[#5B6862]">
                          {loan.paidInstallments}/{loan.installmentCount}
                        </span>
                      </div>
                    </td>
                    <td className="font-mono-num px-4 py-3.5 text-right">
                      <p className="font-medium text-[#18221E]">{formatBDT(loan.totalPayable, lang)}</p>
                      <p className="text-xs text-[#5B6862]">
                        {formatBDT(loan.installmentAmount, lang)} /{' '}
                        {loan.frequency === 'WEEKLY' ? (lang === 'bn' ? 'সপ্তাহ' : 'wk') : lang === 'bn' ? 'মাস' : 'mo'}
                      </p>
                    </td>
                    <td className="font-mono-num px-4 py-3.5 text-right font-semibold text-[#18221E]">
                      {formatBDT(loan.outstandingAmount, lang)}
                    </td>
                    <td className="px-4 py-3.5 text-xs text-[#5B6862]">
                      {loan.status === 'COMPLETED' || loan.status === 'CANCELLED' ? '—' : formatDate(loan.nextDueDate, lang)}
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setScheduleLoanId(loan.id)}
                        aria-label={lang === 'bn' ? 'কিস্তির সময়সূচি' : 'Repayment schedule'}
                        title={lang === 'bn' ? 'কিস্তির সময়সূচি' : 'Repayment schedule'}
                        className="rounded-lg border border-[#DCE2DA] bg-white p-1.5 text-[#5B6862] hover:border-[#0F5E48] hover:text-[#0F5E48]"
                      >
                        <CalendarDays className="h-3.5 w-3.5" />
                      </button>
                      {loan.status === 'ACTIVE' || loan.status === 'OVERDUE' ? (
                        <button
                          type="button"
                          onClick={() => {
                            setCollectLoan(loan);
                            setCollectAmount(String(Math.min(loan.installmentAmount, loan.outstandingAmount)));
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#0F5E48] bg-[#EAF4F0] px-3 py-1.5 text-xs font-semibold text-[#0F5E48] transition hover:bg-[#0F5E48] hover:text-white"
                        >
                          <Banknote className="h-3.5 w-3.5" />
                          {t.collectInstallment}
                        </button>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-[#5B6862]">
                          <CheckCircle2 className="h-3.5 w-3.5 text-[#0F5E48]" />
                          {t.completed}
                        </span>
                      )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {receiptNo && <ReceiptModal receiptNos={[receiptNo]} lang={lang} onClose={() => setReceiptNo(null)} />}

      {scheduleLoanId && (
        <LoanScheduleModal loanId={scheduleLoanId} lang={lang} onClose={() => setScheduleLoanId(null)} />
      )}

      {/* Disburse Loan Modal */}
      {showDisburseModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
          <div className="w-full max-w-lg rounded-xl border border-[#DCE2DA] bg-white p-6 shadow-xl">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-lg font-semibold text-[#18221E]">{t.applyLoan}</h3>
              <button
                type="button"
                onClick={() => setShowDisburseModal(false)}
                className="rounded-lg p-1 text-[#5B6862] hover:bg-[#F0F3EE]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleDisburse} className="space-y-3.5">
              <div>
                <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                  {lang === 'bn' ? 'সদস্য নির্বাচন' : 'Select Member'}
                </label>
                <select
                  required
                  value={loanForm.memberId || members[0]?.id || ''}
                  onChange={(e) => setLoanForm({ ...loanForm, memberId: e.target.value })}
                  className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                >
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.memberCode} — {lang === 'bn' ? m.fullNameBn : m.fullName}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                    {lang === 'bn' ? 'ঋণ প্রোডাক্ট' : 'Loan Product'}
                  </label>
                  <select
                    value={loanForm.productId}
                    onChange={(e) => selectProduct(e.target.value)}
                    className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                  >
                    <option value="">{lang === 'bn' ? 'কাস্টম শর্ত' : 'Custom terms'}</option>
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {lang === 'bn' ? p.nameBn : p.name} · {p.interestRate}%{' '}
                        {p.interestMethod === 'DECLINING' ? (lang === 'bn' ? 'ক্রমহ্রাসমান' : 'declining') : lang === 'bn' ? 'ফ্ল্যাট' : 'flat'}
                      </option>
                    ))}
                  </select>
                  {selectedProduct && (
                    <p className="mt-1 text-[11px] text-[#5B6862]">
                      {formatBDT(selectedProduct.minAmount, lang)} – {formatBDT(selectedProduct.maxAmount, lang)} · ≤{' '}
                      {selectedProduct.maxInstallments} {lang === 'bn' ? 'কিস্তি' : 'inst.'}
                    </p>
                  )}
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                    {lang === 'bn' ? 'কিস্তির ধরন' : 'Frequency'}
                  </label>
                  <select
                    value={loanForm.frequency}
                    disabled={!!loanForm.productId}
                    onChange={(e) =>
                      setLoanForm({ ...loanForm, frequency: e.target.value as 'WEEKLY' | 'MONTHLY' })
                    }
                    className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                  >
                    <option value="WEEKLY">{lang === 'bn' ? 'সাপ্তাহিক (Weekly)' : 'Weekly'}</option>
                    <option value="MONTHLY">{lang === 'bn' ? 'মাসিক (Monthly)' : 'Monthly'}</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                  {lang === 'bn' ? 'ঋণের উদ্দেশ্য' : 'Loan Purpose'}
                </label>
                <input
                  required
                  type="text"
                  value={loanForm.purpose}
                  onChange={(e) => setLoanForm({ ...loanForm, purpose: e.target.value })}
                  placeholder={lang === 'bn' ? 'যেমন: দোকানের মালামাল ক্রয়' : 'e.g. Working capital for shop'}
                  className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                />
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                    {lang === 'bn' ? 'আসল টাকা (৳)' : 'Principal (৳)'}
                  </label>
                  <input
                    required
                    type="number"
                    min="1000"
                    step="500"
                    value={loanForm.principalAmount}
                    onChange={(e) => setLoanForm({ ...loanForm, principalAmount: e.target.value })}
                    className="font-mono-num w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                    {lang === 'bn' ? 'সার্ভিস চার্জ (%)' : 'Rate (%)'}
                  </label>
                  <input
                    required
                    type="number"
                    min="0"
                    max="40"
                    value={loanForm.interestRate}
                    disabled={!!loanForm.productId}
                    onChange={(e) => setLoanForm({ ...loanForm, interestRate: e.target.value })}
                    className="font-mono-num w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                    {lang === 'bn' ? 'কিস্তি সংখ্যা' : 'Installments'}
                  </label>
                  <input
                    required
                    type="number"
                    min="1"
                    max="120"
                    value={loanForm.installmentCount}
                    onChange={(e) => setLoanForm({ ...loanForm, installmentCount: e.target.value })}
                    className="font-mono-num w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                  />
                </div>
              </div>

              {!loanForm.productId && (
                <div className="flex gap-2 text-xs">
                  {(['FLAT', 'DECLINING'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setLoanForm({ ...loanForm, interestMethod: m })}
                      className={`rounded-lg px-3 py-1.5 font-medium ${
                        loanForm.interestMethod === m ? 'bg-[#0F5E48] text-white' : 'border border-[#DCE2DA] text-[#5B6862]'
                      }`}
                    >
                      {m === 'FLAT'
                        ? lang === 'bn' ? 'ফ্ল্যাট রেট' : 'Flat rate'
                        : lang === 'bn' ? 'ক্রমহ্রাসমান স্থিতি' : 'Declining balance'}
                    </button>
                  ))}
                </div>
              )}

              {/* Calculation Preview (computed by the server) */}
              <div className="grid grid-cols-4 gap-2 rounded-lg border border-[#DCE2DA] bg-[#F6F7F4] p-3 text-center">
                <div>
                  <p className="text-[11px] text-[#5B6862]">{lang === 'bn' ? 'সার্ভিস চার্জ' : 'Charge'}</p>
                  <p className="font-mono-num text-sm font-semibold text-[#18221E]">
                    {preview ? formatBDT(preview.serviceCharge, lang) : '—'}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-[#5B6862]">{lang === 'bn' ? 'মোট পরিশোধযোগ্য' : 'Total Payable'}</p>
                  <p className="font-mono-num text-sm font-semibold text-[#18221E]">
                    {preview ? formatBDT(preview.totalPayable, lang) : '—'}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-[#5B6862]">{lang === 'bn' ? 'প্রতি কিস্তি' : 'Per Installment'}</p>
                  <p className="font-mono-num text-sm font-semibold text-[#0F5E48]">
                    {preview ? formatBDT(preview.installmentAmount, lang) : '—'}
                  </p>
                </div>
                <div title={lang === 'bn' ? 'কার্যকর বার্ষিক সুদের হার (ক্রমহ্রাসমান সমতুল্য)' : 'Effective annual rate (declining-balance equivalent)'}>
                  <p className="text-[11px] text-[#5B6862]">{lang === 'bn' ? 'কার্যকর হার' : 'Effective APR'}</p>
                  <p
                    className={`font-mono-num text-sm font-semibold ${
                      preview && preview.warnings.length > 0 ? 'text-[#B93815]' : 'text-[#18221E]'
                    }`}
                  >
                    {preview ? `${preview.effectiveRate.toFixed(1)}%` : '—'}
                  </p>
                </div>
              </div>
              {previewError && <p className="text-xs text-[#B93815]">{previewError}</p>}
              {preview?.warnings.map((w) => (
                <p key={w} className="flex items-start gap-1.5 rounded-lg bg-[#FFF4E5] p-2 text-xs text-[#8A4B00]">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  {w}
                </p>
              ))}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowDisburseModal(false)}
                  className="rounded-lg border border-[#DCE2DA] px-4 py-2 text-sm font-medium text-[#5B6862] hover:bg-[#FAFBF9]"
                >
                  {lang === 'bn' ? 'বাতিল' : 'Cancel'}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-lg bg-[#0F5E48] px-5 py-2 text-sm font-medium text-white hover:bg-[#0B4A38] disabled:opacity-60"
                >
                  {submitting
                    ? lang === 'bn'
                      ? 'প্রক্রিয়াধীন...'
                      : 'Processing...'
                    : lang === 'bn'
                      ? 'আবেদন জমা দিন'
                      : 'Submit application'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Collect Installment Modal */}
      {collectLoan && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
          <div className="w-full max-w-md rounded-xl border border-[#DCE2DA] bg-white p-6 shadow-xl">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-lg font-semibold text-[#18221E]">{t.collectInstallment}</h3>
              <button
                type="button"
                onClick={() => setCollectLoan(null)}
                className="rounded-lg p-1 text-[#5B6862] hover:bg-[#F0F3EE]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mb-4 rounded-lg bg-[#F6F7F4] p-3 text-sm">
              <p className="font-semibold text-[#18221E]">
                {collectLoan.loanCode} ·{' '}
                {members.find((m) => m.id === collectLoan.memberId)?.[lang === 'bn' ? 'fullNameBn' : 'fullName']}
              </p>
              <p className="font-mono-num mt-1 text-xs text-[#5B6862]">
                {lang === 'bn' ? 'বকেয়া স্থিতি' : 'Outstanding'}: {formatBDT(collectLoan.outstandingAmount, lang)} ·{' '}
                {lang === 'bn' ? 'কিস্তি' : 'Installment'} #{collectLoan.paidInstallments + 1}/
                {collectLoan.installmentCount}
              </p>
            </div>

            <form onSubmit={handleCollect} className="space-y-3.5">
              <div>
                <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                  {lang === 'bn' ? 'আদায়কৃত টাকার পরিমাণ (৳)' : 'Collection Amount (৳)'}
                </label>
                <input
                  required
                  type="number"
                  min="1"
                  max={collectLoan.outstandingAmount}
                  value={collectAmount}
                  onChange={(e) => setCollectAmount(e.target.value)}
                  className="font-mono-num w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-base font-semibold text-[#0F5E48] outline-none focus:border-[#0F5E48]"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                  {lang === 'bn' ? 'মন্তব্য (ঐচ্ছিক)' : 'Note (Optional)'}
                </label>
                <input
                  type="text"
                  value={collectNote}
                  onChange={(e) => setCollectNote(e.target.value)}
                  placeholder={lang === 'bn' ? 'সমিতি বৈঠকে নগদ আদায়' : 'Cash collected at samity meeting'}
                  className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCollectLoan(null)}
                  className="rounded-lg border border-[#DCE2DA] px-4 py-2 text-sm font-medium text-[#5B6862]"
                >
                  {lang === 'bn' ? 'বাতিল' : 'Cancel'}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-lg bg-[#0F5E48] px-5 py-2 text-sm font-medium text-white hover:bg-[#0B4A38]"
                >
                  {submitting
                    ? lang === 'bn'
                      ? 'আদায় হচ্ছে...'
                      : 'Recording...'
                    : lang === 'bn'
                      ? 'কিস্তি গ্রহণ করুন'
                      : 'Confirm Collection'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
