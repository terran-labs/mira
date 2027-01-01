/** Shared by the preview controls and the Node 24 swap gate. One row per issue, even on a shared tip. */
export interface PreviewFeature { issue: number, title: string, sha: string }
export interface PreviewManifest { base: string, commit: string, builtAt: string, features: PreviewFeature[] }

function revision(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{7,40}$/i.test(value)) throw Error(`Invalid ${field} Git SHA`)
  return value
}

export function parsePreviewManifest(value: unknown): PreviewManifest {
  if (!value || typeof value !== 'object') throw Error('Expected a preview manifest object')
  const data = value as Partial<PreviewManifest>
  const base = revision(data.base, 'base')
  const commit = revision(data.commit, 'commit')
  const { builtAt } = data
  if (typeof builtAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(builtAt)
    || !Number.isFinite(Date.parse(builtAt)) || new Date(builtAt.slice(0, 10)).toISOString().slice(0, 10) !== builtAt.slice(0, 10)) {
    throw Error('Invalid builtAt, expected an ISO timestamp with a time zone')
  }
  if (!Array.isArray(data.features) || !data.features.length) throw Error('Expected a non-empty features array')
  const seen = new Set<number>()
  const features = data.features.map((row, i) => {
    if (!Number.isSafeInteger(row?.issue) || row.issue < 1) throw Error(`Invalid features[${i}].issue`)
    if (seen.has(row.issue)) throw Error(`Duplicate issue #${row.issue}`)
    seen.add(row.issue)
    if (typeof row.title !== 'string' || !row.title.trim()) throw Error(`Missing title for #${row.issue}`)
    return { issue: row.issue, title: row.title.trim(), sha: revision(row.sha, `#${row.issue}`) }
  })
  return { base, commit, builtAt, features }
}
