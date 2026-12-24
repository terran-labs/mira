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
 *  2. the far chunk levels that were built with it;
 *  3. the generation fingerprint: the content hash the build puts in the terrain worker's own
 *     file name (assets/terrainWorker-<hash>.js). That file holds all of world generation, so
 *     any change to any line of it changes the hash, with nobody having to remember to raise a
 *     version number. A release that leaves generation alone keeps the stored world.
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

/** The one stored record: a world and everything that must match before it is used. */
export interface StoredWorld {
  id: 'last'
  gen: string
  world: string
  levels: string
  built: BuiltWorld
}

/** Where the record is kept. IndexedDB in the game; a map in the tests. */
export interface WorldBackend {
  get(): Promise<StoredWorld | undefined>
  /** Must copy the record before it returns: the caller transfers its buffers away next. */
  put(record: StoredWorld): Promise<void>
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
 * The stored world, if it is this world made by this generation code. A copy from other
 * generation code is deleted here. Never rejects.
 */
export async function restoreWorld(backend: WorldBackend, gen: string, world: string, levels: readonly number[] | undefined): Promise<BuiltWorld | null> {
  try {
    const record = await backend.get()
    if (!record) return null
    if (record.gen !== gen) { await backend.clear(); return null }
    if (record.world !== world || record.levels !== levelsIdentity(levels) || !record.built?.data?.heights) return null
    return record.built
  } catch {
    return null
  }
}

/** Keep this world in place of whichever was kept before. Never rejects; resolves once written. */
export async function rememberBuiltWorld(backend: WorldBackend, gen: string, world: string, levels: readonly number[] | undefined, built: BuiltWorld): Promise<boolean> {
  try {
    await backend.put({ id: 'last', gen, world, levels: levelsIdentity(levels), built })
    return true
  } catch {
    return false
  }
}

/** How long a lookup may take before the world is simply generated. */
export const RESTORE_WAIT_MS = 1500

function openDb(idb: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = idb.open(DB, 1)
    open.onupgradeneeded = () => { open.result.createObjectStore(STORE, { keyPath: 'id' }) }
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => reject(open.error)
    open.onblocked = () => reject(new Error('blocked'))
  })
}

/** The IndexedDB backend, or null where there is no IndexedDB. */
export function indexedDbBackend(idb: IDBFactory | undefined = (globalThis as { indexedDB?: IDBFactory }).indexedDB): WorldBackend | null {
  if (!idb) return null
  // The open database. A lookup opens it; a write needs it already open, because the write has
  // to copy the world before this function returns and opening is not immediate. Every write
  // follows a lookup for the same request, so it is.
  let handle: IDBDatabase | null = null
  const run = <T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    if (!handle) return Promise.reject(new Error('not open'))
    const open = handle
    return new Promise<T>((resolve, reject) => {
      // Relaxed: a copy lost to a crash is only a rebuild.
      const tx = open.transaction(STORE, mode, { durability: 'relaxed' })
      // IndexedDB copies the value inside this call, before it returns.
      const request = act(tx.objectStore(STORE))
      if (mode === 'readonly') request.onsuccess = () => resolve(request.result)
      else tx.oncomplete = () => resolve(request.result)
      tx.onerror = () => reject(tx.error ?? request.error)
      tx.onabort = () => reject(tx.error ?? new Error('aborted'))
    })
  }
  return {
    get: async () => {
      if (!handle) {
        const opened = await openDb(idb)
        // The page deleting the database (the setting turned off) must not wait on this worker.
        opened.onversionchange = () => { opened.close(); if (handle === opened) handle = null }
        handle = opened
      }
      return run<StoredWorld | undefined>('readonly', store => store.get('last'))
    },
    put: record => run('readwrite', store => store.put(record)).then(() => undefined),
    clear: () => run('readwrite', store => store.clear()),
  }
}

/** `work`, or null if it has not answered in `ms`. */
export function within<T>(work: Promise<T | null>, ms: number): Promise<T | null> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), ms)
    void work.then(value => { clearTimeout(timer); resolve(value) }, () => { clearTimeout(timer); resolve(null) })
  })
}
