import { sanitize, type ParamDef, type ParamValue } from '../../../shared/params'
import { RECIPE_IDS, recipeIdForLook, type RecipeId } from '../../../shared/recipes'
import { exportWorld, parseWorld, type WorldJson } from '../inspector/model'
import { worldName } from '../../world/worldName'
import { NO_STORAGE, localStore } from '../../core/safeStorage'
import { currentLinkVersion, parseLinkVersion } from '../../../shared/worldLinkVersion'

export const SAVED_WORLDS_KEY = 'mira.savedWorlds.v1'
export const SAVED_WORLDS_MAX = 12
const MAX_BYTES = 512 * 1024
/**
 * `linkVersion` (#1036): the world link version (shared/worldLinkVersion.ts) of the build that saved
 * it, absent for 0 and for every save made before the field. A save stamped above this build's
 * version was made by a newer Mira and is not opened here (savedWorldIsNewer).
 */
export interface SavedWorld { id: string; savedAt: number; recipeId: RecipeId; seed: number; world: WorldJson; linkVersion?: number; landing?: Landing }
/**
 * Where a visit lands, as a direction on the painted globe (planetMapSite.ts). Kept with the save because the lobby rarely
 * finds it during a dive (#1004): it has to make the whole terrain first. Saves without it learn it on the next visit.
 */
export type Landing = [number, number, number]
const savedLanding = (raw: unknown): { landing?: Landing } =>
  Array.isArray(raw) && raw.length === 3 && raw.every(n => typeof n === 'number' && Number.isFinite(n)) && Math.abs(Math.hypot(...raw as Landing) - 1) < 0.01 ? { landing: [...raw] as Landing } : {}
export interface SavedLibrary { entries: SavedWorld[]; notice?: string }
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const textEncoder = new TextEncoder()
const bytes = (value: string) => textEncoder.encode(value).length
const UUID_PATTERN = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const RECIPE_ID_SET: ReadonlySet<string> = new Set(RECIPE_IDS)
/** A saved world's name: its own name setting, or for one saved before names had one, its seed's. */
export const savedName = (entry: SavedWorld): string => {
  const nameSeed = entry.world.values['world.nameSeed']
  return worldName(typeof nameSeed === 'number' ? nameSeed : 0, entry.seed)
}
/** The same world, whenever it was captured: the day clock's anchor (sun.dayEpoch) is when, not what. */
export const worldIdentity = (values: Record<string, ParamValue>): string => JSON.stringify(Object.entries(values).filter(([id]) => id !== 'sun.dayEpoch').sort(([a], [b]) => a.localeCompare(b)))

/** A save's link version: 0 when absent or unreadable, so no save stops loading over this field. */
const savedLinkVersion = (raw: unknown): number => typeof raw === 'number' ? parseLinkVersion(String(raw)) : 0
/** True when a newer Mira saved this world: it may hold settings or values this build would drop or lower. */
export const savedWorldIsNewer = (entry: SavedWorld): boolean => (entry.linkVersion ?? 0) > currentLinkVersion()

/** Clipboard parsing is permissive. Saved records must pass strict validation first. */
export function readSavedWorlds(raw: string | null, defs: readonly ParamDef[]): SavedLibrary {
  if (raw === null) return { entries: [] }
  if (bytes(raw) > MAX_BYTES) throw new Error('The saved world library is too large.')
  const data: unknown = JSON.parse(raw)
  if (!object(data) || data.version !== 1 || !Array.isArray(data.entries) || data.entries.length > SAVED_WORLDS_MAX) throw new Error('The saved world library has an unsupported format.')
  const byId = new Map<string, ParamDef>()
  for (let i = 0; i < defs.length; i++) byId.set(defs[i].id, defs[i])
  const seen = new Set<string>()
  let adjusted = false
  const entries = data.entries.map((item: unknown): SavedWorld => {
    if (!object(item) || typeof item.id !== 'string' || !UUID_PATTERN.test(item.id) || seen.has(item.id)) throw new Error('A saved world has an invalid identity.')
    seen.add(item.id)
    if (typeof item.savedAt !== 'number' || !Number.isSafeInteger(item.savedAt) || item.savedAt < 0 || typeof item.recipeId !== 'string' || !RECIPE_ID_SET.has(item.recipeId) || typeof item.seed !== 'number' || !Number.isInteger(item.seed) || item.seed < 1 || item.seed > 999999) throw new Error('A saved world has invalid recipe or seed metadata.')
    const world = item.world
    if (!object(world) || world.mira !== 'world' || world.version !== 1 || !object(world.values) || Object.keys(world.values).length > 2000) throw new Error('A saved world has an unsupported snapshot format.')
    for (const id in world.values) {
      const def = byId.get(id)
      if (!def || def.scope !== 'world') continue
      const value = world.values[id]
      if (typeof value !== typeof def.default || (typeof value === 'number' && !Number.isFinite(value))) throw new Error(`A saved world has an invalid value for ${id}.`)
    }
    if (world.values['world.seed'] !== item.seed || recipeIdForLook(world.values['terrain.look']) !== item.recipeId) throw new Error('Saved recipe and seed do not match the world snapshot.')
    const linkVersion = savedLinkVersion(item.linkVersion)
    const stamp = { ...(linkVersion > 0 ? { linkVersion } : {}), ...savedLanding(item.landing) }
    // A save from a newer Mira keeps its values exactly as written. This build must not lower them
    // to what it knows and write that back, or the save would open on changed ground after the update.
    if (linkVersion > currentLinkVersion()) {
      const kept: Record<string, ParamValue> = {}
      for (const id in world.values) {
        const value = world.values[id]
        if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) kept[id] = value
      }
      return { id: item.id, savedAt: item.savedAt, recipeId: item.recipeId as RecipeId, seed: item.seed, world: { mira: 'world', version: 1, values: kept }, ...stamp }
    }
    const parsed = parseWorld(JSON.stringify(world), defs)
    if (!parsed.ok || parsed.kind !== 'world') throw new Error('The saved world cannot be read.')
    if (parsed.skipped.length > 0) adjusted = true
    const values: Record<string, ParamValue> = {}
    for (let i = 0; i < parsed.entries.length; i++) {
      const e = parsed.entries[i]
      if (e.adjusted) adjusted = true
      values[e.id] = e.value
    }
    return { id: item.id, savedAt: item.savedAt, recipeId: item.recipeId as RecipeId, seed: item.seed, world: { mira: 'world', version: 1, values }, ...stamp }
  })
  return { entries, notice: adjusted ? 'Saved worlds were adjusted to the available settings.' : undefined }
}

