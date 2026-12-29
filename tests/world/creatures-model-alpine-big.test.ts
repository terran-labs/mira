import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { materials, randomStream, type Coat } from '../../src/world/creatures/worldFauna/sculpt'
import type { CreatureMember, LegSpec } from '../../src/world/creatures/plan'
import { newCreaturePose } from '../../src/world/creatures/pose'
import { applyCreaturePose, type CreatureRig } from '../../src/world/creatures/rig'
import { bearLegs, bearScale, blackBear, elk, elkLegs, elkScale } from '../../src/world/creatures/alpineBig/models'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { slotsOf } from './skinSlots'

const seeds = [373048,1,4242,90210]

class Sample extends FaunaBatch {
  readonly pieces: Parameters<FaunaBatch['add']>[] = []
  override add(...part: Parameters<FaunaBatch['add']>) {
    // A list of its own: the batch empties the one it was given once the parts are merged.
    const [anchor, glossy, levels, bend] = part
    this.pieces.push([anchor, glossy, levels.slice(), bend])
    super.add(...part)
  }
}

function fixture<T>(name: string, seed: number, build: (ctx: Coat, root: THREE.Group) => T) {
  const top = new THREE.Group(), root = new THREE.Group(), batch = new Sample()
  root.name = name
  top.add(root)
  const palette = materials(false)
  const model = build({ mobile:false, batch, palette, random:randomStream(seed) }, root)
  batch.build(top,palette.fur,palette.polished,false)
  const meshes = top.children.filter((m): m is THREE.SkinnedMesh => m instanceof THREE.SkinnedMesh && m.name.startsWith(name))
  const budgets = [9000,2400,500]
  const bones = meshes[0].skeleton.bones
  const bound = new Set<number>()
  const bent = new Set<number>()
  const draws: number[] = [], vertices: number[] = []
  for (let level = 0; level < 3; level++) {
    root.userData.level = level
    batch.sync()
    let count = 0, calls = 0
    for (const mesh of meshes) if (mesh.visible) {
      calls++
      const { position, normal, color } = mesh.geometry.attributes
      expect(mesh.geometry.index!.count).toBeGreaterThan(position.count)
      const n = new THREE.Vector3()
      for (let i = 0; i < position.count; i++) {
        const slots = slotsOf(mesh, i, true)
        if (slots.length > 1) bent.add(level)
        if (!level) for (const k of slots) bound.add(k)
        if (!(Math.abs(n.fromBufferAttribute(normal,i).length()-1) < .001)) throw Error('Invalid normal')
        const r = color.getX(i), g = color.getY(i), b = color.getZ(i)
        if (!Number.isFinite(r+g+b)) throw Error('Invalid colour')
        count++
      }
    }
    vertices.push(count)
    draws.push(calls)
  }
  if (seed === seeds[0]) console.info(name, { bones:bones.length, triangles:batch.triangles, vertices, draws })
  expect(bound.size).toBe(bones.length)
  expect(bent.size).toBe(budgets.length)
  batch.triangles.forEach((n,i) => {
    expect(n).toBeGreaterThan(0)
    expect(n).toBeLessThanOrEqual(budgets[i])
    expect(draws[i]).toBeLessThanOrEqual(i ? 1 : 2)
    expect(vertices[i]).toBeGreaterThan(0)
  })
  function bounds(level?: number) {
    root.userData.level = level ?? 0
    batch.sync()
    root.updateMatrixWorld(true)
    const box = new THREE.Box3(), point = new THREE.Vector3()
    for (const mesh of meshes) {
      if (level !== undefined && !mesh.visible) continue
      const { position } = mesh.geometry.attributes, placed = skinPlacer(mesh, new THREE.Matrix4())
      for (let i = 0; i < position.count; i++) {
        placed(i, point)
        if (!Number.isFinite(point.lengthSq())) throw Error('Invalid posed vertex')
        box.expandByPoint(point)
      }
    }
    box.min.divideScalar(root.scale.x)
    box.max.divideScalar(root.scale.x)
    return box
  }
  const soles = bones.filter(b => b.parent?.name === 'Foot')
  expect(soles).toHaveLength(4)
  const matrices = () => bones.map(bone => bone.matrixWorld.toArray())
  return { model, meshes, parts:batch.pieces, bounds, soles, matrices, dispose() {
    batch.dispose()
    palette.dispose()
    expect(top.children).toEqual([root])
  } }
}

