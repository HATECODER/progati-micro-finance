import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Download, Eye, MessageSquarePlus, RotateCcw, X } from 'lucide-react';
import type { Branch, FeedbackItem, FeedbackKind, FeedbackStatus, UserRole } from '../../shared/types.ts';
import { toCsv } from '../../shared/csv.ts';
import { api } from '../api.ts';
import type { Lang } from '../i18n.ts';

const KINDS: Array<{ key: FeedbackKind; bn: string; en: string; hintBn: string; hintEn: string }> = [
  { key: 'PROBLEM', bn: 'সমস্যা', en: 'Problem', hintBn: 'কিছু কাজ করছে না বা ভুল দেখাচ্ছে', hintEn: 'Something does not work or shows a wrong figure' },
  { key: 'CONFUSING', bn: 'বুঝতে পারিনি', en: 'Confusing', hintBn: 'কোথায় কী করতে হবে বোঝা যায়নি, বা সময় বেশি লেগেছে', hintEn: 'Unclear what to do, or it took too long' },
  { key: 'WISH', bn: 'নতুন চাওয়া', en: 'Wish', hintBn: 'যা এখনও কাগজে করতে হয়, বা থাকলে ভালো হতো', hintEn: 'Something still done on paper, or that would help' },
];

const STATUS_LABEL: Record<FeedbackStatus, { bn: string; en: string; cls: string }> = {
  NEW: { bn: 'নতুন', en: 'New', cls: 'bg-[#FFF6DB] text-[#7A5A00]' },
  SEEN: { bn: 'দেখা হয়েছে', en: 'Seen', cls: 'bg-[#EAF0FB] text-[#2C4F8A]' },
  DONE: { bn: 'ঠিক করা হয়েছে', en: 'Done', cls: 'bg-[#EAF4F0] text-[#0F5E48]' },
};

const ROLE_LABEL: Record<UserRole, { bn: string; en: string }> = {
  ADMIN: { bn: 'অ্যাডমিন', en: 'Admin' },
  BRANCH_MANAGER: { bn: 'শাখা ব্যবস্থাপক', en: 'Branch manager' },
  FIELD_OFFICER: { bn: 'মাঠ কর্মকর্তা', en: 'Field officer' },
  ACCOUNTANT: { bn: 'হিসাবরক্ষক', en: 'Accountant' },
};

const kindLabel = (k: FeedbackKind, lang: Lang) => {
  const x = KINDS.find((i) => i.key === k)!;
  return lang === 'bn' ? x.bn : x.en;
};

// ---------- The header button and its form (every signed-in user) ----------

