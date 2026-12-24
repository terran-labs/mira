/**
 * Remember the last world (#872, an experiment, off by default): the terrain worker keeps the
 * one world it built last on the device and hands it back when the same world is asked for
 * again, so a reload or a return visit does not build it a second time.
 *
 * What a stored world must never do is serve ground the code no longer makes. On 23 December
 * 2026 a river bank change (#816) moved the ground of worlds whose seed and settings had not
 * changed at all; a store keyed on those alone would have gone on serving the old ground, on
 * one player's device only. So a stored world is used only when three things all match:
 *
 *  1. the world: its seed and every terrain setting, compared as text;
 *  2. the far chunk levels that were built with it, when far chunks are asked for. The first
 *     world of a visit asks for the ground only (bootTerrain.ts, #866) and is answered from any
 *     kept copy of the same world, whatever chunks that copy holds; the ground does not depend
 *     on them. The chunks are kept in a record of their own and read only for a request that
 *     asks for those same levels (a world entered from the lobby, ProceduralTerrain.prepare);
 *  3. the generation fingerprint: the content hash the build puts in the terrain worker's own
 *     file name (assets/terrainWorker-<hash>.js). That file holds all of world generation, so
 *     any change to any line of it changes the hash, with nobody having to remember to raise a
 *     version number. A release that leaves generation alone keeps the stored world.
 *
 * Those three are kept in a small record of their own, beside the world. A lookup reads the
 * small record first and reads the world (11 to 14 MB) only when all three match, so asking for
 * a different world never pays to read one it will not use.
 *
 * A copy made by other generation code is deleted when it is found, not merely passed over.
 * Where the worker has no hash in its name (the development server), nothing is stored or
 * restored at all. Every failure (no IndexedDB, private browsing, a full disk, a slow or
 * blocked database) is a miss: the world is generated as before.
 *
 * It runs in the worker, so neither reading a stored world nor copying one into the database
 * costs the page a frame.
 */
import { defineParam, params } from '../../../shared/params'
import { localStore } from '../../core/safeStorage'
import type { TerrainData } from './generate'
import type { RtinBuild } from './rtin/rtinMesh'
import type { SerializedRealHoleState } from './caves/realHoles'

/**
 * 1 keeps the last world on the device (read by the page, sent with each request; the worker's
 * own copy of this parameter is never read). The same default on every channel (#680).
 */
export const rememberWorld = defineParam({
  id: 'terrain.rememberWorld', label: 'Remember the last world on this device (experiment)', group: 'Terrain', scope: 'client',
  default: 0, min: 0, max: 1, step: 1,
})

const DB = 'mira-world', STORE = 'world'

/** Drop whatever world is kept on this device. */
export function forgetWorld(idb: IDBFactory | undefined = (globalThis as { indexedDB?: IDBFactory }).indexedDB): void {
  try { idb?.deleteDatabase(DB) } catch { /* Nothing was kept. */ }
}

/**
 * The choice outlives the visit, because the first world of a reload is asked for before any
 * panel exists to turn it on (bootTerrain.ts). Turning it off drops the kept world at once.
 * Page only: the worker has no such storage and is told with each request.
 */
export const REMEMBER_KEY = 'mira.world.remember'
if (typeof window !== 'undefined') {
  try { if (localStore()?.getItem(REMEMBER_KEY) === '1') params.set(rememberWorld.def.id, 1) } catch { /* Off for this visit. */ }
  params.onChange((id, value) => {
    if (id !== rememberWorld.def.id) return
    const on = Number(value) > 0.5
    try { if (on) localStore()?.setItem(REMEMBER_KEY, '1'); else localStore()?.removeItem(REMEMBER_KEY) } catch { /* Kept for this visit only. */ }
    if (!on) forgetWorld()
  })
}

/** Exactly what the worker answers a world request with, before its key is added. */
export interface BuiltWorld {
  data: TerrainData
  seam: number
  ms: number
  rtin: RtinBuild | null
  realHoles: SerializedRealHoleState | null
}

/** The small record: everything that must match before the kept world is read at all. */
export interface WorldMeta {
  gen: string
  world: string
  levels: string
}

/** What one read of the store found: the small record with the ground and far chunks it describes. */
export interface KeptWorld {
  meta?: WorldMeta
  /** The ground, its `rtin` null. */
  built?: BuiltWorld
  /** The far chunks, when they were asked for. */
  rtin?: RtinBuild
}

/**
 * Where the records are kept. IndexedDB in the game; a map in the tests.
 * The small record, the ground and its far chunks are written and cleared together.
 */