function stride(rig: CreatureRig, specs: readonly LegSpec[], seed: number,
  soles: THREE.Object3D[], carry: () => void) {
  const scale = rig.root.scale.x
  const walk = { phases:[0,.5,.75,.25], duty:.72, stride:.58, speed:.78, lift:.083, bob:.012, bobRate:2, rock:0 }
  const member: CreatureMember = {
    spec:{ species:{legs:specs,walk,fast:walk,radius:1.55,turnRadius:2,hurryOver:1},scale,lag:0,side:0 },
    x:0,z:0,hx:1,hz:0,legs:[],seed,
  }
  const pose = newCreaturePose(4)
  const point = new THREE.Vector3()
  for (const moving of [0,2,1,3,-1]) {
    pose.feet.forEach((foot,i) => {
      foot.x = specs[i].footX*scale
      foot.z = specs[i].footZ*scale
      foot.y = i === moving ? walk.lift*scale : 0
      foot.swing = i === moving ? .5 : 0
      foot.stance = i === moving ? 0 : 1
    })
    applyCreaturePose(rig,member,pose)
    carry()
    // Inspect the visible bones, not just the walk solver's joint inputs.
    soles.forEach((bone,i) => {
      const {x,y,z} = pose.feet[i]
      expect(bone.getWorldPosition(point).distanceTo(new THREE.Vector3(x,y,z))).toBeLessThan(1e-6)
    })
  }
}

for (const kind of ['adult','cub'] as const) {
  it.each(seeds)('Black bear '+kind+' can sit, scent and roll without moving the walk rig, seed %i', seed => {
    const { model, bounds, soles, matrices, dispose } = fixture(kind,seed,(ctx,root) => blackBear(ctx,root,kind))
    const scale = bearScale[kind]
    expect(model.rig.root.scale.x).toBe(scale)
    const rest = { stand:0,sit:0,roll:0,scratch:0,sniff:0,yaw:0,blink:0 }
    const carry = () => { model.pose(rest); bounds() }
    stride(model.rig,bearLegs,seed,soles,carry)
    const snapshot = matrices(), point = new THREE.Vector3()
    const usual = model.nose.getWorldPosition(point).y
    const support = soles[1].getWorldPosition(new THREE.Vector3())
    for (const side of [-1,1]) {
      model.pose({ ...rest, stand:1,sniff:1,yaw:side*.85,scratch:side })
      bounds()
      expect(model.nose.getWorldPosition(point).y).toBeGreaterThan(usual+scale*.6)
      for (const hind of soles.slice(2)) expect(Math.abs(hind.getWorldPosition(point).y)).toBeLessThan(1e-6)
    }
    // She draws one forepaw to her mouth. Sliding the loaded paw
    // forward to meet a seated body would drag it across the ground.
    for (const progress of [0,.25,.5,.75,1,.5,0]) {
      model.pose({ ...rest, sit:1, gather:progress, chew:progress })
      expect(soles[1].getWorldPosition(point).distanceTo(support)).toBeLessThan(1e-6)
    }
    for (const progress of [.25,.5,.75,1]) {
      model.pose({ ...rest,sit:progress,blink:progress })
      bounds()
      model.pose({ ...rest,roll:progress })
      bounds()
    }
    for (const foot of soles) expect(foot.getWorldPosition(point).y).toBeGreaterThan(.46*scale)
    carry()
    expect(matrices()).toEqual(snapshot)
    dispose()
  })
}

// A rigid ear swivels like a paddle, even when the rest of the coat bends.
function earTip(mesh: THREE.SkinnedMesh, ear: THREE.Group) {
  const { bones } = mesh.skeleton
  const { position } = mesh.geometry.attributes
  let shared = false, tip = -1
  for (let i = 0; i < position.count; i++) {
    const slots = slotsOf(mesh,i,true)
    if (!slots.some(k => bones[k].parent === ear)) continue
    if (slots.some(k => bones[k] === ear.parent)) shared = true
    if (tip < 0 || Math.abs(position.getZ(i)) > Math.abs(position.getZ(tip))) tip = i
  }
  expect(shared, mesh.name + ' ear blends into the head').toBe(true)
  return tip
}

