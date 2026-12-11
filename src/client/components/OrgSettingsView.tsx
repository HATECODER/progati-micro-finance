import React, { useState } from 'react';
import { Building2, MapPin, Plus, X } from 'lucide-react';
import type { Branch, Organization, Samity } from '../../shared/types.ts';
import { api } from '../api.ts';
import { COPY, formatBDT, type Lang } from '../i18n.ts';
import { BranchesPanel, LoanProductsPanel } from './OrgAdminPanels.tsx';

interface OrgSettingsViewProps {
  org: Organization;
  branches: Branch[];
  samities: Samity[];
  lang: Lang;
  /** Admins may change organization settings. */
  canEditSettings: boolean;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function OrgSettingsView({
  org,
  branches,
  samities,
  lang,
  canEditSettings,
  onRefresh,
  onNotify,
}: OrgSettingsViewProps) {
  const t = COPY[lang];
  const bn = lang === 'bn';
  const [limit, setLimit] = useState(String(org.managerApprovalLimit));
  const [savingLimit, setSavingLimit] = useState(false);

  async function saveLimit(e: React.FormEvent) {
    e.preventDefault();
    setSavingLimit(true);
    try {
      await api.updateOrgSettings({ managerApprovalLimit: Number(limit) });
      await onRefresh();
      onNotify(bn ? 'অনুমোদন সীমা হালনাগাদ হয়েছে।' : 'Approval limit updated.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save', true);
    } finally {
      setSavingLimit(false);
    }
  }
  const [showAddModal, setShowAddModal] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [form, setForm] = useState({
    branchId: branches[0]?.id || '',
    nameBn: '',
    name: '',
    meetingDay: 'রবিবার (Sunday)',
    fieldOfficerName: '',
    village: '',
  });

  async function handleCreateSamity(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await api.createSamity({
        branchId: form.branchId || branches[0]?.id || '',
        nameBn: form.nameBn,
        name: form.name || form.nameBn,
        meetingDay: form.meetingDay,
        fieldOfficerName: form.fieldOfficerName,
        village: form.village,
      });
      setShowAddModal(false);
      setForm({
        branchId: branches[0]?.id || '',
        nameBn: '',
        name: '',
        meetingDay: 'রবিবার (Sunday)',
        fieldOfficerName: '',
        village: '',
      });
      await onRefresh();
      onNotify(lang === 'bn' ? 'নতুন সমিতি যুক্ত হয়েছে।' : 'New Samity added.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to create Samity', true);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Organization Profile */}
      <div className="rounded-xl border border-[#DCE2DA] bg-white p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#EAF4F0] text-[#0F5E48]">
              <Building2 className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-lg font-semibold text-[#18221E]">{lang === 'bn' ? org.nameBn : org.name}</h2>
              <p className="font-mono-num text-xs text-[#5B6862]">
                {org.code} · {org.registrationNo} · {org.phone}
              </p>
              <p className="mt-1 text-sm text-[#5B6862]">{org.address}</p>
            </div>
          </div>
          <div className="rounded-lg border border-[#DCE2DA] bg-[#FAFBF9] px-4 py-2.5 text-right">
            <p className="text-xs text-[#5B6862]">{lang === 'bn' ? 'ডিফল্ট সার্ভিস চার্জ' : 'Default Rate'}</p>
            <p className="font-mono-num text-lg font-semibold text-[#0F5E48]">{org.defaultInterestRate}%</p>
          </div>
        </div>
      </div>

      {/* Loan approval limit */}
      <div className="rounded-xl border border-[#DCE2DA] bg-white p-6">
        <h3 className="text-base font-semibold text-[#18221E]">{bn ? 'ঋণ অনুমোদন সীমা' : 'Loan approval limit'}</h3>
        <p className="mt-1 text-sm text-[#5B6862]">
          {bn
            ? 'একজন সদস্যের মোট ঋণ (নতুন ঋণ + বকেয়া আসল) এই সীমার বেশি হলে শাখা ব্যবস্থাপক নয়, অ্যাডমিনকে অনুমোদন করতে হবে। ০ দিলে প্রতিটি ঋণে অ্যাডমিনের অনুমোদন লাগবে।'
            : "When a member's total exposure (the new loan plus principal still owed) is above this limit, an admin must approve instead of a branch manager. 0 means every loan needs an admin."}
        </p>
        {canEditSettings ? (
          <form onSubmit={saveLimit} className="mt-3 flex flex-wrap items-end gap-2">
            <label className="block">
              <span className="mb-1 block text-xs font-semibold text-[#5B6862]">{bn ? 'সীমা (টাকা)' : 'Limit (taka)'}</span>
              <input
                type="number"
                required
                min={0}
                step={1}
                value={limit}
                onChange={(e) => setLimit(e.target.value)}
                className="font-mono-num w-44 rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
              />
            </label>
            <button
              type="submit"
              disabled={savingLimit || limit === '' || Number(limit) === org.managerApprovalLimit}
              className="rounded-lg bg-[#0F5E48] px-4 py-2 text-sm font-semibold text-white hover:bg-[#0B4A38] disabled:opacity-50"
            >
              {savingLimit ? (bn ? 'সংরক্ষণ হচ্ছে...' : 'Saving...') : bn ? 'সংরক্ষণ' : 'Save'}
            </button>
          </form>
        ) : (
          <p className="font-mono-num mt-3 text-lg font-semibold text-[#18221E]">{formatBDT(org.managerApprovalLimit, lang)}</p>
        )}
      </div>

      <BranchesPanel branches={branches} canEdit={canEditSettings} lang={lang} onRefresh={onRefresh} onNotify={onNotify} />
      <LoanProductsPanel canEdit={canEditSettings} lang={lang} onNotify={onNotify} />

      {/* Samity List */}
      <div id="samities" className="scroll-mt-4 rounded-xl border border-[#DCE2DA] bg-white p-6">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-base font-semibold text-[#18221E]">
            {lang === 'bn' ? 'সমিতি তালিকা' : 'Samities'}
          </h3>
          <button
            type="button"
            onClick={() => setShowAddModal(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F5E48] px-3.5 py-2 text-sm font-medium text-white hover:bg-[#0B4A38]"
          >
            <Plus className="h-4 w-4" />
            {t.addSamity}
          </button>
        </div>

        {samities.length === 0 && (
          <p className="text-sm text-[#5B6862]">
            {bn
              ? 'এখনো কোনো সমিতি নেই। সদস্য ভর্তি ও আদায় শিটের আগে অন্তত একটি সমিতি যোগ করুন।'
              : 'No samities yet. Add at least one before registering members or using the collection sheet.'}
          </p>
        )}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {samities.map((s) => {
            const branch = branches.find((b) => b.id === s.branchId);
            return (
              <div key={s.id} className="rounded-xl border border-[#E7ECE6] bg-[#FAFBF9] p-4">
                <div className="flex items-start justify-between">
                  <div>
                    <span className="font-mono-num text-xs font-semibold text-[#0F5E48]">{s.code}</span>
                    <h4 className="mt-0.5 font-semibold text-[#18221E]">{lang === 'bn' ? s.nameBn : s.name}</h4>
                  </div>
                  <span className="rounded bg-white px-2 py-0.5 text-xs text-[#5B6862] border border-[#DCE2DA]">
                    {lang === 'bn' ? branch?.nameBn : branch?.name}
                  </span>
                </div>
                <div className="mt-3 space-y-1 text-xs text-[#5B6862]">
                  <p>
                    <span className="font-medium text-[#18221E]">{lang === 'bn' ? 'বৈঠকের দিন:' : 'Meeting:'}</span>{' '}
                    {s.meetingDay}
                  </p>
                  <p>
                    <span className="font-medium text-[#18221E]">
                      {lang === 'bn' ? 'মাঠকর্মী:' : 'Field Officer:'}
                    </span>{' '}
                    {s.fieldOfficerName}
                  </p>
                  <p className="flex items-center gap-1">
                    <MapPin className="h-3.5 w-3.5" />
                    {s.village}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
          <div className="w-full max-w-md rounded-xl border border-[#DCE2DA] bg-white p-6 shadow-xl">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-lg font-semibold text-[#18221E]">{t.addSamity}</h3>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="rounded-lg p-1 text-[#5B6862] hover:bg-[#F0F3EE]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleCreateSamity} className="space-y-3.5">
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
                  {lang === 'bn' ? 'সমিতির নাম (বাংলা)' : 'Samity Name (Bangla)'}
                </label>
                <input
                  required
                  type="text"
                  value={form.nameBn}
                  onChange={(e) => setForm({ ...form, nameBn: e.target.value })}
                  className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                  {lang === 'bn' ? 'সমিতির নাম (ইংরেজি)' : 'Samity Name (English)'}
                </label>
                <input
                  required
                  type="text"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                    {lang === 'bn' ? 'বৈঠকের দিন' : 'Meeting Day'}
                  </label>
                  <input
                    required
                    type="text"
                    value={form.meetingDay}
                    onChange={(e) => setForm({ ...form, meetingDay: e.target.value })}
                    className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                    {lang === 'bn' ? 'মাঠকর্মীর নাম' : 'Field Officer'}
                  </label>
                  <input
                    required
                    type="text"
                    value={form.fieldOfficerName}
                    onChange={(e) => setForm({ ...form, fieldOfficerName: e.target.value })}
                    className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                  {lang === 'bn' ? 'এলাকা / গ্রাম' : 'Area / Village'}
                </label>
                <input
                  required
                  type="text"
                  value={form.village}
                  onChange={(e) => setForm({ ...form, village: e.target.value })}
                  className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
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
                  {submitting ? '...' : lang === 'bn' ? 'সংরক্ষণ করুন' : 'Save'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
