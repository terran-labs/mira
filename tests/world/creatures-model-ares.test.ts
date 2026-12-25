import * as T from 'three/webgpu'
import { expect, it } from 'vitest'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { materials, randomStream, type Coat } from '../../src/world/creatures/worldFauna/sculpt'
import { dustSkimmer } from '../../src/world/creatures/aresFauna/models/dustSkimmer'
import { rustTumbler } from '../../src/world/creatures/aresFauna/models/rustTumbler'
import type { SkimmerPose, TumblerPose } from '../../src/world/creatures/aresFauna/models/types'
import { TUMBLER_RADIUS } from '../../src/world/creatures/aresFauna/plan'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { slotsOf } from './skinSlots'

const seeds = [373048, 1, 4242, 90210]
type Bounds = (tier: number, visit?: (p: T.Vector3) => void) => T.Box3

/** Measure the same weighted vertices the production batch submits. */
function examine<Model>(name: string, make: (ctx: Coat, root: T.Group) => Model,
  check: (model: Model, bounds: Bounds) => void) {
  for (const [sample, seed] of seeds.entries()) {
    const mobile = sample >= seeds.length / 2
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
      if (seed === seeds[0]) console.log(name, 'triangles', batch.triangles,
        'vertices by draw', meshes.map(m => m.geometry.attributes.position.count), 'bones', bones.length)
      // The tumbler uses eight saddles, twelve leg joints, neck, head, lids and tail.
      // The skimmer uses fourteen wing joints, three tail joints, two eyes, two cheek fins and a breast.
      expect(bones.length).toBeLessThanOrEqual(24)
      for (const mesh of meshes) {
        const { position, normal, color, uv } = mesh.geometry.attributes
        for (const attr of [position, normal, color, uv]) expect(attr.array.every(Number.isFinite)).toBe(true)
        expect(mesh.geometry.index!.count).toBeGreaterThan(position.count)
        const n = new T.Vector3()
        for (let i = 0; i < position.count; i++) {
          if (n.fromBufferAttribute(normal, i).lengthSq() < .98) throw Error('Missing smooth normal')
          for (const k of slotsOf(mesh, i, true)) bound.add(k)
        }
      }
      expect(bound.size).toBe(bones.length)
      for (const [tier, limit] of [6000, 1600, 400].entries()) {
        expect(batch.triangles[tier]).toBeGreaterThan(0)
        expect(batch.triangles[tier]).toBeLessThanOrEqual(limit)
      }
      check(model, (tier, visit) => {
        root.userData.level = tier
        batch.sync()
        top.updateMatrixWorld(true)
        const draws = meshes.filter(m => m.visible)
        expect(draws).toHaveLength(tier === 0 ? 2 : 1)
        const box = new T.Box3(), v = new T.Vector3()
        for (const mesh of draws) {
          const position = mesh.geometry.attributes.position
          const place = skinPlacer(mesh, new T.Matrix4())
          for (let i = 0; i < position.count; i++) {
            place(i, v)
            if (!Number.isFinite(v.x + v.y + v.z)) throw Error('Invalid posed vertex')
            visit?.(v)
            box.expandByPoint(v)
          }
        }
        return box
      })
    } finally {
      batch.dispose()
      palette.dispose()
    }
    expect(top.children).toEqual([root])
  }
}

