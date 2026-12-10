import React, { useState } from 'react';
import { KeyRound, X } from 'lucide-react';
import type { AuthUser } from '../../shared/types.ts';
import { api } from '../api.ts';
import type { Lang } from '../i18n.ts';

const MIN_LENGTH = 10;

interface ChangePasswordViewProps {
  lang: Lang;
  user: AuthUser;
  /** Forced: shown full-screen after signing in with a temporary password; there is no way to skip it. */
  forced: boolean;
  onDone: (user: AuthUser) => void | Promise<void>;
  onCancel?: () => void;
  onLogout: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function ChangePasswordView({ lang, user, forced, onDone, onCancel, onLogout, onNotify }: ChangePasswordViewProps) {
  const bn = lang === 'bn';
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const mismatch = confirm.length > 0 && next !== confirm;
  const tooShort = next.length > 0 && next.length < MIN_LENGTH;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (next !== confirm || next.length < MIN_LENGTH) return;
    setSubmitting(true);
    setError('');
    try {
      const res = await api.changePassword({ currentPassword: current, newPassword: next });
      onNotify(bn ? 'পাসওয়ার্ড পরিবর্তন হয়েছে। অন্য সব ডিভাইস থেকে লগ আউট করা হয়েছে।' : 'Password changed. Other devices have been signed out.');
      await onDone(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to change password');
    } finally {
      setSubmitting(false);
    }
  }

  const inputClass =
    'w-full rounded-lg border border-[#DCE2DA] bg-white px-3 py-2 text-sm text-[#18221E] focus:border-[#0F5E48] focus:outline-none focus:ring-2 focus:ring-[#0F5E48]/20';

  const form = (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#EAF4F0] text-[#0F5E48]">
          <KeyRound className="h-5 w-5" />
        </span>
        <div>
          <h2 className="text-lg font-semibold text-[#18221E]">{bn ? 'পাসওয়ার্ড পরিবর্তন' : 'Change password'}</h2>
          <p className="text-sm text-[#5B6862]">
            {forced
              ? bn
                ? `${user.nameBn}, আপনি অস্থায়ী পাসওয়ার্ড দিয়ে লগ ইন করেছেন। চালিয়ে যেতে নিজের পাসওয়ার্ড দিন।`
                : `${user.name}, you signed in with a temporary password. Choose your own to continue.`
              : user.email}
          </p>
        </div>
      </div>

      <label className="block">
        <span className="mb-1 block text-xs font-semibold text-[#5B6862]">
          {forced ? (bn ? 'অস্থায়ী পাসওয়ার্ড' : 'Temporary password') : bn ? 'বর্তমান পাসওয়ার্ড' : 'Current password'}
        </span>
        <input type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} className={inputClass} />
      </label>
      <label className="block">
        <span className="mb-1 block text-xs font-semibold text-[#5B6862]">{bn ? 'নতুন পাসওয়ার্ড' : 'New password'}</span>
        <input type="password" autoComplete="new-password" required minLength={MIN_LENGTH} maxLength={128} value={next} onChange={(e) => setNext(e.target.value)} className={inputClass} />
        <span className={`mt-1 block text-xs ${tooShort ? 'text-[#B93815]' : 'text-[#5B6862]'}`}>
          {bn ? `কমপক্ষে ${MIN_LENGTH} অক্ষর। সহজ বা প্রচলিত পাসওয়ার্ড গ্রহণযোগ্য নয়।` : `At least ${MIN_LENGTH} characters. Common passwords are not accepted.`}
        </span>
      </label>
      <label className="block">
        <span className="mb-1 block text-xs font-semibold text-[#5B6862]">{bn ? 'নতুন পাসওয়ার্ড আবার দিন' : 'Confirm new password'}</span>
        <input type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} className={inputClass} />
        {mismatch && <span className="mt-1 block text-xs text-[#B93815]">{bn ? 'পাসওয়ার্ড মিলছে না।' : 'Passwords do not match.'}</span>}
      </label>

      {error && <p className="rounded-lg bg-[#FBEAE5] px-3 py-2 text-sm text-[#B93815]">{error}</p>}

      <div className="flex items-center justify-between gap-3 pt-1">
        {forced ? (
          <button type="button" onClick={onLogout} className="text-sm font-semibold text-[#5B6862] hover:text-[#18221E]">
            {bn ? 'লগ আউট' : 'Sign out'}
          </button>
        ) : (
          <button type="button" onClick={onCancel} className="text-sm font-semibold text-[#5B6862] hover:text-[#18221E]">
            {bn ? 'বাতিল' : 'Cancel'}
          </button>
        )}
        <button
          type="submit"
          disabled={submitting || mismatch || tooShort || !current || !next || !confirm}
          className="rounded-lg bg-[#0F5E48] px-4 py-2 text-sm font-semibold text-white hover:bg-[#0B4A39] disabled:opacity-50"
        >
          {submitting ? (bn ? 'সংরক্ষণ হচ্ছে...' : 'Saving...') : bn ? 'পাসওয়ার্ড সংরক্ষণ' : 'Save password'}
        </button>
      </div>
    </form>
  );

  if (forced) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F6F7F4] p-4">
        <div className="w-full max-w-md rounded-xl border border-[#DCE2DA] bg-white p-6 shadow-sm">{form}</div>
      </div>
    );
  }
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true">
      <div className="relative w-full max-w-md rounded-xl bg-white p-6 shadow-xl">
        <button type="button" onClick={onCancel} aria-label={bn ? 'বন্ধ' : 'Close'} className="absolute top-4 right-4 text-[#5B6862] hover:text-[#18221E]">
          <X className="h-4 w-4" />
        </button>
        {form}
      </div>
    </div>
  );
}
