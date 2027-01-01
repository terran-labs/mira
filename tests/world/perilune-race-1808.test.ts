import { beforeAll, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { initPhysics, RAPIER } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { bridge, jumps, lunarCircuit, roadMesh } from '../../src/world/architecture/lunarCircuit'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)
const roads = lunarCircuit(() => -45)
const rows = (id: string) => roads.find(r => r.id === id)!.rows

it('separates the jump lanes and joins both banks to the moving crossing', () => {
  for (const a of jumps) for (const b of jumps) {
    if (a === b) continue
    const width = rows('jump'+a.degrees)[0].half + rows('jump'+b.degrees)[0].half
    // The open ground between the decks fits another full lane.
    expect(Math.abs(a.x-b.x)-width).toBeGreaterThan(width)
  }
  for (const [a,b] of [['return','weave-in'], ['weave-out','south'], ['land8','weave-west'],
    ['weave-west','west'], ['west','jump16']]) {
    const end = rows(a).at(-1)!, start = rows(b)[0]
    for (let i = 0; i < 3; i++) {
      expect(end.centre[i]).toBeCloseTo(start.centre[i])
      expect(end.right[i]).toBeCloseTo(start.right[i])
      expect(end.up[i]).toBeCloseTo(start.up[i])
    }
  }
  const approach = rows('weave-in').at(-1)!.centre, exit = rows('weave-out')[0].centre
  expect(approach[0]).toBeCloseTo(exit[0])
  expect(exit[2]-approach[2]).toBeCloseTo(bridge.count*bridge.length)
})

for (const jump of jumps) it.each([9.81, 1.62])('clears the open '+jump.degrees+' degree jump and lands on tyres at %f m/s²', gravity => {
  const h = harness(gravity, false)
  try {
    const { x, start, lip, direction, degrees, gap } = jump
    const mesh = roadMesh(roads)
    h.world.createCollider(RAPIER.ColliderDesc.trimesh(mesh.vertices, mesh.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES))
    h.world.step()
    const down = { x: 0, y: -1, z: 0 }
    for (const side of [-8,0,8]) {
      const ray = new RAPIER.Ray({ x: x+side, y: 20, z: lip+direction*gap/2 }, down)
      expect(h.world.castRay(ray, 26, true)).toBeNull()
    }
    Object.assign(h.terrain, { heightAt: () => -45, liquidHeightAt: () => -Infinity, liquidKindAt: () => null })
    const buggy = new MiraBuggy(h.game, h.terrain, new Vector3(x, 1, start))
    buggy.isLocal = false
    if (direction > 0) buggy.body.setRotation({ x:0, y:1, z:0, w:0 }, true)
    h.step(buggy, 90)
    const seq = buggy.teleportSeq
    buggy.body.setLinvel({ x:0, y:0, z:direction*19 }, true)
    let flight = false
    const end = rows('land'+degrees).at(-1)!.centre[2]
    for (let i = 0; i < 1200; i++) {
      const p = buggy.body.translation()
      if (direction*(p.z-end) > 0 || p.y < -2) break
      if (direction*(p.z-lip) > 1 && !buggy.wheelsGrounded) flight = true
      if (flight && direction*(p.z-lip) > gap && buggy.wheelsGrounded >= 2) {
        expect(buggy.teleportSeq).toBe(seq)
        expect(Math.abs(p.x-x)).toBeLessThan(rows('land'+degrees)[0].half)
        return
      }
      h.step(buggy)
    }
    throw Error('No touchdown on landing strip at '+JSON.stringify(buggy.body.translation()))
  } finally { h.world.free() }
})
