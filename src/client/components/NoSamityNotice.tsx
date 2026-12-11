import { Info } from 'lucide-react';
import type { Lang } from '../i18n.ts';

interface NoSamityNoticeProps {
  lang: Lang;
  /** Shows a button to the samity page; leave it out for staff who cannot add one. */
  onGoToSamities?: () => void;
}

/** Shown where a samity must be picked but the branch has none yet (e.g. just after setup). */
export function NoSamityNotice({ lang, onGoToSamities }: NoSamityNoticeProps) {
  const bn = lang === 'bn';
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[#E7D9A8] bg-[#FFF8E1] px-4 py-3 text-sm text-[#5C4A0E]">
      <Info className="h-4 w-4 shrink-0" />
      <span className="flex-1">
        {bn
          ? onGoToSamities
            ? 'এখনও কোনো সমিতি নেই। আগে "সমিতি ও শাখা" পাতায় একটি সমিতি যোগ করুন।'
            : 'এখনও কোনো সমিতি নেই। শাখা ব্যবস্থাপককে একটি সমিতি যোগ করতে বলুন।'
          : onGoToSamities
            ? 'There are no samities yet. Add one first on the "Samities & Org" page.'
            : 'There are no samities yet. Ask your branch manager to add one.'}
      </span>
      {onGoToSamities && (
        <button
          type="button"
          onClick={onGoToSamities}
          className="rounded-lg bg-[#0F5E48] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0B4A38]"
        >
          {bn ? 'সমিতি যোগ করুন' : 'Add a samity'}
        </button>
      )}
    </div>
  );
}
