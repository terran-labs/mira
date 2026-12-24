/**
 * Remember the last world (#872). A world kept on the device and handed back must be the world
 * a fresh build would make, or the player drives on ground nobody else has.
 *
 * The bugs this catches:
 *  - a restored world that differs from a fresh build in any array or any other value (old
 *    against new, side by side: a second fresh build is the reference, no stored numbers);
 *  - a copy made by other generation code being served (the #816 fault: river banks moved
 *    worlds whose seed and settings had not changed), or being left on the device;
 *  - a copy of another world, or of the same world with other far chunk levels, being served;
 *  - a copy taken after the buffers had already left for the page, which would be empty;
 *  - a miss paying to read the whole kept world (11 to 14 MB) before it is refused;
 *  - the first world of a visit, which asks for the ground only (#866), missing a copy kept
 *    with far chunks, paying to read those chunks, or getting ground that differs from a build;
 *  - a kept world coming back without the forest's side lists (#917): without the tree plan,
 *    rocks and animals are placed by the culled forest and move; without the original slots,
 *    every tree is replanted with a different look;
 *  - two requests for different worlds overlapping, so that one is answered with its own
 *    ground and the other world's far chunks: distant terrain that does not match the ground;
 *  - a database that cannot be opened (private browsing, blocked storage) being asked again,
 *    and waited for again, on every world;
 *  - a copy kept in the store's first shape (one record, no small record beside it) being
 *    served or tripping the lookup, instead of being passed over and replaced.
 *
 * The store here keeps its records the way IndexedDB does, as a structured clone taken inside
 * put(). The real database is exercised in a browser by the reload probe on the issue.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { applyPlanet, applyWorldLink } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { type TerrainSettings, currentTerrainSettings } from '../../src/world/terrain/settings'
import { buildWorld, builtWorldTransfers } from '../../src/world/terrain/builtWorld'
import { forestOccupancy, plannedTrees } from '../../src/world/terrain/forest'
import { levelsDownTo } from '../../src/world/terrain/rtin/rtinMesh'
import {
  type BuiltWorld, type WorldBackend, type WorldMeta, generationFingerprint, indexedDbBackend, keptWorldMatches,
  readKeptWorld, rememberBuiltWorld, rememberWorld, restoreWorld, within, worldIdentity,
} from '../../src/world/terrain/worldStore'

afterAll(() => { applyPlanet('volcanic', 1, { nameSeed: 0 }) })

const SEED = 4
const LEVELS = levelsDownTo(4)

function settingsOf(planet: string): TerrainSettings {
  applyPlanet(planet, SEED, { nameSeed: 1, fresh: true })
  snapSeaLevel()
  return { ...currentTerrainSettings() }
}

/**
 * Records kept as IndexedDB keeps them: cloned on the way in, inside put(), and on the way out.
 * `worldReads` counts reads of the ground and `chunkReads` reads of the far chunks. `first`: start
 * with a world kept in the store's first shape, which had no small record.
 */
function memoryBackend(first?: BuiltWorld): WorldBackend & { held(): BuiltWorld | undefined; worldReads(): number; chunkReads(): number } {
  let meta: WorldMeta | undefined
  let built = first ? structuredClone(first) : undefined
  let rtin: BuiltWorld['rtin'] = null
  let reads = 0, chunkReads = 0
  return {
    held: () => built,
    worldReads: () => reads,
    chunkReads: () => chunkReads,
    meta: async () => (meta ? { ...meta } : undefined),
    // One moment's view of all three, as one IndexedDB transaction gives.
    kept: async withChunks => {
      reads++
      if (withChunks) chunkReads++
      return {
        meta: meta ? { ...meta } : undefined,
        built: built ? structuredClone(built) : undefined,
        rtin: withChunks && rtin ? structuredClone(rtin) : undefined,
      }
    },
    put: (meta_, built_) => {
      const copy = structuredClone(built_)
      rtin = copy.rtin; built = { ...copy, rtin: null }; meta = { ...meta_ }
      return Promise.resolve()
    },
    clear: async () => { meta = undefined; built = undefined; rtin = null },
  }
}

