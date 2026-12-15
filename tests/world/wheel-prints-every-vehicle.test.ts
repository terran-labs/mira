/**
 * Issue 708, owner 14 December 2026 on v26.12.1409: "Did we recently break the system that squishes
 * down the grass when vehicles drive over it? I'm not seeing the grass and flowers squish anymore."
 *
 * Bug this catches: a wheel resting on grass that leaves the track map untouched. Each wheel's
 * patch was half its tyre's width (0.17 m for the Omega) on a map of 0.5 m cells, so whether the
 * grass under a tyre lay down depended on where the tyre sat within a cell; about half missed.
 *
 * Every registered vehicle and configuration, read from the registry, settles on flat ground at
 * several offsets within a cell. Its own wheel contract (`vehicleTouch`, from getWaterWheels) is
 * pressed into the map the way GroundCover does it, and every wheel that is down must read a bend.
 * A track pod must press its whole belt, and pods in a line (belts closer than a patch's width,
 * as on the Tank) must leave one unbroken strip, not a row of patches. A build with no wheels (a jet, a hovercraft) flutters grass with its wash,
 * sized from its hull: that measure must be a real size. Pressed grass stays down for the
 * registry's hold before it rises.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { params } from '../../shared/params'
import { createVehicle, VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import { vehicleConfigs } from '../../src/vehicles/configs'
import { Tank } from '../../src/vehicles/Tank'
import { SWISH_CELL, SwishField, coverSwishHold, coverSwishRise, type Footprint } from '../../src/world/terrain/swish'
import { coverTrackTurn, coverWheelPatch, wheelFootprints, wheelTrail, type PrintWheel } from '../../src/world/flora/wheelPrints'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

const BUILDS: { kind: VehicleKind | 'tank'; config: number; name: string }[] = [
  ...VEHICLE_KINDS.flatMap(({ kind }) => {
    const configs = vehicleConfigs(kind, { includeLabOnly: true })
    return (configs.length ? configs : [{ id: 0, name: 'standard' }]).map(c => ({ kind, config: c.id, name: `${kind} ${c.name}` }))
  }),
  // Built but hidden from the registry while the owner has it off (available.ts): held here too.
  ...(VEHICLE_KINDS.some(v => v.kind === 'tank') ? [] : [{ kind: 'tank' as const, config: 0, name: 'tank (hidden)' }]),
]

/** Offsets across one map cell, so a patch cannot pass by landing on a cell centre. */
const OFFSETS = [0, 0.3, 0.55, 0.8].map(f => f * SWISH_CELL)

describe('every vehicle resting on grass presses it under each wheel (issue 708)', () => {
  for (const build of BUILDS) {
    it(build.name, () => {
      let checked = 0
      for (const off of OFFSETS) {
        const h = harness()
        const at = new THREE.Vector3(off, 1.5, off)
        const v = build.kind === 'tank' ? new Tank(h.game, h.terrain, at, 0) : createVehicle(h.game, h.terrain, build.kind, at, 0, build.config)
        h.step(v, 120)
        const touch = (v.object.userData.vehicleTouch as () => { wheels?: readonly PrintWheel[]; zorbRadius: number })()
        const wheels = touch.wheels ?? []
        if (wheels.length === 0) {
          // Its wash is sized from its hull: a real, finite size.
          const r = v.hullPlanRadius()
          expect(Number.isFinite(r) && r > 0, `${build.name} hull plan radius ${r}`).toBe(true)
          return
        }
        const p = v.body.translation(), r = v.body.rotation()
        const pos = { x: p.x, y: p.y, z: p.z }, quat = { x: r.x, y: r.y, z: r.z, w: r.w }
        expect([pos.x, pos.y, pos.z, quat.w].every(Number.isFinite)).toBe(true)
        const field = new SwishField(), prints: Footprint[] = []
        const n = wheelFootprints(pos, quat, wheels, () => 0, 0, -1, wheelTrail(wheels.length), prints, 0, coverTrackTurn.value)
        // Resting upright on flat ground, every wheel or pod is down.
        expect(n, `${build.name} at offset ${off}: wheels pressing`).toBe(wheels.length)
        field.update(1 / 60, pos.x, pos.z, prints, n, coverSwishRise.value)
        for (let i = 0; i < n; i++) {
          expect(field.bendAt(prints[i].x, prints[i].z), `${build.name} wheel ${i} at offset ${off}`).toBeGreaterThan(0)
          checked++
        }
        // Track pods: each presses its whole belt, and belts closer than a patch's width (the
        // Tank's line of pods) join into one strip; corner pods far apart stay separate.
        const pods = wheels.filter(w => (w.length ?? 0) > 0)
        const q = new THREE.Quaternion(quat.x, quat.y, quat.z, quat.w)
        const patch = Math.max(coverWheelPatch.value, ...pods.map(w => w.width))
        for (const side of new Set(pods.map(w => Math.sign(w.x)))) {
          const line = pods.filter(w => Math.sign(w.x) === side).sort((a, b) => a.z - b.z)
          const runs: { x: number; from: number; to: number }[] = []
          for (const w of line) {
            const from = w.z - w.length! / 2, to = w.z + w.length! / 2, last = runs[runs.length - 1]
            if (last && from - last.to < patch) last.to = Math.max(last.to, to)
            else runs.push({ x: w.x, from, to })
          }
          for (const run of runs) for (let z = run.from; z <= run.to + 1e-6; z += SWISH_CELL / 2) {
            const at = new THREE.Vector3(run.x, 0, z).applyQuaternion(q).add(new THREE.Vector3(pos.x, 0, pos.z))
            expect(field.bendAt(at.x, at.z), `${build.name} pod strip, side ${side}, z ${z.toFixed(2)}, offset ${off}`).toBeGreaterThan(0)
          }
        }
      }
      expect(checked).toBeGreaterThan(0)
    })
  }
})

describe('pressed grass stays down for the hold on the registry, then rises (issue 708)', () => {
  it('holds a pressed cell at full for cover.swishHold seconds', () => {
    params.set(coverSwishHold.def.id, 1)
    const field = new SwishField(), dt = 1 / 60
    const print: Footprint = { x: 0.25, z: 0.25, px: 0.25, pz: 0.25, fx: 0, fz: -1, halfLength: 0.5, halfWidth: 0.5, w: 1 }
    field.update(dt, 0, 0, [print], 1, coverSwishRise.value)
    let t = 0
    while (t < coverSwishHold.value - 0.05) { field.update(dt, 0, 0, [], 0, coverSwishRise.value); t += dt }
    expect(field.bendAt(0.25, 0.25)).toBe(1)
    while (t < coverSwishHold.value + 0.25) { field.update(dt, 0, 0, [], 0, coverSwishRise.value); t += dt }
    expect(field.bendAt(0.25, 0.25)).toBeLessThan(1)
    expect(field.bendAt(0.25, 0.25)).toBeGreaterThan(0)
  })
})
