import React, { useCallback, useEffect, useState } from 'react';
import { GitBranch, Package, Pencil, Plus, X } from 'lucide-react';
import type { Branch } from '../../shared/types.ts';
import { api, type BranchPayload, type LoanProduct, type LoanProductPayload } from '../api.ts';
import { formatBDT, type Lang } from '../i18n.ts';

const inputCls = 'w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]';
const labelCls = 'mb-1 block text-xs font-semibold text-[#5B6862]';
const primaryBtn = 'rounded-lg bg-[#0F5E48] px-4 py-2 text-sm font-semibold text-white hover:bg-[#0B4A38] disabled:opacity-50';
const secondaryBtn = 'rounded-lg border border-[#DCE2DA] px-4 py-2 text-sm font-medium text-[#5B6862] hover:bg-[#FAFBF9]';

function Modal({ title, onClose, lang, children }: { title: string; onClose: () => void; lang: Lang; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4" role="dialog" aria-modal="true">
      <div className="relative max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-[#DCE2DA] bg-white p-6 shadow-xl">
        <button type="button" onClick={onClose} aria-label={lang === 'bn' ? 'বন্ধ' : 'Close'} className="absolute top-4 right-4 text-[#5B6862] hover:text-[#18221E]">
          <X className="h-4 w-4" />
        </button>
        <h3 className="mb-4 text-lg font-semibold text-[#18221E]">{title}</h3>
        {children}
      </div>
    </div>
  );
}

const errorText = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

// ---------- Branches ----------

interface BranchesPanelProps {
  branches: Branch[];
  canEdit: boolean;
  lang: Lang;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function BranchesPanel({ branches, canEdit, lang, onRefresh, onNotify }: BranchesPanelProps) {
  const bn = lang === 'bn';
  const empty: BranchPayload = { name: '', nameBn: '', district: '', openingCash: 0 };
  const [form, setForm] = useState<BranchPayload | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setSubmitting(true);
    try {
      const r = await api.createBranch(form);
      setForm(null);
      await onRefresh();
      onNotify(bn ? `${r.branch.nameBn} (${r.branch.code}) যোগ হয়েছে।` : `${r.branch.name} (${r.branch.code}) added.`);
    } catch (err) {
      onNotify(errorText(err, 'Failed to add branch'), true);
    } finally {
      setSubmitting(false);
    }
  }

  const [toggling, setToggling] = useState<string | null>(null);

  async function togglePaperEntry(b: Branch) {
    const open = b.paperEntryOpen !== 1;
    const name = bn ? b.nameBn : b.name;
    if (
      !open &&
      !window.confirm(
        bn
          ? `${name}: কাগজের খাতা থেকে সব পুরনো সঞ্চয় ও চলমান ঋণ তোলা শেষ? বন্ধ করলে এই শাখায় আর "পুরনো সদস্য" সঞ্চয় বা "চলমান ঋণ (কাগজ থেকে)" যোগ করা যাবে না। দরকার হলে আবার খোলা যাবে।`
          : `${name}: have all savings and running loans from the paper registers been entered? Once closed, no more "existing member" savings or "existing loan (from paper)" can be added for this branch. You can reopen it if needed.`,
      )
    ) {
      return;
    }
    setToggling(b.id);
    try {
      await api.setPaperEntry(b.id, open);
      await onRefresh();
      onNotify(
        bn
          ? `${name}: কাগজ থেকে এন্ট্রি ${open ? 'খোলা হয়েছে' : 'বন্ধ হয়েছে'}।`
          : `${name}: entry from paper records ${open ? 'reopened' : 'closed'}.`,
      );
    } catch (err) {
      onNotify(errorText(err, 'Failed to change paper entry'), true);
    } finally {
      setToggling(null);
    }
  }

