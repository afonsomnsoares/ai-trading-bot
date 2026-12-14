// this only reads a link the discovery source already stored. It does not search X.
export function socialScoreFromNote(note: string | undefined): number | undefined {
  if (note === undefined || note.trim() === '') return undefined;
  if (/paid|kol|\bad\b|sponsored/i.test(note)) return 10;
  return 40;
}
