import { describe, expect, it } from 'vitest'
import { readSavedWorlds, SavedWorldStore, VillageStore, VILLAGES_KEY, savedName, savedWorldIsNewer, savedWorldPlan, SAVED_WORLDS_KEY } from '../../src/ui/galaxy/savedWorlds'
import { currentLinkVersion } from '../../shared/worldLinkVersion'
import type { ParamDef } from '../../shared/params'
const defs: ParamDef[] = [
  { id: 'world.seed', label: 'Seed', group: 'World', scope: 'world', default: 1, min: 1, max: 999999 },
  { id: 'terrain.look', label: 'Look', group: 'World', scope: 'world', default: 0, min: 0, max: 9 },
  { id: 'terrain.height', label: 'Height', group: 'World', scope: 'world', default: 5, min: 0, max: 100 },
  { id: 'world.enabled', label: 'Enabled', group: 'World', scope: 'world', default: true },
  { id: 'audio.level', label: 'Audio', group: 'Audio', scope: 'client', default: 1 },
]
const values = { 'world.seed': 123, 'terrain.look': 2, 'terrain.height': 0, 'world.enabled': false, 'audio.level': 0.3 }
function fixture() {
  const data = new Map<string, string>()
  const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value) } }
  return { data, store: new SavedWorldStore(() => defs, () => storage) }
}
describe('local saved worlds', () => {
  it('keeps complete snapshots, false and zero, excludes personal settings and deduplicates', () => {
    const { store } = fixture(), first = store.save(values)
    expect(first.entry.world.values).toEqual({ 'world.seed': 123, 'terrain.look': 2, 'terrain.height': 0, 'world.enabled': false })
    values['terrain.height'] = 9
    expect(first.entry.world.values['terrain.height']).toBe(0)
    values['terrain.height'] = 0
    expect(store.save(values)).toEqual({ entry: first.entry, duplicate: true })
    expect(store.save({ ...values, 'terrain.height': 9 }).entry.id).not.toBe(first.entry.id)
    expect(store.read().entries).toHaveLength(2)
  })
  it('remembers where a visit lands, learns it for an older save, and opens one whose landing is unreadable', () => {
    const { data, store } = fixture(), landing: [number, number, number] = [0.6, 0, 0.8]
    const old = store.save(values).entry
    expect(old.landing).toBeUndefined()
    store.learn(old.id, landing)
    expect(store.read().entries[0].landing).toEqual(landing)
    expect(store.save(values)).toMatchObject({ entry: { id: old.id }, duplicate: true })
    expect(store.save({ ...values, 'terrain.height': 9 }, landing).entry.landing).toEqual(landing)
    for (const bad of [null, 'here', [1, 2], [NaN, 0, 1], [5, 5, 5]]) {
      data.set(SAVED_WORLDS_KEY, JSON.stringify({ version: 1, entries: [{ ...old, landing: bad }] }))
      expect(store.read().entries.map(entry => [entry.id, entry.landing])).toEqual([[old.id, undefined]])
    }
  })
  it('rejects malformed snapshots before the permissive clipboard parser can skip them', () => {
    const { store } = fixture(), entry = store.save(values).entry
    const read = (entry: unknown) => readSavedWorlds(JSON.stringify({ version: 1, entries: [entry] }), defs)
    for (const world of [entry.world.values, { ...entry.world, mira: 'section' }, { ...entry.world, version: 2 }, { ...entry.world, values: { ...entry.world.values, 'terrain.height': 'broken' } }]) expect(() => read({ ...entry, world })).toThrow()
    expect(() => read({ ...entry, seed: 456 })).toThrow()
    expect(() => read({ ...entry, recipeId: 'desert' })).toThrow()
  })
  it('keeps a legacy Badlands save separate from Mars at the same seed', () => {
    const { data, store } = fixture()
    const legacy = { ...values, 'terrain.look': 6 }
    const id = '8c378f18-14eb-4567-997d-35f1590884c4'
    data.set(SAVED_WORLDS_KEY, JSON.stringify({
      version: 1,
      entries: [{ id, savedAt: 1, recipeId: 'badlands', seed: values['world.seed'], world: { mira: 'world', version: 1, values: legacy } }],
    }))
    const saved = store.save({ ...values, 'terrain.look': 9 })
    expect(saved.duplicate).toBe(false)
    expect(store.read().entries.map(entry => entry.recipeId)).toEqual(['badlands', 'ares'])
    const badlands = store.read().entries[0]
    expect(badlands.id).toBe(id)
    expect(savedWorldPlan(badlands, defs)['terrain.look']).toBe(6)
  })
  it('defaults new settings without inheriting prior world state and reports removed settings', () => {
    const { store } = fixture(), entry = store.save(values).entry
    delete entry.world.values['terrain.height']; entry.world.values['removed.key'] = 4
    const read = readSavedWorlds(JSON.stringify({ version: 1, entries: [entry] }), defs)
    expect(read.notice).toMatch(/adjusted/)
    expect(savedWorldPlan(read.entries[0], defs)['terrain.height']).toBe(5)
    expect(savedWorldPlan(read.entries[0], defs)['world.enabled']).toBe(false)
  })
  // #1036. The bugs: a save from a newer Mira opening on lowered ground without a word; this build
  // lowering that save's values and writing them back, so it stays wrong after the update; and any
  // save failing to load over the new field.
  it('recognises a save from a newer version, keeps it exactly and still loads every other save', () => {
    const { data, store } = fixture(), old = store.save(values).entry
    // A save is stamped with the newest link version this build knows, and not at all while there is none.
    expect(old.linkVersion).toBe(currentLinkVersion() || undefined)
    expect(savedWorldIsNewer(old)).toBe(false)
    const id = '8c378f18-14eb-4567-997d-35f1590884c4'
    const newerValues = { 'world.seed': 77, 'terrain.look': 2, 'terrain.height': 250, 'terrain.notYetKnown': 3, 'world.enabled': true }
    const newer = { id, savedAt: 2, recipeId: old.recipeId, seed: 77, world: { mira: 'world', version: 1, values: newerValues }, linkVersion: currentLinkVersion() + 1 }
    data.set(SAVED_WORLDS_KEY, JSON.stringify({ version: 1, entries: [old, newer] }))
    const read = store.read().entries
    expect(read).toHaveLength(2)
    expect(savedWorldIsNewer(read[0])).toBe(false)
    expect(savedWorldIsNewer(read[1])).toBe(true)
    // Above this build's range and unknown to it, and kept all the same.
    expect(read[1].world.values).toEqual(newerValues)
    // Another save rewrites the library: the newer one comes through untouched, stamp included.
    store.save({ ...values, 'world.seed': 5 })
    const kept = JSON.parse(data.get(SAVED_WORLDS_KEY)!).entries.find((e: { id: string }) => e.id === id)
    expect(kept.world.values).toEqual(newerValues)
    expect(kept.linkVersion).toBe(currentLinkVersion() + 1)
  })
  it('loads a save whatever its version field holds', () => {
    const { store } = fixture(), entry = store.save(values).entry
    for (const linkVersion of ['9', -1, 1.5, null, {}, Number.MAX_SAFE_INTEGER]) {
      const read = readSavedWorlds(JSON.stringify({ version: 1, entries: [{ ...entry, linkVersion }] }), defs).entries
      expect(read).toHaveLength(1)
      expect(savedWorldIsNewer(read[0])).toBe(false)
      expect(read[0].world.values).toEqual(entry.world.values)
    }
  })
  it('caps saves without eviction and deletes only the selected bookmark', () => {
    const { store } = fixture()
    for (let seed = 1; seed <= 12; seed++) store.save({ ...values, 'world.seed': seed })
    const before = store.read().entries
    expect(() => store.save({ ...values, 'world.seed': 13 })).toThrow(/Twelve/)
    expect(store.read().entries).toEqual(before)
    store.remove(before[0].id)
    expect(store.read().entries).toEqual(before.slice(1))
  })
  it('preserves unreadable storage and propagates failed writes instead of claiming success', () => {
    const { store, data } = fixture(); data.set(SAVED_WORLDS_KEY, '{"version":99}')
    expect(() => store.save(values)).toThrow(); expect(data.get(SAVED_WORLDS_KEY)).toBe('{"version":99}')
    const failed = new SavedWorldStore(() => defs, () => ({ getItem: () => null, setItem: () => { throw new Error('Quota exceeded') } }))
    expect(() => failed.save(values)).toThrow(/Quota/)
    expect(() => readSavedWorlds(' '.repeat(512 * 1024 + 1), defs)).toThrow(/large/)
  })
})

