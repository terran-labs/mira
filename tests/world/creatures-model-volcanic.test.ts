import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { randomStream, type Coat } from '../../src/world/creatures/worldFauna/sculpt'
import type { CreatureMember } from '../../src/world/creatures/plan'
import { newCreaturePose } from '../../src/world/creatures/pose'
import { applyCreaturePose } from '../../src/world/creatures/rig'
import { basaltTortoise, cinderMoth, tortoiseLegs, volcanicMaterials } from '../../src/world/creatures/volcanicFauna/models'
import { newFamilyPose, volcanicPose } from '../../src/world/creatures/volcanicFauna/pose'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { slotsOf } from './skinSlots'

const seeds = [373048,1,4242,90210]

function fixture<T>(name: string, variant: number, build: (ctx: Coat, root: THREE.Group) => T,
  budgets = [6000,1600,400]) {
  const top = new THREE.Group(), root = new THREE.Group(), batch = new FaunaBatch()
  root.name = name
  top.add(root)
  const palette = volcanicMaterials(false)
  expect(palette.fur.emissiveNode).toBeTruthy()
  const model = build({ mobile:false, batch, palette, random:randomStream(seeds[variant]) }, root)
  batch.build(top,palette.fur,palette.polished,false)
  const meshes = top.children.filter((m): m is THREE.SkinnedMesh => m instanceof THREE.SkinnedMesh && m.name.startsWith(name))
  const bones = meshes[0].skeleton.bones
  const bound = new Set<number>()
  const draws: number[] = [], vertices: number[] = [], accents: number[] = []
  for (let level = 0; level < 3; level++) {
    root.userData.level = level
    batch.sync()
    let count = 0, hot = 0, calls = 0
    for (const mesh of meshes) if (mesh.visible) {
      calls++
      const { position, normal, color } = mesh.geometry.attributes
      expect(mesh.geometry.index!.count).toBeGreaterThan(position.count)
      const n = new THREE.Vector3()
      for (let i = 0; i < position.count; i++) {
        for (const k of slotsOf(mesh, i, true)) if (!level) bound.add(k)
        if (!(Math.abs(n.fromBufferAttribute(normal,i).length()-1) < .001)) throw Error('Invalid normal')
        const r = color.getX(i), g = color.getY(i), b = color.getZ(i)
        if (!Number.isFinite(r+g+b)) throw Error('Invalid colour')
        if (r-b > .88) hot++
        count++
      }
    }
    vertices.push(count)
    accents.push(hot/count)
    draws.push(calls)
  }
  if (!variant) console.info(name, { bones:bones.length, triangles:batch.triangles, vertices, draws, accents })
  expect(bound.size).toBe(bones.length)
  batch.triangles.forEach((n,i) => {
    expect(n).toBeGreaterThan(0)
    expect(n).toBeLessThanOrEqual(budgets[i])
    expect(draws[i]).toBeLessThanOrEqual(i ? 1 : 2)
    expect(accents[i]).toBeGreaterThan(0)
  })
  function bounds() {
    root.updateMatrixWorld(true)
    const box = new THREE.Box3(), point = new THREE.Vector3()
    for (const mesh of meshes) {
      const { position } = mesh.geometry.attributes, placed = skinPlacer(mesh, new THREE.Matrix4())
      for (let i = 0; i < position.count; i++) {
        placed(i, point)
        if (!Number.isFinite(point.lengthSq())) throw Error('Invalid posed vertex')
        box.expandByPoint(point)
      }
    }
    return box
  }
  const heat = () => bones[0].userData.volcanicLight as number
  const matrices = () => bones.map(bone => bone.matrixWorld.toArray())
  return { model, bounds, heat, matrices, dispose() {
    batch.dispose()
    palette.dispose()
    expect(top.children).toEqual([root])
  } }
}