/** Restore all world values; newly introduced settings use defaults, never the prior world. */
export function savedWorldPlan(entry: SavedWorld, defs: readonly ParamDef[]): Record<string, ParamValue> {
  const checked = readSavedWorlds(JSON.stringify({ version: 1, entries: [entry] }), defs).entries[0]
  const out: Record<string, ParamValue> = {}
  const vals = checked.world.values
  for (let i = 0; i < defs.length; i++) {
    const def = defs[i]
    if (def.scope === 'world') out[def.id] = sanitize(def, vals[def.id] ?? def.default)
  }
  return out
}

export class SavedWorldStore {
  constructor(protected readonly defs: () => readonly ParamDef[], private readonly storage: () => Pick<Storage, 'getItem' | 'setItem'> = () => localStore() ?? NO_STORAGE,
    private readonly key = SAVED_WORLDS_KEY) {}
  read(): SavedLibrary { return readSavedWorlds(this.storage().getItem(this.key), this.defs()) }
  /** A record of the world these settings make. */
  protected draft(values: Record<string, ParamValue>): SavedWorld {
    const defs = this.defs()
    const world = exportWorld(defs, id => values[id])
    const recipeId = recipeIdForLook(world.values['terrain.look']), seed = world.values['world.seed']
    if (!recipeId || typeof seed !== 'number') throw new Error('This world cannot be saved yet.')
    const linkVersion = currentLinkVersion()
    const draft: SavedWorld = { id: crypto.randomUUID(), savedAt: Date.now(), recipeId, seed, world, ...(linkVersion > 0 ? { linkVersion } : {}) }
    return readSavedWorlds(JSON.stringify({ version: 1, entries: [draft] }), defs).entries[0]
  }
  save(values: Record<string, ParamValue>, landing?: Landing): { entry: SavedWorld; duplicate: boolean } {
    const library = this.read(), defs = this.defs(), entry = { ...this.draft(values), ...savedLanding(landing) }
    const entryIdentity = worldIdentity(savedWorldPlan(entry, defs))
    const existing = library.entries.find(saved => worldIdentity(savedWorldPlan(saved, defs)) === entryIdentity)
    if (existing) return { entry: existing, duplicate: true }
    if (library.entries.length >= SAVED_WORLDS_MAX) throw new Error('Twelve worlds are saved. Delete one before saving another.')
    this.write([...library.entries, entry])
    return { entry, duplicate: false }
  }
  /** Keep where a visit to this world landed. Losing it costs only the aim of the next dive. */
  learn(id: string, landing?: Landing): void {
    try {
      const { entries } = this.read(), entry = entries.find(saved => saved.id === id)
      if (!entry || !landing || savedWorldIsNewer(entry) || entry.landing?.every((n, i) => Math.abs(n - landing[i]) < 1e-4)) return
      entry.landing = landing
      this.write(entries)
    } catch { /* A full or forbidden store keeps the save as it was. */ }
  }
  remove(id: string): void { this.write(this.read().entries.filter(entry => entry.id !== id)) }
  protected write(entries: SavedWorld[]): void {
    const text = JSON.stringify({ version: 1, entries })
    if (bytes(text) > MAX_BYTES) throw new Error('The saved world library is full.')
    this.storage().setItem(this.key, text)
  }
}

export const VILLAGES_KEY = 'mira.villages.v1'
/**
 * The worlds this player built in, the last one first (#542). An empty public planet becomes a new one (#1464), and nothing led
 * back to the old, though this browser still held what was built there (src/build). This holds only the way: the world's settings.
 */
export class VillageStore extends SavedWorldStore {
  constructor(defs: () => readonly ParamDef[], storage?: () => Pick<Storage, 'getItem' | 'setItem'>) { super(defs, storage, VILLAGES_KEY) }
  /** `stands`: whether anything the player made is in this world. The way to a world emptied again is forgotten. */
  note(values: Record<string, ParamValue>, stands: boolean): void {
    const entry = this.draft(values), known = this.known()
    // By planet and seed, as what was built is kept (landStore.ts buildKey).
    const others = known.filter(e => e.recipeId !== entry.recipeId || e.seed !== entry.seed)
    if (stands) this.write([entry, ...others].slice(0, SAVED_WORLDS_MAX))
    else if (others.length < known.length) this.write(others)
  }
  /** The last world of this biome the player built in. */
  of(recipe: RecipeId): SavedWorld | undefined { return this.known().find(e => e.recipeId === recipe && !savedWorldIsNewer(e)) }
  /** A list that cannot be read is begun anew: the buildings are not in it. */
  private known(): SavedWorld[] { try { return this.read().entries } catch { return [] } }
}
