import { copyLabVisitSwitches } from '../visitURL'

export const STUDY_VIEWS = ['turn', 'landing', 'wheel', 'under'] as const
export type StudyView = typeof STUDY_VIEWS[number]

export function studyView(value: string | null): StudyView | undefined {
  return STUDY_VIEWS.find(view => view === value)
}

export function studyLink(query: URLSearchParams, study: 'design' | 'workbench' | 'drive', view?: StudyView): string {
  const next = new URLSearchParams(query)
  next.set('section', 'space bases')
  next.set('study', study === 'design' ? 'design' : 'workbench')
  next.set('mode', study === 'drive' ? 'drive' : 'preview')
  if (view) next.set('pose', view)
  else next.delete('pose')
  return '?' + next
}

export function shareStudyURL(query: URLSearchParams, view: StudyView, page: URL): URL {
  const settings = new URLSearchParams()
  for (const key of ['archetype', 'biome', 'seed', 'vehicle', 'config', 'lod', 'lighting', 'webgl', 'gfx', 'v']) {
    const value = query.get(key)
    if (value !== null) settings.set(key, value)
  }
  const link = new URL(studyLink(settings, 'design', view), page)
  // The legacy forge selector strips exhibit-specific keys such as pose.
  // Direct Lab links keep their own path, including frozen creation directories.
  if (query.get('portal') === '1') link.pathname = '/forge'
  return copyLabVisitSwitches(page, link)
}

/** The Forge portal forwards the ordinary scene keys. Recover only our two keys on initial entry. */
export function applyStudyEntry(query: URLSearchParams, referrer: string, origin: string): void {
  if (!referrer || query.get('portal') !== '1' || query.has('study') || query.has('pose')) return
  const entry = new URL(referrer)
  if (entry.origin !== origin || (entry.pathname !== '/' && !/^\/v\/v?\d+\.\d+\.\d+\/?$/.test(entry.pathname))
      || entry.searchParams.get('forge') !== 'space-bases') return
  if (entry.searchParams.get('study') === 'design') query.set('study', 'design')
  const view = studyView(entry.searchParams.get('pose'))
  if (view) query.set('pose', view)
}
