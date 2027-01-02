/**
 * Pure JSON serialization/parsing for saved worlds, separated from `model.ts` so lobby
 * saved-world code never statically imports `model.ts` + `descriptions.ts` (~58 KiB).
 */
export interface WorldJsonParamDef {
  readonly id: string
  readonly scope: 'world' | 'client'
  readonly default: number | boolean
  readonly min?: number
  readonly max?: number
}

export interface WorldJson {
  /** Says what this is, so a paste of something else is refused politely. */
  mira: 'world' | 'section'
  version: 1
  /** For a section copy: which one. */
  section?: string
  /** Property id to value. A world holds every shared property; a section holds its own. */
  values: Record<string, number | boolean>
}

export interface PasteEntry { id: string; value: number | boolean; adjusted: boolean }
export type PasteResult =
  | { ok: true; kind: 'world' | 'section'; entries: PasteEntry[]; skipped: { id: string; why: string }[] }
  | { ok: false; why: string }

/** Write out a world: every shared property, so the JSON stands alone. */
export function exportWorld(defs: readonly WorldJsonParamDef[], valueOf: (id: string) => number | boolean | undefined): WorldJson {
  const values: Record<string, number | boolean> = {}
  for (const def of defs) { const value = valueOf(def.id); if (def.scope === 'world' && value !== undefined) values[def.id] = value }
  return { mira: 'world', version: 1, values }
}

/**
 * Read pasted text. Never trusts it: only known properties are accepted, each value must be
 * the right kind, numbers are pulled inside their limits (and reported as adjusted), and a
 * pasted world may only carry shared properties, so it can never change someone's own
 * camera, sound or graphics. `personal` allows personal properties, for a section the
 * player copied from their own "Me" card.
 */
export function parseWorld(text: string, defs: readonly WorldJsonParamDef[], options: { personal?: boolean } = {}): PasteResult {
  let data: unknown
  try { data = JSON.parse(text) } catch { return { ok: false, why: 'That is not JSON.' } }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, why: 'That JSON is not a world.' }
  const record = data as Record<string, unknown>
  // Copies made before the rename to Mira carry the old tag; they still paste. rename-keep
  const tag = record.mira ?? record.syn3h // rename-keep
  const kind = tag === 'section' || (tag === undefined && options.personal) ? 'section' : 'world'
  // Accept the wrapped form and a bare { id: value } object.
  const values = record.values && typeof record.values === 'object' && !Array.isArray(record.values) ? record.values as Record<string, unknown> : tag === undefined ? record : null
  if (!values) return { ok: false, why: 'That JSON has no values in it.' }
  const byId = new Map(defs.map(def => [def.id, def]))
  const entries: PasteEntry[] = [], skipped: { id: string; why: string }[] = []
  const ids = Object.keys(values)
  if (ids.length > 2000) return { ok: false, why: 'That JSON is too large to be a world.' }
  for (const id of ids) {
    const def = byId.get(id), raw = values[id]
    if (!def) { skipped.push({ id, why: 'not a property of this game' }); continue }
    if (def.scope === 'client' && !(options.personal && kind === 'section')) { skipped.push({ id, why: 'personal settings are not pasted' }); continue }
    if (typeof def.default === 'boolean') {
      if (typeof raw !== 'boolean') { skipped.push({ id, why: 'needs on or off' }); continue }
      entries.push({ id, value: raw, adjusted: false }); continue
    }
    if (typeof raw !== 'number' || !Number.isFinite(raw)) { skipped.push({ id, why: 'needs a number' }); continue }
    let value = raw
    if (def.min !== undefined && def.max !== undefined) value = Math.min(Math.max(def.min, def.max), Math.max(Math.min(def.min, def.max), value))
    entries.push({ id, value, adjusted: value !== raw })
  }
  if (!entries.length) return { ok: false, why: skipped.length ? 'Nothing in that JSON can be pasted here.' : 'That JSON is empty.' }
  return { ok: true, kind, entries, skipped }
}
