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
 *  - a copy kept in the store's first shape (one record, no small record beside it) being
 *    served or tripping the lookup, instead of being passed over and replaced.
 *
 * The store here keeps its records the way IndexedDB does, as a structured clone taken inside
 * put(). The real database is exercised in a browser by the reload probe on the issue.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { type TerrainSettings, currentTerrainSettings } from '../../src/world/terrain/settings'
import { buildWorld, builtWorldTransfers } from '../../src/world/terrain/builtWorld'
import { levelsDownTo } from '../../src/world/terrain/rtin/rtinMesh'
import {
  type BuiltWorld, type WorldBackend, type WorldMeta, generationFingerprint, rememberBuiltWorld, rememberWorld,
  restoreWorld, within, worldIdentity,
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
 * `worldReads` counts reads of the world itself. `first`: start with a world kept in the store's
 * first shape, which had no small record.
 */
function memoryBackend(first?: BuiltWorld): WorldBackend & { held(): BuiltWorld | undefined; worldReads(): number } {
  let meta: WorldMeta | undefined
  let built = first ? structuredClone(first) : undefined
  let reads = 0
  return {
    held: () => built,
    worldReads: () => reads,
    meta: async () => (meta ? { ...meta } : undefined),
    built: async () => { reads++; return built ? structuredClone(built) : undefined },
    put: (meta_, built_) => { built = structuredClone(built_); meta = { ...meta_ }; return Promise.resolve() },
    clear: async () => { meta = undefined; built = undefined },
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
    expect(await restoreWorld(backend, 'gen-a', id, undefined)).toBeNull()
    // None of those misses, nor one for other generation code, read the kept world itself.
    expect(backend.worldReads()).toBe(0)
    // The copy is still the last world: it is replaced by the next build, not thrown away here.
    expect(await restoreWorld(backend, 'gen-a', id, LEVELS)).not.toBeNull()
    expect(backend.worldReads()).toBe(1)
    expect(await restoreWorld(backend, 'gen-b', id, LEVELS)).toBeNull()
    expect(backend.worldReads()).toBe(1)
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
      built: () => Promise.reject(new Error('no database')),
      put: () => { throw new Error('full') },
      clear: () => Promise.reject(new Error('no database')),
    }
    expect(await restoreWorld(failing, 'gen-a', 'w', undefined)).toBeNull()
    expect(await rememberBuiltWorld(failing, 'gen-a', 'w', undefined, {} as BuiltWorld)).toBe(false)
    expect(await within(new Promise<BuiltWorld | null>(() => {}), 10)).toBeNull()
  })
})
