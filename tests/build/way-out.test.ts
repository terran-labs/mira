/**
 * When Lift me out is offered (#542, src/build/wayOut.ts). The bugs these would catch: a player shut
 * in by shaped ground with no way out and no button; the button standing on screen for somebody who
 * can simply drive away; and a player set down somewhere they are shut in again.
 */
import { describe, expect, it } from 'vitest'
import { WAY_REACH, WayOut, climbOf, lookOut, type Pocket, type WayGround } from '../../src/build/wayOut'

const everywhere = () => true
const nowhere = () => false
/** A wall all round the middle: `high` metres up over `over` metres of ground, its foot `at` metres out. */
const ring = (at: number, high: number, over: number, gap = 0) => (x: number, z: number) => {
  const r = Math.hypot(x, z)
  if (gap && x > 0 && Math.abs(z) < gap) return 0
  return r < at ? 0 : r < at + over ? high * (r - at) / over : r < at + over + 12 ? high : Math.max(0, high * (1 - (r - at - over - 12) / over))
}
const land = (ground: WayGround['ground'], shaped: WayGround['shaped'], rest: Partial<WayGround> = {}): WayGround => ({ origin: 0, ground, shaped, ...rest })
function look(g: WayGround, climb = climbOf('buggy'), clear: (x: number, z: number) => boolean = everywhere, x = 1.5, z = -2.2): Pocket | null {
  const it = lookOut(g, x, g.ground(x, z), z, climb, clear)
  for (;;) { const s = it.next(); if (s.done) return s.value }
}

describe('who is offered a lift out', () => {
  it('nobody on open ground, on a slope, or in a hollow they can drive out of', () => {
    expect(look(land(() => 0, everywhere))).toBeNull()
    expect(look(land(x => x * 0.4, everywhere))).toBeNull()
    expect(look(land(ring(40, 30, 60), everywhere))).toBeNull()
  })

  it('every vehicle that drives, inside a ring of raised ground nothing climbs', () => {
    for (const kind of ['buggy', 'cyber', 'rey', 'omega', 'hovercraft', 'some-new-vehicle']) {
      const pocket = look(land(ring(24, 40, 8), everywhere), climbOf(kind))
      expect(pocket, kind).not.toBeNull()
      expect(Math.hypot(pocket!.x, pocket!.z), kind).toBeGreaterThan(24)
      expect(pocket!.holds(0, 0), kind).toBe(true)
      expect(pocket!.holds(pocket!.x, pocket!.z), kind).toBe(false)
    }
  })

  it('a hovercraft where a buggy would climb out', () => {
    const g = land(ring(30, 40, 40), everywhere)
    expect(look(g, climbOf('buggy'))).toBeNull()
    expect(look(g, climbOf('hovercraft'))).not.toBeNull()
  })

  it('nobody while there is a gap to drive through, however far round', () => {
    expect(look(land(ring(40, 40, 8, 9), everywhere))).toBeNull()
  })

  it('nobody in a pocket the planet made', () => {
    expect(look(land(ring(24, 40, 8), nowhere))).toBeNull()
  })

  it('somebody in a valley of the planet\'s own whose one way out was filled in', () => {
    const valley = ring(40, 40, 8, 9), filled = ring(40, 40, 8)
    const mouth = (x: number, z: number) => x > 30 && Math.abs(z) < 16
    expect(look(land(valley, nowhere))).toBeNull()
    expect(look(land(filled, mouth))).not.toBeNull()
  })

  it('never a jet, which flies out', () => {
    expect(look(land(ring(24, 40, 8), everywhere), climbOf('jet'))).toBeNull()
  })

  it('the bank is judged by how steep it is, not by the direction it is met from', () => {
    // A straight cliff at 45 degrees to the search, a little too steep: going at it slantwise is no easier.
    const slope = climbOf('omega') * 1.15
    const cliff = (x: number, z: number) => { const d = Math.max(Math.abs(x + z), Math.abs(x - z)) / Math.SQRT2; return d < 24 ? 0 : Math.min(40, (d - 24) * slope) }
    expect(look(land(cliff, everywhere), climbOf('omega'))).not.toBeNull()
  })

  it('nobody who can leave by a ramp, and somebody walled in by what was built', () => {
    const walls = ring(24, 40, 8)
    const ramp = { floor: (x: number, z: number, top: number) => { const y = x > 8 && x < 100 && Math.abs(z) < 5 ? Math.min(42, (x - 8) * 0.45) : -Infinity; return y <= top ? y : -Infinity } }
    // A built ramp runs through a cutting in the bank and over its crest.
    expect(look(land((x, z) => (Math.abs(z) < 5 && x > 0 ? Math.min(walls(x, z), Math.max(0, (x - 8) * 0.45 - 1)) : walls(x, z)), everywhere, ramp))).toBeNull()
    const hall = (ax: number, _ay: number, az: number, bx: number, _by: number, bz: number) => (Math.hypot(ax, az) < 20) !== (Math.hypot(bx, bz) < 20)
    expect(look(land(() => 0, nowhere, { wall: hall }))).not.toBeNull()
  })

  it('is set down outside, on gentle ground that leads away', () => {
    // A second ring stands round the first: between them is no way out either.
    const inner = ring(24, 40, 8), outer = ring(110, 40, 8)
    const g = land((x, z) => Math.max(inner(x, z), outer(x, z)), everywhere)
    const pocket = look(g)!
    expect(Math.hypot(pocket.x, pocket.z)).toBeGreaterThan(110)
    expect(look(g, climbOf('buggy'), everywhere, pocket.x, pocket.z)).toBeNull()
    // Nor on top of anyone, nor in the water.
    const taken = look(land(inner, everywhere), climbOf('buggy'), x => x < 0)!
    expect(taken.x).toBeLessThan(0)
  })
})