/** Every difference between two values, typed arrays compared byte for byte. */
function differences(a: unknown, b: unknown, path = 'world', out: string[] = []): string[] {
  if (out.length > 8) return out
  if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) {
    if (!ArrayBuffer.isView(a) || !ArrayBuffer.isView(b) || a.constructor !== b.constructor) out.push(`${path}: kind`)
    else if (Buffer.compare(Buffer.from(a.buffer, a.byteOffset, a.byteLength), Buffer.from(b.buffer, b.byteOffset, b.byteLength)) !== 0) out.push(`${path}: bytes`)
    return out
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    if (Array.isArray(a) !== Array.isArray(b)) { out.push(`${path}: shape`); return out }
    const keys = new Set([...Object.keys(a), ...Object.keys(b)])
    for (const key of keys) differences((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], `${path}.${key}`, out)
    return out
  }
  if (!Object.is(a, b)) out.push(`${path}: ${String(a)} against ${String(b)}`)
  return out
}

/** How long a build took is not part of the world: the stopwatch readings are set aside. */
const world = (built: BuiltWorld) => ({ ...built, ms: 0, data: { ...built.data, timings: {} }, rtin: built.rtin ? { ...built.rtin, ms: 0 } : null })

describe('remember the last world (#872)', () => {
  // Delete this the day the owner turns the setting on; channel-parity-680 holds the channel rule.
  it('is off unless the player turns it on', () => {
    expect(rememberWorld.def.default).toBe(0)
    expect(rememberWorld.value).toBe(0)
  })

  it.each(['volcanic', 'alpine'])('hands back exactly the world a fresh build makes: %s', async planet => {
    const settings = settingsOf(planet)
    const id = worldIdentity(SEED, settings)
    const backend = memoryBackend()
    const first = buildWorld(SEED, settings, LEVELS)
    expect(await rememberBuiltWorld(backend, 'gen-a', id, LEVELS, first)).toBe(true)
    // The worker hands its buffers to the page straight after: the kept copy must not depend on them.
    structuredClone(first, { transfer: builtWorldTransfers(first) })
    expect(first.data.heights.byteLength).toBe(0)

    const restored = await restoreWorld(backend, 'gen-a', id, LEVELS)
    expect(restored).not.toBeNull()
    const fresh = buildWorld(SEED, settings, LEVELS)
    expect(fresh.data.heights.byteLength).toBeGreaterThan(0)
    expect(fresh.rtin?.chunks.length).toBeGreaterThan(0)
    expect(differences(world(restored!), world(fresh))).toEqual([])
  }, 60_000)

  it('never serves a copy made by other generation code, and removes it', async () => {
    const settings = settingsOf('volcanic')
    const id = worldIdentity(SEED, settings)
    const backend = memoryBackend()
    await rememberBuiltWorld(backend, 'gen-a', id, undefined, buildWorld(SEED, settings))
    expect(await restoreWorld(backend, 'gen-b', id, undefined)).toBeNull()
    expect(backend.held()).toBeUndefined()
  })

  it('serves only the same world with the same far chunk levels', async () => {
    const settings = settingsOf('volcanic')
    const id = worldIdentity(SEED, settings)
    const backend = memoryBackend()
    await rememberBuiltWorld(backend, 'gen-a', id, LEVELS, buildWorld(SEED, settings, LEVELS))
    expect(await restoreWorld(backend, 'gen-a', worldIdentity(SEED + 1, settings), LEVELS)).toBeNull()
    const [name, value] = Object.entries(settings).find(([, v]) => typeof v === 'number')!
    expect(await restoreWorld(backend, 'gen-a', worldIdentity(SEED, { ...settings, [name]: (value as number) + 1 }), LEVELS)).toBeNull()
    expect(await restoreWorld(backend, 'gen-a', id, levelsDownTo(8))).toBeNull()
    // None of those misses read the kept world itself.
    expect(backend.worldReads()).toBe(0)
    // The first world of a visit asks for the ground only (#866): the same world's kept ground
    // answers it, exactly as a ground-only build would, and its far chunks are not read.
    const ground = await restoreWorld(backend, 'gen-a', id, undefined)
    expect(ground).not.toBeNull()
    expect(differences(world(ground!), world(buildWorld(SEED, settings)))).toEqual([])
    expect(backend.worldReads()).toBe(1)
    expect(backend.chunkReads()).toBe(0)
    // The copy is still the last world: it is replaced by the next build, not thrown away here.
    expect((await restoreWorld(backend, 'gen-a', id, LEVELS))?.rtin?.chunks.length).toBeGreaterThan(0)
    expect(backend.worldReads()).toBe(2)
    expect(await restoreWorld(backend, 'gen-b', id, LEVELS)).toBeNull()
    expect(backend.worldReads()).toBe(2)
  })

  it('passes over a copy kept in the first shape of the store, and replaces it', async () => {
    const settings = settingsOf('volcanic')
    const id = worldIdentity(SEED, settings)
    // Some other world, kept with no small record beside it, as the first shape did.
    const backend = memoryBackend({ data: { heights: new Float32Array(4) } } as unknown as BuiltWorld)
    expect(await restoreWorld(backend, 'gen-a', id, undefined)).toBeNull()
    expect(backend.worldReads()).toBe(0)
    const built = buildWorld(SEED, settings)
    const reference = structuredClone(built)
    expect(await rememberBuiltWorld(backend, 'gen-a', id, undefined, built)).toBe(true)
    const restored = await restoreWorld(backend, 'gen-a', id, undefined)
    expect(restored).not.toBeNull()
    expect(differences(restored, reference)).toEqual([])
  })

  it('a restored world keeps its tree plan and original slots, so nothing placed by the forest moves (#917)', async () => {
    // An Alpine world that had trees on cliff faces (tests/world/trees-on-cliffs-917.test.ts), so
    // it carries both optional lists. Ground only, as the first world of a visit is asked for.
    expect(applyWorldLink('alpine.4242~terrain.alpineRevision=2')).toBeTruthy()
    const settings = { ...currentTerrainSettings() }
    const id = worldIdentity(4242, settings)
    const backend = memoryBackend()
    const first = buildWorld(4242, settings)
    expect(await rememberBuiltWorld(backend, 'gen-a', id, undefined, first)).toBe(true)
    // The buffers leave for the page, the plan and the slots among them.
    structuredClone(first, { transfer: builtWorldTransfers(first) })
    expect(first.data.treePlan?.byteLength).toBe(0)
    expect(first.data.treeOriginalSlots?.byteLength).toBe(0)

    const restored = (await restoreWorld(backend, 'gen-a', id, undefined))!
    const fresh = buildWorld(4242, settings)
    expect(fresh.data.treePlan?.length, 'this world had trees on faces').toBeGreaterThan(fresh.data.trees.length)
    expect(fresh.data.treeOriginalSlots?.length).toBeGreaterThan(0)
    expect(restored.data.trees).toEqual(fresh.data.trees)
    expect(restored.data.treePlan).toEqual(fresh.data.treePlan)
    expect(restored.data.treeOriginalSlots).toEqual(fresh.data.treeOriginalSlots)
    // What the planners read: the planned trees and the ground they occupy.
    expect(plannedTrees(restored.data)).toEqual(plannedTrees(fresh.data))
    expect(forestOccupancy(restored.data)).toEqual(forestOccupancy(fresh.data))
    // And every other field of the world, optional ones included.
    expect(differences(world(restored), world(fresh))).toEqual([])
  }, 60_000)

  it("never mixes one world's ground with another world's far chunks when requests overlap", async () => {
    // Small stand-ins: what is held here is the store's bookkeeping, not world generation.
    const stand = (name: number) => ({
      data: { heights: new Float32Array([name]) }, seam: 0, ms: 0, realHoles: null,
      rtin: { ms: 0, chunks: [{ name }] },
    }) as unknown as BuiltWorld
    const from = (built: BuiltWorld | null) => built && [built.data.heights[0], (built.rtin as unknown as { chunks: { name: number }[] }).chunks[0].name]
    const backend = memoryBackend()
    await rememberBuiltWorld(backend, 'gen-a', 'world-1', LEVELS, stand(1))
    // The first request finds its world kept, and before it reads it a second request for
    // another world, at the same far chunk levels, builds and keeps its own.
    expect(await keptWorldMatches(backend, 'gen-a', 'world-1', LEVELS)).toBe(true)
    await rememberBuiltWorld(backend, 'gen-a', 'world-2', LEVELS, stand(2))
    // The first request gets nothing, and builds; it never gets ground 1 with chunks 2, nor world 2.
    expect(await readKeptWorld(backend, 'gen-a', 'world-1', LEVELS)).toBeNull()
    expect(await readKeptWorld(backend, 'gen-a', 'world-1', undefined)).toBeNull()
    expect(from(await readKeptWorld(backend, 'gen-a', 'world-2', LEVELS))).toEqual([2, 2])
  })

  it('asks a database that cannot be opened once, then misses at once and keeps nothing', async () => {
    // An IndexedDB whose open fails (`answers`) or never says anything, as private browsing does.
    const database = (answers: boolean) => {
      let opens = 0
      const idb = {
        open: () => {
          opens++
          const request: { onerror?: () => void; error: Error } = { error: new Error('denied') }
          if (answers) queueMicrotask(() => request.onerror?.())
          return request
        },
      } as unknown as IDBFactory
      return { backend: indexedDbBackend(idb, 10)!, opens: () => opens }
    }
    for (const answers of [true, false]) {
      const { backend, opens } = database(answers)
      // The first lookup is a miss: at once when the open fails, at the limit when it is silent.
      expect(await within(restoreWorld(backend, 'gen-a', 'w', undefined), 200)).toBeNull()
      expect(opens()).toBe(1)
      // Every later one is a miss with no second open and nothing to wait for: these have no
      // time limit of their own, so one that waited on a silent database would never return.
      expect(await restoreWorld(backend, 'gen-a', 'w', LEVELS)).toBeNull()
      expect(await rememberBuiltWorld(backend, 'gen-a', 'w', undefined, {} as BuiltWorld)).toBe(false)
      expect(opens()).toBe(1)
    }
  })

  it('takes the fingerprint only from a hashed worker file name', () => {
    expect(generationFingerprint('https://beta.mira.cc/assets/terrainWorker-B06Jb5to.js')).toBe('B06Jb5to')
    expect(generationFingerprint('https://mira.cc/v/26.12.1315/assets/terrainWorker-Qx_9-aZ1.js?x=1')).toBe('Qx_9-aZ1')
    // The development server: no hash, so nothing may be stored or restored.
    expect(generationFingerprint('http://127.0.0.1:5173/src/world/terrain/terrainWorker.ts?worker_file&type=module')).toBeNull()
    expect(generationFingerprint('')).toBeNull()
  })

  it('treats a store that fails or never answers as a miss', async () => {
    const failing: WorldBackend = {
      meta: () => Promise.reject(new Error('no database')),
      kept: () => Promise.reject(new Error('no database')),
      put: () => { throw new Error('full') },
      clear: () => Promise.reject(new Error('no database')),
    }
    expect(await restoreWorld(failing, 'gen-a', 'w', undefined)).toBeNull()
    expect(await rememberBuiltWorld(failing, 'gen-a', 'w', undefined, {} as BuiltWorld)).toBe(false)
    expect(await within(new Promise<BuiltWorld | null>(() => {}), 10)).toBeNull()
  })
})