it('keeps the skimmer continuous in size and clear of sand when it settles', () => {
  examine('Dust skimmer', dustSkimmer, (model, bounds) => {
    const glide: SkimmerPose = { ripple: 0, amplitude: 0, bank: 0, settle: 0, look: 0, blink: 0 }
    const rest = { ...glide, settle: 1 }
    for (const tier of [0, 1, 2]) {
      model.pose(glide)
      const initial = bounds(tier)
      expect(Math.abs(initial.getSize(new T.Vector3()).z / model.span - 1)).toBeLessThan(.05)
      // The route guarantees a hand's width of air plus the banked
      // half span. Check the moving skin against that same ground plane.
      for (const bank of [-.5, 0, .5]) {
        const clearance = .1 + Math.abs(Math.sin(bank)) * model.span / 2
        for (let frame = 0; frame < 6; frame++) {
          model.pose({ ...glide, amplitude: 1, bank, ripple: frame * Math.PI / 3 })
          expect(bounds(tier).min.y + clearance).toBeGreaterThan(0)
        }
      }
      for (const sign of [-1, 1]) {
        // The bank in the route points into the bend. The wing on
        // that side must be lower, even on the coarsest mesh.
        model.pose({ ...glide, bank: sign * .4 })
        const inside = new T.Box3(), outside = new T.Box3()
        bounds(tier, v => {
          if (Math.abs(v.z) > .35 * model.span) (v.z * sign > 0 ? inside : outside).expandByPoint(v)
        })
        expect(inside.isEmpty() || outside.isEmpty()).toBe(false)
        expect(inside.max.y).toBeLessThan(outside.min.y)
        const wave = { ...glide, ripple: sign * 2, amplitude: 1, bank: sign, look: sign * .65, blink: 1 }
        model.pose(wave)
        bounds(tier)
        model.pose({ ...wave, settle: .5 })
        bounds(tier)
        model.pose({ ...wave, settle: 1 })
        expect(bounds(tier).min.y).toBeGreaterThanOrEqual(-.002)
      }
      model.pose(rest)
      const flat = bounds(tier)
      expect(flat.min.y).toBeLessThan(.025)
      for (const eye of model.eyes) expect(eye.getWorldPosition(new T.Vector3()).y).toBeGreaterThan(0)
      model.pose(glide)
      expect(bounds(tier).equals(initial)).toBe(true)
    }
  })
})

it('closes the tumbler around its rolling centre and unfolds into supported poses', () => {
  examine('Rust tumbler', rustTumbler, (model, bounds) => {
    expect(model.radius).toBe(TUMBLER_RADIUS)
    const quiet: TumblerPose = { curl: 0, roll: 0, stride: 0, trot: 0, stand: 0, yaw: 0, pitch: 0, blink: 0 }
    for (const tier of [0, 1, 2]) {
      model.pose(quiet)
      const initial = bounds(tier)
      const nose = model.nose.getWorldPosition(new T.Vector3())
      expect(Math.abs(initial.getSize(new T.Vector3()).x / model.length - 1)).toBeLessThan(.09)
      // A correctly sized ball can still skid down a dune if its
      // plates ignore the roll or turn about the wrong centre.
      const centre = new T.Vector3(0, model.radius, 0)
      const point = new T.Vector3()
      const closed: T.Vector3[] = []
      for (const phase of [0, .25, .5, .75, 1]) {
        model.pose({ ...quiet, trot: 1, stride: phase * 2 * Math.PI, blink: phase })
        bounds(tier)
        model.pose({ ...quiet, curl: phase })
        expect(bounds(tier).min.y).toBeGreaterThan(-.015)
        const roll = phase * 3.7
        const unroll = new T.Matrix4().makeRotationZ(roll)
        model.pose({ ...quiet, curl: 1, roll })
        let k = 0, drift = 0
        const ball = bounds(tier, v => {
          if (phase === 0) closed.push(v.clone().sub(centre))
          else drift = Math.max(drift, point.copy(v).sub(centre).applyMatrix4(unroll).distanceTo(closed[k++]))
        })
        expect(drift).toBeLessThan(1e-5)
        for (const d of ball.getSize(new T.Vector3()).toArray()) {
          expect(Math.abs(d / (2 * model.radius) - 1)).toBeLessThan(.1)
        }
        expect(ball.min.y).toBeGreaterThan(-.005)
      }
      for (const sign of [-1, 1]) {
        model.pose({ ...quiet, stand: 1, yaw: sign * .75, pitch: sign * .35 })
        const up = bounds(tier)
        expect(up.min.y).toBeGreaterThan(-.015)
        expect(model.nose.getWorldPosition(new T.Vector3()).y).toBeGreaterThan(nose.y)
      }
      model.pose(quiet)
      expect(bounds(tier).equals(initial)).toBe(true)
    }
  })
})