describe('keeping the offer true', () => {
  function play(ground: () => WayGround) {
    const state = { v: { x: 0, y: 0, z: 0, speed: 0, climb: climbOf('buggy') } as { x: number; y: number; z: number; speed: number; climb: number } | null, version: 1, touched: true, looks: 0, clear: everywhere as (x: number, z: number) => boolean }
    const way = new WayOut({
      vehicle: () => state.v, version: () => state.version, touched: () => state.touched,
      ground: () => { state.looks++; return ground() }, clear: (x, z) => state.clear(x, z),
    })
    return { state, way, run(seconds: number) { for (let t = 0; t < seconds; t += 1 / 60) way.update(1 / 60) } }
  }

  it('comes up while the player stands shut in, stays as they drive about inside, and goes when the ground does', () => {
    let g = land(ring(24, 40, 8), everywhere)
    const { state, way, run } = play(() => g)
    run(4)
    expect(way.pocket).not.toBeNull()
    state.v = { ...state.v!, x: 10, speed: 12 }
    run(0.5)
    expect(way.pocket).not.toBeNull()
    g = land(() => 0, everywhere)
    state.version++
    run(0.1)
    expect(way.pocket).toBeNull()
    state.v = { ...state.v!, speed: 0 }
    run(8)
    expect(way.pocket).toBeNull()
  })

  it('goes as soon as the vehicle is out', () => {
    const { state, way, run } = play(() => land(ring(24, 40, 8), everywhere))
    run(4)
    state.v = { ...state.v!, x: way.pocket!.x, z: way.pocket!.z }
    run(0.1)
    expect(way.pocket).toBeNull()
  })

  it('never sets anybody down on whoever has parked there since: it finds another place', () => {
    const { state, way, run } = play(() => land(ring(24, 40, 8), everywhere))
    run(4)
    const taken = way.pocket!
    state.clear = (x, z) => Math.hypot(x - taken.x, z - taken.z) > 8
    // How soon the next look is done is the computer's own speed, so only where it leads is asked.
    const away = () => way.pocket ? Math.hypot(way.pocket.x - taken.x, way.pocket.z - taken.z) : Infinity
    run(0.1)
    expect(away()).toBeGreaterThan(8)
    run(8)
    expect(way.pocket).not.toBeNull()
    expect(away()).toBeGreaterThan(8)
  })

  it('looks at nothing in a world nobody has shaped, or while the player drives', () => {
    const { state, way, run } = play(() => land(ring(24, 40, 8), everywhere))
    state.touched = false
    run(10)
    state.touched = true
    state.v = { ...state.v!, speed: 20 }
    run(10)
    expect(state.looks).toBe(0)
    expect(way.pocket).toBeNull()
  })

  it('a look over the widest pocket is spread over frames', () => {
    let now = 0, most = 0, before = 0
    const g = land((x, z) => { now += 0.002; return ring(WAY_REACH * 0.8, 60, 8)(x, z) }, everywhere)
    const way = new WayOut({ vehicle: () => ({ x: 0, y: 0, z: 0, speed: 0, climb: climbOf('buggy') }), version: () => 1, touched: everywhere, ground: () => g, clear: everywhere }, () => now)
    for (let i = 0; i < 1200 && !way.pocket; i++) { before = now; way.update(1 / 60); most = Math.max(most, now - before) }
    expect(way.pocket).not.toBeNull()
    expect(most).toBeLessThan(2)
  })
})
