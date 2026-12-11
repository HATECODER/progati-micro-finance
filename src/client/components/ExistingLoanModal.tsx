import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { Member } from '../../shared/types.ts';
import { api, useIdempotencyKey, type LoanPreview, type LoanProduct, type LoanTerms } from '../api.ts';
import { formatBDT, type Lang } from '../i18n.ts';

const yesterday = () => {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return d.toLocaleDateString('en-CA');
};

const input = 'w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]';
const labelCls = 'mb-1 block text-xs font-medium text-[#5B6862]';

/**
 * Enter a loan that was disbursed on paper and is still being repaid, when a branch starts using Progoti.
 * No cash moves: the loan, its schedule and what has been repaid so far are recorded as they stand.
 */
export function ExistingLoanModal({
  members,
  lang,
  onClose,
  onSaved,
  onNotify,
}: {
  members: Member[];
  lang: Lang;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
}) {
  const bn = lang === 'bn';
  const [products, setProducts] = useState<LoanProduct[]>([]);
  const [form, setForm] = useState({
    memberId: '',
    productId: '',
    productName: '',
    interestRate: '12',
    frequency: 'WEEKLY' as 'WEEKLY' | 'MONTHLY',
    principalAmount: '',
    installmentCount: '',
    disbursedAt: '',
    amountRepaid: '0',
    purpose: '',
  });
  const [preview, setPreview] = useState<LoanPreview | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [idemKey, resetKey] = useIdempotencyKey();
  const activeMembers = members.filter((m) => m.status === 'ACTIVE');

  useEffect(() => {
    api.getLoanProducts().then((r) => setProducts(r.products.filter((p) => p.active))).catch(() => setProducts([]));
  }, []);

  const terms = (): LoanTerms | null => {
    const principalAmount = Number(form.principalAmount);
    const installmentCount = Number(form.installmentCount);
    if (!principalAmount || !installmentCount) return null;
    return form.productId
      ? { productId: form.productId, principalAmount, installmentCount }
      : { productName: form.productName || 'Loan', interestRate: Number(form.interestRate), frequency: form.frequency, principalAmount, installmentCount };
  };

  // Show the installment and total the loan works out to, so they can be checked against the paper card.
  useEffect(() => {
    const t = terms();
    if (!t) {
      setPreview(null);
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      api
        .previewLoan(t)
        .then((p) => active && (setPreview(p), setError('')))
        .catch((e) => active && (setPreview(null), setError(e instanceof Error ? e.message : 'Invalid terms')));
    }, 300);
    return () => {
      active = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.productId, form.productName, form.interestRate, form.frequency, form.principalAmount, form.installmentCount]);

  function selectProduct(productId: string) {
    const p = products.find((x) => x.id === productId);
    setForm((f) => ({
      ...f,
      productId,
      ...(p ? { interestRate: String(p.interestRate), frequency: p.frequency, installmentCount: f.installmentCount || String(p.defaultInstallments) } : {}),
    }));
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const t = terms();
    if (!t || !form.memberId || !form.disbursedAt) return;
    setSaving(true);
    try {
      const r = await api.createExistingLoan(
        { ...t, memberId: form.memberId, purpose: form.purpose, disbursedAt: form.disbursedAt, amountRepaid: Number(form.amountRepaid) || 0 },
        idemKey,
      );
      resetKey();
      await onSaved();
      onNotify(
        bn
          ? `${r.loan.loanCode} যোগ হয়েছে। অবশিষ্ট ${formatBDT(r.loan.outstandingAmount, lang)}, মেয়াদোত্তীর্ণ ${formatBDT(r.arrears, lang)}।`
          : `${r.loan.loanCode} added. Outstanding ${formatBDT(r.loan.outstandingAmount, lang)}, arrears ${formatBDT(r.arrears, lang)}.`,
      );
      onClose();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to add the loan', true);
    } finally {
      setSaving(false);
    }
  }

  const repaid = Number(form.amountRepaid) || 0;
  const stillOwed = preview ? preview.totalPayable - repaid : null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4" role="dialog" aria-modal="true">
      <div className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-xl border border-[#DCE2DA] bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-[#E7ECE6] px-5 py-4">
          <div>
            <h3 className="text-lg font-semibold text-[#18221E]">{bn ? 'চলমান ঋণ যোগ করুন (কাগজের খাতা থেকে)' : 'Add an existing loan (from paper records)'}</h3>
            <p className="text-xs text-[#5B6862]">
              {bn
                ? 'যে ঋণ আগে বিতরণ হয়েছে এবং এখনো পরিশোধ চলছে। আজ কোনো নগদ লেনদেন হবে না।'
                : 'A loan paid out before Progoti that is still being repaid. No cash moves today.'}
            </p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-[#5B6862] hover:bg-[#F0F3EE]" aria-label="Close">
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={save} className="space-y-4 px-5 py-4">
          <div>
            <label className={labelCls}>{bn ? 'সদস্য' : 'Member'}</label>
            <select required value={form.memberId} onChange={(e) => setForm({ ...form, memberId: e.target.value })} className={input}>
              <option value="">{bn ? 'সদস্য বাছাই করুন' : 'Choose a member'}</option>
              {activeMembers.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.memberCode} · {bn ? m.fullNameBn : m.fullName}
                </option>
              ))}
            </select>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className={labelCls}>{bn ? 'ঋণ প্রোডাক্ট' : 'Loan product'}</label>
              <select value={form.productId} onChange={(e) => selectProduct(e.target.value)} className={input}>
                <option value="">{bn ? 'অন্য শর্ত (নিচে লিখুন)' : 'Other terms (enter below)'}</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {bn ? p.nameBn : p.name} · {p.interestRate}% · {p.frequency === 'WEEKLY' ? (bn ? 'সাপ্তাহিক' : 'weekly') : bn ? 'মাসিক' : 'monthly'}
                  </option>
                ))}
              </select>
            </div>
            {!form.productId && (
              <>
                <div className="sm:col-span-2">
                  <label className={labelCls}>{bn ? 'ঋণের নাম' : 'Loan name'}</label>
                  <input required value={form.productName} onChange={(e) => setForm({ ...form, productName: e.target.value })} className={input} />
                </div>
                <div>
                  <label className={labelCls}>{bn ? 'সার্ভিস চার্জ (% ফ্ল্যাট)' : 'Service charge (% flat)'}</label>
                  <input type="number" min="0" max="60" step="0.01" required value={form.interestRate} onChange={(e) => setForm({ ...form, interestRate: e.target.value })} className={`font-mono-num ${input}`} />
                </div>
                <div>
                  <label className={labelCls}>{bn ? 'কিস্তির ধরন' : 'Installments'}</label>
                  <select value={form.frequency} onChange={(e) => setForm({ ...form, frequency: e.target.value as 'WEEKLY' | 'MONTHLY' })} className={input}>
                    <option value="WEEKLY">{bn ? 'সাপ্তাহিক' : 'Weekly'}</option>
                    <option value="MONTHLY">{bn ? 'মাসিক' : 'Monthly'}</option>
                  </select>
                </div>
              </>
            )}
            <div>
              <label className={labelCls}>{bn ? 'ঋণের পরিমাণ (৳)' : 'Amount disbursed (৳)'}</label>
              <input type="number" min="1000" required value={form.principalAmount} onChange={(e) => setForm({ ...form, principalAmount: e.target.value })} className={`font-mono-num ${input}`} />
            </div>
            <div>
              <label className={labelCls}>{bn ? 'মোট কিস্তি সংখ্যা' : 'Number of installments'}</label>
              <input type="number" min="1" max="120" required value={form.installmentCount} onChange={(e) => setForm({ ...form, installmentCount: e.target.value })} className={`font-mono-num ${input}`} />
            </div>
            <div>
              <label className={labelCls}>{bn ? 'বিতরণের তারিখ' : 'Date disbursed'}</label>
              <input type="date" required max={yesterday()} value={form.disbursedAt} onChange={(e) => setForm({ ...form, disbursedAt: e.target.value })} className={input} />
            </div>
            <div>
              <label className={labelCls}>{bn ? 'এ পর্যন্ত মোট পরিশোধ (৳)' : 'Repaid so far, in total (৳)'}</label>
              <input type="number" min="0" required value={form.amountRepaid} onChange={(e) => setForm({ ...form, amountRepaid: e.target.value })} className={`font-mono-num ${input}`} />
            </div>
            <div className="sm:col-span-2">
              <label className={labelCls}>{bn ? 'ঋণের উদ্দেশ্য' : 'Purpose'}</label>
              <input required value={form.purpose} onChange={(e) => setForm({ ...form, purpose: e.target.value })} className={input} />
            </div>
          </div>

          {error && <p className="text-xs text-[#B93815]">{error}</p>}
          {preview && (
            <div className="grid grid-cols-3 gap-3 rounded-lg bg-[#F5F8F4] p-3 text-xs">
              <div>
                <p className="text-[#5B6862]">{bn ? 'কিস্তি' : 'Installment'}</p>
                <p className="font-mono-num text-sm font-semibold">{formatBDT(preview.installmentAmount, lang)}</p>
              </div>
              <div>
                <p className="text-[#5B6862]">{bn ? 'মোট পরিশোধযোগ্য' : 'Total payable'}</p>
                <p className="font-mono-num text-sm font-semibold">{formatBDT(preview.totalPayable, lang)}</p>
              </div>
              <div>
                <p className="text-[#5B6862]">{bn ? 'এখনো পাওনা' : 'Still owed'}</p>
                <p className={`font-mono-num text-sm font-semibold ${stillOwed !== null && stillOwed <= 0 ? 'text-[#B93815]' : ''}`}>
                  {stillOwed === null ? '—' : formatBDT(stillOwed, lang)}
                </p>
              </div>
              <p className="col-span-3 text-[#5B6862]">
                {bn
                  ? 'কাগজের ঋণ কার্ডের সাথে কিস্তি ও মোট টাকা মিলিয়ে নিন। না মিললে পরিমাণ, হার বা কিস্তি সংখ্যা ঠিক করুন।'
                  : 'Check the installment and total against the paper loan card. If they differ, correct the amount, rate or number of installments.'}
              </p>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} className="rounded-lg border border-[#DCE2DA] px-4 py-2 text-sm font-medium text-[#5B6862] hover:bg-[#FAFBF9]">
              {bn ? 'বাতিল' : 'Cancel'}
            </button>
            <button
              type="submit"
              disabled={saving || !preview || (stillOwed !== null && stillOwed <= 0)}
              className="rounded-lg bg-[#0F5E48] px-4 py-2 text-sm font-medium text-white hover:bg-[#0B4A38] disabled:opacity-50"
            >
              {saving ? '…' : bn ? 'ঋণ যোগ করুন' : 'Add loan'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
