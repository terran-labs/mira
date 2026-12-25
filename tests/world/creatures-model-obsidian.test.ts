import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { materials, randomStream, type Coat } from '../../src/world/creatures/worldFauna/sculpt'
import { emberling } from '../../src/world/creatures/obsidianFauna/models/emberling'
import { glasswing } from '../../src/world/creatures/obsidianFauna/models/glasswing'
import type { GlasswingPose, EmberlingLook } from '../../src/world/creatures/obsidianFauna/models/types'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { slotsOf } from './skinSlots'

const leg = { hipX: -.02, hipY: .4, upper: .13, lower: .19, cannon: .14, ankle: .03, footX: 0, fore: false }
const legs = [1,-1].map(side => ({ ...leg, hipZ: side*.055, footZ: side*.06 }))
const rest: EmberlingLook = {
  pace:0, headYaw:0, headPitch:0, tilt:0, neck:.45, thrust:0, dip:0, crest:0, tailYaw:0,
  tailPitch:0, tailWrap:0, curl:0, fluff:0, arms:0, armFlap:0, jaw:0, sleep:0,
}
const seeds = [373048,1,4242,90210,373048]

function fixture<T>(name: string, variant: number, build: (ctx: Coat, root: THREE.Group) => T,
  budgets: number[], maxBones: number, accentLimit = 1) {
  const top = new THREE.Group(), root = new THREE.Group(), batch = new FaunaBatch()
  root.name = name
  top.add(root)
  const palette = materials(false)
  const model = build({ mobile:false, batch, palette, random:randomStream(seeds[variant]) }, root)
  batch.build(top,palette.fur,palette.polished,false)
  const meshes = top.children.filter((m): m is THREE.SkinnedMesh => m instanceof THREE.SkinnedMesh && m.name.startsWith(name))
  const bones = meshes[0].skeleton.bones
  const bound = new Set<number>()
  const draws: number[] = [], vertices: number[] = [], accents: number[] = []
  for (let level = 0; level < 3; level++) {
    root.userData.level = level
    batch.sync()
    let count = 0, hot = 0, between = 0, calls = 0
    for (const mesh of meshes) if (mesh.visible) {
      calls++
      const { position, normal, color } = mesh.geometry.attributes
      expect(mesh.geometry.index!.count).toBeGreaterThan(position.count)
      const n = new THREE.Vector3()
      for (let i = 0; i < position.count; i++) {
        for (const k of slotsOf(mesh, i, true)) if (!level) bound.add(k)
        if (!(Math.abs(n.fromBufferAttribute(normal,i).length()-1) < .001)) throw Error('Invalid normal')
        const r = color.getX(i), g = color.getY(i), b = color.getZ(i)
        const chroma = Math.max(r,g,b)-Math.min(r,g,b)
        if (!Number.isFinite(chroma)) throw Error('Invalid colour')
        if (chroma >= .45) hot++
        else if (chroma > .1) between++
        count++
      }
    }
    expect(between/count).toBeLessThanOrEqual(.03)
    vertices.push(count)
    accents.push(hot/count)
    draws.push(calls)
  }
  if (!variant) console.info(name, { bones:bones.length, triangles:batch.triangles, vertices, draws, accents })
  expect(bones.length).toBeLessThanOrEqual(maxBones)
  expect(bound.size).toBe(bones.length)
  batch.triangles.forEach((n,i) => {
    expect(n).toBeGreaterThan(0)
    expect(n).toBeLessThanOrEqual(budgets[i])
    expect(draws[i]).toBeLessThanOrEqual(i ? 1 : 2)
    expect(accents[i]).toBeGreaterThan(0)
    // Embers are an accent on the near model. The far one is thinned and keeps them, so their share of it rises.
    if (!i) expect(accents[i]).toBeLessThanOrEqual(accentLimit)
  })
  function bounds(check?: (point: THREE.Vector3) => void) {
    root.updateMatrixWorld(true)
    const box = new THREE.Box3(), point = new THREE.Vector3()
    for (const mesh of meshes) {
      const { position } = mesh.geometry.attributes, placed = skinPlacer(mesh, new THREE.Matrix4())
      for (let i = 0; i < position.count; i++) {
        placed(i, point)
        if (!Number.isFinite(point.lengthSq())) throw Error('Invalid posed vertex')
        box.expandByPoint(point)
        check?.(point)
      }
    }
    return box
  }
  return { model, root, bounds, dispose() { batch.dispose(); palette.dispose() } }
}