export interface WorldBackend {
  /** The small record alone: cheap, and all a miss ever reads. */
  meta(): Promise<WorldMeta | undefined>
  /**
   * The small record, the ground and (when `withChunks`) the far chunks, as they stood at one
   * moment: a write between them must be impossible, or one world's ground could come back
   * with another's far chunks. Costly (megabytes): call it only after `meta` has matched.
   */
  kept(withChunks: boolean): Promise<KeptWorld>
  /** Must copy the world before it returns: the caller transfers its buffers away next. */
  put(meta: WorldMeta, built: BuiltWorld): Promise<void>
  clear(): Promise<void>
}

/**
 * The generation fingerprint from the worker's own address, or null when the address carries no
 * content hash (the development server), in which case nothing may be stored.
 */
export function generationFingerprint(href: string): string | null {
  const m = /\/terrainWorker-([A-Za-z0-9_-]{6,})\.js(?:[?#]|$)/.exec(href)
  return m ? m[1] : null
}

/** A world's identity in the store, from the request's own seed and settings. */
export function worldIdentity(seed: number, settings: unknown): string { return `${seed | 0}:${JSON.stringify(settings)}` }
const levelsIdentity = (levels: readonly number[] | undefined) => JSON.stringify(levels ?? [])

/**
 * Whether a small record describes this world. A request for the ground only is served by any
 * copy of the world; one that asks for far chunks needs the copy's chunks to be at those levels.
 */
const describes = (meta: WorldMeta, gen: string, world: string, levels: readonly number[] | undefined) =>
  meta.gen === gen && meta.world === world && (!levels?.length || meta.levels === levelsIdentity(levels))

/**
 * Whether the kept world is this world made by this generation code, from the small record
 * alone: the world itself is not read. A copy from other generation code is deleted here.
 * No small record is a miss, which is also how a copy kept in the first shape of this store
 * (one record holding everything) is treated: never read, and replaced by the next build.
 * Never rejects.
 */
export async function keptWorldMatches(backend: WorldBackend, gen: string, world: string, levels: readonly number[] | undefined): Promise<boolean> {
  try {
    const meta = await backend.meta()
    if (!meta) return false
    if (meta.gen !== gen) { await backend.clear(); return false }
    return describes(meta, gen, world, levels)
  } catch {
    return false
  }
}

/**
 * The kept world: its ground, and its far chunks only when `levels` asks for any. Run after
 * `keptWorldMatches`, but it does not trust that answer: another request may have built and
 * kept a different world since. The small record is read again together with the ground and
 * the chunks, and all three are refused unless it still describes this world. Never rejects.
 */
export async function readKeptWorld(backend: WorldBackend, gen: string, world: string, levels: readonly number[] | undefined): Promise<BuiltWorld | null> {
  try {
    const wantChunks = !!levels?.length
    const { meta, built, rtin } = await backend.kept(wantChunks)
    if (!meta || !describes(meta, gen, world, levels) || !built?.data?.heights) return null
    if (!wantChunks) return { ...built, rtin: null }
    return rtin ? { ...built, rtin } : null
  } catch {
    return null
  }
}

/**
 * The stored world, if it is this world made by this generation code: the two steps above in
 * order. The worker runs them itself so that it can report between them. Never rejects.
 */
export async function restoreWorld(backend: WorldBackend, gen: string, world: string, levels: readonly number[] | undefined): Promise<BuiltWorld | null> {
  return (await keptWorldMatches(backend, gen, world, levels)) ? readKeptWorld(backend, gen, world, levels) : null
}

/** Keep this world in place of whichever was kept before. Never rejects; resolves once written. */
export async function rememberBuiltWorld(backend: WorldBackend, gen: string, world: string, levels: readonly number[] | undefined, built: BuiltWorld): Promise<boolean> {
  try {
    await backend.put({ gen, world, levels: levelsIdentity(levels) }, built)
    return true
  } catch {
    return false
  }
}

/**
 * How long a lookup may take, from the request arriving to the kept world being in hand, before
 * the world is simply generated. It covers both steps: opening the database and reading the
 * small record, then reading the ground and any far chunks. This is the one place to retune it.
 *
 * Not yet measured on a phone. What a measurement must give, on the reference phone at its
 * sustained clocks, for a kept world with far chunks: the time to open the database and read the
 * small record, the time to read the ground, and the time to read the far chunks. Set this
 * comfortably above their sum. If the sum is close to what a build costs there, the feature does not pay on that device. Keep it
 * well under the page's silence allowance (WORKER_TIMEOUT_MS in terrainWorkerClient.ts); the
 * worker reports at the start, between the two steps and at the end, so each step is measured
 * against that allowance on its own.
 *
 * It is also how long the database may take to open before it is taken as unavailable
 * (indexedDbBackend), so a slow first open on a phone is the third thing to measure.
 */
export const RESTORE_WAIT_MS = 1500

/** The stage name the worker reports while it looks for a kept world. */
export const STORE_STAGE = 'store'

/** The record keys. `last` was the only record in the store's first shape. */
const META_KEY = 'meta', BUILT_KEY = 'last', CHUNKS_KEY = 'rtin'

function openDb(idb: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = idb.open(DB, 1)
    open.onupgradeneeded = () => { open.result.createObjectStore(STORE, { keyPath: 'id' }) }
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => reject(open.error)
    open.onblocked = () => reject(new Error('blocked'))
  })
}

