import * as T from 'three/webgpu'
import { expect, it } from 'vitest'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { materials, randomStream, type Coat } from '../../src/world/creatures/worldFauna/sculpt'
import { fennecFox } from '../../src/world/creatures/drylandFauna/models/fennecFox'
import { jerboa } from '../../src/world/creatures/drylandFauna/models/jerboa'
import { burrowingOwl } from '../../src/world/creatures/drylandFauna/models/burrowingOwl'
import { prairieDog } from '../../src/world/creatures/drylandFauna/models/prairieDog'
import { drylandPose, newFrame, type Frame } from '../../src/world/creatures/drylandFauna/pose'
import type { FennecPose, JerboaPose, OwlPose, PrairieDogPose } from '../../src/world/creatures/drylandFauna/models/types'
import { slotsOf } from './skinSlots'

const seeds = [373048, 1, 4242, 90210]
type Bounds = (tier: number) => T.Box3

/** Measure the same weighted vertices the production batch submits. */
function examine<Model>(name: string, maxBones: number, make: (ctx: Coat, root: T.Group) => Model,
  check: (model: Model, bounds: Bounds, root: T.Group) => void, mobile = false) {
  for (const seed of seeds) {
    const batch = new FaunaBatch(), palette = materials(mobile)
    const top = new T.Group(), root = new T.Group()
    root.name = name
    top.add(root)
    const model = make({ batch, palette, random: randomStream(seed), mobile }, root)
    batch.build(top, palette.fur, palette.polished, true)
    try {
      const meshes = top.children.filter((m): m is T.SkinnedMesh => m instanceof T.SkinnedMesh && m.name.startsWith(name))
      const bones = meshes[0].skeleton.bones
      const bound = new Set<number>()
      let bends = false
      if (seed === seeds[0]) console.log(name, 'triangles', batch.triangles,
        'vertices by draw', meshes.map(m => m.geometry.attributes.position.count), 'bones', bones.length)
      expect(bones.length).toBeLessThanOrEqual(maxBones)
      for (const mesh of meshes) {
        const { position, normal, color, uv } = mesh.geometry.attributes
        for (const attr of [position, normal, color, uv]) expect(attr.array.every(Number.isFinite)).toBe(true)
        expect(mesh.geometry.index!.count).toBeGreaterThan(position.count)
        const n = new T.Vector3()
        for (let i = 0; i < position.count; i++) {
          if (n.fromBufferAttribute(normal, i).lengthSq() < .98) throw Error('Missing smooth normal')
          const slots = slotsOf(mesh, i, true)
          if (slots.length > 1) bends = true
          for (const k of slots) bound.add(k)
        }
      }
      expect(bound.size).toBe(bones.length)
      expect(bends).toBe(true)
      for (const [tier, limit] of [6000, 1600, 400].entries()) {
        expect(batch.triangles[tier]).toBeGreaterThan(0)
        expect(batch.triangles[tier]).toBeLessThanOrEqual(limit)
      }
      check(model, tier => {
        root.userData.level = tier
        batch.sync()
        top.updateMatrixWorld(true)
        const draws = meshes.filter(m => m.visible)
        expect(draws).toHaveLength(tier === 0 ? 2 : 1)
        const box = new T.Box3(), v = new T.Vector3()
        for (const mesh of draws) {
          const position = mesh.geometry.attributes.position
          for (let i = 0; i < position.count; i++) {
            mesh.applyBoneTransform(i, v.fromBufferAttribute(position, i))
            if (!Number.isFinite(v.x + v.y + v.z)) throw Error('Invalid posed vertex')
            box.expandByPoint(v)
          }
        }
        return box
      }, root)
    } finally {
      batch.dispose()
      palette.dispose()
    }
    expect(top.children).toEqual([root])
  }
}

const gaze = { yaw: 0, pitch: 0, blink: 0 }
const point = (o: T.Object3D) => o.getWorldPosition(new T.Vector3())

// Allow a few millimetres of overlap for soft paw pads on sand.
function grounded(box: T.Box3) {
  expect(box.min.y).toBeGreaterThan(-.005)
  expect(box.min.y).toBeLessThan(.012)
}

