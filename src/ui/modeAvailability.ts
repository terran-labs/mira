export interface ModeChoice {
  value: number
  label: string
  glyph: string
  description: string
}

/** The compatible room server supports Explore alongside Tag and King of the Hill. */
export const EXPLORE_AVAILABLE = true
export const modeChoices: ModeChoice[] = [
  ...(EXPLORE_AVAILABLE ? [{ value: 2, label: 'Explore', description: 'Roam freely without a score.', glyph: 'M10 1.5l2.4 6.1 6.1 2.4-6.1 2.4-2.4 6.1-2.4-6.1-6.1-2.4 6.1-2.4Z' }] : []),
  { value: 0, label: 'Tag', description: 'Score tags while you’re it.', glyph: 'M11.8 1.5L4.5 11.2h4.7L8.2 18.5l7.3-9.7h-4.7Z' },
  { value: 1, label: 'King of the Hill', description: 'Hold the hill alone to score.', glyph: 'M2.5 15.5l1-8.5 4 3.5L10 4.5l2.5 6 4-3.5 1 8.5Zm0 1.5h15v1.5h-15Z' },
]
export function modeName(value: number): string {
  return value === 0 ? 'Tag' : value === 1 ? 'King of the Hill' : value === 2 ? 'Explore' : 'Unknown mode'
}