function extremes<T extends object>(base: T, ranges: Partial<Record<keyof T, number[]>>, pose: (p:T) => void) {
  for (const key of Object.keys(base) as (keyof T)[]) {
    for (const value of ranges[key] ?? [0,1]) pose({ ...base, [key]:value })
  }
}

it.each([0,1,2,3,4])('Emberling %i reaches the ground and curls inside its sleeping space', variant => {
  const { model, bounds, dispose } = fixture('Emberling',variant,
    (ctx,root) => emberling(ctx,root,legs,.4,variant), [6000,1500,350],22,.09)
  const place = (p: EmberlingLook) => {
    const y = .4-.285*p.curl
    model.rig.trunk.position.y = y
    model.rig.legs.forEach(({upper,lower,cannon,foot},i) => {
      const z = legs[i].footZ
      upper.position.set(-.02,y,legs[i].hipZ)
      upper.rotation.z = .9+.48*p.curl
      lower.position.set(-.02+leg.upper*Math.sin(upper.rotation.z),y-leg.upper*Math.cos(upper.rotation.z),z)
      // Intersect the shin and cannon circles behind the knee to fold the Z.
      const dx = -lower.position.x, dy = leg.ankle-lower.position.y, distance = Math.hypot(dx,dy)
      const along = (leg.lower**2-leg.cannon**2+distance**2)/(2*distance)
      const height = Math.sqrt(leg.lower**2-along**2)
      const x = (along*dx+height*dy)/distance, rise = (along*dy-height*dx)/distance
      lower.rotation.z = Math.atan2(x,-rise)
      cannon.position.set(x,rise,0).add(lower.position)
      cannon.rotation.z = Math.atan2(-cannon.position.x,cannon.position.y-leg.ankle)
      foot.position.set(0,0,z)
    })
    model.pose(p,1.8)
    return bounds()
  }
  const box = place(rest)
  const point = new THREE.Vector3(), q = new THREE.Quaternion()
  model.eyes.getWorldPosition(point)
  model.eyes.getWorldQuaternion(q)
  expect(Math.abs(model.length/(model.nose.getWorldPosition(new THREE.Vector3()).x-box.min.x)-1)).toBeLessThan(.05)
  place({ ...rest, thrust:.06 })
  expect(model.eyes.getWorldPosition(new THREE.Vector3()).sub(point).x).toBeCloseTo(.06)
  expect(q.angleTo(model.eyes.getWorldQuaternion(new THREE.Quaternion()))).toBeLessThan(.001)
  place({ ...rest, dip:1, headYaw:.3, tilt:.5 })
  expect(Math.abs(model.nose.getWorldPosition(point).y)).toBeLessThan(.02)
  const size = place({ ...rest,curl:1,tailWrap:1,fluff:1,sleep:1 }).getSize(point)
  expect(size.x).toBeLessThanOrEqual(.5)
  expect(size.y).toBeLessThanOrEqual(.24)
  expect(size.z).toBeLessThanOrEqual(.4)
  const fan = model.rig.trunk.getObjectByName('Tail fan')!
  const snout = fan.worldToLocal(model.nose.getWorldPosition(point))
  expect(Math.abs(snout.y)).toBeLessThan(.022)
  expect(Math.abs(snout.z)).toBeLessThan(.063)
  expect(snout.x).toBeGreaterThan(-.14)
  expect(snout.x).toBeLessThan(-.04)
  extremes(rest, { headYaw:[-1.9,1.9],headPitch:[-.8,.8],tilt:[-.7,.7],thrust:[-.06,.06],
    tailYaw:[-.9,.9], tailPitch:[-.5,.9], armFlap:[-1,1] },place)
  place({ ...rest,pace:1,neck:1,arms:1,armFlap:-1,crest:1,tailPitch:.7,headYaw:-1.9 })
  dispose()
})