function onSlope(role: 'fox' | 'jerboa', root: T.Group, pose: (p: Frame['look']) => void) {
  const site = { seed:1,town:false,x:0,z:0,dx:.6,dz:.8,phase:0,floor:0 }
  const frame = newFrame()
  const head = root.getObjectByName('nose')!.parent!
  const end = root.getObjectByName(role==='fox' ? 'tail tip' : 'white tip')!
  const paws: T.Object3D[] = []
  root.traverse(o => {
    if (o.name.endsWith(role==='fox' ? ' paw' : ' hind paw')) paws.push(o)
  })
  expect(paws).toHaveLength(role==='fox' ? 4 : 2)
  const stand = (ground: (x: number, z: number) => number) => {
    drylandPose(site,role,{ seconds:0,hour:0,size:4096,visitors:[],watch:14,reach:.24,ground },frame)
    root.rotation.y = frame.yaw
    pose(frame.look)
    return head.getWorldQuaternion(new T.Quaternion())
  }
  const level = stand(() => 0), tailHeight = point(end).y
  for (const [sx,sz] of [[.17,0],[-.17,0],[0,.17],[0,-.17]]) {
    const sand = (x: number,z: number) => sx*x+sz*z
    const clearance = (p: T.Vector3) => p.y-sand(p.x,p.z)
    expect(stand(sand).angleTo(level)).toBeLessThan(Math.PI/180)
    for (const paw of paws) {
      expect(Math.abs(clearance(point(paw)))).toBeLessThan(.01)
      const toe = paw.localToWorld(new T.Vector3(role==='fox' ? 1.5 : 4,0,0))
      expect(Math.abs(clearance(toe))).toBeLessThan(.01)
    }
    expect(Math.abs(clearance(point(end))-tailHeight)).toBeLessThan(.01)
  }
  root.rotation.y = 0
}

it('turns the fennec ears independently and wraps the brush around the sleeping muzzle', () => {
  examine('Fennec', 22, fennecFox, (model, bounds, root) => {
    const rest: FennecPose = { ...gaze, stride: 0, trot: 0, sit: 0, dig: 0, curl: 0, earLeft: 0, earRight: 0 }
    const left = root.getObjectByName('left ear')!, right = root.getObjectByName('right ear')!
    model.pose(rest)
    const l = left.quaternion.clone(), r = right.quaternion.clone()
    model.pose({ ...rest, earLeft: 1 })
    expect(left.quaternion.equals(l)).toBe(false)
    expect(right.quaternion.equals(r)).toBe(true)
    model.pose({ ...rest, earRight: -1 })
    expect(left.quaternion.equals(l)).toBe(true)
    expect(right.quaternion.equals(r)).toBe(false)
    onSlope('fox',root,model.pose)
    for (const tier of [0,1,2]) {
      model.pose(rest)
      const initial = bounds(tier)
      grounded(initial)
      for (const stride of [0, Math.PI/2, Math.PI, 1.5*Math.PI]) {
        model.pose({ ...rest, trot: 1, stride })
        grounded(bounds(tier))
        model.pose({ ...rest, dig: 1, stride })
        grounded(bounds(tier))
      }
      model.pose({ ...rest, sit: 1, yaw: .75, pitch: .35 })
      grounded(bounds(tier))
      model.pose({ ...rest, curl: 1, blink: 1 })
      const asleep = bounds(tier)
      grounded(asleep)
      expect(asleep.max.y).toBeLessThan(initial.max.y)
      const brush = root.getObjectByName('brush 2')!
      const local = brush.worldToLocal(point(model.nose))
      expect(local.x).toBeLessThan(0)
      expect(Math.hypot(local.y, local.z)).toBeLessThan(.04)
      model.pose(rest)
      expect(bounds(tier).equals(initial)).toBe(true)
    }
  })
})

it('lifts both jerboa feet clear during a hop and returns to the same stance after grooming', () => {
  examine('Jerboa', 22, jerboa, (model, bounds, root) => {
    onSlope('jerboa',root,model.pose)
    const rest: JerboaPose = { ...gaze, hop: 0, phase: 0, upright: 0, groom: 0 }
    for (const tier of [0,1,2]) {
      model.pose(rest)
      const initial = bounds(tier)
      grounded(initial)
      model.pose({ ...rest, hop: 1, phase: Math.PI })
      const peak = bounds(tier)
      expect(peak.min.y).toBeGreaterThan(0)
      expect(peak.max.y).toBeGreaterThan(initial.max.y)
      model.pose({ ...rest, hop: 1, phase: 2*Math.PI })
      grounded(bounds(tier))
      model.pose({ ...rest, upright: 1, yaw: -.68 })
      grounded(bounds(tier))
      for (const phase of [0, 1.6, 3.2, 4.8]) {
        model.pose({ ...rest, groom: 1, blink: .6, phase })
        grounded(bounds(tier))
      }
      model.pose(rest)
      expect(bounds(tier).equals(initial)).toBe(true)
    }
  })
})

