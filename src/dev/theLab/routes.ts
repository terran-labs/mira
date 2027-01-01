export const sections = ['In This Build', 'Hidden Gems', 'Shareable Links', 'Scenes', 'Planets', 'Alpine', 'Atmosphere', 'Vehicles', 'Space Bases', 'Audio', 'Vegetation', 'NPCs', 'Structures', 'Effects', 'UFO Studies'] as const
export type Section = (typeof sections)[number]

/** What a page was called in links that people still have. */
export const FORMER_NAMES: Readonly<Record<string, Lowercase<Section>>> = { creatures: 'npcs' }
/** The same for what stood on a page: the Omega pilot study was a study of Rey. */
export const FORMER_ITEMS: Readonly<Record<string, string>> = { 'omega-pilot': 'rey' }

export function sectionFromQuery(query: URLSearchParams): Section | undefined {
  const requested = (query.get('section') ?? query.get('tab') ?? '').toLowerCase()
  if (requested === 'hidden-gems') return 'Hidden Gems'
  if (requested === 'shareable-links' || requested === 'links' || requested === 'aliases' || requested === 'vanity-links') return 'Shareable Links'
  const name = FORMER_NAMES[requested] ?? requested
  return sections.find((section) => section.toLowerCase() === name)
}
export function sectionLink(section: Section, query: URLSearchParams, settings?: Record<string, string>): string {
  const next = new URLSearchParams({ section: section.toLowerCase(), ...settings })
  for (const key of ['webgl', 'gfx', 'v']) if (query.has(key)) next.set(key, query.get(key)!)
  if (query.get('portal') === '1') next.set('portal', '1')
  return '?' + next.toString()
}
