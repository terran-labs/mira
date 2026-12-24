/**
 * Generates a world's terrain off the main thread: 100 ms on a fast desktop, several times
 * that on a phone, which would otherwise be one frozen frame while entering a world.
 * Generation is pure (a seed and settings in, arrays out), so the result is the same as the
 * main thread's. One request at a time, answered with the arrays transferred.
 */
import '../../core/clientDefaults'
import type { ParamValue } from '../../../shared/params'
import { paintPlanetMap } from '../planetMap'
import type { TerrainSettings } from './settings'
import { buildRtinChunks } from './rtin/rtinMesh'
import { type RtinRequest, rtinTransfers } from './rtin/rtinWorkerClient'
import { buildWorld, builtWorldTransfers } from './builtWorld'
import { type BuiltWorld, type WorldBackend, RESTORE_WAIT_MS, STORE_STAGE, generationFingerprint, indexedDbBackend, keptWorldMatches, readKeptWorld, rememberBuiltWorld, within, worldIdentity } from './worldStore'

interface PlanetMapRequest {
  kind: 'planetMap'
  key: string
  id: string
  seed: number
  width: number
  height: number
  overrides?: Record<string, ParamValue>
  /** Also paint the half-size ground height (planetMap.ts PlanetRelief, #747). */
  relief?: boolean
}

/** `rtinLevels`: also build the far RTIN chunks at these levels from the new heights (#762). */
/** `remember`: keep this world on the device and answer from the kept copy when it is the same world (#872). */
interface Request { kind?: undefined; key: string; seed: number; settings: TerrainSettings; rtinLevels?: number[]; remember?: boolean }
let store: WorldBackend | null | undefined
const scope = self as unknown as { location?: { href: string }; onmessage: ((event: MessageEvent<Request | RtinRequest | PlanetMapRequest>) => void) | null; postMessage(message: unknown, transfer?: Transferable[]): void }
scope.onmessage = event => {
  if (!event.data) return
  // Planet maps painted off the main thread for the lobby galaxy (#476: shares the terrain worker bundle).
  if (event.data.kind === 'planetMap') {
    const { key, id, seed, width, height, overrides, relief } = event.data
    try {
      const map = paintPlanetMap(id, seed, width, height, overrides, undefined, relief === true)
      const transfer: Transferable[] = [map.data.buffer]
      if (map.relief) transfer.push(map.relief.data.buffer)
      scope.postMessage({ key, width: map.width, height: map.height, site: map.site, data: map.data, ...(map.relief ? { relief: map.relief } : {}) }, transfer)
    } catch (error) {
      scope.postMessage({ key, error: String(error) })
    }
    return
  }
  // A world's far RTIN chunks (#762, rtin/rtinWorkerClient.ts): heights in, meshes out.
  if (event.data.kind === 'rtin') {
    const r = event.data
    try {
      const rtin = buildRtinChunks(r, r.levels, r.holes)
      scope.postMessage({ key: r.key, rtin }, rtinTransfers(rtin))
    } catch (error) {
      scope.postMessage({ key: r.key, error: String(error) })
    }
    return
  }
  const { key, seed, settings, rtinLevels, remember } = event.data
  // Remember the last world (#872, worldStore.ts): only when asked, and only where this worker's
  // own file name carries the hash of the generation code that a stored world is checked against.
  const gen = remember ? generationFingerprint(String(scope.location?.href ?? '')) : null
  const backend = gen ? (store ??= indexedDbBackend()) : null
  const world = worldIdentity(seed, settings)
  const send = (built: BuiltWorld, restored: boolean) => {
    scope.postMessage({ key, ...built, ...(restored ? { restored: true } : {}) }, builtWorldTransfers(built))
  }
  // `keep`: false only when the kept copy is already this world and was merely slow to read.
  const build = (keep = true) => {
    try {
      const built = buildWorld(seed, settings, rtinLevels, stage => scope.postMessage({ key, progress: stage }))
      // Copied into the database inside this call, before the buffers leave for the page; a world
      // whose far chunks failed is not kept. The write itself finishes after the answer.
      if (keep && backend && gen && (built.rtin || !rtinLevels?.length)) void rememberBuiltWorld(backend, gen, world, rtinLevels, built)
      send(built, false)
    } catch (error) {
      scope.postMessage({ key, error: String(error) })
    }
  }
  if (!backend || !gen) { build(); return }
  // The page judges a silent worker broken (terrainWorkerClient.ts, WORKER_TIMEOUT_MS), so the
  // lookup reports when it starts, between its two steps and when it settles: neither step is
  // charged against the first build stage's silence. One limit, RESTORE_WAIT_MS, covers both.
  const start = performance.now()
  const report = () => scope.postMessage({ key, progress: STORE_STAGE })
  report()
  void within(keptWorldMatches(backend, gen, world, rtinLevels).then(match => match || null), RESTORE_WAIT_MS).then(match => {
    report()
    // Another world, other generation code, nothing kept, or no answer in time: build and keep.
    if (!match) { build(); return }
    // The small record matched: only now is the kept world itself read, with its far chunks
    // only if this request asked for them (the first world of a visit does not, #866). Another
    // request may have kept a different world since, so the read checks the small record again.
    const read = readKeptWorld(backend, gen, world, rtinLevels)
    let answered = false
    void read.then(() => { answered = true })
    void within(read, Math.max(0, RESTORE_WAIT_MS - (performance.now() - start))).then(found => {
      report()
      // A read that ran out of time leaves a good copy in place: build without writing the same
      // world again. A read that answered with nothing usable is replaced by this build.
      if (!found) { build(answered); return }
      try { send({ ...found, ms: performance.now() - start }, true) } catch { build() }
    })
  })
}
