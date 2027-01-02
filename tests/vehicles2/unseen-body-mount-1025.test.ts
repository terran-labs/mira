/**
 * A sculpted body never mounts in front of the player (#1025).
 *
 * The bug this catches: a hitch and a pop when a Behemoth first appears in play. Its body comes
 * from a file after the truck is built; mounted while the truck is on screen, the stand-in box
 * build visibly turns into the sculpted body and the mount's work lands in a played frame.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { RemoteArrivals, type ParkableVehicle } from '../../src/net/arrivals'
import { Cyber, CYBER_WHEELS } from '../../src/vehicles/cyber/Cyber'
import { CyberSkin } from '../../src/vehicles/cyber/CyberSkin'
import { Omega } from '../../src/vehicles/omega/Omega'
import { loadOmegaShape } from '../../src/vehicles/omega/stockBase'
import { settled, trackUnseenBody, unseenBodiesPending, unseenBodiesSettled } from '../../src/vehicles/unseenBody'
import { VehicleHidden } from '../../src/vehicles/Vehicle'
import { harness } from './harness'

beforeAll(initPhysics)

const BEHEMOTH = 1

/** A truck in the scene of a game whose world is in view, as a remote player's is in play. */
function inPlay(config = BEHEMOTH) {
  const h = harness()
  const view = h.game as unknown as { worldInView: boolean }
  view.worldInView = true
  const truck = new Omega(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0, config)
  return { truck, view }
}

describe('a sculpted body mounts only while it cannot be seen', () => {
  it('keeps a late Cyber hidden until the next covered frame', async () => {
    const h = harness()
    const view = h.game as unknown as { worldInView: boolean }
    view.worldInView = true
    const truck = new Cyber(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0, () => new CyberSkin(CYBER_WHEELS))
    try {
      await truck.currentSkin!.ready
      expect(truck.seen).toBe(true)
      expect(truck.currentSkin!.object.visible).toBe(false)
      expect(truck.bodyReady).toBe(false)
      view.worldInView = false
      truck.update(1 / 60, 1)
      expect(await truck.waitForCoveredBody()).toBe(true)
      expect(truck.currentSkin!.object.visible).toBe(true)
    } finally { truck.dispose() }
  })

  it('holds the stand-in while the truck is in view, and mounts the moment it is culled', async () => {
    const [base, delta] = await loadOmegaShape(BEHEMOTH)
    const { truck } = inPlay()
    try {
      expect(truck.seen).toBe(true)
      const mounted = truck.mountSculptedUnseen(base, undefined, delta)
      for (let i = 0; i < 5; i++) truck.update(1 / 60, 1)
      expect(truck.bodyReady, 'mounted in view').toBe(false)
      truck.setHidden(VehicleHidden.cull, true)
      expect(truck.bodyReady, 'not mounted once culled').toBe(true)
      expect(await mounted).toBe(true)
    } finally { truck.dispose() }
  })

  it('mounts on the next update once a cover comes down over the world', async () => {
    const [base, delta] = await loadOmegaShape(BEHEMOTH)
    const { truck, view } = inPlay()
    try {
      const mounted = truck.mountSculptedUnseen(base, undefined, delta)
      expect(truck.bodyReady).toBe(false)
      view.worldInView = false
      truck.update(1 / 60, 1)
      expect(truck.bodyReady).toBe(true)
      expect(await mounted).toBe(true)
    } finally { truck.dispose() }
  })

  it('mounts at once on a parked truck, the way a prepared switch and a waiting arrival mount', async () => {
    const [base, delta] = await loadOmegaShape(BEHEMOTH)
    const { truck } = inPlay()
    try {
      truck.setParked(true)
      expect(truck.seen).toBe(false)
      expect(await truck.mountSculptedUnseen(base, undefined, delta)).toBe(true)
      expect(truck.bodyReady).toBe(true)
    } finally { truck.dispose() }
  })

  it('a truck that leaves while its body is held settles its wait instead of hanging the entry', async () => {
    const [base, delta] = await loadOmegaShape(BEHEMOTH)
    const { truck } = inPlay()
    const mounted = truck.mountSculptedUnseen(base, undefined, delta)
    truck.dispose()
    expect(await mounted).toBe(false)
  })
})

describe('a reveal waits for a body that is still on its way', () => {
  /** A person's vehicle in a running game whose body has not mounted yet. */
  function newcomer() {
    let ready = false
    let arrive: (ok: boolean) => void = () => {}
    const body = new Promise<boolean>(resolve => { arrive = ok => { ready = ok; resolve(ok) } })
    const parked: boolean[] = []
    const vehicle = {
      object: new THREE.Object3D(),
      game: { precompile() {} },
      mountsUnseen: true,
      get bodyReady() { return ready },
      waitForCoveredBody: () => body,
      setParked(p: boolean) { parked.push(p) },
    } as unknown as ParkableVehicle
    return { vehicle, parked, arrive }
  }
  const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0))

  it('a person arriving in a truck whose body is not ready stays parked until it is', async () => {
    const shown: ParkableVehicle[] = []
    const arrivals = new RemoteArrivals(v => { shown.push(v) })
    const { vehicle, parked, arrive } = newcomer()
    arrivals.admit(7, vehicle, true)
    expect(parked).toEqual([true])
    arrivals.update(0)
    expect(shown, 'shown as a stand-in').toHaveLength(0)
    arrive(true)
    await tick()
    arrivals.update(1)
    expect(shown).toEqual([vehicle])
    expect(parked).toEqual([true, false])
  })

  it('a person who changes truck while waiting is shown once the new body is ready, not the old one', async () => {
    const shown: ParkableVehicle[] = []
    const arrivals = new RemoteArrivals(v => { shown.push(v) })
    const first = newcomer()
    const second = newcomer()
    arrivals.admit(7, first.vehicle, true)
    expect(arrivals.replace(7, second.vehicle)).toBe(true)
    first.arrive(true)
    await tick()
    arrivals.update(1)
    expect(shown, 'shown on the word of the body it no longer has').toHaveLength(0)
    second.arrive(true)
    await tick()
    arrivals.update(2)
    expect(shown).toEqual([second.vehicle])
  })

  it('the wait is bounded, so a request that never answers cannot hold a player out for ever', async () => {
    const never = new Promise<void>(() => {})
    const before = Date.now()
    await settled(never, 20)
    expect(Date.now() - before).toBeLessThan(2000)
    trackUnseenBody(never)
    expect(unseenBodiesPending()).toBeGreaterThan(0)
    await unseenBodiesSettled(20)
  })
})
