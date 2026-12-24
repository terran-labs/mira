import { Matrix4, Mesh, Vector3, type InstancedMesh } from 'three/webgpu'
import { afterEach, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { centreline, CLEAR_LANE_TOP, floorAt, toLocal } from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { applyRealHoleOpenings, terrainSurfaceAt } from '../../src/world/terrain/caves/realHoles'
import { dressSpring } from '../../src/world/terrain/caves/springDressing'

const defaults = params.snapshot('world')
afterEach(() => params.applySnapshot(defaults, 'preset'))

for (const [planet, seed] of [['ice', 7], ['alpine', 894493], ['archipelago', 8526]] as const) {
  it(`${planet} ${seed} leaves the spring lane free of visible and solid stones at both distances`, () => {
    applyPlanet(planet, seed, { fresh: true, nameSeed: 165886336, resetWorld: true })
    const data = generateTerrain(seed, currentTerrainSettings())
    sealSeam(data)
    applyRealHoleOpenings(data)
    const sampler = new HeightSampler(data)
    const mouths = data.caverns!.filter(c => c.springSurvey)
    expect(mouths.length).toBeGreaterThan(0)
    for (const c of mouths) {
      const volume = buildCavernVolume(data, c, 1)
      const { collider } = volume
      const start = collider.vertices.length, initial = collider.indices.length
      const near = new Mesh(), far = new Mesh()
      dressSpring(c, sampler, volume, near, far)
      const pose = new Matrix4(), point = new Vector3()
      let clearance = Infinity, headroom = Infinity, exposed = -Infinity
      function check(p: Vector3) {
        const { s, t } = toLocal(c, p.x + c.centreX, p.z + c.centreZ, { s: 0, t: 0 })
        if (!Number.isFinite(p.x + p.y + p.z)) throw new Error('Non-finite spring stone')
        const distance = Math.abs(t - centreline(c, s))
        const height = p.y - floorAt(c, s)
        exposed = Math.max(exposed, p.y - terrainSurfaceAt(data, p.x + c.centreX, p.z + c.centreZ))
        if (distance < 3.4) headroom = Math.min(headroom, height)
        if (height < CLEAR_LANE_TOP + 0.6) clearance = Math.min(clearance, distance)
      }
      for (let i = start; i < collider.vertices.length; i += 3) check(point.fromArray(collider.vertices, i))
      function measure(level: Mesh) {
        let tris = (level.geometry.index?.count ?? 0) / 3, draws = 0
        const rim = level.geometry.getAttribute('position')
        if (rim) for (let k = 0; k < rim.count; k++) check(point.fromBufferAttribute(rim, k))
        for (const mesh of level.children as InstancedMesh[]) {
          if (!mesh.isInstancedMesh) {
            const band = (mesh as Mesh).geometry
            tris += band.index!.count / 3
            draws++
            const vertices = band.getAttribute('position')
            for (let k = 0; k < vertices.count; k++) check(point.fromBufferAttribute(vertices, k))
            band.dispose()
            continue
          }
          const pos = mesh.geometry.getAttribute('position')
          tris += mesh.geometry.index!.count / 3 * mesh.count
          if (mesh.count) draws++
          for (let j = 0; j < mesh.count; j++) {
            mesh.getMatrixAt(j, pose)
            for (let k = 0; k < pos.count; k++) check(point.fromBufferAttribute(pos, k).applyMatrix4(pose))
          }
          mesh.dispose()
          mesh.geometry.dispose()
        }
        level.geometry.dispose()
        return { tris, draws }
      }
      const close = measure(near), distant = measure(far)
      const solid = (collider.indices.length - initial) / 3
      console.info(planet, seed, c.seed, { close, distant, solid, clearance, headroom, exposed })
      expect(exposed).toBeLessThanOrEqual(0.3)
      expect(clearance).toBeGreaterThanOrEqual(3.4)
      expect(headroom).toBeGreaterThanOrEqual(CLEAR_LANE_TOP + 0.6)
      expect(close.tris).toBeLessThanOrEqual(6000)
      expect(close.draws).toBeLessThanOrEqual(4)
      expect(distant.tris).toBeLessThanOrEqual(880)
      expect(distant.draws).toBeLessThanOrEqual(1)
      expect(solid).toBeLessThanOrEqual(880)
    }
  }, 60_000)
}
