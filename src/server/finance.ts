import type { InstallmentFrequency } from '../shared/types.ts';
import { todayIso } from './security.ts';

export function addIntervals(fromDateStr: string, frequency: InstallmentFrequency, count = 1): string {
  const date = new Date(`${fromDateStr}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return todayIso();
  if (frequency === 'WEEKLY') date.setUTCDate(date.getUTCDate() + 7 * count);
  else date.setUTCMonth(date.getUTCMonth() + count);
  return date.toISOString().slice(0, 10);
}

export function addDays(fromDateStr: string, days: number): string {
  const d = new Date(`${fromDateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Whole days from `a` to `b` (b - a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

const BN_MONTHS = ['জানুয়ারি', 'ফেব্রুয়ারি', 'মার্চ', 'এপ্রিল', 'মে', 'জুন', 'জুলাই', 'আগস্ট', 'সেপ্টেম্বর', 'অক্টোবর', 'নভেম্বর', 'ডিসেম্বর'];

export function monthBuckets(months: number) {
  const now = new Date();
  return Array.from({ length: months }, (_, i) => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (months - 1 - i), 1));
    return { key: d.toISOString().slice(0, 7), month: BN_MONTHS[d.getUTCMonth()] };
  });
}

/**
 * Portfolio-at-risk ageing buckets and default loan-loss provisioning rates.
 * The rates follow the common MRA classification (Standard / Watchful / Substandard /
 * Doubtful / Bad) — verify against the current MRA circular before relying on them.
 */
export const PAR_BUCKETS = [
  { key: 'current', label: 'Current', labelBn: 'নিয়মিত', minDays: 0, maxDays: 0, classification: 'Standard', provisionRate: 0.01 },
  { key: '1-30', label: '1–30 days', labelBn: '১–৩০ দিন', minDays: 1, maxDays: 30, classification: 'Watchful', provisionRate: 0.05 },
  { key: '31-60', label: '31–60 days', labelBn: '৩১–৬০ দিন', minDays: 31, maxDays: 60, classification: 'Substandard', provisionRate: 0.25 },
  { key: '61-90', label: '61–90 days', labelBn: '৬১–৯০ দিন', minDays: 61, maxDays: 90, classification: 'Substandard', provisionRate: 0.25 },
  { key: '91-180', label: '91–180 days', labelBn: '৯১–১৮০ দিন', minDays: 91, maxDays: 180, classification: 'Substandard', provisionRate: 0.25 },
  { key: '181-365', label: '181–365 days', labelBn: '১৮১–৩৬৫ দিন', minDays: 181, maxDays: 365, classification: 'Doubtful', provisionRate: 0.75 },
  { key: '365+', label: 'Over 365 days', labelBn: '৩৬৫+ দিন', minDays: 366, maxDays: Infinity, classification: 'Bad/Loss', provisionRate: 1 },
] as const;

export function parBucketFor(daysPastDue: number) {
  return PAR_BUCKETS.find((b) => daysPastDue >= b.minDays && daysPastDue <= b.maxDays)!;
}
