import React, { useState } from 'react';
import { BookOpen, Plus, Search, UserCheck, UserX, X } from 'lucide-react';
import type { Member, Samity } from '../../shared/types.ts';
import { api } from '../api.ts';
import { COPY, formatBDT, formatDate, type Lang } from '../i18n.ts';
import { NoSamityNotice } from './NoSamityNotice.tsx';
import { PassbookModal } from './PassbookModal.tsx';

interface MembersViewProps {
  /** Branches where this user may still enter savings brought over from paper records (managers and admins). */
  paperEntryBranchIds?: string[];
  members: Member[];
  samities: Samity[];
  lang: Lang;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
  /** Opens the samity page; given only to staff who may add a samity. */
  onGoToSamities?: () => void;
}

export function MembersView({ paperEntryBranchIds = [], members, samities, lang, onRefresh, onNotify, onGoToSamities }: MembersViewProps) {
  const t = COPY[lang];
  const [search, setSearch] = useState('');
  const [samityFilter, setSamityFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [showAddModal, setShowAddModal] = useState(false);
  const [passbookFor, setPassbookFor] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [form, setForm] = useState({
    samityId: samities[0]?.id || '',
    fullName: '',
    fullNameBn: '',
    guardianName: '',
    phone: '',
    nid: '',
    address: '',
    occupation: '',
    gender: 'F' as 'F' | 'M' | 'O',
    smsOptIn: true,
    initialSavings: '500',
    savingsFromRecords: false,
  });

  const filtered = members.filter((m) => {
    if (samityFilter !== 'ALL' && m.samityId !== samityFilter) return false;
    if (statusFilter !== 'ALL' && m.status !== statusFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return (
        m.fullName.toLowerCase().includes(q) ||
        m.fullNameBn.toLowerCase().includes(q) ||
        m.memberCode.toLowerCase().includes(q) ||
        m.phone.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const selectedSamity = samities.find((s) => s.id === (form.samityId || samities[0]?.id));
  const canEnterOpening = !!selectedSamity && paperEntryBranchIds.includes(selectedSamity.branchId);

  async function handleCreateMember(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await api.createMember({
        samityId: form.samityId || samities[0]?.id || '',
        fullName: form.fullName,
        fullNameBn: form.fullNameBn || form.fullName,
        guardianName: form.guardianName,
        phone: form.phone,
        nid: form.nid,
        address: form.address,
        occupation: form.occupation,
        gender: form.gender,
        smsOptIn: form.smsOptIn,
        initialSavings: Number(form.initialSavings) || 0,
        savingsFromRecords: canEnterOpening && form.savingsFromRecords,
      });
      setShowAddModal(false);
      setForm({
        samityId: samities[0]?.id || '',
        fullName: '',
        fullNameBn: '',
        guardianName: '',
        phone: '',
        nid: '',
        address: '',
        occupation: '',
        gender: 'F',
        smsOptIn: true,
        initialSavings: '500',
        savingsFromRecords: false,
      });
      await onRefresh();
      onNotify(lang === 'bn' ? 'নতুন সদস্য সফলভাবে নিবন্ধিত হয়েছে।' : 'New member registered successfully.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to register member', true);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggleStatus(member: Member) {
    const nextStatus = member.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';
    try {
      await api.updateMemberStatus(member.id, nextStatus);
      await onRefresh();
      onNotify(
        lang === 'bn'
          ? `${member.fullNameBn}-এর অবস্থা হালনাগাদ হয়েছে।`
          : `Updated status for ${member.fullName}.`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Status update failed', true);
    }
  }

  return (
    <div className="space-y-5">
      {/* Filter & Action Toolbar */}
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

          <select
            value={samityFilter}
            onChange={(e) => setSamityFilter(e.target.value)}
            className="rounded-lg border border-[#DCE2DA] bg-[#FAFBF9] px-3 py-2 text-sm text-[#18221E] outline-none focus:border-[#0F5E48]"
          >
            <option value="ALL">{t.allSamities}</option>
            {samities.map((s) => (
              <option key={s.id} value={s.id}>
                {lang === 'bn' ? s.nameBn : s.name}
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-lg border border-[#DCE2DA] bg-[#FAFBF9] px-3 py-2 text-sm text-[#18221E] outline-none focus:border-[#0F5E48]"
          >
            <option value="ALL">{lang === 'bn' ? 'সকল অবস্থা' : 'All Statuses'}</option>
            <option value="ACTIVE">{t.active}</option>
            <option value="INACTIVE">{t.inactive}</option>
          </select>
        </div>

        <button
          type="button"
          onClick={() => setShowAddModal(true)}
          className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#0F5E48] px-4 py-2 text-sm font-medium text-white transition hover:bg-[#0B4A38]"
        >
          <Plus className="h-4 w-4" />
          {t.addMember}
        </button>
      </div>

      {/* Members Table */}
      <div className="overflow-hidden rounded-xl border border-[#DCE2DA] bg-white">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-[#E7ECE6] bg-[#FAFBF9] text-xs text-[#5B6862]">
                <th className="px-4 py-3 font-medium">{lang === 'bn' ? 'সদস্য কোড ও নাম' : 'Member'}</th>
                <th className="px-4 py-3 font-medium">{lang === 'bn' ? 'সমিতি ও মোবাইল' : 'Samity & Phone'}</th>
                <th className="px-4 py-3 font-medium">{lang === 'bn' ? 'পেশা ও যোগদান' : 'Occupation & Joined'}</th>
                <th className="px-4 py-3 text-right font-medium">{lang === 'bn' ? 'সঞ্চয় স্থিতি' : 'Savings'}</th>
                <th className="px-4 py-3 text-right font-medium">{lang === 'bn' ? 'ঋণ বকেয়া' : 'Loan Balance'}</th>
                <th className="px-4 py-3 text-center font-medium">{t.status}</th>
                <th className="px-4 py-3 text-center font-medium">{lang === 'bn' ? 'পাসবই' : 'Passbook'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0F3EE]">
              {filtered.map((m) => {
                const samity = samities.find((s) => s.id === m.samityId);
                return (
                  <tr key={m.id} className="hover:bg-[#FAFBF9]">
                    <td className="px-4 py-3.5">
                      <p className="font-medium text-[#18221E]">{lang === 'bn' ? m.fullNameBn : m.fullName}</p>
                      <p className="font-mono-num text-xs text-[#5B6862]">
                        {m.memberCode} · NID: {m.nid}
                      </p>
                    </td>
                    <td className="px-4 py-3.5">
                      <p className="text-[#18221E]">{lang === 'bn' ? samity?.nameBn : samity?.name}</p>
                      <p className="font-mono-num text-xs text-[#5B6862]">{m.phone}</p>
                    </td>
                    <td className="px-4 py-3.5">
                      <p className="text-[#18221E]">{m.occupation}</p>
                      <p className="text-xs text-[#5B6862]">{formatDate(m.joinedAt, lang)}</p>
                    </td>
                    <td className="font-mono-num px-4 py-3.5 text-right font-medium text-[#0F5E48]">
                      {formatBDT(m.savingsBalance, lang)}
                    </td>
                    <td className="font-mono-num px-4 py-3.5 text-right font-medium text-[#18221E]">
                      {formatBDT(m.totalOutstanding, lang)}
                    </td>
                    <td className="px-4 py-3.5 text-center">
                      <button
                        type="button"
                        onClick={() => handleToggleStatus(m)}
                        className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium ${
                          m.status === 'ACTIVE'
                            ? 'bg-[#EAF4F0] text-[#0F5E48]'
                            : 'bg-[#F0F2EF] text-[#5B6862]'
                        }`}
                      >
                        {m.status === 'ACTIVE' ? (
                          <UserCheck className="h-3.5 w-3.5" />
                        ) : (
                          <UserX className="h-3.5 w-3.5" />
                        )}
                        {m.status === 'ACTIVE' ? t.active : t.inactive}
                      </button>
                    </td>
                    <td className="px-4 py-3.5 text-center">
                      <button
                        type="button"
                        onClick={() => setPassbookFor(m.id)}
                        title={lang === 'bn' ? 'পাসবই দেখুন ও প্রিন্ট করুন' : 'View and print passbook'}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#DCE2DA] px-2.5 py-1 text-xs font-medium text-[#0F5E48] hover:bg-[#EAF4F0]"
                      >
                        <BookOpen className="h-3.5 w-3.5" />
                        {lang === 'bn' ? 'পাসবই' : 'Passbook'}
                      </button>
                    </td>
                  </tr>
                );
              })}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-sm text-[#5B6862]">
                    {lang === 'bn' ? 'কোনো সদস্য পাওয়া যায়নি।' : 'No matching members found.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {passbookFor && <PassbookModal memberId={passbookFor} lang={lang} onClose={() => setPassbookFor(null)} />}

      {/* Add Member Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
          <div className="w-full max-w-lg rounded-xl border border-[#DCE2DA] bg-white p-6 shadow-xl">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-lg font-semibold text-[#18221E]">{t.addMember}</h3>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="rounded-lg p-1 text-[#5B6862] hover:bg-[#F0F3EE]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleCreateMember} className="space-y-3.5">
              <div>
                <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                  {lang === 'bn' ? 'সমিতি নির্বাচন করুন' : 'Select Samity'}
                </label>
                {samities.length === 0 && <NoSamityNotice lang={lang} onGoToSamities={onGoToSamities} />}
                <select
                  hidden={samities.length === 0}
                  required
                  value={form.samityId || samities[0]?.id || ''}
                  onChange={(e) => setForm({ ...form, samityId: e.target.value })}
                  className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                >
                  {samities.map((s) => (
                    <option key={s.id} value={s.id}>
                      {lang === 'bn' ? s.nameBn : s.name} ({s.code})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                    {lang === 'bn' ? 'সদস্যের নাম (বাংলা)' : 'Full Name (Bangla)'}
                  </label>
                  <input
                    required
                    type="text"
                    value={form.fullNameBn}
                    onChange={(e) => setForm({ ...form, fullNameBn: e.target.value })}
                    placeholder="রহিমা খাতুন"
                    className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                    {lang === 'bn' ? 'ইংরেজি নাম' : 'Full Name (English)'}
                  </label>
                  <input
                    required
                    type="text"
                    value={form.fullName}
                    onChange={(e) => setForm({ ...form, fullName: e.target.value })}
                    placeholder="Rahima Khatun"
                    className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                    {lang === 'bn' ? 'স্বামী / পিতার নাম' : 'Guardian Name'}
                  </label>
                  <input
                    required
                    type="text"
                    value={form.guardianName}
                    onChange={(e) => setForm({ ...form, guardianName: e.target.value })}
                    className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                    {lang === 'bn' ? 'মোবাইল নম্বর' : 'Mobile Number'}
                  </label>
                  <input
                    required
                    type="text"
                    value={form.phone}
                    onChange={(e) => setForm({ ...form, phone: e.target.value })}
                    placeholder="017XX-XXXXXX"
                    className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                    {lang === 'bn' ? 'জাতীয় পরিচয়পত্র (NID)' : 'National ID (NID)'}
                  </label>
                  <input
                    required
                    type="text"
                    value={form.nid}
                    onChange={(e) => setForm({ ...form, nid: e.target.value })}
                    className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                    {lang === 'bn' ? 'পেশা / ব্যবসা' : 'Occupation'}
                  </label>
                  <input
                    required
                    type="text"
                    value={form.occupation}
                    onChange={(e) => setForm({ ...form, occupation: e.target.value })}
                    className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                    {lang === 'bn' ? 'ঠিকানা' : 'Address'}
                  </label>
                  <input
                    required
                    type="text"
                    value={form.address}
                    onChange={(e) => setForm({ ...form, address: e.target.value })}
                    className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#5B6862]">
                    {canEnterOpening && form.savingsFromRecords
                      ? lang === 'bn' ? 'আগের সঞ্চয় স্থিতি (৳)' : 'Savings balance on paper (৳)'
                      : lang === 'bn' ? 'প্রাথমিক সঞ্চয় (৳)' : 'Initial Savings (৳)'}
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={form.initialSavings}
                    onChange={(e) => setForm({ ...form, initialSavings: e.target.value })}
                    className="font-mono-num w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                  />
                  {canEnterOpening && (
                    <label className="mt-1.5 flex items-start gap-2 text-xs text-[#5B6862]">
                      <input
                        type="checkbox"
                        checked={form.savingsFromRecords}
                        onChange={(e) => setForm({ ...form, savingsFromRecords: e.target.checked })}
                        className="mt-0.5 h-4 w-4 accent-[#0F5E48]"
                      />
                      <span>
                        {lang === 'bn'
                          ? 'পুরনো সদস্য: এই টাকা কাগজের খাতায় আগে থেকেই জমা আছে (আজ নগদ নেওয়া হয়নি)'
                          : 'Existing member: this is their savings from the paper records (no cash taken today)'}
                      </span>
                    </label>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4">
                <div className="flex items-center gap-2">
                  <label className="text-xs font-medium text-[#5B6862]">{lang === 'bn' ? 'লিঙ্গ' : 'Gender'}</label>
                  <select
                    value={form.gender}
                    onChange={(e) => setForm({ ...form, gender: e.target.value as 'F' | 'M' | 'O' })}
                    className="rounded-lg border border-[#DCE2DA] px-2 py-1.5 text-sm outline-none focus:border-[#0F5E48]"
                  >
                    <option value="F">{lang === 'bn' ? 'নারী' : 'Female'}</option>
                    <option value="M">{lang === 'bn' ? 'পুরুষ' : 'Male'}</option>
                    <option value="O">{lang === 'bn' ? 'অন্যান্য' : 'Other'}</option>
                  </select>
                </div>
                <label className="flex items-center gap-2 text-xs text-[#5B6862]">
                  <input
                    type="checkbox"
                    checked={form.smsOptIn}
                    onChange={(e) => setForm({ ...form, smsOptIn: e.target.checked })}
                    className="h-4 w-4 accent-[#0F5E48]"
                  />
                  {lang === 'bn' ? 'রশিদ ও কিস্তির রিমাইন্ডার SMS পাঠান' : 'Send SMS receipts and reminders'}
                </label>
              </div>

              <div className="flex justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="rounded-lg border border-[#DCE2DA] px-4 py-2 text-sm font-medium text-[#5B6862] hover:bg-[#FAFBF9]"
                >
                  {lang === 'bn' ? 'বাতিল' : 'Cancel'}
                </button>
                <button
                  type="submit"
                  disabled={submitting || samities.length === 0}
                  className="rounded-lg bg-[#0F5E48] px-5 py-2 text-sm font-medium text-white hover:bg-[#0B4A38] disabled:opacity-60"
                >
                  {submitting
                    ? lang === 'bn'
                      ? 'সংরক্ষণ হচ্ছে...'
                      : 'Saving...'
                    : lang === 'bn'
                      ? 'সদস্য সংরক্ষণ করুন'
                      : 'Register Member'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
