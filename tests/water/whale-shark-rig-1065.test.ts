import { expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { instanceSkinOf } from '../../src/world/creatures/instanceSkin'
import { WhaleSharks } from '../../src/world/water/whaleSharks/WhaleSharks'
import { emptyPlan, planWhaleSharks } from '../../src/world/water/whaleSharks/plan'
import { newPose, whaleSharkPose } from '../../src/world/water/whaleSharks/pose'
import { buildSharkGeometry } from '../../src/world/water/whaleSharks/shape'
import { validateShaderMesh } from '../lib/shaderScope'

const ocean = {
  seed: 7, sea: 0, size: 1024, oceanDepthAt: () => 80,
  sites: [-350, 0, 350].map(x => ({ x, z: 0, y: -80, kind: 'reef' as const })),
}
const epoch = 1_800_000_000

function display(plan = emptyPlan(ocean)) {
  const camera = new T.Vector3(), game = { isPaused: false }
  const sharks = new WhaleSharks(new T.Scene(), {
    plan: () => plan, roomTime: () => epoch, eye: out => out.copy(camera),
    people: () => [], towed: () => false, game,
  }, null)
  return { sharks, game, camera }
}

it('keeps the complete school on one material and within the vertex buffer limit on both backends', () => {
  const { sharks } = display()
  try {
    const bodies = sharks.meshes.filter(m => m !== sharks.bubbles)
    const skin = instanceSkinOf(bodies[0])!
    expect(new Set(bodies.map(m => m.material)).size).toBe(1)
    expect(bodies).toHaveLength(3)
    for (const mesh of bodies) {
      expect(mesh.visible && !mesh.frustumCulled).toBe(true)
      expect(instanceSkinOf(mesh)).toBe(skin)
      expect(validateShaderMesh(mesh)).toEqual([])
    }
    skin.write(0)
    skin.upload()
    for (const build of [0, 1, 2]) for (const level of [0, 1, 2]) {
      const g = buildSharkGeometry(level, build)
      const { skinIndex, skinWeight, sharkSurf, normal, position } = g.attributes
      const fins = new Set<number>()
      const placed = new T.Vector3(), rest = new T.Vector3()
      for (let i = 0; i < skinWeight.count; i++) {
        // Opposite normals on coincident blade faces used to cancel.
        if (!(Math.abs(rest.fromBufferAttribute(normal, i).lengthSq() - 1) < 1e-5))
          throw Error(`Invalid normal on part ${sharkSurf.getZ(i)}, build ${build}, level ${level}`)
        if (sharkSurf.getZ(i) === 2 && position.getX(i) * normal.getX(i) < -1e-6)
          throw Error('Caudal blade faces inward')
        if (sharkSurf.getZ(i) === 1) fins.add(sharkSurf.getY(i) + (sharkSurf.getX(i) > .58 ? 1 : 0))
        let sum = 0
        for (let j = 0; j < skinWeight.itemSize; j++) {
          const w = skinWeight.getComponent(i, j)
          if (!(w >= 0 && w <= 1 && skin.bones[skinIndex.getComponent(i, j)])) throw Error('Invalid joint')
          sum += w
        }
        if (Math.abs(sum - 1) > 1e-6) throw Error('Vertex leaves the skin')
        skin.place(0, g, i, placed)
        if (placed.distanceTo(rest.fromBufferAttribute(g.attributes.position, i)) > 1e-6)
          throw Error('Resting shark changed shape')
      }
      // Both breast fins, two dorsals and the underside fin must survive the far switch.
      expect(fins.size).toBe(5)
      g.dispose()
    }
  } finally { sharks.dispose() }
})

it('has no open edge on the body, including where the tail stock enters the blade', () => {
  for (const level of [0, 1, 2]) {
    const g = buildSharkGeometry(level)
    const { position, sharkSurf } = g.attributes
    // Weld the texture seam for this count. Each edge has two faces.
    const point = new T.Vector3()
    const keys = Array.from({ length: position.count }, (_, i) =>
      point.fromBufferAttribute(position, i).multiplyScalar(1e6).round().toArray().join(','))
    const edges = new Map<string, number>()
    const indices = g.index!.array
    for (let i = 0; i < indices.length; i += 3) {
      if (sharkSurf.getZ(indices[i]) !== 0) continue
      for (let k = 0; k < 3; k++) {
        const a = keys[indices[i + k]], b = keys[indices[i + (k + 1) % 3]]
        const edge = a < b ? a + '/' + b : b + '/' + a
        edges.set(edge, (edges.get(edge) ?? 0) + 1)
      }
    }
    expect(new Set(edges.values())).toEqual(new Set([2]))
    g.dispose()
  }
})

it('keeps subsecond changes in the beat at room time, even when two phases round to the same float', () => {
  const { sharks } = display()
  try {
    const mesh = sharks.meshes[0], g = mesh.geometry, skin = instanceSkinOf(mesh)!
    const tip = g.attributes.position.count - 1
    const animal = { x: 3, y: -4, z: 5, length: 14, yaw: .4, spotSeed: 0, glowSeed: 0 }
    const at = (t: number) => {
      sharks.stage([{ ...animal, tail: t * .14 * 2 * Math.PI }])
      return skin.place(0, g, tip, new T.Vector3())
    }
    const first = at(epoch), later = at(epoch + 1 / 30)
    expect(first.distanceTo(later)).toBeGreaterThan(0)
    expect(at(epoch)).toEqual(first)
    const origin = new T.Vector3().setFromMatrixPosition(skin.frame(0, new T.Matrix4()))
    expect(origin.toArray()).toEqual([animal.x, animal.y, animal.z])
  } finally { sharks.dispose() }
})

it('keeps each visible shark on its own row across distance batches and freezes the entire pose on pause', () => {
  const plan = planWhaleSharks(ocean)
  plan.families = plan.families.slice(0, 1)
  const family = plan.families[0]
  family.events = []
  const leg = family.legs.find(l => l.kind === 'travel') ?? family.legs[0]
  const time = Math.floor(epoch / plan.cycle) * plan.cycle + leg.start + leg.duration / 2 - family.phase
  const centre = whaleSharkPose(plan, 0, 0, time, newPose())
  const { camera, sharks, game } = display(plan)
  camera.set(centre.x, centre.y, centre.z)
  const skin = instanceSkinOf(sharks.meshes[0])!
  const positions = () => {
    const tails = new Map<number, T.Vector3>()
    for (const mesh of sharks.meshes.slice(0, 3)) {
      const g = mesh.geometry as T.InstancedBufferGeometry
      for (let i = 0; i < g.instanceCount; i++) {
        const row = g.attributes.sharkPose.getW(i)
        expect(tails.has(row)).toBe(false)
        tails.set(row, skin.place(row, g, g.attributes.position.count - 1, new T.Vector3()))
      }
    }
    return tails
  }
  try {
    sharks.holdClock(time)
    sharks.update(1 / 30)
    const first = positions()
    const focus = () => new T.Vector2().fromBufferAttribute(
      sharks.meshes[0].geometry.attributes.sharkLook as T.BufferAttribute, 0)
    const gaze = focus()
    expect(first.size).toBe(family.members.length)
    expect((sharks.meshes[0].geometry as T.InstancedBufferGeometry).instanceCount).toBeLessThanOrEqual(3)
    game.isPaused = true
    camera.y += 3
    sharks.holdClock(time + 1 / 30)
    sharks.update(1 / 30)
    expect(positions()).toEqual(first)
    expect(focus()).toEqual(gaze)
    game.isPaused = false
    sharks.update(1 / 30)
    expect(focus().y).toBeGreaterThan(gaze.y)
    expect(positions()).not.toEqual(first)
  } finally { sharks.dispose() }
})
