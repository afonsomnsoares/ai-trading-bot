import type { TokenCandidate } from '../types.js';
import { themeOf } from '../sources/narrative.js';

export interface ThemeGroup {
  agent: 'theme';
  theme: string;
  mints: string[];
  symbols: string[];
  note: string;
}

/** Groups the mints already in front of the desk. It does not discover or approve. */
export function groupByTheme(
  rows: readonly { mint: string; symbol: string; text: string }[],
): ThemeGroup[] {
  const groups = new Map<string, ThemeGroup>();
  for (const row of rows) {
    const theme = themeOf(row.text);
    if (!theme) continue;
    const group = groups.get(theme) ?? {
      agent: 'theme',
      theme,
      mints: [],
      symbols: [],
      note: '',
    };
    if (!group.mints.includes(row.mint)) group.mints.push(row.mint);
    if (!group.symbols.includes(row.symbol)) group.symbols.push(row.symbol);
    groups.set(theme, group);
  }
  return [...groups.values()].map((group) => ({
    ...group,
    note: `${group.theme}: ${group.symbols.join(', ') || 'no symbol'}. Grouping only, not a buy.`,
  }));
}

export function themeText(candidate: TokenCandidate, extra?: string): string {
  return [candidate.name, candidate.symbol, candidate.socialNote, extra].filter(Boolean).join(' ');
}
