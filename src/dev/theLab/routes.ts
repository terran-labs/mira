export const sections = ['In This Build', 'Hidden Gems', 'Scenes', 'Planets', 'Alpine', 'Atmosphere', 'Vehicles', 'NPCs', 'Space Bases', 'Audio', 'Vegetation', 'Creatures', 'Structures', 'Effects', 'UFO Studies'] as const
export type Section = (typeof sections)[number]

export const NPC_STUDIES = [{ id: 'omega-pilot', label: 'Rey, Omega pilot' }] as const

export function npcStudyFromQuery(query: URLSearchParams) {
  const item = query.get('item')
  return NPC_STUDIES.find(study => study.id === item) ?? NPC_STUDIES[0]
}

export function sectionFromQuery(query: URLSearchParams): Section | undefined {
  const requested = query.get('section') ?? query.get('tab')
  if (requested === 'hidden-gems') return 'Hidden Gems'
  return sections.find((section) => section.toLowerCase() === requested?.toLowerCase())
}
export function sectionLink(section: Section, query: URLSearchParams, settings?: Record<string, string>): string {
  const next = new URLSearchParams({ section: section.toLowerCase(), ...settings })
  for (const key of ['webgl', 'gfx', 'v']) if (query.has(key)) next.set(key, query.get(key)!)
  if (query.get('portal') === '1') next.set('portal', '1')
  return '?' + next.toString()
}