it('keeps the owl planted through a bob and head turn and opens each wing independently', () => {
  examine('Burrowing owl', 18, burrowingOwl, (model, bounds) => {
    const rest: OwlPose = { ...gaze, bob: 0, flight: 0, flap: 0, stretchLeft: 0, stretchRight: 0 }
    for (const tier of [0,1,2]) {
      model.pose(rest)
      const initial = bounds(tier)
      grounded(initial)
      const bill = point(model.nose)
      model.pose({ ...rest, bob: 1, yaw: 2.4 })
      grounded(bounds(tier))
      expect(point(model.nose).y).toBeLessThan(bill.y)
      expect(point(model.nose).x).toBeLessThan(0)
      model.pose({ ...rest, stretchLeft: 1 })
      const left = bounds(tier)
      expect(left.min.z).toBeLessThan(initial.min.z)
      expect(left.max.z).toBeCloseTo(initial.max.z)
      model.pose({ ...rest, stretchRight: 1 })
      const right = bounds(tier)
      expect(right.max.z).toBeGreaterThan(initial.max.z)
      expect(right.min.z).toBeCloseTo(initial.min.z)
      // Its wings are out before it leaves the ground, and it still stands on its feet.
      model.pose({ ...rest, open: 1 })
      const ready = bounds(tier)
      grounded(ready)
      expect(ready.min.z).toBeLessThan(initial.min.z)
      expect(ready.max.z).toBeGreaterThan(initial.max.z)
      for (const flap of [-1,0,1]) {
        model.pose({ ...rest, flight: 1, flap })
        const wing = bounds(tier)
        expect(wing.min.z).toBeLessThan(initial.min.z)
        expect(wing.max.z).toBeGreaterThan(initial.max.z)
        expect(wing.min.y + .25).toBeGreaterThan(0)
      }
      model.pose(rest)
      expect(bounds(tier).equals(initial)).toBe(true)
    }
  })
})

it.each([false,true])('grounds the prairie dog, reaches to greet and lifts the paws in a jump (mobile %s)', mobile => {
  examine('Prairie dog', 19, prairieDog, (model, bounds, root) => {
    const rest: PrairieDogPose = { ...gaze, stride: 0, walk: 0, stand: 0, yip: 0, greet: 0 }
    for (const slopeX of [-.18,.18]) {
      const slopeZ = .075
      model.pose({ ...rest, slopeX, slopeZ })
      for (const side of ['left','right']) {
        const sole = point(root.getObjectByName(side+' fore paw')!)
        expect(sole.y).toBeCloseTo(sole.x*slopeX+sole.z*slopeZ, 4)
      }
    }
    for (const tier of [0,1,2]) {
      model.pose(rest)
      const initial = bounds(tier)
      grounded(initial)
      const nose = point(model.nose)
      for (const stride of [0,1.6,3.2,4.8]) {
        model.pose({ ...rest, walk: 1, stride })
        grounded(bounds(tier))
      }
      model.pose({ ...rest, greet: 1 })
      grounded(bounds(tier))
      expect(point(model.nose).x).toBeGreaterThan(nose.x)
      model.pose({ ...rest, stand: 1, yaw: -.7 })
      grounded(bounds(tier))
      expect(point(model.nose).y).toBeGreaterThan(nose.y)
      const jump = { ...rest, yip: 1 }
      model.pose(jump)
      const apex = bounds(tier)
      expect(apex.min.y).toBeGreaterThan(0)
      const paws = root.getObjectsByProperty('name','fingertips')
      expect(paws).toHaveLength(2)
      for (const paw of paws) expect(point(paw).y).toBeGreaterThan(point(model.nose).y)
      model.pose(jump)
      expect(bounds(tier).equals(apex)).toBe(true)
      model.pose(rest)
      expect(bounds(tier).equals(initial)).toBe(true)
    }
  }, mobile)
})
