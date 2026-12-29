import { describe, expect, it } from 'vitest'
import { Object3D } from 'three/webgpu'
import { vehiclePartsAsked } from '../../src/core/lateVehicleParts'
import { RemoteArrivals, type ParkableVehicle } from '../../src/net/arrivals'

/** A vehicle that records being parked and shown, and a compile the test resolves by hand. */
function vehicle() {
  const v = { object: new Object3D(), parked: false, shown: 0, setParked(p: boolean) { v.parked = p } }
  return v
}
function compiler() {
  const pending: (() => void)[] = []
  return { compile: () => new Promise<void>(resolve => pending.push(resolve)), finish: async () => { for (const r of pending.splice(0)) r(); await Promise.resolve(); await Promise.resolve() } }
}

describe('remote arrivals', () => {
  it('keeps a replacement parked until both the picture lifts and its own body arrives', async () => {
    for (const bodyFirst of [true, false]) {
      const cover = compiler(), body = compiler(), shown: ParkableVehicle[] = []
      let waits = 0
      const arrivals = new RemoteArrivals(v => shown.push(v), undefined, () => { waits++; return cover.compile() })
      const next = Object.assign(vehicle(), {
        game: { precompile() {} }, mountsUnseen: true, bodyReady: false,
        waitForCoveredBody: () => body.compile().then(() => true),
      })
      arrivals.admit(7, vehicle(), true)
      expect(arrivals.replace(7, next)).toBe(true)
      expect(waits).toBe(1)
      await (bodyFirst ? body : cover).finish()
      await new Promise(done => setTimeout(done))
      arrivals.update(0)
      expect(next.parked).toBe(true)
      expect(shown).toEqual([])
      await (bodyFirst ? cover : body).finish()
      await new Promise(done => setTimeout(done))
      arrivals.update(1)
      expect(next.parked).toBe(false)
      expect(shown).toEqual([next])
    }
  })

  it('drops a remote that leaves while queued: never shown, no leak, no throw', async () => {
    const c = compiler(), shown: ParkableVehicle[] = []
    const arrivals = new RemoteArrivals(v => shown.push(v), () => 1, c.compile)
    const bot = vehicle()
    arrivals.admit(1001, bot, false)
    expect(bot.parked).toBe(true)
    arrivals.drop(1001)
    await c.finish()
    expect(() => arrivals.update(10_000)).not.toThrow()
    expect(shown).toHaveLength(0)
    expect(arrivals.pending).toBe(0)
  })

  it('shows people as soon as they are ready, then bots one per interval', async () => {
    const c = compiler(), shown: unknown[] = []
    const arrivals = new RemoteArrivals(v => shown.push(v), () => 1, c.compile)
    const bots = [vehicle(), vehicle(), vehicle()], person = vehicle()
    bots.forEach((b, i) => arrivals.admit(1000 + i, b, false))
    arrivals.admit(7, person, true)
    await c.finish()
    arrivals.update(0)
    expect(shown[0]).toBe(person)
    expect(shown).toHaveLength(2)
    arrivals.update(500); expect(shown).toHaveLength(2)
    arrivals.update(1000); expect(shown).toHaveLength(3)
    arrivals.update(2000); expect(shown).toHaveLength(4)
    expect([person, ...bots].every(v => !v.parked)).toBe(true)
  })

  it('shows somebody in a Cyber only once the shaders of its own parts have come, and everybody else at once (#1477)', async () => {
    const shown: unknown[] = [], arrivals = new RemoteArrivals(v => shown.push(v), () => 1), game = { precompile() {} }
    let come = () => {}
    vehiclePartsAsked(['cyber-glass showroom 2'], new Promise<void>(resolve => { come = resolve }))
    const cyber = { ...vehicle(), kind: 'cyber', game }, buggy = { ...vehicle(), kind: 'buggy', game }
    cyber.setParked = p => { cyber.parked = p }
    arrivals.admit(1, cyber, true)
    arrivals.admit(2, buggy, true)
    expect([cyber.parked, buggy.parked, arrivals.isWaiting(2)]).toEqual([true, false, false])
    arrivals.update(0)
    expect(shown, 'not in parts').toEqual([])
    come()
    await new Promise(done => setTimeout(done))
    arrivals.update(1)
    expect(shown).toEqual([cyber])
    expect(cyber.parked).toBe(false)
  })

  it('shows at once where nothing can compile ahead', () => {
    const arrivals = new RemoteArrivals(() => {}, () => 1, () => null)
    const bot = vehicle()
    arrivals.admit(1000, bot, false)
    expect(bot.parked).toBe(false)
    expect(arrivals.pending).toBe(0)
  })

  it('a bot rebuilt while it waits is shown as its new vehicle, never its disposed one', async () => {
    // A change of kind disposes the waiting bot's vehicle (net/index.ts applyProfile). Touching
    // a disposed vehicle's body would panic the physics engine for the session.
    const c = compiler(), shown: unknown[] = []
    const arrivals = new RemoteArrivals(v => shown.push(v), () => 1, c.compile)
    const old = { ...vehicle(), disposed: false }
    old.setParked = (p: boolean) => { if (old.disposed) throw new Error('touched a disposed vehicle'); old.parked = p }
    const other = vehicle()
    arrivals.admit(1000, other, false)
    arrivals.admit(1001, old, false)
    old.disposed = true
    const next = vehicle()
    expect(arrivals.replace(1001, next)).toBe(true)
    expect(next.parked).toBe(true)
    expect(arrivals.replace(42, vehicle())).toBe(false)
    await c.finish()
    arrivals.update(0); arrivals.update(1000)
    expect(shown).toEqual([other, next])
    expect(next.parked).toBe(false)
    expect(arrivals.pending).toBe(0)
  })
})
