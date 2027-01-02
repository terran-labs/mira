/**
 * Generates a world's terrain off the main thread: 100 ms on a fast desktop, several times
 * that on a phone, which would otherwise be one frozen frame while entering a world.
 * Generation is pure (a seed and settings in, arrays out), so the result is the same as the
 * main thread's. One request at a time, answered with the arrays transferred. A world's caves follow
 * its ground (#904).
 */
import { archOnPlanet, type ArchSeat } from '../arch/archGround'
import type { SculptStamp } from './sculpt'
import type { KeepOut, ScatterStamp } from './scatter'
import { parsePaths, hasPaths, type PathTuning } from './playerPaths'
import '../../core/clientDefaults'
import type { FarWorldRequest } from '../arch/farWorldJob'
import type { LabTerrainRequest } from '../../dev/theLab/planetWorkerClient'
import type { ParamValue } from '../../../shared/params'
import { paintPlanetMap } from '../planetMap'
import { generateTerrain } from './generate'
import { sealSeam } from './sampler'
import type { TerrainSettings } from './settings'
import type { FireArrival } from './fireFlora/layout'
import { buildRtinChunks } from './rtin/rtinMesh'
import { type RtinRequest, rtinTransfers } from './rtin/rtinWorkerClient'
import { insetHoleCells } from './terrainInsets'
import { type CaveFull, CaveJob, type CavesFromPage, type CavesOver, keepForCaves } from './caves/caveWorkerJob'
import { applyRealHoleOpenings, realHoleTransfers, serializeRealHoleState } from './caves/realHoles'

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
  /** Its landing, when another map of the same world has it: finding it generates the whole world (#1477). */
  site?: [number, number, number]
  /** Of the small ground it is painted from; planetMap.ts MAP_RESOLUTION without it. */
  resolution?: number
}

/**
 * `rtinLevels`: also build the far RTIN chunks at these levels from the new heights (#762).
 * `caves`: also mesh the caves, once the ground is sent, under this number (caves/caveWorkerJob.ts, #904).
 * The rest is what a player made by hand (#542); `made`: send the unshaped world too.
 */
