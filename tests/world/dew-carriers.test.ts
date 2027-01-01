import * as T from 'three/webgpu'
import { expect, it } from 'vitest'
import { rate, strokes } from '../../src/audio/song/sevenDrops'
import { walkingLine } from '../../src/world/creatures/dewCarriers/walk'
import { slotsOf } from './skinSlots'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { createFans } from '../../src/world/creatures/dewCarriers'
import { FAN_SCALE } from '../../src/world/creatures/dewCarriers/body'
import { poseFan, type Journey } from '../../src/world/creatures/dewCarriers/motion'
import { walkingLine } from '../../src/world/creatures/dewCarriers/walk'

const ground = (x: number,z: number) => 2 + .17*x - .075*z

it('keeps a swinging foot on course when a steering correction reverses a sidestep', () => {
  const seed = 373048, dt = 1/60, flat = () => 0
  const line = walkingLine({ x:0,z:0,dx:1,dz:0 },seed,2048,flat)
  const clock = { since:300,rate:0,hour:10 }
  const turn = 1_800_000_000 + 42 + 52*dt
  line.update(turn-1,clock,-1,[])
  const m = line.line[0], { x,z } = m
  const set = createFans(new T.Scene(),flat,true,seed,1)
  const fan = set.fans[0]
  fan.frame.scale.setScalar(m.scale*FAN_SCALE)
  const last = fan.legs.map(()=>new T.Vector3()), paw = new T.Vector3()
  let step = 0, advance = 0, slip = 0
  try {
    for (let n=-30; n<=12; n++) {
      const t = n*dt, now = turn+t
      // A slight turn puts the projected driving line on the other side
      // of Fan 1 during its right fore swing, as in the visitor sweep.
      const car = { id:1,x:x-5+2*t,y:1,z:z+.25*t*t,vx:2,vz:.5*t,beam:1.1,long:2 }
      const before = m.z
      line.update(now,clock,dt,[car])
      advance = Math.max(advance,Math.abs(m.z-before))
      poseFan(fan,flat,m.path,now,m.phase,m.raised,m.look,m.rest,m.lift)
      fan.root.updateMatrixWorld(true)
      fan.legs.forEach((l,i)=>{
        paw.setFromMatrixPosition(l.paw.matrixWorld)
        if (n>-30) {
          const d = paw.distanceTo(last[i])
          step = Math.max(step,d)
          if (Math.abs(paw.y)+Math.abs(last[i].y)<1e-6) slip = Math.max(slip,d)
        }
        last[i].copy(paw)
      })
    }
    // The foot covers a stride in about two fifths of a cycle, with
    // a smoothstep peak of 1.5 times the mean and room for toe lift.
    expect(advance).toBeGreaterThan(0)
    expect(step).toBeLessThan(5*advance)
    expect(slip).toBeLessThan(1e-5)
  } finally { set.dispose() }
})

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
      const glossy = new Set<string>()
      for (let i=0; i<position.count; i++) {
        const slots = slotsOf(mesh,i,true)
        if (slots.length > 1) for (const slot of slots) soft.add(mesh.skeleton.bones[slot].name)
        if (uv.getX(i)<-2 && uv.getY(i)<0) for (const slot of slots) glossy.add(mesh.skeleton.bones[slot].name)
      }
      expect(soft.has('neck')).toBe(true)
      expect(soft.has('elbow')).toBe(true)
      expect(soft.has('left hind lower')).toBe(true)
      // A socket can wrap below zero. Check the actual joints to
      // catch a patch of a limb taking on the shell's finish.
      expect(glossy).toEqual(new Set(mesh===meshes[0] ? ['fan hinge','eyes'] : []))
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

it.each([true,false])('lands simultaneous strokes on separate shell contacts after a late join (mobile %s)', mobile => {
  const group = walkingLine({ x:10,z:0,dx:1,dz:0 },263,1024,ground)
  const set = createFans(new T.Scene(),ground,mobile,263,1)
  const fan = set.fans[0]
  const coat = set.top.getObjectByName('Fan 1, near coat') as T.SkinnedMesh
  const bones: readonly T.Object3D[] = coat.skeleton.bones
  // A broad palm can touch the stone between two vertices. Measure
  // the surface of the deformed hand against a vertex on the rib.
  const faces = fan.arms.map(hand => {
    const slot = bones.indexOf(hand.palm)
    const indices = coat.geometry.index!, triangles = []
    for (let i=0; i<indices.count; i+=3) {
      const a = indices.getX(i)
      if (slotsOf(coat,a,true).includes(slot)) triangles.push([a,indices.getX(i+1),indices.getX(i+2)])
    }
    return triangles
  })
  const face = new T.Triangle()
  const clock = { since:240,rate:0,hour:8 }
  const start = 180, world = new T.Matrix4(), point = new T.Vector3()
  const gap = { Palm:0, Rib:0, Tap:0 }
  let clearance = Infinity
  try {
    for (const hit of strokes) {
      const m = group.line[hit.player-1]
      const side = hit.type==='Rib' ? 0 : 1
      const hand = fan.arms[side]
      for (const offset of [-.18, -.025, 0, .025]) {
        const now = start+hit.start/rate+offset
        group.update(now,clock,-1,[],start)
        expect(m.rest).toBe(0)
        poseFan(fan,ground,m.path,now,m.phase,m.raised,m.look,m.rest,m.lift,m.hands)
        fan.root.updateMatrixWorld(true)
        const placed = skinPlacer(coat,world)
        const target = (hit.type==='Palm' ? hand.belly : hand.rest).clone().applyMatrix4(fan.shell.matrixWorld)
        let nearest = Infinity
        for (const [a,b,c] of faces[side]) {
          placed(a,face.a)
          placed(b,face.b)
          placed(c,face.c)
          nearest = Math.min(nearest,face.closestPointToPoint(target,point).distanceTo(target))
        }
        if (offset<-.025) clearance = Math.min(clearance,nearest)
        else gap[hit.type] = Math.max(gap[hit.type],nearest)
      }
    }
    console.log({ mobile, strokes:strokes.length, gap, clearance })
    expect(clearance).toBeGreaterThan(.012)
    expect(Math.max(...Object.values(gap))).toBeLessThan(.006)
  } finally { set.dispose() }
})