// A fixed camera can hide an ear through the beam or a gap under its base.
// Keep the part boundaries from before batching, but inspect the drawn skin.
function earSweep(model: ReturnType<typeof elk>, mesh: THREE.SkinnedMesh, level: number, parts: Sample['pieces']) {
  const head = model.ears[0].parent!, { root } = model.rig
  const points = new Map<number, THREE.Vector3>()
  const rack: THREE.Triangle[] = [], ears: THREE.Triangle[] = [], skull: THREE.Triangle[] = []
  const roots: THREE.Vector3[] = []
  let offset = 0
  for (const [anchor,gloss,levels,bend] of parts) {
    const g = levels[level]
    if (!g || (!level && gloss)) continue
    const faces = anchor === head && !gloss && bend?.bones.length === 1 ? rack
      : anchor === root ? skull : model.ears.some(e => e === anchor) ? ears : null
    if (faces) {
      const vertex = (i: number) => {
        const k = offset + i
        if (!points.has(k)) points.set(k,new THREE.Vector3())
        return points.get(k)!
      }
      const index = g.index!.array
      for (let i = 0; i < index.length; i += 3) {
        if (faces === skull && g.attributes.position.getX(index[i]) < .6) continue
        faces.push(new THREE.Triangle(vertex(index[i]),vertex(index[i+1]),vertex(index[i+2])))
      }
      if (faces === ears) {
        // The first ring has travelled zero along the loft.
        for (let i=0; i<g.attributes.uv.count && !g.attributes.uv.getX(i); i++) roots.push(vertex(i))
      }
    }
    offset += g.attributes.position.count
  }
  expect(roots.length).toBeGreaterThan(0)
  if (root.name === 'bull') expect(rack.length).toBeGreaterThan(0)
  const box = new THREE.Box3(), ray = new THREE.Ray(), hit = new THREE.Vector3()
  const pierces = (a: THREE.Vector3, b: THREE.Vector3, t: THREE.Triangle) => {
    ray.origin.copy(a)
    ray.direction.subVectors(b,a).normalize()
    return ray.intersectTriangle(t.a,t.b,t.c,false,hit) && a.distanceToSquared(hit) <= a.distanceToSquared(b)
  }
  const crosses = (a: THREE.Triangle, b: THREE.Triangle) =>
    pierces(a.a,a.b,b) || pierces(a.b,a.c,b) || pierces(a.c,a.a,b)
  const envelope = new THREE.Box3(), bounds = ears.map(() => new THREE.Box3())
  for (const mode of ['listen','turn','graze','bite','bugle','lie']) for (let step=0; step<=24; step++) {
    const u = step/24
    model.pose({graze:0,listen:0,bugle:0,lie:0,chew:0,blink:0,
      ...(mode === 'turn' ? {listen:1} : mode === 'bite' ? {graze:1} : {[mode]:u}),
      time:3*u,yaw:mode === 'listen' ? 0 : .74*Math.cos(2*Math.PI*u)})
    root.updateMatrixWorld(true)
    const place = skinPlacer(mesh,head.matrixWorld.clone().invert())
    points.forEach((p,i) => place(i,p))
    for (const p of roots) {
      ray.origin.copy(p)
      ray.direction.set(0,0,Math.sign(p.z))
      if (!skull.some(t => ray.intersectTriangle(t.a,t.b,t.c,false,hit))) {
        throw Error(`${mesh.name} ear root exposed during ${mode} at ${u}`)
      }
    }
    if (!rack.length) continue
    envelope.makeEmpty()
    ears.forEach((t,i) => envelope.union(bounds[i].makeEmpty().expandByPoint(t.a).expandByPoint(t.b).expandByPoint(t.c)))
    for (const tine of rack) {
      box.makeEmpty().expandByPoint(tine.a).expandByPoint(tine.b).expandByPoint(tine.c)
      if (!box.intersectsBox(envelope)) continue
      for (let i=0; i<ears.length; i++) {
        if (box.intersectsBox(bounds[i]) && (crosses(ears[i],tine) || crosses(tine,ears[i]))) {
          throw Error(`${mesh.name} ear through antler during ${mode} at ${u}`)
        }
      }
    }
  }
}

// A bright corner without a rim used to drag a pale streak across the ribs.
// Check the actual skin, leaving out the loose triangles of the guard hairs.
function calfMarkings(skin: THREE.BufferGeometry) {
  const { position, color } = skin.attributes, faces = skin.index!.array
  const around = Array.from({ length: position.count }, () => new Set<number>())
  for (let k = 0; k < faces.length; k++) around[faces[k]].add(faces[k%3 === 2 ? k-2 : k+1])
  const centres: THREE.Vector3[] = []
  for (let i = 0; i < position.count; i++) {
    const p = new THREE.Vector3().fromBufferAttribute(position,i)
    if (around[i].size < 3 || p.x < -.44 || p.x > .22 || p.y < 1.04 || p.y > 1.43) continue
    if (color.getY(i) < .5 || [...around[i]].some(j => color.getY(j) > color.getY(i))) continue
    for (const j of around[i]) {
      const q = new THREE.Vector3().fromBufferAttribute(position,j)
      // A spoke must stop well before the next row of spots.
      expect(p.distanceTo(q), 'stretched spot from ' + p.toArray() + ' to ' + q.toArray()).toBeLessThan(.075)
    }
    centres.push(p)
  }
  for (const sign of [-1,1]) {
    const side = centres.filter(p => p.z * sign > 0)
    expect(side.some(p => p.y > 1.3), 'missing spots on the back').toBe(true)
    expect(side.some(p => p.y < 1.2), 'missing flank spots').toBe(true)
  }
  return centres
}

