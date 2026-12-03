import { beforeAll, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { BOT_ID_BASE } from '../../../shared/protocol'
import { BotBrain } from '../../../src/bots/BotBrain'
import { GrappleRideDirector } from '../../../src/bots/play/GrappleRide'
import { FIXED_DT, initPhysics } from '../../../src/core/physics'
import { Jet } from '../../../src/vehicles/Jet'
import { testWorld } from '../pilot/world'

beforeAll(initPhysics)

it('takes over a stay directive on attachment and opens the wings on tour', () => {
  const w = testWorld(() => 0, 1200, 8)
  const jet = new Jet(w.game, w.terrain, new Vector3(0, 2, 0), 0)
  const brain = new BotBrain(w.game, w.terrain, jet, jet, 0)
  brain.directive = { kind: 'stay', until: 20 }
  const ride = new GrappleRideDirector({
    now: () => 0, racing: () => false, rescuing: () => false, terrain: w.terrain,
    people: () => [{ id: 1, name: 'Nova' }],
    playerCord: () => ({ flying: false, to: BOT_ID_BASE }),
    bot: id => ({ id, brain, vehicle: jet }), sayEvent: () => true,
  })
  try {
    ride.update()
    const directive = brain.directive as BotBrain['directive']
    expect(directive?.kind).toBe('control')
    if (directive?.kind !== 'control') throw new Error('Missing ride controls')
    for (let tick = 0; tick < 15 / FIXED_DT && jet.hoverMode; tick++) {
      directive.step(FIXED_DT, jet.input)
      jet.fixedUpdate(FIXED_DT)
      w.world.step()
      jet.postPhysics(FIXED_DT)
    }
    expect(jet.hoverMode).toBe(false)
  } finally {
    ride.dispose()
    jet.dispose()
    w.free()
  }
})
