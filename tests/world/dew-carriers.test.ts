import * as T from 'three/webgpu'
import { expect, it } from 'vitest'
import { slotsOf } from './skinSlots'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { createFans } from '../../src/world/creatures/dewCarriers'
import { poseFan, type Journey } from '../../src/world/creatures/dewCarriers/motion'

const ground = (x: number,z: number) => 2 + .17*x - .075*z
const walk: Journey = (t,p) => {
  p.angle = T.MathUtils.smoothstep(t,3,5)*1.55
  p.x = 1 + .34*Math.max(t-5,0)*Math.cos(p.angle)
  p.z = -1 + .34*Math.max(t-5,0)*Math.sin(p.angle)
}

it.each([true,false])('binds every level of Fan to an articulated skeleton (mobile %s)', mobile => {
  const set = createFans(new T.Scene(),ground,mobile,231,1)
  try {
    const meshes = set.top.children.filter((m): m is T.SkinnedMesh => m instanceof T.SkinnedMesh && m.name.startsWith('Fan 1,'))
    console.log({ mobile, triangles:set.batch.triangles, vertices:meshes.map(m => m.geometry.attributes.position.count),bones:set.batch.bones })
    expect(meshes).toHaveLength(3)
    const warm = [...set.batch.warmMeshes(new T.PerspectiveCamera())]
      .filter((m): m is T.SkinnedMesh => m instanceof T.SkinnedMesh)
    // WebGPU replaces the index array during upload. The first visible
    // draw must still have the exact layout compiled under cover.
    const layout = (m: T.SkinnedMesh) => Object.entries(m.geometry.attributes)
      .map(([name,a]) => [name,a.itemSize,a.normalized,a.array.constructor.name])
    const slots = warm.map(m=>m.geometry.attributes.skinIndex)
    expect(warm).toHaveLength(1)
    for (const mesh of meshes) {
      const ready = warm.find(w=>w.material===mesh.material)
      expect(ready?.skeleton.bones.length).toBe(mesh.skeleton.bones.length)
      expect(layout(ready!)).toEqual(layout(mesh))
      expect(slots).not.toContain(mesh.geometry.attributes.skinIndex)
      const { position, normal, color, uv } = mesh.geometry.attributes
      for (const attr of [position,normal,color,uv]) expect(attr.array.every(Number.isFinite)).toBe(true)
      const soft = new Set<string>()
      for (let i=0; i<position.count; i++) {
        const slots = slotsOf(mesh,i,true)
        if (slots.length > 1) for (const slot of slots) soft.add(mesh.skeleton.bones[slot].name)
      }
      expect(soft.has('neck')).toBe(true)
      expect(soft.has('elbow')).toBe(true)
      expect(soft.has('left hind lower')).toBe(true)
      // A smooth eye stays distinct from a freckle and the shell keeps
      // its original finish when a level changes.
      const glossy = new Set<string>()
      for (let i=0; i<uv.count; i++) if (uv.getY(i)<0)
        glossy.add(uv.getX(i)<-4 ? 'shell' : uv.getX(i)===-1 ? 'eyes' : 'skin')
      expect(glossy).toEqual(new Set(mesh===meshes[0] ? ['shell','eyes'] : []))
    }
  } finally { set.dispose() }
})

it('keeps each sole planted through a turn and both hands on the rising shell', () => {
  const set = createFans(new T.Scene(),ground,true,42,1)
  const fan = set.fans[0]
  const previous = fan.legs.map(() => new T.Vector3())
  const at = new T.Vector3(), target = new T.Vector3()
  // Follow actual skinned fingertips too. A correct palm target alone
  // would still pass if the fingers were too short or bound to the arm.
  const coat = set.top.getObjectByName('Fan 1, near coat') as T.SkinnedMesh
  const world = new T.Matrix4()
  const joints: readonly T.Object3D[] = coat.skeleton.bones
  const fingers = fan.arms.map(hand => {
    const slot = joints.indexOf(hand.palm)
    const { skinIndex, skinWeight } = coat.geometry.attributes
    const indices: number[] = []
    for (let i=0; i<skinIndex.count; i++) {
      if (skinIndex.getX(i) === slot && skinWeight.getX(i) === 1) indices.push(i)
    }
    return { hand, indices }
  })
  let drift = 0, gap = 0, samples = 0, travel = 0, tipDistance = 0
  try {
    for (const fps of [20,30,60]) {
      for (let n=0; n<=8*fps; n++) {
        const t = n/fps
        poseFan(fan,ground,walk,t,.23,Math.sin(t*1.4)**2,.22*Math.cos(t))
        fan.root.updateMatrixWorld(true)
        const placed = skinPlacer(coat,world)
        for (const { hand, indices } of fingers) {
          target.copy(hand.rest).applyMatrix4(fan.shell.matrixWorld)
          at.copy(hand.pad).applyMatrix4(hand.palm.matrixWorld)
          gap = Math.max(gap,at.distanceTo(target))
          let nearest = Infinity
          for (const i of indices) nearest = Math.min(nearest,placed(i,at).distanceTo(target))
          tipDistance = Math.max(tipDistance,nearest)
        }
        fan.legs.forEach((l,i) => {
          at.setFromMatrixPosition(l.paw.matrixWorld)
          const old = previous[i]
          if (n && Math.abs(at.y-ground(at.x,at.z))<1e-6 && Math.abs(old.y-ground(old.x,old.z))<1e-6) {
            samples++
            drift = Math.max(drift,at.distanceTo(old))
          }
          if (n) travel += old.distanceTo(at)
          old.copy(at)
        })
      }
    }
    console.log({ samples, drift, gap, travel, tipDistance })
    expect(tipDistance).toBeLessThan(.006)
    expect(samples).toBeGreaterThan(0)
    expect(travel).toBeGreaterThan(0)
    expect(gap).toBeLessThan(1e-5)
    expect(drift).toBeLessThan(1e-5)
  } finally { set.dispose() }
})