// Bug it catches: a player builds a village on a public planet, leaves, and nothing in the lobby leads back to it (#542).
describe('the way back to what a player built', () => {
  const setup = () => { const { data, store } = fixture(); return { data, saved: store, villages: new VillageStore(() => defs, () => ({ getItem: key => data.get(key) ?? null, setItem: (key, value) => { data.set(key, value) } })) } }
  const world = (seed: number, look = 2) => ({ ...values, 'world.seed': seed, 'terrain.look': look })

  it('offers the last world built in on each planet, with its settings, until nothing stands there', () => {
    const { villages, saved } = setup()
    villages.note({ ...world(5), 'terrain.height': 70 }, true)
    villages.note(world(6), true)
    villages.note(world(7, 3), true)
    const [first, other] = [villages.read().entries[1].recipeId, villages.read().entries[0].recipeId]
    expect(villages.of(first)!.seed).toBe(6)
    expect(villages.of(other)!.seed).toBe(7)
    // Building in the older one again brings it first, once, and the ground it stands on comes back as it was.
    villages.note({ ...world(5), 'terrain.height': 70 }, true)
    expect(villages.of(first)!.world.values['terrain.height']).toBe(70)
    expect(villages.read().entries.map(e => e.seed)).toEqual([5, 7, 6])
    villages.note(world(5), false)
    expect(villages.of(first)!.seed).toBe(6)
    villages.note(world(6), false)
    expect(villages.of(first)).toBeUndefined()
    expect(saved.read().entries, 'the worlds the player saved by hand').toEqual([])
  })

  it('makes room for the newest, and starts a list it cannot read anew', () => {
    const { villages, data } = setup()
    for (let seed = 1; seed <= 20; seed++) villages.note(world(seed), true)
    expect(villages.read().entries.map(e => e.seed)).toEqual([20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9])
    data.set(VILLAGES_KEY, '{"version":99}')
    expect(villages.of('desert')).toBeUndefined()
    villages.note(world(3), true)
    expect(villages.read().entries.map(e => e.seed)).toEqual([3])
  })

  it('knows a world by its planet and seed, whatever it is called now', () => {
    const named: ParamDef[] = [...defs, { id: 'world.nameSeed', label: 'Name', group: 'World', scope: 'world', default: 0, min: 0, max: 999999999 }], data = new Map<string, string>()
    const villages = new VillageStore(() => named, () => ({ getItem: key => data.get(key) ?? null, setItem: (key, value) => { data.set(key, value) } }))
    villages.note({ ...world(5), 'world.nameSeed': 11 }, true)
    const was = savedName(villages.read().entries[0])
    villages.note({ ...world(5), 'world.nameSeed': 12 }, true)
    expect(villages.read().entries).toHaveLength(1)
    expect(savedName(villages.read().entries[0])).not.toBe(was)
  })
})
