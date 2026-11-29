export interface DayStats {
  day: string;
  shipped: number;
  approvals: number;
  panics: number;
  fish: number;
  bestCombo: number;
}

const KEY = 'pixelpaw.stats';

export function today(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function midnightMs(d = new Date()): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function emptyStats(day = today()): DayStats {
  return { day, shipped: 0, approvals: 0, panics: 0, fish: 0, bestCombo: 0 };
}

export function loadStats(): DayStats {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as DayStats | null;
    if (saved && saved.day === today()) return { ...emptyStats(), ...saved };
  } catch {
    // ponytail: corrupt or blocked storage just means a fresh day
  }
  return emptyStats();
}

export function saveStats(stats: DayStats): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(stats));
  } catch {
    // storage unavailable; stats live for this session only
  }
}

const TIERS: Array<[number, string]> = [
  [100_000, 'snack-sized'],
  [1_000_000, 'well fed'],
  [5_000_000, 'chonky'],
  [20_000_000, 'absolute unit'],
  [Infinity, 'OH LAWD HE COMIN'],
];
const MAX_TOKENS = 20_000_000;
const MAX_EXTRA = 0.45;

/** How wide the pet gets: 1.0 on an empty stomach, 1.45 at 20M+ tokens. */
export function weightScale(tokens: number): number {
  const t = Math.max(0, tokens);
  const f = Math.log10(1 + t / 50_000) / Math.log10(1 + MAX_TOKENS / 50_000);
  return 1 + MAX_EXTRA * Math.min(1, f);
}

export function weightLabel(tokens: number): string {
  return TIERS.find(([max]) => tokens < max)![1];
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}
