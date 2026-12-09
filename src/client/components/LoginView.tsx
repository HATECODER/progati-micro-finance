import React, { useState } from 'react';
import { Globe, LogIn } from 'lucide-react';
import type { PublicConfig } from '../../shared/types.ts';
import { api } from '../api.ts';
import { COPY, type Lang } from '../i18n.ts';

interface LoginViewProps {
  config: PublicConfig | null;
  lang: Lang;
  onToggleLang: () => void;
  onLoggedIn: () => Promise<void>;
}

export function LoginView({ config, lang, onToggleLang, onLoggedIn }: LoginViewProps) {
  const t = COPY[lang];
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await api.login({ email, password });
      setPassword('');
      await onLoggedIn();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#F6F7F4] p-4 text-[#18221E]">
      <div className="w-full max-w-md">
        <div className="mb-6 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#0F5E48] font-bold text-white">প্র</div>
            <div>
              <p className="font-heading text-lg font-bold">{t.brand}</p>
              <p className="text-xs text-[#5B6862]">{t.brandSub}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onToggleLang}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#DCE2DA] bg-white px-3 py-1.5 text-xs font-semibold"
          >
            <Globe className="h-3.5 w-3.5 text-[#0F5E48]" />
            {lang === 'bn' ? 'EN' : 'বাংলা'}
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 rounded-xl border border-[#DCE2DA] bg-white p-6 shadow-sm">
          <h1 className="text-lg font-semibold">{lang === 'bn' ? 'সাইন ইন করুন' : 'Sign in'}</h1>
          <div>
            <label htmlFor="login-email" className="mb-1 block text-xs font-medium text-[#5B6862]">
              {lang === 'bn' ? 'ইমেইল' : 'Email'}
            </label>
            <input
              id="login-email"
              type="email"
              required
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
            />
          </div>
          <div>
            <label htmlFor="login-password" className="mb-1 block text-xs font-medium text-[#5B6862]">
              {lang === 'bn' ? 'পাসওয়ার্ড' : 'Password'}
            </label>
            <input
              id="login-password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
            />
          </div>
          {error && (
            <p role="alert" className="rounded-lg bg-[#FDECE7] px-3 py-2 text-sm text-[#B93815]">
              {error}
            </p>
          )}
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#0F5E48] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#0B4A38] disabled:opacity-60"
          >
            <LogIn className="h-4 w-4" />
            {submitting ? '...' : lang === 'bn' ? 'প্রবেশ করুন' : 'Sign in'}
          </button>
        </form>

        {config?.demoMode && config.demoAccounts && (
          <div className="mt-4 rounded-xl border border-dashed border-[#C9D3C6] bg-white/70 p-4 text-xs">
            <p className="mb-2 font-semibold text-[#5B6862]">
              {lang === 'bn' ? 'ডেমো অ্যাকাউন্ট' : 'Demo accounts'}
              {config.demoPassword && (
                <span className="font-normal">
                  {' '}
                  · {lang === 'bn' ? 'পাসওয়ার্ড' : 'password'}: <code className="font-mono-num">{config.demoPassword}</code>
                </span>
              )}
            </p>
            <div className="grid gap-1.5">
              {config.demoAccounts.map((acc) => (
                <button
                  key={acc.email}
                  type="button"
                  onClick={() => {
                    setEmail(acc.email);
                    if (config.demoPassword) setPassword(config.demoPassword);
                  }}
                  className="flex items-center justify-between rounded-lg border border-[#E7ECE6] bg-white px-3 py-2 text-left hover:border-[#0F5E48]"
                >
                  <span>
                    {lang === 'bn' ? acc.nameBn : acc.name} <span className="text-[#5B6862]">· {acc.email}</span>
                  </span>
                  <span className="font-mono-num text-[10px] text-[#0F5E48]">
                    {acc.orgCode} · {acc.role}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
