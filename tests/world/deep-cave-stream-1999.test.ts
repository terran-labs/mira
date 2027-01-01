/**
 * How a great cave comes and what of it is drawn (#1999). What a player would meet if this broke: a frozen second each time the
 * page meshed it, a car that falls where the rock has not come, or a phone that draws a whole cave under the ground it drives on.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { createWorld, initPhysics } from '../../src/core/physics'
import { qualityProfile } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { updateCurve } from '../../src/world/curve'
import { WorkerCaves } from '../../src/world/terrain/caves/caveWorkerClient'
import { CaveJob, keepForCaves, type CaveFull, type CavesFromPage } from '../../src/world/terrain/caves/caveWorkerJob'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { type CavernPlacement, FLOOR_LIFT, floorAt } from '../../src/world/terrain/caves/cavernShape'
import { RockPart } from '../../src/world/terrain/caves/deep/rockParts'
import { applyRealHoleOpenings, terrainSurfaceAt } from '../../src/world/terrain/caves/realHoles'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { type TerrainData, generateTerrain } from '../../src/world/terrain/generate'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import type { TerrainWorkerLike } from '../../src/world/terrain/terrainWorkerClient'

beforeAll(initPhysics)

/** The cave worker's own job, behind a port that answers in a later turn. */
class Port implements TerrainWorkerLike {
  private readonly hear = new Set<(event: Event) => void>()
  readonly job = new CaveJob(data => setTimeout(() => { for (const f of this.hear) f({ data } as MessageEvent) }))
  addEventListener(type: string, f: (event: Event) => void) { if (type === 'message') this.hear.add(f) }
  removeEventListener(_type: string, f: (event: Event) => void) { this.hear.delete(f) }
  postMessage(message: unknown) {
    const m = structuredClone(message) as CaveFull | CavesFromPage | { kind: 'cavesOver' }
    setTimeout(() => { if (m.kind === 'caveFull') this.job.full(m.caves, m.index, m.hall, m.phone); else if (m.kind === 'cavesFromPage') this.job.fromPage(m) })
  }
}

let trial: TerrainData | undefined
function world(): { data: TerrainData; c: CavernPlacement } {
  if (!trial) {
    applyPlanet('volcanic', 255104, { nameSeed: 1 })
    trial = generateTerrain(255104, { ...currentTerrainSettings(), caves: 1, landlocked: 1, deepCave: 1 })
    sealSeam(trial)
    applyRealHoleOpenings(trial)
    trial.caverns = trial.caverns!.filter(k => k.deep)
  }
  return { data: trial, c: trial.caverns![0] }
}

interface Stand { caves: Caverns; camera: THREE.PerspectiveCamera; at(s: number, t: number): [number, number]; land(s: number, t: number): number; until(done: () => boolean, s: number, t: number, y: number): Promise<number> }
async function stand(phone: boolean, worker: (data: TerrainData) => WorkerCaves | null, run: (w: Stand) => Promise<void>): Promise<void> {
  const { data, c } = world(), was = qualityProfile.value
  params.set(qualityProfile.def.id, phone ? 1 : 2)
  const camera = new THREE.PerspectiveCamera(75, 19.5 / 9, 0.1, 3000), physics = createWorld(9.81)
  const look = createTerrainMaterial(), rock = createCaveRock(look), clip = new THREE.MeshStandardNodeMaterial()
  const caves = new Caverns(new THREE.Scene(), physics, new HeightSampler(data), camera, look, rock, true, true, () => clip, true)
  caves.fromWorker = worker(data)
  const at = (s: number, t: number): [number, number] => [c.x + s * c.dirX - t * c.dirZ, c.z + s * c.dirZ + t * c.dirX]
  try {
    for (const _ of caves.rebuildSteps()) { /* as the terrain does, a piece at a time */ }
    await run({
      caves, camera, at, land: (s, t) => terrainSurfaceAt(data, ...at(s, t)),
      async until(done, s, t, y) {
        for (let n = 0; n < 4000; n++) {
          if (done()) return n
          caves.update(1 / 60)
          caves.syncColliders(...at(s, t), [], y)
          await new Promise(next => setTimeout(next))
        }
        throw new Error('the cave never came')
      },
    })
  } finally {
    caves.dispose(); physics.free(); clip.dispose(); rock.dispose(); look.dispose()
    params.set(qualityProfile.def.id, was)
  }
}
const begun = (data: TerrainData) => { const port = new Port(), caves = new WorkerCaves(port, 7, data); port.job.start(7, 'trial', keepForCaves(data)); return caves }