const glide: GlasswingPose = {
  spread:1, flex:0, flap:0, dihedral:0, billow:0, headYaw:0, headPitch:0, tilt:0, neck:0,
  legs:0, grip:0, hang:0, beak:0, sleep:0,
}

it.each([0,1,2,3,4])('Glasswing %i spreads a joined wing and turns about the perch', variant => {
  const { model, root, bounds, dispose } = fixture('Glasswing',variant,
    (ctx,group) => glasswing(ctx,group,variant),[7000,2000,500],16)
  const ankles: THREE.Object3D[] = [], panels: THREE.Object3D[] = []
  root.traverse(node => {
    if (node.name === 'Ankle') ankles.push(node)
    if (['Upper wing','Forewing','Flight finger'].includes(node.name)) panels.push(node)
  })
  expect(ankles).toHaveLength(2)
  expect(panels).toHaveLength(6)
  const a = new THREE.Vector3(), b = new THREE.Vector3()
  function place(p: GlasswingPose) {
    model.pose(p,2)
    const box = bounds()
    // Both the leading and trailing corners of each hinge must agree.
    for (const [index,side] of [-1,1].entries()) for (let i = 0; i < 2; i++) {
      const j = index*3+i
      for (const x of [-.25,.14]) {
        a.set(x,0,side*(i ? .363 : .34)).applyMatrix4(panels[j].matrixWorld)
        b.set(x,0,0).applyMatrix4(panels[j+1].matrixWorld)
        if (a.distanceTo(b) > .001) throw Error('Open wing seam')
      }
    }
    return box
  }
  const size = place(glide).getSize(a)
  expect(Math.abs(size.z/model.span-1)).toBeLessThan(.05)
  expect(Math.abs(size.x/model.length-1)).toBeLessThan(.05)
  extremes(glide, { flap:[-1,1],dihedral:[0,.35],headYaw:[-1.5,1.5],headPitch:[-1,1],tilt:[-.6,.6] },place)
  place({ ...glide, spread:.51, flex:.81, flap:-.95, billow:1, dihedral:.12 })
  expect(model.perch.y).toBeLessThan(0)
  for (let step = 0; step <= 10; step++) {
    place({ ...glide,spread:0,legs:1,grip:1,hang:step/10,sleep:1 })
    const centre = ankles[0].getWorldPosition(a).lerp(ankles[1].getWorldPosition(b),.5)
    expect(centre.distanceTo(model.perch)).toBeLessThan(1e-6)
    // The body can hang vertically. No link from chest to beak should
    // double back on its parent as the Glasswing takes its weight.
    for (let link = model.nose.parent; link && link.parent !== root; link = link.parent) {
      expect(a.set(1,0,0).applyQuaternion(link.quaternion).x).toBeGreaterThan(0)
    }
  }
  place({ ...glide, hang:1 })
  expect(ankles[0].getWorldPosition(a).lerp(ankles[1].getWorldPosition(b),.5).distanceTo(model.perch)).toBeLessThan(1e-6)
  let radius = 0
  const hanging = bounds(point => {
    radius = Math.max(radius,Math.hypot(point.x-model.perch.x,point.z-model.perch.z))
  })
  expect(radius).toBeLessThanOrEqual(.25)
  expect(model.perch.y-hanging.min.y).toBeLessThanOrEqual(1.25)
  dispose()
})
