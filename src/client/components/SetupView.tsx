import React, { useState } from 'react';
import { CheckCircle2, Globe } from 'lucide-react';
import { api, type SetupPayload } from '../api.ts';
import { COPY, type Lang } from '../i18n.ts';

interface SetupViewProps {
  lang: Lang;
  onToggleLang: () => void;
  /** Setup finished: go to the sign-in page. */
  onDone: () => Promise<void>;
}

const inputCls = 'w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]';

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-semibold text-[#5B6862]">{label}</span>
      {children}
      {hint && <span className="mt-0.5 block text-[11px] text-[#8A948F]">{hint}</span>}
    </label>
  );
}

/** First-time setup of a real installation: the organization, its first branch and the first admin. */
export function SetupView({ lang, onToggleLang, onDone }: SetupViewProps) {
  const t = COPY[lang];
  const bn = lang === 'bn';
  const [form, setForm] = useState<SetupPayload>({
    setupCode: '',
    organization: { name: '', nameBn: '', shortCode: '', registrationNo: '', address: '', phone: '' },
    branch: { name: '', nameBn: '', district: '', openingCash: 0 },
    admin: { name: '', nameBn: '', email: '', password: '' },
  });
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [doneEmail, setDoneEmail] = useState('');

  const set = <K extends 'organization' | 'branch' | 'admin'>(section: K, key: keyof SetupPayload[K], value: string | number) =>
    setForm((f) => ({ ...f, [section]: { ...f[section], [key]: value } }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (!/^[A-Z]{2,6}$/.test(form.organization.shortCode)) {
      setError(
        bn
          ? 'সংক্ষিপ্ত কোড ২–৬টি ইংরেজি অক্ষর হতে হবে (সংখ্যা নয়), যেমন PRG বা AMIT।'
          : 'The short code must be 2–6 English letters (no digits), e.g. PRG or AMIT.',
      );
      return;
    }
    if (form.admin.password !== confirmPassword) {
      setError(bn ? 'দুটি পাসওয়ার্ড মেলেনি।' : 'The two passwords do not match.');
      return;
    }
    setSubmitting(true);
    try {
      const r = await api.runSetup(form);
      setDoneEmail(r.email);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Setup failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen justify-center bg-[#F6F7F4] p-4 text-[#18221E]">
      <div className="w-full max-w-2xl py-6">
        <div className="mb-6 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#0F5E48] font-bold text-white">প্র</div>
            <div>
              <p className="font-heading text-lg font-bold">{t.brand}</p>
              <p className="text-xs text-[#5B6862]">{bn ? 'প্রথমবার সেটআপ' : 'First-time setup'}</p>
            </div>
          </div>
          <button type="button" onClick={onToggleLang} className="inline-flex items-center gap-1.5 rounded-lg border border-[#DCE2DA] bg-white px-3 py-1.5 text-xs font-semibold">
            <Globe className="h-3.5 w-3.5 text-[#0F5E48]" />
            {bn ? 'EN' : 'বাংলা'}
          </button>
        </div>

        {doneEmail ? (
          <div className="space-y-4 rounded-xl border border-[#DCE2DA] bg-white p-6 text-center shadow-sm">
            <CheckCircle2 className="mx-auto h-10 w-10 text-[#0F5E48]" />
            <h1 className="text-lg font-semibold">{bn ? 'সেটআপ সম্পন্ন হয়েছে' : 'Setup complete'}</h1>
            <p className="text-sm text-[#5B6862]">
              {bn ? `এখন ${doneEmail} দিয়ে সাইন ইন করুন। তারপর কর্মী, সমিতি ও ঋণ পণ্য যোগ করুন।` : `Sign in now as ${doneEmail}. Then add your staff, samities and loan products.`}
            </p>
            <button type="button" onClick={() => void onDone()} className="rounded-lg bg-[#0F5E48] px-5 py-2 text-sm font-semibold text-white hover:bg-[#0B4A38]">
              {bn ? 'সাইন ইন পাতায় যান' : 'Go to sign in'}
            </button>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-5 rounded-xl border border-[#DCE2DA] bg-white p-6 shadow-sm">
            <div>
              <h1 className="text-lg font-semibold">{bn ? 'আপনার প্রতিষ্ঠান সেটআপ করুন' : 'Set up your organization'}</h1>
              <p className="mt-1 text-sm text-[#5B6862]">
                {bn
                  ? 'এটি একবারই করতে হয়। এখানে যে অ্যাডমিন অ্যাকাউন্ট তৈরি হবে, তা দিয়ে পরে বাকি কর্মী, শাখা ও ঋণ পণ্য যোগ করবেন।'
                  : 'This is done once. The admin account created here is then used to add the other staff, branches and loan products.'}
              </p>
            </div>

            <Field label={bn ? 'সেটআপ কোড' : 'Setup code'} hint={bn ? 'সার্ভার চালু হলে লগে দেখানো কোড (অথবা SETUP_TOKEN)।' : 'Shown in the server log when the server starts (or the SETUP_TOKEN value).'}>
              <input required autoComplete="off" value={form.setupCode} onChange={(e) => setForm((f) => ({ ...f, setupCode: e.target.value.trim() }))} className={`${inputCls} font-mono-num`} />
            </Field>

            <fieldset className="space-y-3">
              <legend className="mb-2 text-sm font-semibold">{bn ? '১. প্রতিষ্ঠান' : '1. Organization'}</legend>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={bn ? 'নাম (বাংলা)' : 'Name (Bangla)'}><input required value={form.organization.nameBn} onChange={(e) => set('organization', 'nameBn', e.target.value)} className={inputCls} /></Field>
                <Field label={bn ? 'নাম (ইংরেজি)' : 'Name (English)'}><input required value={form.organization.name} onChange={(e) => set('organization', 'name', e.target.value)} className={inputCls} /></Field>
                <Field label={bn ? 'সংক্ষিপ্ত কোড' : 'Short code'} hint={bn ? '২–৬টি ইংরেজি অক্ষর (সংখ্যা নয়); সদস্য কোড হবে যেমন PRG-1001' : '2–6 English letters (no digits); member codes look like PRG-1001'}>
                  <input required maxLength={6} value={form.organization.shortCode} onChange={(e) => set('organization', 'shortCode', e.target.value.replace(/[^A-Za-z]/g, '').toUpperCase())} className={`${inputCls} font-mono-num uppercase`} />
                </Field>
                <Field label={bn ? 'নিবন্ধন নম্বর (MRA)' : 'Registration no. (MRA)'}><input required value={form.organization.registrationNo} onChange={(e) => set('organization', 'registrationNo', e.target.value)} className={inputCls} /></Field>
                <Field label={bn ? 'ঠিকানা' : 'Address'}><input required value={form.organization.address} onChange={(e) => set('organization', 'address', e.target.value)} className={inputCls} /></Field>
                <Field label={bn ? 'ফোন' : 'Phone'}><input required value={form.organization.phone} onChange={(e) => set('organization', 'phone', e.target.value)} className={inputCls} /></Field>
              </div>
            </fieldset>

            <fieldset className="space-y-3">
              <legend className="mb-2 text-sm font-semibold">{bn ? '২. প্রথম শাখা' : '2. First branch'}</legend>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={bn ? 'শাখার নাম (বাংলা)' : 'Branch name (Bangla)'}><input required value={form.branch.nameBn} onChange={(e) => set('branch', 'nameBn', e.target.value)} className={inputCls} /></Field>
                <Field label={bn ? 'শাখার নাম (ইংরেজি)' : 'Branch name (English)'}><input required value={form.branch.name} onChange={(e) => set('branch', 'name', e.target.value)} className={inputCls} /></Field>
                <Field label={bn ? 'জেলা' : 'District'}><input required value={form.branch.district} onChange={(e) => set('branch', 'district', e.target.value)} className={inputCls} /></Field>
                <Field label={bn ? 'শুরুর নগদ (টাকা)' : 'Opening cash (taka)'} hint={bn ? 'আজ শাখায় হাতে থাকা নগদ টাকা' : 'Cash in hand at the branch today'}>
                  <input type="number" required min={0} step={1} value={form.branch.openingCash} onChange={(e) => set('branch', 'openingCash', Number(e.target.value))} className={`${inputCls} font-mono-num`} />
                </Field>
              </div>
            </fieldset>

            <fieldset className="space-y-3">
              <legend className="mb-2 text-sm font-semibold">{bn ? '৩. অ্যাডমিন অ্যাকাউন্ট' : '3. Admin account'}</legend>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={bn ? 'নাম (বাংলা)' : 'Name (Bangla)'}><input required value={form.admin.nameBn} onChange={(e) => set('admin', 'nameBn', e.target.value)} className={inputCls} /></Field>
                <Field label={bn ? 'নাম (ইংরেজি)' : 'Name (English)'}><input required value={form.admin.name} onChange={(e) => set('admin', 'name', e.target.value)} className={inputCls} /></Field>
                <Field label={bn ? 'ইমেইল (সাইন ইনের জন্য)' : 'Email (to sign in)'}><input type="email" required value={form.admin.email} onChange={(e) => set('admin', 'email', e.target.value)} className={inputCls} /></Field>
                <div />
                <Field label={bn ? 'পাসওয়ার্ড' : 'Password'} hint={bn ? 'কমপক্ষে ১০ অক্ষর' : 'At least 10 characters'}>
                  <input type="password" required minLength={10} autoComplete="new-password" value={form.admin.password} onChange={(e) => set('admin', 'password', e.target.value)} className={inputCls} />
                </Field>
                <Field label={bn ? 'পাসওয়ার্ড আবার' : 'Password again'}>
                  <input type="password" required minLength={10} autoComplete="new-password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} className={inputCls} />
                </Field>
              </div>
            </fieldset>

            {error && <p className="rounded-lg bg-[#FBEAE5] px-3 py-2 text-sm text-[#B93815]">{error}</p>}
            <button type="submit" disabled={submitting} className="w-full rounded-lg bg-[#0F5E48] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#0B4A38] disabled:opacity-50">
              {submitting ? (bn ? 'তৈরি হচ্ছে...' : 'Setting up...') : bn ? 'সেটআপ সম্পন্ন করুন' : 'Complete setup'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