it.each([0,1,2,3])('Cinder moth %i folds all four wings and returns to the same glide', variant => {
  const { model, bounds, matrices, heat, dispose } = fixture('Cinder moth',variant,
    (ctx,root) => cinderMoth(ctx,root,variant), [7500,1600,400])
  const glide = { spread:1, beat:0, feelers:0, glow:0 }
  model.pose(glide)
  const size = bounds().getSize(new THREE.Vector3())
  expect(Math.abs(size.z/model.span-1)).toBeLessThan(.05)
  expect(new Set(model.wings).size).toBe(4)
  const restLight = heat(), snapshot = matrices()
  for (const beat of [-1,1]) {
    model.pose({ ...glide,beat,feelers:beat,glow:1 })
    const open = bounds()
    expect(open.max.y).toBeLessThan(.16)
    expect(open.min.y).toBeGreaterThan(-.16)
    for (const wing of model.wings) {
      const localTip = new THREE.Vector3(0,0,Math.sign(wing.position.z)*.08)
      expect(beat*wing.localToWorld(localTip).y).toBeGreaterThan(0)
    }
  }
  expect(heat()).toBeGreaterThan(restLight)
  model.pose({ ...glide, spread:0 })
  const folded = bounds()
  expect(folded.max.z-folded.min.z).toBeLessThan(size.z*.8)
  expect(folded.min.y).toBeCloseTo(-.032,2)
  model.pose(glide)
  bounds()
  expect(matrices()).toEqual(snapshot)
  dispose()
})

it.each([0,1,2,3])('Basalt tortoise %i plants its feet, grazes and tucks under the rim', variant => {
  const { model, bounds, matrices, heat, dispose } = fixture('Basalt tortoise',variant,
    // More than the usual 1,600 and 400: with fewer samples the glowing joints between its plates smear until the
    // whole shell reads as lava from six metres off. There is one small herd in a world.
    (ctx,root) => basaltTortoise(ctx,root,variant), [6000,2100,1500])
  const walk = { phases:[0,.5,.75,.25],duty:.76,stride:.35,speed:.24,lift:.064,bob:.01,bobRate:2,rock:0 }
  const member: CreatureMember = {
    spec:{ species:{ legs:tortoiseLegs,walk,fast:walk,radius:1.47,turnRadius:1.5,hurryOver:1 },
      scale:1,lag:0,side:0 },
    x:0,z:0,hx:1,hz:0,legs:[],seed:seeds[variant],
  }
  const step = newCreaturePose(4)
  // The game tells it of the ground it treads, and its legs bend by the rule for a body that is alive.
  model.rig.tread = () => 0
  const carry = { reach:0,yaw:0,pitch:0,tuck:0,blink:0,bask:0 }
  model.pose(carry)
  for (const lifted of [0,1,2,3,-1]) {
    step.feet.forEach((foot,i) => {
      foot.x = tortoiseLegs[i].footX
      foot.z = tortoiseLegs[i].footZ
      foot.y = i === lifted ? walk.lift : 0
      foot.swing = i === lifted ? .5 : 0
      foot.stance = i === lifted ? 0 : 1
    })
    applyCreaturePose(model.rig,member,step)
    bounds()
    model.rig.legs.forEach(({foot},i) => {
      const {x,y,z} = step.feet[i]
      expect(foot.getWorldPosition(new THREE.Vector3()).toArray()).toEqual([x,y,z])
    })
  }
  const snapshot = matrices(), cool = heat()
  const point = new THREE.Vector3()
  const noseX = model.nose.getWorldPosition(point).x
  for (const yaw of [-.75,0,.75]) for (const pitch of [-.45,.55]) {
    model.pose({ ...carry, reach:1,yaw,pitch,bask:1 })
    bounds()
    model.nose.getWorldPosition(point)
    expect(point.x).toBeGreaterThan(noseX)
    expect(point.y).toBeGreaterThan(0)
    expect(point.x).toBeLessThan(1.47)
  }
  expect(heat()).toBeGreaterThan(cool)
  model.pose({ ...carry, blink:.7 })
  expect(model.eyes.scale.y).toBeLessThan(1)
  model.pose({ ...carry, tuck:1 })
  bounds()
  expect(model.eyes.scale.y).toBeLessThan(.05)
  expect(model.nose.getWorldPosition(point).x).toBeLessThan(model.shellLength/2)
  model.pose(carry)
  bounds()
  expect(matrices()).toEqual(snapshot)

  // At night on a 17% bank the folded front pads sank 4 cm into the rock.
  const bank = (x: number) => .17*x
  const frame = newFamilyPose()
  const stop = { x:0,z:0,activity:'rest' as const }
  const group = { id:0,members:[{...member,seed:0}],stops:[stop],cycle:90,phase:0 }
  model.rig.root.userData.level = 0
  model.rig.tread = bank
  volcanicPose({groups:[group]},0,13,0,bank,frame)
  applyCreaturePose(model.rig,member,frame.body)
  model.pose(frame.look,frame.body)
  expect(model.eyes.scale.y).toBeLessThan(.05)
  for (const {foot} of model.rig.legs) {
    foot.getWorldPosition(point)
    expect(Math.abs(point.y-bank(point.x))).toBeLessThan(.01)
  }
  dispose()
})
