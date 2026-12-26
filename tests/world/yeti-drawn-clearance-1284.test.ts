import * as THREE from 'three/webgpu'
import { beforeAll, expect, it } from 'vitest'
import { canonicalNameSeed } from '../../shared/publicWorldIdentity'
import { roomSeconds } from '../../src/core/clock'
import type { Game } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { createWorld, initPhysics } from '../../src/core/physics'
import type { CastHandle } from '../../src/world/creatures/cast'
import { setCelebrationOverride } from '../../src/world/creatures/celebrations'
import { YETI_FAMILY } from '../../src/world/creatures/glacialFauna/yetiSpecies'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { setWorldPeople } from '../../src/world/people'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { effectiveDayLength, setDayClock } from '../../src/world/sky/dayCycle'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'

beforeAll(initPhysics)

// Bound every vertex by the bones that skin it. A weighted average cannot
// reach farther than its farthest contributor. For a close call use the
// shader's actual weights so empty corners of a box never fail the test.
function silhouette(meshes: THREE.SkinnedMesh[]) {
  const boxes = new Map<THREE.Object3D, { box: THREE.Box3; points: number[] }>()
  const point = new THREE.Vector3(), world = new THREE.Matrix4()
  for (const mesh of meshes) {
    const { position, skinWeight, skinIndex } = mesh.geometry.attributes
    const { bones, boneInverses } = mesh.skeleton
    for (let i = 0; i < position.count; i++) for (let j = 0; j < 4; j++) {
      if (!skinWeight.getComponent(i, j)) continue
      const k = skinIndex.getComponent(i, j), bone = bones[k]
      if (!boxes.has(bone)) boxes.set(bone, { box: new THREE.Box3(), points: [] })
      const { box, points } = boxes.get(bone)!
      point.fromBufferAttribute(position, i).applyMatrix4(boneInverses[k])
      box.expandByPoint(point)
      points.push(point.x, point.y, point.z)
    }
  }
  const parts = [...boxes].map(([bone, { box, points }]) => ({
    bone, points: new Float64Array(points), c: box.getCenter(new THREE.Vector3()), r: box.getSize(new THREE.Vector3()).multiplyScalar(.5),
  }))
  return (x: number, z: number, detail: 'box' | 'vertices' | 'skin') => {
    let far = -Infinity
    if (detail === 'skin') {
      for (const mesh of meshes) {
        const place = skinPlacer(mesh, world)
        for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
          place(i, point)
          far = Math.max(far, point.x * x + point.z * z)
        }
      }
    } else for (const { bone, c, r, points } of parts) {
      const e = bone.matrixWorld.elements
      const u = e[0]*x + e[2]*z, v = e[4]*x + e[6]*z, w = e[8]*x + e[10]*z
      const origin = e[12]*x + e[14]*z
      const bound = origin + u*c.x + v*c.y + w*c.z + Math.abs(u)*r.x + Math.abs(v)*r.y + Math.abs(w)*r.z
      if (bound <= far) continue
      if (detail === 'box') { far = bound; continue }
      for (let k = 0; k < points.length; k += 3) {
        far = Math.max(far, origin + u*points[k] + v*points[k+1] + w*points[k+2])
      }
    }
    return far
  }
}

it('leaves five centimetres between dressed Yetis for a full Glacial day, including the baby', () => {
  const seed = 526290, start = 1_800_000_000
  let now = start
  setDayClock(() => now)
  setWorldPeople(() => [{ id: 7, x: 0, y: 4000, z: 0, radius: 2 }])
  setCelebrationOverride('winter-solstice')
  applyPlanet('ice', seed, { nameSeed: canonicalNameSeed('ice'), source: 'preset', fresh: true })
  snapSeaLevel()
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const game = {
    scene, camera, world: createWorld(9.81), canvas: {}, input: { state: emptyInput() },
    renderer: { toneMappingExposure: 1, backend: {} }, time: 0, tick: 0, isPaused: false,
    coveredIdle: false, worldDrawDue: () => false, add: (system: unknown) => system, remove() {},
  } as unknown as Game
  const terrain = new ProceduralTerrain(game, seed)
  const family = (terrain as unknown as { fauna: CastHandle }).fauna.glacial!
  try {
    const { hearth: h, seats } = family.plans.gathering!
    camera.position.set(h.x, h.y + 6, h.z)
    camera.updateMatrixWorld()
    family.update(.1)
    family.update(30.1)
    const roots = scene.getObjectByName('Glacial residents')!.children.filter(n => /Yeti/.test(n.name) && !(n instanceof THREE.Mesh))
    expect(roots).toHaveLength(YETI_FAMILY.length + 1)
    const carrier = YETI_FAMILY.findIndex(m => m.carries)
    const bodies = family.residents.yeti.map(() => [] as THREE.SkinnedMesh[])
    scene.traverse(m => {
      if (!(m instanceof THREE.SkinnedMesh)) return
      let root: THREE.Object3D | null = m.skeleton.bones[0]
      while (root && !roots.includes(root)) root = root.parent
      if (!root) return
      const i = roots.indexOf(root)
      bodies[i === YETI_FAMILY.length ? carrier : i].push(m)
    })
    expect(bodies).toHaveLength(10)
    for (const body of bodies) {
      expect(body.some(m => m.name.endsWith('near coat'))).toBe(true)
      expect(body.some(m => m.name.endsWith('festive outfit'))).toBe(true)
    }
    expect(bodies[carrier].some(m => m.name.endsWith('near wool pack'))).toBe(true)
    expect(bodies[carrier].some(m => m.name.includes('baby, near coat'))).toBe(true)
    const support = bodies.map(silhouette)
    const day = effectiveDayLength()
    let minimum = Infinity, walked = false, seated = false, comparisons = 0
    let worst = ''
    for (let t = .25; t <= day; t += .25) {
      now = start + t
      family.update(30.1 + t)
      for (const root of roots) root.updateWorldMatrix(true, true)
      walked ||= family.residents.yeti.some(one => one.pose.speed > 0)
      seated ||= family.residents.yeti.every(({ pose, index }) => pose.rest > .9 &&
        Math.hypot(pose.x - seats[index].x, pose.z - seats[index].z) < .01)
      for (let i = 1; i < bodies.length; i++) for (let j = 0; j < i; j++) {
        const a = roots[i].position, b = roots[j].position
        const dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz)
        const x = dx / d, z = dz / d
        // A separating plane covers every triangle, including the hair tips.
        comparisons++
        let gap = -support[j](-x, -z, 'box') - support[i](x, z, 'box')
        if (gap < .05) gap = -support[j](-x, -z, 'vertices') - support[i](x, z, 'vertices')
        if (gap < .05) gap = -support[j](-x, -z, 'skin') - support[i](x, z, 'skin')
        if (gap < minimum) worst = `${i} and ${j} at ${t}, centres ${d}`
        minimum = Math.min(minimum, gap)
      }
    }
    console.info('Glacial coat clearance lower bound', { h, day, comparisons, minimum, worst, seated, walked })
    expect(minimum, worst).toBeGreaterThanOrEqual(.05)
    expect(walked && seated).toBe(true)
  } finally {
    terrain.dispose()
    game.world.free()
    setDayClock(roomSeconds)
    setWorldPeople(() => [])
    setCelebrationOverride('auto')
  }
}, 120_000)