interface Request { kind?: undefined; flight?: boolean; key: string; seed: number; settings: TerrainSettings; arrivalSea?: number; rtinLevels?: number[]; caves?: number; sculpt?: SculptStamp[]; paths?: unknown; pathTuning?: PathTuning; scatter?: ScatterStamp[]; scatterKeepOut?: KeepOut[]; made?: boolean; arch?: ArchSeat }
const scope = self as unknown as { onmessage: ((event: MessageEvent<Request | LabTerrainRequest | FarWorldRequest | RtinRequest | PlanetMapRequest | CavesFromPage | CavesOver | CaveFull>) => void) | null; postMessage(message: unknown, transfer?: Transferable[]): void }
const caveJob = new CaveJob((message, transfer) => scope.postMessage(message, transfer))
scope.onmessage = async event => {
  if (!event.data) return
  // The world seen through a world arch (#993): its code is a file of its own, loaded at the first request.
  if (event.data.kind === 'farWorld') {
    const request = event.data
    void import('../arch/farWorldJob')
      .then(({ answerFarWorld }) => answerFarWorld(request, (message, transfer) => scope.postMessage(message, transfer)))
      .catch(error => scope.postMessage({ id: request.id, error: String(error) }))
    return
  }
  if (event.data.kind === 'labTerrain') {
    const { request } = event.data
    void import('../../dev/theLab/planetWorker')
      .then(({ buildLabTerrain }) => buildLabTerrain(request))
      .catch(error => scope.postMessage({ ...('id' in request && { id: request.id }), error: String(error) }))
    return
  }
  if (event.data.kind === 'cavesFromPage') { caveJob.fromPage(event.data); return }
  if (event.data.kind === 'cavesOver') { caveJob.end(event.data.caves); return }
  if (event.data.kind === 'caveFull') { caveJob.full(event.data.caves, event.data.index, event.data.hall); return }
  // Planet maps painted off the main thread for the lobby galaxy (#476: shares the terrain worker bundle) and for the sky (skyPlanetAtlas.ts).
  if (event.data.kind === 'planetMap') {
    const { key, id, seed, width, height, overrides, relief, resolution } = event.data
    try {
      const map = paintPlanetMap(id, seed, width, height, overrides, resolution, relief === true)
      const transfer: Transferable[] = [map.data.buffer]
      if (map.relief) transfer.push(map.relief.data.buffer)
      scope.postMessage({ key, width: map.width, height: map.height, site: event.data.site ?? map.site, data: map.data, ...(map.relief ? { relief: map.relief } : {}) }, transfer)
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
  const { key, seed, settings, rtinLevels, caves, sculpt, pathTuning, scatter, scatterKeepOut, arch } = event.data
  const paths = parsePaths(event.data.paths)
  // Another world is wanted: the caves of the last one are not.
  caveJob.end()
  try {
    const start = performance.now()
    // A word after every stage, so a slow phone still at work is not taken for a silent worker (#840).
    const working = (stage: string) => scope.postMessage({ key, progress: stage })
    // The first word before any work: this worker runs (firstWorld.ts).
    working('started')
    const traffic = event.data.arrivalSea === undefined ? undefined : await import('../riftTraffic/plan')
    const sea = event.data.arrivalSea
    const data = generateTerrain(seed, settings, { onPass: working, ...(traffic && sea !== undefined ? { last: { key: `rift ${sea}`, run: planet => traffic.layRift(planet, sea, working) } } : {}), ...(sculpt?.length ? { sculpt } : {}), ...(hasPaths(paths) ? { paths, pathTuning } : {}), ...(scatter?.length ? { scatter } : {}), ...(scatterKeepOut?.length ? { scatterKeepOut } : {}), made: event.data.made === true, ...(arch ? { arch: archOnPlanet(arch) } : {}) })
    // The unshaped world gets the same last touches as the shaped one, and goes with it.
    if (data.made) { sealSeam(data.made); applyRealHoleOpenings(data.made) }
    const seam = sealSeam(data)
    const holeState = applyRealHoleOpenings(data)
    const realHoles = holeState ? serializeRealHoleState(holeState) : null
    const ms = performance.now() - start
    // The far chunks in the same job, before the heights are transferred away: the world arrives with
    // them, so entry never waits on a second request (#762, RtinTerrain.offer). A failure here costs
    // only the chunks: the main thread asks again.
    let rtin = null
    working('openings')
    if (rtinLevels?.length) {
      try { rtin = buildRtinChunks(data, rtinLevels, insetHoleCells(data)) } catch (error) { console.warn('Far terrain build failed in the worker', error) }
    }
    // Only a dive has time to spare here. Boot, a stroke and a crossing need the
    // heights immediately. An unavailable planner leaves the normal page search intact.
    let fireArrival: FireArrival | undefined
    if (event.data.flight && data.fireRegions) {
      working('Fire sites')
      try {
        const { planFireArrival } = await import('./fireFlora/layout')
        fireArrival = planFireArrival(data)
      } catch (error) { console.warn('Preparing Fire sites failed. Planning on arrival.', error) }
    }
    const transfer: Transferable[] = []
    for (const world of data.made ? [data, data.made] : [data]) {
      transfer.push(world.heights.buffer, world.volcanic.buffer, world.roadDist.buffer, world.trees.buffer)
      if (world.treeOriginalSlots) transfer.push(world.treeOriginalSlots.buffer)
      if (world.treePlan) transfer.push(world.treePlan.buffer)
      if (world.fireFissures) transfer.push(world.fireFissures.field.buffer)
    }
    if (realHoles) transfer.push(...realHoleTransfers(realHoles))
    if (rtin) transfer.push(...rtinTransfers(rtin))
    const forCaves = caves !== undefined && data.caverns?.length ? keepForCaves(data) : null
    scope.postMessage({ key, data, seam, ms, rtin, realHoles, ...(fireArrival && { fireArrival }) }, transfer)
    if (forCaves) caveJob.start(caves!, key, forCaves)
  } catch (error) {
    scope.postMessage({ key, error: String(error) })
  }
}