/**
 * The IndexedDB backend, or null where there is no IndexedDB.
 * `openWaitMs`: how long the database may take to open before it is taken as unavailable.
 *
 * A database that cannot be opened (private browsing, blocked storage) must cost one lookup, not
 * every lookup. An open that fails is never tried again by this worker. One that has not
 * answered in `openWaitMs` is taken as unavailable from then on, and is not asked a second time;
 * should it answer after all, the database is used from that moment. While it is unavailable
 * every lookup is a miss at once and every write is skipped.
 */
export function indexedDbBackend(idb: IDBFactory | undefined = (globalThis as { indexedDB?: IDBFactory }).indexedDB, openWaitMs = RESTORE_WAIT_MS): WorldBackend | null {
  if (!idb) return null
  // The open database. A lookup opens it; a write needs it already open, because the write has
  // to copy the world before this function returns and opening is not immediate. Every write
  // follows a lookup for the same request, so it is, unless opening itself outlasted the wait:
  // that world is then not kept.
  let handle: IDBDatabase | null = null
  let opening: Promise<void> | null = null
  let unavailable = false
  const opened = async (): Promise<void> => {
    if (handle) return
    if (unavailable) throw new Error('unavailable')
    if (!opening) {
      const slow = setTimeout(() => { if (!handle) unavailable = true }, openWaitMs)
      opening = openDb(idb).then(db => {
        clearTimeout(slow)
        // The page deleting the database (the setting turned off) must not wait on this worker.
        db.onversionchange = () => { db.close(); if (handle === db) handle = null }
        handle = db
        opening = null
        unavailable = false
      }, () => {
        clearTimeout(slow)
        // Left as the settled open, so nothing here ever opens again.
        unavailable = true
      })
    }
    await opening
    if (!handle) throw new Error('unavailable')
  }
  /** One transaction; resolves with what `act` returns once its requests are done. */
  const run = <T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => () => T): Promise<T> => {
    if (!handle) return Promise.reject(new Error('not open'))
    const open = handle
    return new Promise<T>((resolve, reject) => {
      // Relaxed: a copy lost to a crash is only a rebuild.
      const tx = open.transaction(STORE, mode, { durability: 'relaxed' })
      // IndexedDB copies a written value inside this call, before it returns.
      const result = act(tx.objectStore(STORE))
      tx.oncomplete = () => resolve(result())
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error ?? new Error('aborted'))
    })
  }
  /** Anything that is not a whole small record is no record. */
  const metaOf = (record: Partial<WorldMeta> | undefined): WorldMeta | undefined =>
    record && typeof record.gen === 'string' && typeof record.world === 'string' && typeof record.levels === 'string'
      ? { gen: record.gen, world: record.world, levels: record.levels } : undefined
  return {
    meta: async () => {
      await opened()
      return run('readonly', store => { const meta = store.get(META_KEY); return () => metaOf(meta.result) })
    },
    // One read-only transaction for all three: no write can land between them.
    kept: async withChunks => {
      await opened()
      return run('readonly', store => {
        const meta = store.get(META_KEY), ground = store.get(BUILT_KEY), chunks = withChunks ? store.get(CHUNKS_KEY) : null
        return (): KeptWorld => {
          const built = (ground.result as { built?: BuiltWorld } | undefined)?.built
          return {
            meta: metaOf(meta.result),
            built: built ? { ...built, rtin: null } : undefined,
            rtin: (chunks?.result as { rtin?: RtinBuild } | undefined)?.rtin,
          }
        }
      })
    },
    // All records in one transaction, so the small record never describes another world. The
    // small record is removed first: were the write cut short, no small record is a miss.
    put: (meta, built) => run('readwrite', store => {
      store.delete(META_KEY)
      store.put({ id: BUILT_KEY, built: { ...built, rtin: null } })
      if (built.rtin) store.put({ id: CHUNKS_KEY, rtin: built.rtin }); else store.delete(CHUNKS_KEY)
      store.put({ id: META_KEY, ...meta })
      return () => undefined
    }),
    clear: () => run('readwrite', store => { store.clear(); return () => undefined }),
  }
}

/** `work`, or null if it has not answered in `ms`. */
export function within<T>(work: Promise<T | null>, ms: number): Promise<T | null> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), ms)
    void work.then(value => { clearTimeout(timer); resolve(value) }, () => { clearTimeout(timer); resolve(null) })
  })
}
