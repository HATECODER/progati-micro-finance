import React, { useCallback, useEffect, useState } from 'react';
import { Copy, KeyRound, Plus, UserCog, X } from 'lucide-react';
import type { AuthUser, Branch, StaffUser, UserRole } from '../../shared/types.ts';
import { api } from '../api.ts';
import type { Lang } from '../i18n.ts';

const ROLE_LABELS: Record<UserRole, { bn: string; en: string }> = {
  ADMIN: { bn: 'অ্যাডমিন', en: 'Admin' },
  BRANCH_MANAGER: { bn: 'শাখা ব্যবস্থাপক', en: 'Branch Manager' },
  FIELD_OFFICER: { bn: 'মাঠ কর্মকর্তা', en: 'Field Officer' },
  ACCOUNTANT: { bn: 'হিসাবরক্ষক', en: 'Accountant' },
};

interface UsersViewProps {
  lang: Lang;
  currentUser: AuthUser;
  branches: Branch[];
  onNotify: (msg: string, isError?: boolean) => void;
}

type Draft = { name: string; nameBn: string; email: string; role: UserRole; branchId: string };

export function UsersView({ lang, currentUser, branches, onNotify }: UsersViewProps) {
  const bn = lang === 'bn';
  const assignableRoles: UserRole[] =
    currentUser.role === 'ADMIN' ? ['ADMIN', 'BRANCH_MANAGER', 'FIELD_OFFICER', 'ACCOUNTANT'] : ['FIELD_OFFICER', 'ACCOUNTANT'];
  const emptyDraft = (): Draft => ({ name: '', nameBn: '', email: '', role: 'FIELD_OFFICER', branchId: currentUser.branchId || branches[0]?.id || '' });

  const [users, setUsers] = useState<StaffUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [editing, setEditing] = useState<StaffUser | null>(null);
  const [editDraft, setEditDraft] = useState<{ role: UserRole; branchId: string }>({ role: 'FIELD_OFFICER', branchId: '' });
  const [reveal, setReveal] = useState<{ user: StaffUser; password: string } | null>(null);

  const branchName = (id: string) => {
    const b = branches.find((x) => x.id === id);
    return b ? (bn ? b.nameBn : b.name) : id;
  };
  const roleLabel = (r: UserRole) => (bn ? ROLE_LABELS[r].bn : ROLE_LABELS[r].en);

  const load = useCallback(async () => {
    try {
      setUsers((await api.listUsers()).users);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load users', true);
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void load();
  }, [load]);

  async function run(id: string, fn: () => Promise<void>) {
    setBusyId(id);
    try {
      await fn();
      await load();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Request failed', true);
    } finally {
      setBusyId(null);
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    await run('new', async () => {
      const res = await api.createUser({ ...draft, name: draft.name || draft.nameBn });
      setShowAdd(false);
      setDraft(emptyDraft());
      setReveal({ user: res.user, password: res.temporaryPassword });
    });
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    const changes: { role?: UserRole; branchId?: string } = {};
    if (editDraft.role !== editing.role) changes.role = editDraft.role;
    if (editDraft.branchId !== editing.branchId) changes.branchId = editDraft.branchId;
    if (!changes.role && !changes.branchId) {
      setEditing(null);
      return;
    }
    await run(editing.id, async () => {
      await api.updateUser(editing.id, changes);
      setEditing(null);
      onNotify(bn ? 'হালনাগাদ হয়েছে। ব্যবহারকারীকে আবার লগ ইন করতে হবে।' : 'Updated. The user must sign in again.');
    });
  }

  async function toggleActive(u: StaffUser) {
    const question = u.active
      ? bn
        ? `${u.nameBn} কে নিষ্ক্রিয় করবেন? তিনি সঙ্গে সঙ্গে লগ আউট হবেন।`
        : `Deactivate ${u.name}? They will be signed out immediately.`
      : bn
        ? `${u.nameBn} কে আবার সক্রিয় করবেন?`
        : `Reactivate ${u.name}?`;
    if (!window.confirm(question)) return;
    await run(u.id, async () => {
      await api.updateUser(u.id, { active: !u.active });
    });
  }

  async function resetPassword(u: StaffUser) {
    const question = bn
      ? `${u.nameBn} এর পাসওয়ার্ড রিসেট করবেন? বর্তমান পাসওয়ার্ড আর কাজ করবে না এবং তিনি সব ডিভাইস থেকে লগ আউট হবেন।`
      : `Reset ${u.name}'s password? Their current password stops working and they are signed out everywhere.`;
    if (!window.confirm(question)) return;
    await run(u.id, async () => {
      const res = await api.resetUserPassword(u.id);
      setReveal({ user: u, password: res.temporaryPassword });
    });
  }

  const inputClass =
    'w-full rounded-lg border border-[#DCE2DA] bg-white px-3 py-2 text-sm focus:border-[#0F5E48] focus:outline-none focus:ring-2 focus:ring-[#0F5E48]/20';
  const btn = 'rounded-md border border-[#DCE2DA] px-2.5 py-1 text-xs font-semibold hover:bg-[#FAFBF9] disabled:opacity-50';

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 rounded-xl border border-[#DCE2DA] bg-white p-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#EAF4F0] text-[#0F5E48]">
            <UserCog className="h-5 w-5" />
          </span>
          <div>
            <h2 className="text-base font-semibold text-[#18221E]">{bn ? 'কর্মী অ্যাকাউন্ট' : 'Staff accounts'}</h2>
            <p className="text-sm text-[#5B6862]">
              {currentUser.role === 'ADMIN'
                ? bn
                  ? 'সংস্থার সব কর্মী।'
                  : 'All staff in your organization.'
                : bn
                  ? 'আপনার শাখার মাঠ কর্মকর্তা ও হিসাবরক্ষক আপনি পরিচালনা করতে পারেন।'
                  : 'You can manage field officers and accountants in your branch.'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setShowAdd(true)}
          className="inline-flex items-center gap-1.5 self-start rounded-lg bg-[#0F5E48] px-3.5 py-2 text-sm font-semibold text-white hover:bg-[#0B4A39]"
        >
          <Plus className="h-4 w-4" />
          {bn ? 'নতুন কর্মী' : 'Add staff'}
        </button>
      </div>

      <div className="overflow-x-auto rounded-xl border border-[#DCE2DA] bg-white">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="bg-[#FAFBF9] text-left text-xs font-semibold text-[#5B6862]">
            <tr>
              <th className="px-4 py-2.5">{bn ? 'নাম' : 'Name'}</th>
              <th className="px-4 py-2.5">{bn ? 'ভূমিকা' : 'Role'}</th>
              <th className="px-4 py-2.5">{bn ? 'শাখা' : 'Branch'}</th>
              <th className="px-4 py-2.5">{bn ? 'অবস্থা' : 'Status'}</th>
              <th className="px-4 py-2.5 text-right">{bn ? 'কার্যক্রম' : 'Actions'}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EEF1EC]">
            {loading && (
              <tr>
                <td colSpan={5} className="px-4 py-6 text-center text-[#5B6862]">
                  {bn ? 'লোড হচ্ছে...' : 'Loading...'}
                </td>
              </tr>
            )}
            {users.map((u) => (
              <tr key={u.id} className={u.active ? '' : 'bg-[#FAFBF9] text-[#8A948F]'}>
                <td className="px-4 py-2.5">
                  <p className="font-medium text-[#18221E]">
                    {bn ? u.nameBn : u.name}
                    {u.id === currentUser.id && <span className="ml-1.5 text-xs text-[#5B6862]">({bn ? 'আপনি' : 'you'})</span>}
                  </p>
                  <p className="text-xs text-[#5B6862]">{u.email}</p>
                </td>
                <td className="px-4 py-2.5">{roleLabel(u.role)}</td>
                <td className="px-4 py-2.5">{branchName(u.branchId)}</td>
                <td className="px-4 py-2.5">
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                      u.active ? 'bg-[#EAF4F0] text-[#0F5E48]' : 'bg-[#F1F1EF] text-[#5B6862]'
                    }`}
                  >
                    {u.active ? (bn ? 'সক্রিয়' : 'Active') : bn ? 'নিষ্ক্রিয়' : 'Inactive'}
                  </span>
                  {u.active && u.mustChangePassword && (
                    <span className="ml-1.5 rounded-full bg-[#FFF4E0] px-2 py-0.5 text-xs font-semibold text-[#8A5A00]">
                      {bn ? 'প্রথম লগ ইন বাকি' : 'Awaiting first sign-in'}
                    </span>
                  )}
                </td>
                <td className="px-4 py-2.5">
                  {u.manageable && (
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        disabled={busyId === u.id}
                        className={btn}
                        onClick={() => {
                          setEditing(u);
                          setEditDraft({ role: u.role, branchId: u.branchId });
                        }}
                      >
                        {bn ? 'সম্পাদনা' : 'Edit'}
                      </button>
                      <button type="button" disabled={busyId === u.id} className={btn} onClick={() => resetPassword(u)}>
                        <KeyRound className="inline h-3 w-3" /> {bn ? 'রিসেট' : 'Reset'}
                      </button>
                      <button
                        type="button"
                        disabled={busyId === u.id}
                        className={`${btn} ${u.active ? 'text-[#B93815]' : 'text-[#0F5E48]'}`}
                        onClick={() => toggleActive(u)}
                      >
                        {u.active ? (bn ? 'নিষ্ক্রিয়' : 'Deactivate') : bn ? 'সক্রিয়' : 'Activate'}
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {showAdd && (
        <Modal title={bn ? 'নতুন কর্মী' : 'Add staff'} onClose={() => setShowAdd(false)} lang={lang}>
          <form onSubmit={handleCreate} className="space-y-3">
            <Field label={bn ? 'নাম (বাংলা)' : 'Name (Bangla)'}>
              <input required minLength={2} maxLength={80} value={draft.nameBn} onChange={(e) => setDraft({ ...draft, nameBn: e.target.value })} className={inputClass} />
            </Field>
            <Field label={bn ? 'নাম (ইংরেজি)' : 'Name (English)'}>
              <input minLength={2} maxLength={80} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} className={inputClass} />
            </Field>
            <Field label={bn ? 'ইমেইল (লগ ইনের জন্য)' : 'Email (used to sign in)'}>
              <input type="email" required maxLength={254} value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value })} className={inputClass} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label={bn ? 'ভূমিকা' : 'Role'}>
                <select value={draft.role} onChange={(e) => setDraft({ ...draft, role: e.target.value as UserRole })} className={inputClass}>
                  {assignableRoles.map((r) => (
                    <option key={r} value={r}>
                      {roleLabel(r)}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={bn ? 'শাখা' : 'Branch'}>
                <select value={draft.branchId} onChange={(e) => setDraft({ ...draft, branchId: e.target.value })} className={inputClass}>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {bn ? b.nameBn : b.name}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <p className="text-xs text-[#5B6862]">
              {bn
                ? 'একটি অস্থায়ী পাসওয়ার্ড তৈরি হবে। প্রথম লগ ইনে কর্মীকে নিজের পাসওয়ার্ড দিতে হবে।'
                : 'A temporary password is generated. The person must choose their own at first sign-in.'}
            </p>
            <div className="flex justify-end">
              <button type="submit" disabled={busyId === 'new'} className="rounded-lg bg-[#0F5E48] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
                {bn ? 'তৈরি করুন' : 'Create'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {editing && (
        <Modal title={bn ? editing.nameBn : editing.name} onClose={() => setEditing(null)} lang={lang}>
          <form onSubmit={handleSaveEdit} className="space-y-3">
            <Field label={bn ? 'ভূমিকা' : 'Role'}>
              <select value={editDraft.role} onChange={(e) => setEditDraft({ ...editDraft, role: e.target.value as UserRole })} className={inputClass}>
                {assignableRoles.map((r) => (
                  <option key={r} value={r}>
                    {roleLabel(r)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={bn ? 'শাখা' : 'Branch'}>
              <select value={editDraft.branchId} onChange={(e) => setEditDraft({ ...editDraft, branchId: e.target.value })} className={inputClass}>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {bn ? b.nameBn : b.name}
                  </option>
                ))}
              </select>
            </Field>
            <p className="text-xs text-[#5B6862]">
              {bn ? 'ভূমিকা বা শাখা পরিবর্তন করলে ব্যবহারকারী লগ আউট হবেন।' : 'Changing the role or branch signs the user out.'}
            </p>
            <div className="flex justify-end">
              <button type="submit" disabled={busyId === editing.id} className="rounded-lg bg-[#0F5E48] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
                {bn ? 'সংরক্ষণ' : 'Save'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {reveal && (
        <Modal title={bn ? 'অস্থায়ী পাসওয়ার্ড' : 'Temporary password'} onClose={() => setReveal(null)} lang={lang}>
          <div className="space-y-3">
            <p className="text-sm text-[#18221E]">
              {bn
                ? `${reveal.user.nameBn} (${reveal.user.email}) কে এই পাসওয়ার্ড সরাসরি জানান। এটি আর দেখানো হবে না।`
                : `Give this password to ${reveal.user.name} (${reveal.user.email}) in person. It will not be shown again.`}
            </p>
            <div className="flex items-center gap-2">
              <code className="font-mono-num flex-1 rounded-lg bg-[#F6F7F4] px-3 py-2 text-base font-semibold tracking-wide select-all">{reveal.password}</code>
              <button
                type="button"
                aria-label={bn ? 'কপি' : 'Copy'}
                className="rounded-lg border border-[#DCE2DA] p-2 hover:bg-[#FAFBF9]"
                onClick={() => {
                  void navigator.clipboard?.writeText(reveal.password).then(() => onNotify(bn ? 'কপি হয়েছে।' : 'Copied.'));
                }}
              >
                <Copy className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-[#5B6862]">
              {bn ? 'প্রথম লগ ইনে নতুন পাসওয়ার্ড দিতে হবে।' : 'They must replace it at first sign-in.'}
            </p>
            <div className="flex justify-end">
              <button type="button" onClick={() => setReveal(null)} className="rounded-lg bg-[#0F5E48] px-4 py-2 text-sm font-semibold text-white">
                {bn ? 'সম্পন্ন' : 'Done'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-semibold text-[#5B6862]">{label}</span>
      {children}
    </label>
  );
}

function Modal({ title, onClose, lang, children }: { title: string; onClose: () => void; lang: Lang; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true">
      <div className="relative w-full max-w-md rounded-xl bg-white p-6 shadow-xl">
        <button type="button" onClick={onClose} aria-label={lang === 'bn' ? 'বন্ধ' : 'Close'} className="absolute top-4 right-4 text-[#5B6862] hover:text-[#18221E]">
          <X className="h-4 w-4" />
        </button>
        <h3 className="mb-4 pr-6 text-base font-semibold text-[#18221E]">{title}</h3>
        {children}
      </div>
    </div>
  );
}