for (const kind of ['bull','cow','calf'] as const) {
  it.each(seeds)('Elk '+kind+' can graze, listen, call and bed down, seed %i', seed => {
    const { model, meshes, parts, bounds, soles, matrices, dispose } = fixture(kind,seed,(ctx,root) => elk(ctx,root,kind))
    const scale = elkScale[kind]
    expect(model.rig.root.scale.x).toBe(scale)
    if (kind === 'calf') {
      const coat = parts.find(([anchor]) => anchor === model.rig.root)![2]
      const near = calfMarkings(coat[0]!), middle = calfMarkings(coat[1]!)
      for (const [a,b] of [[near,middle],[middle,near]]) for (const p of a) {
        expect(b.some(q => q.z*p.z > 0 && Math.hypot(q.x-p.x,q.y-p.y) < .01), 'moving spot at ' + p.toArray()).toBe(true)
      }
    }
    const rest = { graze:0, listen:0, bugle:0, lie:0, chew:0, yaw:0, blink:0 }
    const carry = () => { model.pose(rest); bounds() }
    stride(model.rig,elkLegs,seed,soles,carry)
    const snapshot = matrices(), point = new THREE.Vector3()
    const usual = model.eyes.getWorldPosition(point).y/scale
    if (seed === seeds[0]) {
      for (const [level,mesh] of meshes.filter(m => m.name.endsWith(' coat')).entries()) {
        earSweep(model,mesh,level,parts)
        const tips = model.ears.map(ear => earTip(mesh,ear))
        if (!mesh.name.includes('near')) continue
        // In the skull's frame the tips keep travelling after the cups
        // reverse. Sample a whole flick without fixing its speed or angle.
        const head = model.ears[0].parent!
        const trace = model.ears.map(() => ({ cup: [] as number[], tip: [] as number[] }))
        for (let frame = 0; frame <= 180; frame++) {
          model.pose({ ...rest, time:frame/60 })
          model.rig.root.updateMatrixWorld(true)
          const place = skinPlacer(mesh,head.matrixWorld.clone().invert())
          model.ears.forEach((ear,i) => {
            trace[i].cup.push(ear.rotation.z)
            trace[i].tip.push(-place(tips[i],point).x)
          })
        }
        for (const { cup, tip } of trace) {
          expect(tip.indexOf(Math.max(...tip))).toBeGreaterThan(cup.indexOf(Math.max(...cup)))
        }
      }
    }
    for (const yaw of [-.7,0,.7]) {
      model.pose({ ...rest,graze:1,yaw })
      bounds()
      const muzzle = model.nose.getWorldPosition(point).y/scale
      expect(muzzle).toBeGreaterThanOrEqual(0)
      expect(muzzle).toBeLessThan(.08)
    }
    model.pose({ ...rest,listen:1 })
    const raised = model.eyes.getWorldPosition(point).y/scale
    expect(raised).toBeGreaterThan(usual)
    for (const level of [0,1,2]) {
      const crown = bounds(level).max.y-raised
      // Only the bull carries a beam well above the ear tips.
      expect(crown > .65).toBe(kind === 'bull')
    }
    model.pose({ ...rest,bugle:1 })
    bounds()
    expect(model.jaw.rotation.z).toBeLessThan(0)
    expect(model.nose.getWorldPosition(point).y/scale).toBeGreaterThan(usual)
    for (const lie of [.25,.5,.75,1]) {
      model.pose({ ...rest,lie,chew:.7,blink:lie })
      bounds()
    }
    expect(model.eyes.getWorldPosition(point).y/scale).toBeLessThan(usual-.55)
    expect(model.eyes.scale.y).toBeLessThan(.05)
    expect(Math.abs(model.jaw.position.z)).toBeGreaterThan(0)
    carry()
    expect(matrices()).toEqual(snapshot)
    dispose()
  })
}
