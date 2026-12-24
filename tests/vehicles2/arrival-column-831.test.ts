/**
 * A swap or an arrival must not blind the driver (#831). The arrival's light column stands on the
 * vehicle's axis, and a Ride eye can be inside it (the Buggy's and Rey's are). Its wall is drawn
 * from both sides and turns opaque at the release, so from inside the whole screen went pale blue.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { VEHICLE_KINDS, createVehicle } from '../../src/vehicles'
import { Materialize } from '../../src/vehicles/effects/Materialize'
import type { ArrivalState } from '../../src/vehicles/effects/arrivalLook'
import { harness } from './harness'

beforeAll(initPhysics)

describe.each(VEHICLE_KINDS.map(k => k.kind))('%s arrival seen from its own seat (#831)', kind => {
  it('clears the light column for an eye inside it and keeps it whole for an orbit camera', () => {
    const h = harness()
    const camera = new T.PerspectiveCamera()
    Object.assign(h.game, { camera })
    const v = createVehicle(h.game, h.terrain, kind, new T.Vector3(0, 0.5, 0), 0.6)
    const m = new Materialize(h.game, h.terrain)
    const column = () => {
      const beams: T.Mesh[] = []
      h.game.scene.traverseVisible(o => {
        if (o instanceof T.Mesh && (o.material as T.Material).name === 'arrival-beam') beams.push(o)
      })
      expect(beams, 'arrivals showing').toHaveLength(1)
      const beam = beams[0]
      return { beam, share: (beam.userData.arrival as ArrivalState).column }
    }
    const check = () => {
      const seat = (v as { ridePosition?: T.Object3D }).ridePosition ?? v.object
      seat.getWorldPosition(camera.position)
      m.update(FIXED_DT)
      const { beam, share } = column()
      const inside = Math.hypot(camera.position.x - beam.position.x, camera.position.z - beam.position.z) <= beam.scale.x
      if (inside) expect(share, 'column drawn over an eye inside it').toBe(0)
      camera.position.set(beam.position.x, camera.position.y + 2, beam.position.z + 5)
      m.update(FIXED_DT)
      expect(column().share, 'column seen in Orbit').toBe(1)
      return inside
    }
    try {
      void m.begin(v, { holdSeconds: 0.2 })
      const inside = check()
      // The two seats known to be inside the column: if these move out, this test holds nothing.
      if (kind === 'rey' || kind === 'buggy') expect(inside).toBe(true)
      for (let i = 0; i < 60 && m.isMaterializing(v); i++) m.fixedUpdate(FIXED_DT)
      expect(m.isMaterializing(v)).toBe(false)
      check() // The release flash, the brightest moment.
    } finally {
      m.dispose()
      v.dispose()
    }
  })
})
