import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { posePuffer, pufferSpot } from '../../src/world/creatures/seaFauna/puffers'
import { pufferJoints, pufferSkin } from '../../src/world/creatures/seaFauna/models/puffer'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { rakedSand } from '../../src/world/creatures/seaFauna/models/rakedSand'
import { TROPIC_LOOK } from '../../src/world/creatures/seaFauna/world'

function inspect(g: THREE.BufferGeometry, label = 'mesh') {
  const { position, normal, color } = g.attributes
  for (const attr of [position, normal, color, g.attributes.uv]) {
    expect(attr.count).toBe(position.count)
    expect(attr.array.every(Number.isFinite)).toBe(true)
  }
  const index = g.getIndex()!.array
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
  for (let i = 0; i < index.length; i += 3) {
    a.fromBufferAttribute(normal, index[i])
    b.fromBufferAttribute(normal, index[i+1])
    c.fromBufferAttribute(normal, index[i+2])
    if (!(a.lengthSq() > .99 && b.lengthSq() > .99 && c.lengthSq() > .99)) throw Error(`Missing vertex normal on ${label} at index ${i}`)
    if (a.equals(b) && b.equals(c)) throw Error('Flat triangle at index ' + i)
  }
  return index.length / 3
}

it.each([false, true])('greets without inflating or detaching the puffer fins and eyes (mobile %s)', mobile => {
  const group = new THREE.Group(), root = new THREE.Group()
  const palette = materials(mobile), batch = new FaunaBatch()
  group.add(root)
  const joints = pufferJoints(root)
  pufferSkin({ mobile, palette, random: randomStream(1), batch }, joints)
  batch.build(group, palette.fur, palette.polished, false)
  // A visitor changes the gaze and fin strokes, never the size of the fish.
  const pivots = [joints.finL.base, joints.finR.base, joints.eyeL, joints.eyeR]
  const coats = group.children.filter(c => c.name.endsWith(' coat')) as THREE.SkinnedMesh[]
  expect(coats).toHaveLength(3)
  for (const turn of [0, -1, .45]) {
    const spot = { x: 0, y: turn ? .125 : .425, z: 0, yaw: 0, working: 0, turn }
    posePuffer(joints, 9, 1, spot, 0)
    const body = joints.body.scale.clone(), belly = joints.belly.scale.clone()
    posePuffer(joints, 9, 1, spot, 1)
    expect(joints.body.scale).toEqual(body)
    expect(joints.belly.scale).toEqual(belly)
    group.updateMatrixWorld(true)
    for (const mesh of coats) {
      const at = skinPlacer(mesh, new THREE.Matrix4()), index = mesh.geometry.index!.array
      const { bones } = mesh.skeleton, { skinIndex } = mesh.geometry.attributes
      const points = Array.from({length:skinIndex.count}, (_, i) => at(i, new THREE.Vector3()))
      for (const pivot of pivots) {
        const out = new THREE.Vector3(0,0,Math.sign(pivot.position.z)).transformDirection(pivot.parent!.matrixWorld)
        const ray = new THREE.Ray(pivot.getWorldPosition(new THREE.Vector3()), out)
        const hit = new THREE.Vector3()
        let inside = false
        for (let i = 0; i < index.length; i += 3) {
          const bone: THREE.Object3D = bones[skinIndex.getX(index[i])]
          if (bone !== joints.body && bone !== joints.belly && bone !== joints.head) continue
          if (ray.intersectTriangle(points[index[i]],points[index[i+1]],points[index[i+2]],false,hit)) {
            inside = true
            break
          }
        }
        expect(inside).toBe(true)
      }
    }
  }
  coats.forEach((mesh, level) => {
    inspect(mesh.geometry)
    expect(batch.triangles[level]).toBeLessThanOrEqual([3000,1200,300][level])
  })
  console.info('Puffer', batch.triangles)
  batch.dispose()
  palette.dispose()
})

it('keeps the full sand drawing face up with its entire outer edge buried', () => {
  for (const level of [0,1,2]) {
    const g = rakedSand(22, .2, .95, 1.2, level, TROPIC_LOOK)
    const { position } = g.attributes, index = g.index!.array
    const edge = new Set<number>()
    const n = position.count
    for (let i = 0; i < index.length; i += 3) {
      const a = index[i], b = index[i+1], c = index[i+2]
      const up = (position.getZ(b)-position.getZ(a)) * (position.getX(c)-position.getX(a))
        - (position.getX(b)-position.getX(a)) * (position.getZ(c)-position.getZ(a))
      if (!(up > 0)) throw Error('Folded sand at triangle ' + i/3)
      for (let j = 0; j < 3; j++) {
        const x = index[i+j], y = index[i+(j+1)%3]
        if (!edge.delete(y*n+x)) edge.add(x*n+y)
      }
    }
    expect(edge.size).toBeGreaterThan(0)
    for (const pair of edge) {
      const v = pair % n
      expect(position.getY(v)).toBeLessThan(0)
      expect(Math.hypot(position.getX(v), position.getZ(v))).toBeGreaterThan(.9)
    }
    g.dispose()
  }
})

it('works over the sand without jumping at the hub or the rim', () => {
  const spot = { x: 0, y: 0, z: 0, yaw: 0, working: 0 }
  for (const seed of [373048, 4242]) {
    let step = 0, turn = 0, radius = 0, low = Infinity, high = -Infinity
    pufferSpot(seed, 86400, spot)
    // More than one circuit, including the last spoke back to the first.
    for (let frame = 1; frame <= 210 * 60; frame++) {
      const { x, y, z, yaw } = spot
      pufferSpot(seed, 86400 + frame / 60, spot)
      const delta = spot.yaw - yaw
      turn = Math.max(turn, Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta))))
      step = Math.max(step, Math.hypot(spot.x - x, spot.y - y, spot.z - z))
      radius = Math.max(radius, Math.hypot(spot.x, spot.z))
      low = Math.min(low, spot.y)
      high = Math.max(high, spot.y)
    }
    expect(radius).toBeLessThan(1.2)
    expect(low).toBeGreaterThan(.05)
    expect(high).toBeLessThan(.6)
    expect(step).toBeLessThan(.02)
    expect(THREE.MathUtils.radToDeg(turn)).toBeLessThan(10)
  }
})