describe('a great cave', () => {
  it('is meshed by the worker alone, for a driver over it, one at its mouth and a page that reloads', async () => {
    for (const worker of [begun, (data: TerrainData) => WorkerCaves.forGround(new Port(), data)]) await stand(false, worker, async w => {
      const over = w.land(150, 20) + 1
      await w.until(() => w.caves.stats.count === 1, 150, 20, over)
      await w.until(() => w.caves.nearBuiltCount === 1, 150, 20, over)
      expect(w.caves.stats.onPage ?? 0).toBe(0)
    })
  }, 60_000)

  it('carries a vehicle at its mouth from the step its rock has come, before the full detail', async () => {
    await stand(false, begun, async w => {
      const { c } = world()
      await w.until(() => w.caves.stats.count === 1, -400, 0, c.y + 1)
      w.caves.syncColliders(...w.at(20, 0), [], floorAt(c, 20, 0) + FLOOR_LIFT + 1)
      expect(w.caves.solidCaves).toBe(1)
      expect(w.caves.nearBuiltCount).toBe(0)
      expect(w.caves.stats.onPage ?? 0).toBe(0)
    })
  }, 60_000)

  it('never changes the ground under a vehicle on the edge of its ledge: the finer rock waits until it has gone on', async () => {
    await stand(false, begun, async w => {
      const { c } = world(), floor = (s: number, t: number) => floorAt(c, s, t) + FLOOR_LIFT + 1, ledge = c.deep!.ledges[0]
      await w.until(() => w.caves.stats.count === 1, -400, 0, c.y + 1)
      const s = ledge.s, t = ledge.t + ledge.wide - 1
      for (let n = 0; n < 600; n++) { w.caves.update(1 / 60); w.caves.syncColliders(...w.at(s, t), [], floor(s, t)); await new Promise(next => setTimeout(next)) }
      expect(w.caves.solidCaves).toBe(1)
      expect(w.caves.nearBuiltCount).toBe(0)
      // On flat ground a few metres on it comes at once. One that drives on the land above holds nothing up.
      expect(await w.until(() => w.caves.nearBuiltCount === 1, 30, -2, floor(30, -2))).toBeLessThan(10)
    })
    await stand(false, begun, async w => {
      const { c } = world(), ledge = c.deep!.ledges[0], s = ledge.s, t = ledge.t + ledge.wide - 1
      await w.until(() => w.caves.nearBuiltCount === 1, s, t, w.land(s, t) + 1)
    })
  }, 60_000)

  it('draws nothing from the land over it, and on a phone at most 40,000 triangles from anywhere', async () => {
    await stand(true, begun, async w => {
      const { data, c } = world(), { camera, caves } = w
      await w.until(() => caves.nearBuiltCount === 1, 150, 20, w.land(150, 20) + 1)
      const frustum = new THREE.Frustum(), m = new THREE.Matrix4()
      const scene = (caves as unknown as { group: THREE.Group }).group
      const most = (s: number, t: number, y: number): number => {
        let most = 0
        for (let k = 0; k < 8; k++) for (const tilt of [-0.6, 0, 0.6]) {
          const [x, z] = w.at(s, t)
          camera.position.set(x, y, z)
          camera.lookAt(x + Math.cos(k * Math.PI / 4), y + tilt, z + Math.sin(k * Math.PI / 4))
          camera.updateMatrixWorld()
          updateCurve(camera.position, data.size, y - 3)
          caves.afterCamera()
          frustum.setFromProjectionMatrix(m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), camera.coordinateSystem)
          let n = 0
          scene.traverseVisible(o => { if (o instanceof RockPart && frustum.intersectsObject(o)) n += o.geometry.drawRange.count / 3 })
          most = Math.max(most, n)
        }
        return most
      }
      for (const [s, t] of [[60, 10], [110, -40], [150, 20], [240, 40], [290, -40], [10, 90]]) expect(most(s, t, w.land(s, t) + 3), `over it at ${s}, ${t}`).toBe(0)
      for (const [s, t, up] of [[-25, 0, 3], [40, 0, 3], [110, -46, 12], [170, -60, 3], [215, -50, 3], [240, -40, 3]]) {
        const n = most(s, t, (s < 0 ? c.y : floorAt(c, s, t)) + up)
        expect(n, `in it at ${s}, ${t}`).toBeGreaterThan(5_000)
        expect(n, `in it at ${s}, ${t}`).toBeLessThanOrEqual(40_000)
      }
    })
  }, 60_000)
})
