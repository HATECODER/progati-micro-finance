import React, { useEffect, useState } from 'react';
import { AlertTriangle, Undo2, X } from 'lucide-react';
import type { ReversalPreview } from '../../shared/types.ts';
import { api, useIdempotencyKey } from '../api.ts';
import { formatBDT, formatDate, type Lang } from '../i18n.ts';

const KIND_LABEL = {
  LOAN_COLLECTION: { bn: 'কিস্তি আদায়', en: 'Loan collection' },
  SAVINGS: { bn: 'সঞ্চয় লেনদেন', en: 'Savings transaction' },
  LEDGER_ENTRY: { bn: 'আয়/ব্যয় এন্ট্রি', en: 'Income / expense entry' },
  LOAN_DISBURSEMENT: { bn: 'ঋণ বিতরণ', en: 'Loan disbursement' },
} as const;

interface ReversalModalProps {
  referenceNo: string;
  lang: Lang;
  onClose: () => void;
  onDone: () => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function ReversalModal({ referenceNo, lang, onClose, onDone, onNotify }: ReversalModalProps) {
  const bn = lang === 'bn';
  const [preview, setPreview] = useState<ReversalPreview | null>(null);
  const [loadError, setLoadError] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  // One key for this dialog: a retry after a dropped connection replays instead of reversing twice.
  const [key] = useIdempotencyKey();

  useEffect(() => {
    api
      .previewReversal(referenceNo)
      .then((r) => setPreview(r.preview))
      .catch((err) => setLoadError(err instanceof Error ? err.message : 'Failed to load'));
  }, [referenceNo]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await api.reverseEntry({ referenceNo, reason: reason.trim() }, key);
      onNotify(bn ? `${referenceNo} বাতিল হয়েছে (${res.reversal.reversalReference})।` : `${referenceNo} reversed (${res.reversal.reversalReference}).`);
      await onDone();
      onClose();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Reversal failed', true);
    } finally {
      setSubmitting(false);
    }
  }

  const blocked = !!preview && preview.blockers.length > 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4" role="dialog" aria-modal="true">
      <div className="relative w-full max-w-md rounded-xl border border-[#DCE2DA] bg-white p-6 shadow-xl">
        <button type="button" onClick={onClose} aria-label={bn ? 'বন্ধ' : 'Close'} className="absolute top-4 right-4 text-[#5B6862] hover:text-[#18221E]">
          <X className="h-4 w-4" />
        </button>
        <div className="mb-4 flex items-center gap-2">
          <Undo2 className="h-5 w-5 text-[#B93815]" />
          <h3 className="text-lg font-semibold text-[#18221E]">{bn ? 'লেনদেন বাতিল (রিভার্সাল)' : 'Reverse an entry'}</h3>
        </div>

        {loadError && <p className="rounded-lg bg-[#FBEAE5] px-3 py-2 text-sm text-[#B93815]">{loadError}</p>}
        {!preview && !loadError && <p className="text-sm text-[#5B6862]">{bn ? 'লোড হচ্ছে...' : 'Loading...'}</p>}

        {preview && (
          <form onSubmit={handleSubmit} className="space-y-3">
            <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-1 rounded-lg bg-[#FAFBF9] p-3 text-sm">
              <dt className="text-[#5B6862]">{bn ? 'রেফারেন্স' : 'Reference'}</dt>
              <dd className="font-mono-num font-semibold">{preview.referenceNo}</dd>
              <dt className="text-[#5B6862]">{bn ? 'ধরন' : 'Type'}</dt>
              <dd>{bn ? KIND_LABEL[preview.kind].bn : KIND_LABEL[preview.kind].en}</dd>
              <dt className="text-[#5B6862]">{bn ? 'তারিখ' : 'Date'}</dt>
              <dd>{formatDate(preview.date, lang)}</dd>
              <dt className="text-[#5B6862]">{bn ? 'টাকা' : 'Amount'}</dt>
              <dd className="font-semibold">{formatBDT(preview.amount, lang)}</dd>
              {preview.memberName && (
                <>
                  <dt className="text-[#5B6862]">{bn ? 'সদস্য' : 'Member'}</dt>
                  <dd>{preview.memberName}</dd>
                </>
              )}
              <dt className="text-[#5B6862]">{bn ? 'এন্ট্রিকারী' : 'Recorded by'}</dt>
              <dd>{preview.recordedBy}</dd>
            </dl>

            {blocked ? (
              <div className="space-y-1.5">
                {preview.blockers.map((b) => (
                  <p key={b} className="flex items-start gap-1.5 rounded-lg bg-[#FBEAE5] p-2 text-sm text-[#B93815]">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    {b}
                  </p>
                ))}
              </div>
            ) : (
              <>
                {preview.kind === 'LOAN_DISBURSEMENT' && (
                  <p className="rounded-lg bg-[#FFF4E0] p-2 text-xs text-[#8A5A00]">
                    {bn
                      ? 'ঋণটি বাতিল হিসেবে চিহ্নিত হবে এবং পোর্টফোলিও, কিস্তি তালিকা ও রিমাইন্ডার থেকে বাদ যাবে। সদস্যের কাছ থেকে পুরো টাকা নগদে ফেরত নিন।'
                      : 'The loan is marked cancelled and leaves the portfolio, collection sheets and reminders. Take the full amount back from the member in cash.'}
                  </p>
                )}
                <p className="text-xs text-[#5B6862]">
                  {bn
                    ? 'মূল এন্ট্রি মুছে ফেলা হবে না। আজকের তারিখে বিপরীত (ঋণাত্মক) এন্ট্রি পোস্ট হবে, এবং সদস্যকে SMS-এ জানানো হবে।'
                    : 'The original entry is not deleted. Opposite (negative) entries are posted today, and the member is told by SMS.'}
                </p>
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-[#5B6862]">{bn ? 'কারণ (আবশ্যক)' : 'Reason (required)'}</span>
                  <textarea
                    required
                    minLength={5}
                    maxLength={500}
                    rows={3}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    className="w-full rounded-lg border border-[#DCE2DA] px-3 py-2 text-sm outline-none focus:border-[#0F5E48]"
                  />
                </label>
              </>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={onClose} className="rounded-lg border border-[#DCE2DA] px-4 py-2 text-sm font-medium text-[#5B6862] hover:bg-[#FAFBF9]">
                {bn ? 'বন্ধ' : 'Close'}
              </button>
              {!blocked && (
                <button
                  type="submit"
                  disabled={submitting || reason.trim().length < 5}
                  className="rounded-lg bg-[#B93815] px-4 py-2 text-sm font-semibold text-white hover:bg-[#9A2E10] disabled:opacity-50"
                >
                  {submitting ? (bn ? 'প্রক্রিয়াধীন...' : 'Processing...') : bn ? 'বাতিল নিশ্চিত করুন' : 'Confirm reversal'}
                </button>
              )}
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
