import { useCallback, useEffect, useState } from 'react';
import { MessageSquare, RefreshCw } from 'lucide-react';
import { api, type SmsMessage } from '../api.ts';
import type { Lang } from '../i18n.ts';

const STATUS_STYLE: Record<SmsMessage['status'], string> = {
  PENDING: 'bg-[#FFF4E5] text-[#8A4B00]',
  SENDING: 'bg-[#FFF4E5] text-[#8A4B00]',
  SENT: 'bg-[#EAF4F0] text-[#0F5E48]',
  FAILED: 'bg-[#FDECE8] text-[#B93815]',
  SKIPPED: 'bg-[#EEF1ED] text-[#5B6862]',
};

/** Delivery log of member SMS (receipts, reminders, overdue notices). */
export function SmsLogPanel({ lang }: { lang: Lang }) {
  const bn = lang === 'bn';
  const [messages, setMessages] = useState<SmsMessage[] | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    api
      .getSmsOutbox(100)
      .then((r) => {
        setMessages(r.messages);
        setError('');
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load SMS log'));
  }, []);

  useEffect(load, [load]);

  const kindLabel = (k: string) =>
    k === 'RECEIPT' ? (bn ? 'রশিদ' : 'Receipt') : k === 'REMINDER' ? (bn ? 'রিমাইন্ডার' : 'Reminder') : k === 'OVERDUE' ? (bn ? 'খেলাপি নোটিশ' : 'Overdue') : k;

  return (
    <div className="mt-5 rounded-xl border border-[#DCE2DA] bg-white">
      <div className="flex items-center justify-between border-b border-[#E7ECE6] p-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-[#18221E]">
          <MessageSquare className="h-4 w-4 text-[#0F5E48]" />
          {bn ? 'SMS লগ' : 'SMS log'}
        </h3>
        <button type="button" onClick={load} aria-label="Refresh" className="rounded-lg border border-[#DCE2DA] p-1.5 text-[#5B6862]">
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
      </div>
      {error && <p className="p-4 text-sm text-[#B93815]">{error}</p>}
      {messages && messages.length === 0 && (
        <p className="p-4 text-sm text-[#5B6862]">{bn ? 'এখনও কোনো SMS নেই।' : 'No SMS yet.'}</p>
      )}
      {messages && messages.length > 0 && (
        <div className="max-h-96 overflow-auto">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-[#FAFBF9] text-[#5B6862]">
              <tr>
                <th className="px-3 py-2 font-medium">{bn ? 'সময়' : 'Time'}</th>
                <th className="px-3 py-2 font-medium">{bn ? 'ধরন' : 'Type'}</th>
                <th className="px-3 py-2 font-medium">{bn ? 'নম্বর' : 'Phone'}</th>
                <th className="px-3 py-2 font-medium">{bn ? 'বার্তা' : 'Message'}</th>
                <th className="px-3 py-2 font-medium">{bn ? 'অবস্থা' : 'Status'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0F3EE]">
              {messages.map((m) => (
                <tr key={m.id} className="align-top">
                  <td className="font-mono-num px-3 py-2 whitespace-nowrap text-[#5B6862]">
                    {new Date(m.createdAt).toLocaleString(bn ? 'bn-BD' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' })}
                  </td>
                  <td className="px-3 py-2">{kindLabel(m.kind)}</td>
                  <td className="font-mono-num px-3 py-2">{m.phone}</td>
                  <td className="max-w-md px-3 py-2 text-[#18221E]">{m.body}</td>
                  <td className="px-3 py-2">
                    <span className={`rounded px-1.5 py-0.5 font-medium ${STATUS_STYLE[m.status]}`}>{m.status}</span>
                    {m.lastError && <p className="mt-0.5 text-[10px] text-[#B93815]">{m.lastError}</p>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
