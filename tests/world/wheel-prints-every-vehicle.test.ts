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
 * A build with no wheels (a jet, a hovercraft) flutters grass with its wash instead and is skipped.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { params } from '../../shared/params'
import { createVehicle, VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import { vehicleConfigs } from '../../src/vehicles/configs'
import { SWISH_CELL, SwishField, coverSwishRise, type Footprint } from '../../src/world/terrain/swish'
import { coverTrackTurn, wheelFootprints, wheelTrail, type PrintWheel } from '../../src/world/flora/wheelPrints'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

const BUILDS: { kind: VehicleKind; config: number; name: string }[] = VEHICLE_KINDS.flatMap(({ kind }) => {
  const configs = vehicleConfigs(kind, { includeLabOnly: true })
  return (configs.length ? configs : [{ id: 0, name: 'standard' }]).map(c => ({ kind, config: c.id, name: `${kind} ${c.name}` }))
})

/** Offsets across one map cell, so a patch cannot pass by landing on a cell centre. */
const OFFSETS = [0, 0.3, 0.55, 0.8].map(f => f * SWISH_CELL)

describe('every vehicle resting on grass presses it under each wheel (issue 708)', () => {
  for (const build of BUILDS) {
    it(build.name, () => {
      let checked = 0
      for (const off of OFFSETS) {
        const h = harness()
        const v = createVehicle(h.game, h.terrain, build.kind, new THREE.Vector3(off, 1.5, off), 0, build.config)
        h.step(v, 120)
        const touch = (v.object.userData.vehicleTouch as () => { wheels?: readonly PrintWheel[]; zorbRadius: number })()
        const wheels = touch.wheels ?? []
        if (wheels.length === 0) return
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
      }
      expect(checked).toBeGreaterThan(0)
    })
  }
})