interface FeedbackButtonProps {
  lang: Lang;
  /** The tab the person is on, saved with the feedback. */
  page: string;
  pageLabel: string;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function FeedbackButton({ lang, page, pageLabel, onNotify }: FeedbackButtonProps) {
  const bn = lang === 'bn';
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<FeedbackKind>('PROBLEM');
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSending(true);
    setError('');
    try {
      await api.sendFeedback({ kind, message, page });
      setOpen(false);
      setMessage('');
      setKind('PROBLEM');
      onNotify(bn ? 'ধন্যবাদ! আপনার মতামত পাঠানো হয়েছে।' : 'Thank you! Your feedback has been sent.');
    } catch (err) {
      // Keep the text so it can be sent again once there is signal.
      setError(
        err instanceof TypeError
          ? bn ? 'ইন্টারনেট নেই। লেখাটা থাকবে, নেটওয়ার্ক এলে আবার পাঠান।' : 'No internet. Your text is kept; send it again when there is signal.'
          : err instanceof Error ? err.message : 'Failed',
      );
    } finally {
      setSending(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={bn ? 'মতামত দিন' : 'Send feedback'}
        title={bn ? 'মতামত দিন' : 'Send feedback'}
        className="inline-flex items-center gap-1 rounded-lg border border-[#DCE2DA] bg-white px-2 py-1.5 text-xs font-semibold text-[#18221E] hover:bg-[#FAFBF9]"
      >
        <MessageSquarePlus className="h-3.5 w-3.5 text-[#0F5E48]" />
        <span className="hidden sm:inline">{bn ? 'মতামত' : 'Feedback'}</span>
      </button>

      {/* Portal: the header's backdrop blur would otherwise trap this fixed overlay inside the header. */}
      {open && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4" role="dialog" aria-modal="true">
          <form onSubmit={submit} className="relative max-h-[90vh] w-full max-w-md overflow-y-auto rounded-xl border border-[#DCE2DA] bg-white p-6 shadow-xl">
            <button type="button" onClick={() => setOpen(false)} aria-label={bn ? 'বন্ধ' : 'Close'} className="absolute top-4 right-4 text-[#5B6862] hover:text-[#18221E]">
              <X className="h-4 w-4" />
            </button>
            <h3 className="text-lg font-semibold text-[#18221E]">{bn ? 'মতামত দিন' : 'Send feedback'}</h3>
            <p className="mt-1 text-xs text-[#5B6862]">
              {bn
                ? 'যা খারাপ লাগছে, বুঝতে পারছেন না বা দরকার, লিখে দিন। আপনার নাম, পদ ও এই পাতা নিজে থেকে যোগ হবে।'
                : 'Tell us what is wrong, unclear or missing. Your name, role and this page are added automatically.'}
            </p>

            <fieldset className="mt-4 space-y-2">
              <legend className="mb-1 text-xs font-semibold text-[#5B6862]">{bn ? 'কী ধরনের?' : 'What kind?'}</legend>
              {KINDS.map((k) => (
                <label key={k.key} className={`flex cursor-pointer items-start gap-2 rounded-lg border p-2.5 text-sm ${kind === k.key ? 'border-[#0F5E48] bg-[#EAF4F0]' : 'border-[#DCE2DA]'}`}>
                  <input type="radio" name="kind" checked={kind === k.key} onChange={() => setKind(k.key)} className="mt-1 accent-[#0F5E48]" />
                  <span>
                    <span className="font-semibold text-[#18221E]">{bn ? k.bn : k.en}</span>
                    <span className="block text-xs text-[#5B6862]">{bn ? k.hintBn : k.hintEn}</span>
                  </span>
                </label>
              ))}
            </fieldset>

            <label className="mt-4 block">
              <span className="mb-1 block text-xs font-semibold text-[#5B6862]">{bn ? 'কী হয়েছে?' : 'What happened?'}</span>
              <textarea
                required
                minLength={3}
                maxLength={2000}
                rows={4}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder={bn ? 'যেমন: সমিতি বদলালে আগের লেখা টাকা মুছে যায়' : 'For example: changing the samity clears the amounts I typed'}
                className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-base outline-none focus:border-[#0F5E48]"
              />
            </label>
            <p className="mt-1 text-xs text-[#5B6862]">
              {bn ? 'পাতা' : 'Page'}: {pageLabel}
            </p>
            {error && <p className="mt-2 rounded-lg bg-[#FDECE8] p-2 text-xs text-[#B93815]">{error}</p>}

            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setOpen(false)} className="rounded-lg border border-[#DCE2DA] px-4 py-2 text-sm font-medium text-[#5B6862] hover:bg-[#FAFBF9]">
                {bn ? 'বাতিল' : 'Cancel'}
              </button>
              <button type="submit" disabled={sending || message.trim().length < 3} className="rounded-lg bg-[#0F5E48] px-4 py-2 text-sm font-semibold text-white hover:bg-[#0B4A38] disabled:opacity-50">
                {sending ? '...' : bn ? 'পাঠান' : 'Send'}
              </button>
            </div>
          </form>
        </div>,
        document.body,
      )}
    </>
  );
}

// ---------- The admin's list ----------

interface FeedbackReviewViewProps {
  lang: Lang;
  branches: Branch[];
  /** Tab key -> label, to show page names. */
  pageLabels: Record<string, string>;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function FeedbackReviewView({ lang, branches, pageLabels, onNotify }: FeedbackReviewViewProps) {
  const bn = lang === 'bn';
  const [items, setItems] = useState<FeedbackItem[] | null>(null);
  const [filter, setFilter] = useState<'OPEN' | 'ALL' | FeedbackKind>('OPEN');
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setItems((await api.getFeedback()).feedback);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load feedback', true);
      setItems([]);
    }
  }, [onNotify]);

  useEffect(() => {
    void load();
  }, [load]);

  const branchName = (id: string) => {
    const b = branches.find((x) => x.id === id);
    return b ? (bn ? b.nameBn : b.name) : id;
  };
  const when = (iso: string) => new Date(iso).toLocaleString(bn ? 'bn-BD' : 'en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

  async function setStatus(item: FeedbackItem, status: FeedbackStatus) {
    setBusy(item.id);
    try {
      const r = await api.setFeedbackStatus(item.id, status);
      setItems((prev) => prev?.map((x) => (x.id === item.id ? r.feedback : x)) ?? null);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed', true);
    } finally {
      setBusy(null);
    }
  }

  function downloadCsv() {
    if (!items) return;
    const header = ['Date', 'Name', 'Role', 'Branch', 'Page', 'Kind', 'Status', 'Message'];
    const rows = items.map((f) => [
      f.createdAt.slice(0, 16).replace('T', ' '), f.userName, ROLE_LABEL[f.role]?.en ?? f.role, branchName(f.branchId), f.page, f.kind, f.status, f.message,
    ]);
    // BOM so Excel opens Bangla text as UTF-8; toCsv() neutralises formula injection.
    const blob = new Blob(['﻿', toCsv(header, rows)], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `progoti-feedback-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  const shown = (items ?? []).filter((f) => (filter === 'ALL' ? true : filter === 'OPEN' ? f.status !== 'DONE' : f.kind === filter));
  const counts = { NEW: 0, SEEN: 0, DONE: 0 } as Record<FeedbackStatus, number>;
  for (const f of items ?? []) counts[f.status] += 1;

  const filters: Array<{ key: typeof filter; label: string }> = [
    { key: 'OPEN', label: bn ? 'বাকি আছে' : 'Open' },
    ...KINDS.map((k) => ({ key: k.key, label: bn ? k.bn : k.en })),
    { key: 'ALL', label: bn ? 'সব' : 'All' },
  ];

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-[#DCE2DA] bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#18221E]">{bn ? 'কর্মীদের মতামত' : 'Staff feedback'}</h2>
            <p className="mt-1 text-xs text-[#5B6862]">
              {bn
                ? `নতুন ${counts.NEW} · দেখা হয়েছে ${counts.SEEN} · ঠিক করা হয়েছে ${counts.DONE}। সপ্তাহে একবার দেখুন: বাধা দ্রুত ঠিক করুন, চাওয়াগুলো পরে।`
                : `New ${counts.NEW} · Seen ${counts.SEEN} · Done ${counts.DONE}. Review weekly: fix blockers quickly, keep wishes for later.`}
            </p>
          </div>
          <button type="button" onClick={downloadCsv} disabled={!items?.length} className="inline-flex items-center gap-1.5 rounded-lg border border-[#DCE2DA] px-3 py-1.5 text-xs font-semibold text-[#18221E] hover:bg-[#FAFBF9] disabled:opacity-50">
            <Download className="h-3.5 w-3.5" /> CSV
          </button>
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {filters.map((f) => (
            <button
              key={f.key}
              type="button"
              onClick={() => setFilter(f.key)}
              className={`rounded-full px-3 py-1 text-xs font-medium ${filter === f.key ? 'bg-[#0F5E48] text-white' : 'border border-[#DCE2DA] text-[#5B6862] hover:bg-[#FAFBF9]'}`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {items === null ? (
        <p className="text-sm text-[#5B6862]">{bn ? 'লোড হচ্ছে...' : 'Loading...'}</p>
      ) : shown.length === 0 ? (
        <p className="rounded-xl border border-dashed border-[#DCE2DA] bg-white p-6 text-center text-sm text-[#5B6862]">
          {items.length === 0
            ? bn ? 'এখনও কোনো মতামত আসেনি। কর্মীরা উপরের "মতামত" বোতাম দিয়ে পাঠাতে পারেন।' : 'No feedback yet. Staff send it with the "Feedback" button at the top.'
            : bn ? 'এই তালিকায় কিছু নেই।' : 'Nothing in this list.'}
        </p>
      ) : (
        <ul className="space-y-3">
          {shown.map((f) => (
            <li key={f.id} className="rounded-xl border border-[#DCE2DA] bg-white p-4">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className={`rounded-full px-2 py-0.5 font-semibold ${STATUS_LABEL[f.status].cls}`}>{bn ? STATUS_LABEL[f.status].bn : STATUS_LABEL[f.status].en}</span>
                <span className="rounded-full border border-[#DCE2DA] px-2 py-0.5 font-medium text-[#18221E]">{kindLabel(f.kind, lang)}</span>
                <span className="text-[#5B6862]">
                  {f.userName} · {bn ? ROLE_LABEL[f.role]?.bn : ROLE_LABEL[f.role]?.en} · {branchName(f.branchId)}
                  {f.page && ` · ${pageLabels[f.page] ?? f.page}`} · {when(f.createdAt)}
                </span>
              </div>
              <p className="mt-2 whitespace-pre-wrap text-sm text-[#18221E]">{f.message}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                {f.status === 'NEW' && (
                  <button type="button" disabled={busy === f.id} onClick={() => setStatus(f, 'SEEN')} className="inline-flex items-center gap-1 rounded-md border border-[#DCE2DA] px-2.5 py-1 text-xs font-medium text-[#2C4F8A] hover:bg-[#FAFBF9] disabled:opacity-50">
                    <Eye className="h-3.5 w-3.5" /> {bn ? 'দেখা হয়েছে' : 'Mark seen'}
                  </button>
                )}
                {f.status !== 'DONE' ? (
                  <button type="button" disabled={busy === f.id} onClick={() => setStatus(f, 'DONE')} className="inline-flex items-center gap-1 rounded-md border border-[#DCE2DA] px-2.5 py-1 text-xs font-medium text-[#0F5E48] hover:bg-[#FAFBF9] disabled:opacity-50">
                    <Check className="h-3.5 w-3.5" /> {bn ? 'ঠিক করা হয়েছে' : 'Mark done'}
                  </button>
                ) : (
                  <button type="button" disabled={busy === f.id} onClick={() => setStatus(f, 'SEEN')} className="inline-flex items-center gap-1 rounded-md border border-[#DCE2DA] px-2.5 py-1 text-xs font-medium text-[#5B6862] hover:bg-[#FAFBF9] disabled:opacity-50">
                    <RotateCcw className="h-3.5 w-3.5" /> {bn ? 'আবার খুলুন' : 'Reopen'}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
