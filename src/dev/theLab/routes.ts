export const sections = ['Planets', 'Vehicles', 'Vegetation', 'Creatures', 'Structures', 'Effects'] as const
export type Section = (typeof sections)[number]
export function sectionFromQuery(query: URLSearchParams): Section | undefined {
  const requested = query.get('section') ?? query.get('tab')
  return sections.find((section) => section.toLowerCase() === requested?.toLowerCase())
}
export function sectionLink(section: Section, query: URLSearchParams): string {
  const next = new URLSearchParams({ section: section.toLowerCase() })
  if (query.has('webgl')) next.set('webgl', '1')
  return '?' + next.toString()
}
