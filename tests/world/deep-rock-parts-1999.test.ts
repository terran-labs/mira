/** A great cave with two mouths shows its rock from either, and the lip of each casts with the rock beside it (#1999). */
import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { drain } from '../../src/core/sliced'
import { cutRockSteps, openingsOf, showParts } from '../../src/world/terrain/caves/deep/rockParts'
import { deepCavern } from '../../src/world/terrain/caves/deep/deepPlacement'
import { raisePlan } from '../../src/world/terrain/caves/deep/deepPlan'
import { deepSystem } from '../../src/world/terrain/caves/deep/deepSystem'

it('is open at both of its ends', () => {
  const c = deepCavern(raisePlan(deepSystem('whole'), 52), { x: 30, z: -20, dirX: 0.6, dirZ: 0.8 }, 1, () => 60)
  const open = openingsOf(c), mouths = open.filter(o => o.outX || o.outZ), far = mouths[1]
  expect(mouths.length).toBe(2)
  // A tunnel of small triangles from end to end, and a lip at each that only casts.
  const at: number[] = [], index: number[] = [], lip: number[] = [], tri = (s: number) => {
    const v = at.length / 3
    for (const [ds, y] of [[0, 2], [3, 2], [0, 5]]) at.push(c.x + c.dirX * (s + ds) - c.centreX, y, c.z + c.dirZ * (s + ds) - c.centreZ)
    return [v, v + 1, v + 2]
  }
  for (let s = 0; s < c.length; s += 4) index.push(...tri(s))
  for (const s of [-3, -1, c.length - 1, c.length + 1, c.length + 2]) lip.push(...tri(s))
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(at), 3))
  g.setIndex(new THREE.BufferAttribute(new Uint32Array([...index, ...lip]), 1)); g.setDrawRange(0, index.length)
  const local = mouths.map(o => ({ x: o.x - c.centreX, z: o.z - c.centreZ })), parts = drain(cutRockSteps(new THREE.Mesh(g), local))
  const all = parts[0].geometry.getIndex()!.array, range = (p: THREE.Mesh) => { const { start, count } = p.geometry.drawRange; return [...all.slice(start, start + count)] }
  const byNumber = (a: number, b: number) => a - b
  expect(parts.flatMap(range).sort(byNumber)).toEqual(index)
  for (const p of parts) p.onBeforeShadow(...([] as unknown as Parameters<THREE.Mesh['onBeforeShadow']>))
  const cast = parts.map(range)
  for (const p of parts) p.onAfterShadow(...([] as unknown as Parameters<THREE.Mesh['onAfterShadow']>))
  expect(cast.flat().sort(byNumber)).toEqual([...index, ...lip])
  expect(parts.flatMap(range).sort(byNumber)).toEqual(index)
  // From outside the far mouth, looking in: rock is drawn, and not from behind it.
  for (const [away, sees] of [[20, true], [-20, false]] as const) {
    const eye = new THREE.Vector3(far.x + far.outX * away, far.y, far.z + far.outZ * away)
    expect(showParts(parts, [far], eye, false, c.centreX, c.centreZ, 0, 0, () => true)).toBe(sees)
    expect(parts.some(p => p.visible)).toBe(sees)
  }
})