  return (
    <div className="rounded-xl border border-[#DCE2DA] bg-white p-6">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="flex items-center gap-2 text-base font-semibold text-[#18221E]">
          <GitBranch className="h-4 w-4 text-[#0F5E48]" />
          {bn ? 'শাখা' : 'Branches'}
        </h3>
        {canEdit && (
          <button type="button" onClick={() => setForm(empty)} className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F5E48] px-3.5 py-2 text-sm font-medium text-white hover:bg-[#0B4A38]">
            <Plus className="h-4 w-4" />
            {bn ? 'নতুন শাখা' : 'Add branch'}
          </button>
        )}
      </div>
      <div className="divide-y divide-[#EEF1EC] text-sm">
        {branches.map((b) => (
          <div key={b.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <div>
              <span className="font-medium text-[#18221E]">{bn ? b.nameBn : b.name}</span>
              <span className="font-mono-num ml-2 text-xs text-[#5B6862]">
                {b.code} · {b.district}
              </span>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <span className={b.paperEntryOpen === 1 ? 'rounded-full bg-[#FFF6DB] px-2 py-0.5 text-[#7A5A00]' : 'rounded-full bg-[#EEF1EC] px-2 py-0.5 text-[#5B6862]'}>
                {b.paperEntryOpen === 1
                  ? bn ? 'কাগজ থেকে এন্ট্রি: খোলা' : 'Paper entry: open'
                  : bn ? 'কাগজ থেকে এন্ট্রি: বন্ধ' : 'Paper entry: closed'}
              </span>
              {canEdit && (
                <button type="button" disabled={toggling === b.id} onClick={() => togglePaperEntry(b)} className="rounded-md border border-[#DCE2DA] px-2 py-1 font-medium text-[#0F5E48] hover:bg-[#FAFBF9] disabled:opacity-50">
                  {b.paperEntryOpen === 1 ? (bn ? 'বন্ধ করুন' : 'Close') : bn ? 'আবার খুলুন' : 'Reopen'}
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      {form && (
        <Modal title={bn ? 'নতুন শাখা' : 'Add branch'} onClose={() => setForm(null)} lang={lang}>
          <form onSubmit={submit} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className={labelCls}>{bn ? 'শাখার নাম (বাংলা)' : 'Name (Bangla)'}</span>
                <input required value={form.nameBn} onChange={(e) => setForm({ ...form, nameBn: e.target.value })} className={inputCls} />
              </label>
              <label className="block">
                <span className={labelCls}>{bn ? 'শাখার নাম (ইংরেজি)' : 'Name (English)'}</span>
                <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={inputCls} />
              </label>
              <label className="block">
                <span className={labelCls}>{bn ? 'জেলা' : 'District'}</span>
                <input required value={form.district} onChange={(e) => setForm({ ...form, district: e.target.value })} className={inputCls} />
              </label>
              <label className="block">
                <span className={labelCls}>{bn ? 'শুরুর নগদ (টাকা)' : 'Opening cash (taka)'}</span>
                <input type="number" required min={0} step={1} value={form.openingCash} onChange={(e) => setForm({ ...form, openingCash: Number(e.target.value) })} className={`${inputCls} font-mono-num`} />
              </label>
            </div>
            <p className="text-xs text-[#5B6862]">
              {bn
                ? 'শাখার কোড নিজে থেকে দেওয়া হবে। শুরুর নগদ মূলধন তহবিলের বিপরীতে হাতে নগদ হিসেবে লেখা হবে, যাতে প্রথম দিন বন্ধের গণনা মেলে।'
                : "The branch code is given automatically. Opening cash is recorded as cash in hand (against the capital fund), so the first day close counts against the right figure."}
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setForm(null)} className={secondaryBtn}>{bn ? 'বাতিল' : 'Cancel'}</button>
              <button type="submit" disabled={submitting} className={primaryBtn}>{submitting ? '...' : bn ? 'শাখা যোগ করুন' : 'Add branch'}</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

// ---------- Loan products ----------

interface LoanProductsPanelProps {
  canEdit: boolean;
  lang: Lang;
  onNotify: (msg: string, isError?: boolean) => void;
}

const NEW_PRODUCT: LoanProductPayload = {
  name: '', nameBn: '', interestMethod: 'FLAT', interestRate: 12, frequency: 'WEEKLY', defaultInstallments: 46, minAmount: 5000, maxAmount: 100000, maxInstallments: 52,
};

export function LoanProductsPanel({ canEdit, lang, onNotify }: LoanProductsPanelProps) {
  const bn = lang === 'bn';
  const [products, setProducts] = useState<LoanProduct[] | null>(null);
  const [editing, setEditing] = useState<{ id: string | null; form: LoanProductPayload } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    try {
      setProducts((await api.getLoanProducts()).products);
    } catch (err) {
      onNotify(errorText(err, 'Failed to load products'), true);
    }
  }, [onNotify]);
  useEffect(() => {
    void load();
  }, [load]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setSubmitting(true);
    try {
      if (editing.id) await api.updateLoanProduct(editing.id, editing.form);
      else await api.createLoanProduct(editing.form);
      setEditing(null);
      await load();
      onNotify(bn ? 'ঋণ পণ্য সংরক্ষণ হয়েছে।' : 'Loan product saved.');
    } catch (err) {
      onNotify(errorText(err, 'Failed to save product'), true);
    } finally {
      setSubmitting(false);
    }
  }

  async function toggle(p: LoanProduct) {
    try {
      await api.updateLoanProduct(p.id, { active: !p.active });
      await load();
      onNotify(p.active ? (bn ? `${p.nameBn} বন্ধ করা হয়েছে।` : `${p.name} switched off.`) : bn ? `${p.nameBn} চালু করা হয়েছে।` : `${p.name} switched on.`);
    } catch (err) {
      onNotify(errorText(err, 'Failed to update product'), true);
    }
  }

  const f = editing?.form;
  const setF = (patch: Partial<LoanProductPayload>) => setEditing((cur) => (cur ? { ...cur, form: { ...cur.form, ...patch } } : cur));
  const num = (v: string) => (v === '' ? 0 : Number(v));

  return (
    <div className="rounded-xl border border-[#DCE2DA] bg-white p-6">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="flex items-center gap-2 text-base font-semibold text-[#18221E]">
          <Package className="h-4 w-4 text-[#0F5E48]" />
          {bn ? 'ঋণ পণ্য' : 'Loan products'}
        </h3>
        {canEdit && (
          <button type="button" onClick={() => setEditing({ id: null, form: NEW_PRODUCT })} className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F5E48] px-3.5 py-2 text-sm font-medium text-white hover:bg-[#0B4A38]">
            <Plus className="h-4 w-4" />
            {bn ? 'নতুন পণ্য' : 'Add product'}
          </button>
        )}
      </div>
      {products && products.length === 0 && (
        <p className="text-sm text-[#5B6862]">{bn ? 'এখনো কোনো ঋণ পণ্য নেই। ঋণ আবেদনের আগে অন্তত একটি যোগ করুন।' : 'No loan products yet. Add at least one before making loan applications.'}</p>
      )}
      {products && products.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-[#5B6862]">
              <tr>
                <th className="py-1.5 pr-3">{bn ? 'পণ্য' : 'Product'}</th>
                <th className="py-1.5 pr-3">{bn ? 'হার' : 'Rate'}</th>
                <th className="py-1.5 pr-3">{bn ? 'কিস্তি' : 'Installments'}</th>
                <th className="py-1.5 pr-3">{bn ? 'পরিমাণ' : 'Amount'}</th>
                <th className="py-1.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EEF1EC]">
              {products.map((p) => (
                <tr key={p.id} className={p.active ? '' : 'text-[#8A948F]'}>
                  <td className="py-2 pr-3">
                    <p className="font-medium">{bn ? p.nameBn : p.name}</p>
                    {!p.active && <p className="text-xs">{bn ? 'বন্ধ' : 'Switched off'}</p>}
                  </td>
                  <td className="py-2 pr-3 text-xs">
                    {p.interestRate}% {p.interestMethod === 'FLAT' ? (bn ? 'ফ্ল্যাট' : 'flat') : bn ? 'ক্রমহ্রাসমান' : 'declining'}
                    <span className={`block ${p.typicalEffectiveRate > 24 ? 'font-semibold text-[#B93815]' : 'text-[#5B6862]'}`}>
                      {bn ? 'কার্যকর' : 'effective'} {p.typicalEffectiveRate}%
                    </span>
                  </td>
                  <td className="py-2 pr-3 text-xs">
                    {p.defaultInstallments} ({bn ? 'সর্বোচ্চ' : 'max'} {p.maxInstallments}) · {p.frequency === 'WEEKLY' ? (bn ? 'সাপ্তাহিক' : 'weekly') : bn ? 'মাসিক' : 'monthly'}
                  </td>
                  <td className="font-mono-num py-2 pr-3 text-xs">
                    {formatBDT(p.minAmount, lang)} – {formatBDT(p.maxAmount, lang)}
                  </td>
                  <td className="py-2 text-right whitespace-nowrap">
                    {canEdit && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            const { id: _id, active: _a, typicalEffectiveRate: _t, ...form } = p;
                            setEditing({ id: p.id, form });
                          }}
                          aria-label={bn ? 'সম্পাদনা' : 'Edit'}
                          className="mr-2 text-[#5B6862] hover:text-[#0F5E48]"
                        >
                          <Pencil className="inline h-3.5 w-3.5" />
                        </button>
                        <button type="button" onClick={() => void toggle(p)} className="text-xs font-medium text-[#0F5E48] hover:underline">
                          {p.active ? (bn ? 'বন্ধ করুন' : 'Switch off') : bn ? 'চালু করুন' : 'Switch on'}
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {editing && f && (
        <Modal title={editing.id ? (bn ? 'ঋণ পণ্য সম্পাদনা' : 'Edit loan product') : bn ? 'নতুন ঋণ পণ্য' : 'Add loan product'} onClose={() => setEditing(null)} lang={lang}>
          <form onSubmit={submit} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className={labelCls}>{bn ? 'নাম (বাংলা)' : 'Name (Bangla)'}</span>
                <input required value={f.nameBn} onChange={(e) => setF({ nameBn: e.target.value })} className={inputCls} />
              </label>
              <label className="block">
                <span className={labelCls}>{bn ? 'নাম (ইংরেজি)' : 'Name (English)'}</span>
                <input required value={f.name} onChange={(e) => setF({ name: e.target.value })} className={inputCls} />
              </label>
              <label className="block">
                <span className={labelCls}>{bn ? 'সার্ভিস চার্জের পদ্ধতি' : 'Interest method'}</span>
                <select value={f.interestMethod} onChange={(e) => setF({ interestMethod: e.target.value as 'FLAT' | 'DECLINING' })} className={inputCls}>
                  <option value="FLAT">{bn ? 'ফ্ল্যাট (পুরো মেয়াদে আসলের %)' : 'Flat (% of principal for the whole term)'}</option>
                  <option value="DECLINING">{bn ? 'ক্রমহ্রাসমান (বার্ষিক %)' : 'Declining balance (% per year)'}</option>
                </select>
              </label>
              <label className="block">
                <span className={labelCls}>{bn ? 'হার (%)' : 'Rate (%)'}</span>
                <input type="number" required min={0} max={60} step="0.01" value={f.interestRate} onChange={(e) => setF({ interestRate: num(e.target.value) })} className={`${inputCls} font-mono-num`} />
              </label>
              <label className="block">
                <span className={labelCls}>{bn ? 'কিস্তির ধরন' : 'Frequency'}</span>
                <select value={f.frequency} onChange={(e) => setF({ frequency: e.target.value as 'WEEKLY' | 'MONTHLY' })} className={inputCls}>
                  <option value="WEEKLY">{bn ? 'সাপ্তাহিক' : 'Weekly'}</option>
                  <option value="MONTHLY">{bn ? 'মাসিক' : 'Monthly'}</option>
                </select>
              </label>
              <label className="block">
                <span className={labelCls}>{bn ? 'সাধারণ কিস্তি সংখ্যা' : 'Usual installments'}</span>
                <input type="number" required min={1} max={120} value={f.defaultInstallments} onChange={(e) => setF({ defaultInstallments: num(e.target.value) })} className={`${inputCls} font-mono-num`} />
              </label>
              <label className="block">
                <span className={labelCls}>{bn ? 'সর্বোচ্চ কিস্তি সংখ্যা' : 'Max installments'}</span>
                <input type="number" required min={1} max={120} value={f.maxInstallments} onChange={(e) => setF({ maxInstallments: num(e.target.value) })} className={`${inputCls} font-mono-num`} />
              </label>
              <div />
              <label className="block">
                <span className={labelCls}>{bn ? 'সর্বনিম্ন ঋণ (টাকা)' : 'Smallest loan (taka)'}</span>
                <input type="number" required min={1000} value={f.minAmount} onChange={(e) => setF({ minAmount: num(e.target.value) })} className={`${inputCls} font-mono-num`} />
              </label>
              <label className="block">
                <span className={labelCls}>{bn ? 'সর্বোচ্চ ঋণ (টাকা)' : 'Largest loan (taka)'}</span>
                <input type="number" required min={1000} max={5000000} value={f.maxAmount} onChange={(e) => setF({ maxAmount: num(e.target.value) })} className={`${inputCls} font-mono-num`} />
              </label>
            </div>
            {editing.id && (
              <p className="rounded-lg bg-[#FFF4E0] p-2 text-xs text-[#8A5A00]">
                {bn
                  ? 'শর্ত বদলালে এই পণ্যের অপেক্ষমাণ ও অনুমোদিত আবেদনগুলো আর বিতরণ করা যাবে না; সেগুলো বাতিল করে নতুন আবেদন করতে হবে। চলমান ঋণ বদলাবে না।'
                  : 'If the terms change, pending and approved applications under this product can no longer be disbursed; they must be cancelled and made again. Running loans do not change.'}
              </p>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setEditing(null)} className={secondaryBtn}>{bn ? 'বাতিল' : 'Cancel'}</button>
              <button type="submit" disabled={submitting} className={primaryBtn}>{submitting ? '...' : bn ? 'সংরক্ষণ' : 'Save'}</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
