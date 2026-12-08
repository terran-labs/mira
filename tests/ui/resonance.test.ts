/**
 * Resonant orbits and Trojan companions (issue 421), what must stay true: with the preview off
 * the system is the shipped one; with it on the planets keep exact whole-number periods on the
 * orbits Kepler gives them, inside the same outer orbit with every lane clear; over the WHOLE
 * repeat of the pattern they never bunch past a stated bound; companions ride exactly 60 degrees
 * ahead of and behind their planets and stand 60 degrees from the Sun in those planets' skies.
 *
 * The bound is what is true, not what was hoped: for the planets that fit this frame no chain
 * keeps every quarter of the sky to three or four, and with Ares IV there are nine of them
 * (issue 449), which bunch more than eight did. See src/ui/galaxy/resonance.ts.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { lobbyResonantOrbits, skyNeighbourWorlds } from '../../shared/previewParams'
import { TROJANS_MOST, TROJAN_ANGLE, TROJAN_SIZE, orbitLayout, orbitalPaths, trojanPaths } from '../../src/ui/galaxy/Galaxy'
import { OUTER_TURNS, TURNS_MOST, bunching, laplaceAngles, laplaceHeld, laplaceTriple, resonantOrbit, resonantTurns, searchPhases, spreadPhases } from '../../src/ui/galaxy/resonance'
import { ORDINARY_BODY, PLANETS } from '../../src/world/planets'
import { dayFloor } from '../../src/world/sky/dayParams'
import { planetDayLength } from '../../src/world/sky/dayCycle'
import { MAX_CELESTIAL_BODIES, celestialSystem, projectCelestials, surfaceSky } from '../../src/world/sky/ephemeris'

const bodies = PLANETS.map(p => ({ ...(p.body ?? ORDINARY_BODY), id: p.id, color: p.swatch[0] }))
const set = (param: unknown, value: number) => { (param as { value: number }).value = value }
afterEach(() => { set(lobbyResonantOrbits, 0); set(skyNeighbourWorlds, 0) })
type Path = ReturnType<typeof orbitalPaths>[number]
const primaries = (paths: Path[]) => paths.map((p, i) => ({ p, i, id: bodies[i].id })).filter(({ p }) => p.parent === undefined).sort((a, b) => a.p.orbit - b.p.orbit)
const angle = (v: readonly number[]) => Math.atan2(v[2], v[0]) / (2 * Math.PI)
/** The most of a set of directions (in turns) inside any arc `arc` turns wide. */
function mostInArc(turns: number[], arc: number): number {
  const at = turns.map(v => v - Math.floor(v)).sort((a, b) => a - b), n = at.length
  let most = 1
  for (let i = 0; i < n; i++) { let c = 1; for (let j = 1; j < n; j++) { let d = at[(i + j) % n] - at[i]; if (d < 0) d += 1; if (d <= arc) c++; else break } most = Math.max(most, c) }
  return most
}

describe('the preview', () => {
  it('ships off in production and on in the beta, for the whole room', () => {
    expect(lobbyResonantOrbits.def.default).toBe(0)
    expect(lobbyResonantOrbits.def.betaDefault).toBe(1)
    expect(lobbyResonantOrbits.def.scope).toBe('world')
  })
  it('leaves the shipped system exactly as it was while off', () => {
    const off = orbitalPaths(bodies)
    for (const { p } of primaries(off)) {
      expect(p.turns).toBeUndefined()
      // The shipped rate: Kepler's, from the orbit the spacing gave.
      expect(p.rate).toBeCloseTo(0.07 * Math.pow(1.4 / p.orbit, 1.5), 15)
    }
    expect(trojanPaths(bodies)).toEqual([])
    // On and off again is the same system: nothing is left behind.
    const before = orbitLayout(bodies, 12345).map(p => p.position)
    set(lobbyResonantOrbits, 1); orbitLayout(bodies, 12345); set(lobbyResonantOrbits, 0)
    expect(orbitLayout(bodies, 12345).map(p => p.position)).toEqual(before)
  })
})

describe('the resonant chain', () => {
  it('gives every planet whole turns, on the orbit Kepler gives that period, inside the kept outer orbit', () => {
    const off = primaries(orbitalPaths(bodies))
    set(lobbyResonantOrbits, 1)
    const on = primaries(orbitalPaths(bodies))
    expect(on.map(x => x.id)).toEqual(off.map(x => x.id))
    const turns = on.map(x => x.p.turns!)
    expect(turns).toEqual([40, 25, 17, 12, 9, 7, 5, 4, 3])
    for (const t of turns) expect(Number.isInteger(t) && t > 0).toBe(true)
    const outer = on[on.length - 1].p
    // The outer orbit is the one the spacing gave, so the framing and the far edge do not move.
    expect(outer.orbit).toBe(off[off.length - 1].p.orbit)
    expect(outer.reach).toBe(off[off.length - 1].p.reach)
    for (const { p, id } of on) {
      // a proportional to P^(2/3): the orbit cubed times the turns squared is one number for them all.
      expect(Math.pow(p.orbit, 3) * p.turns! * p.turns! / (Math.pow(outer.orbit, 3) * outer.turns! * outer.turns!), id).toBeCloseTo(1, 12)
      // And the rates are in the ratio of the turns exactly: the pattern closes on itself.
      expect(p.rate! * outer.turns! / (outer.rate! * p.turns!), id).toBeCloseTo(1, 14)
      expect(p.orbit, id).toBeGreaterThanOrEqual(1.4)
    }
    // Every lane clear of the next, at the nearest they ever come: both worlds' reaches and the clear space.
    for (let k = 0; k + 1 < on.length; k++) {
      const a = on[k].p, b = on[k + 1].p, ea = a.path!.eccentricity, eb = b.path!.eccentricity
      const spanA = a.reach - a.orbit * (1 + ea), spanB = b.reach - b.orbit * (1 + eb)
      expect(b.orbit * (1 - eb) - a.orbit * (1 + ea), `${on[k].id} and ${on[k + 1].id}`).toBeGreaterThanOrEqual(spanA + spanB + 0.08 - 1e-9)
    }
    // The inner worlds still overtake the outer ones.
    for (let k = 0; k + 1 < on.length; k++) expect(on[k].p.rate!).toBeGreaterThan(on[k + 1].p.rate!)
  })

  it('never bunches more than six of the nine planets into a quarter of the sky, over the whole pattern', () => {
    set(lobbyResonantOrbits, 1)
    const on = primaries(orbitalPaths(bodies))
    const turns = on.map(x => x.p.turns!), outer = on[on.length - 1].p
    // The pattern's length: the time the outer planet takes for its whole turns. Every planet is back where it began.
    const repeat = outer.turns! * 2 * Math.PI / outer.rate!
    for (const { p, id } of on) {
      const a = p.positionAt(1000), b = p.positionAt(1000 + repeat)
      expect(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]), id).toBeLessThan(1e-6)
    }
    // 100% of it, from the planets' real places: a step every fifth of a second, in which the
    // fastest planet moves under half a degree.
    const count = new Array(on.length + 1).fill(0)
    let steps = 0, half = 0
    for (let t = 0; t < repeat; t += 0.2) {
      const at = on.map(({ p }) => angle(p.positionAt(t)))
      count[mostInArc(at, 0.25)]++
      half = Math.max(half, mostInArc(at, 0.5))
      steps++
    }
    expect(steps).toBeGreaterThan(30000)
    // Zero pile-ups of seven, eight or nine, ever: the pattern repeats, so this is all of time.
    expect(count[9]).toBe(0)
    expect(count[8]).toBe(0)
    expect(count[7]).toBe(0)
    // Six together happens a ninth of the time (it was under 3% with eight planets), and no quarter
    // holds more than five for nearly all the rest. Four or fewer is two fifths of the time, not most of it.
    expect(count[6] / steps).toBeLessThan(0.12)
    expect((count[2] + count[3] + count[4] + count[5]) / steps).toBeGreaterThan(0.85)
    expect((count[2] + count[3] + count[4]) / steps).toBeGreaterThan(0.35)
    // What it does not do, said plainly: all nine can still be on one half of the sky at once.
    expect(half).toBe(9)
    // The same from the chain's own arithmetic, which is what the search used.
    const worst = bunching(turns, spreadPhases(turns), turns[0] * 1440)
    expect(worst.most).toBe(6)
    expect(worst.share).toBeLessThan(0.12)
    expect(bunching(turns, spreadPhases(turns), turns[0] * 720, 1 / 3).most).toBeLessThanOrEqual(7)
  })

  it('holds every triple of neighbours at Laplace\'s angle, 180 degrees, for all time', () => {
    set(lobbyResonantOrbits, 1)
    const on = primaries(orbitalPaths(bodies))
    const turns = on.map(x => x.p.turns!), phases = spreadPhases(turns)
    for (let k = 0; k + 2 < turns.length; k++) {
      const [a, b, c] = laplaceTriple(turns, k)
      // The angle is one of a rotation: its numbers sum to nothing. And it is constant: so does the same sum of the turns.
      expect(a + b + c).toBe(0)
      expect(a * turns[k] + b * turns[k + 1] + c * turns[k + 2]).toBe(0)
      expect(a).toBeGreaterThan(0)
    }
    // Periods of 2:1 and 2:1 give Laplace's own angle, Io's, Europa's and Ganymede's: L1 - 3 L2 + 2 L3.
    expect(laplaceTriple([4, 2, 1], 0)).toEqual([1, -3, 2])
    // The outer three of the shipped chain (5, 4 and 3 turns: 5:4 and 4:3) hold L1 - 2 L2 + L3, four times over.
    expect(laplaceTriple(turns, turns.length - 3)).toEqual([4, -8, 4])
    // The chain before Ares IV ended 6, 4, 3 (3:2 and 4:3): twice Laplace's own form.
    expect(laplaceTriple([41, 24, 16, 11, 8, 6, 4, 3], 5)).toEqual([2, -6, 4])
    for (const time of [0, 0.123, 0.5, 0.987, 41.25]) for (const angle of laplaceAngles(turns, phases, time)) expect(angle).toBeCloseTo(0.5, 6)
    // From the planets' real places too, not only the chain's arithmetic.
    const repeat = on[on.length - 1].p.turns! * 2 * Math.PI / on[on.length - 1].p.rate!
    for (const t of [0, repeat * 0.31, repeat * 0.77]) {
      const at = on.map(({ p }) => angle(p.positionAt(t)))
      for (let k = 0; k + 2 < turns.length; k++) {
        const [a, b, c] = laplaceTriple(turns, k)
        const v = a * at[k] + b * at[k + 1] + c * at[k + 2]
        // The orbits are tilted a few degrees, so a planet's place seen from above is a hair off its place along its own orbit.
        expect(Math.abs((v - Math.floor(v)) - 0.5)).toBeLessThan(0.08)
      }
    }
    // Any chain the search meets is held the same way.
    for (const other of [[9, 7, 5, 3], [54, 36, 26, 19, 14, 11, 8, 6, 5]]) for (const a of laplaceAngles(other, spreadPhases(other), 0.4)) expect(a).toBeCloseTo(0.5, 6)
    // By hand: L1 - 3 x 0.25 + 2 x 0 = 0.5 gives L1 = 1.25, a quarter of a turn.
    expect(laplaceHeld([4, 2, 1], 0.25, [0])).toEqual([0.25, 0.25, 0])
  })

  it('bunches less than the shipped orbits do', () => {
    // The shipped orbits over thirty days: every count the chain rules out does happen.
    const off = primaries(orbitalPaths(bodies))
    let worst = 0, sixOrMore = 0, steps = 0
    for (let t = 0; t < 30 * 86400; t += 11) { const most = mostInArc(off.map(({ p }) => angle(p.positionAt(t))), 0.25); worst = Math.max(worst, most); if (most >= 6) sixOrMore++; steps++ }
    expect(worst).toBeGreaterThanOrEqual(7)
    expect(sixOrMore / steps).toBeGreaterThan(0.03)
  })

  it('keeps the four minute day and a lively lobby', () => {
    expect(dayFloor.def.default).toBe(240)
    set(lobbyResonantOrbits, 1)
    for (const { p, id } of primaries(orbitalPaths(bodies))) {
      const year = 2 * Math.PI / p.rate!
      // Every planet goes round in minutes: the innermost in about four, the outermost in under an hour (it was three quarters before a ninth lane).
      expect(year, id).toBeGreaterThan(150)
      expect(year, id).toBeLessThan(3600)
      expect(planetDayLength(id!), id).toBeGreaterThanOrEqual(240)
    }
  })

  it('finds a chain or leaves the layout alone for other sets of worlds, and never loses the plot', () => {
    // The arithmetic alone: lanes that cannot fit give no chain.
    expect(resonantTurns([{ span: 5, eccentricity: 0 }, { span: 5, eccentricity: 0 }], 6, 0.08, 1.4)).toBeNull()
    expect(resonantTurns([{ span: 0.4, eccentricity: 0 }], 6, 0.08, 1.4)).toBeNull()
    const two = resonantTurns([{ span: 0.4, eccentricity: 0 }, { span: 0.4, eccentricity: 0.03 }], 6, 0.08, 1.4)!
    // In lowest terms: 6 turns to 4 is kept as 3 to 2.
    expect(two[1]).toBeGreaterThanOrEqual(1)
    expect(two[1]).toBeLessThanOrEqual(OUTER_TURNS[1])
    expect(two[0]).toBeGreaterThan(two[1])
    expect(two[0]).toBeLessThanOrEqual(TURNS_MOST)
    expect(resonantOrbit(6, two[1], two[1])).toBe(6)
    // A lobby with a copied world and a saved one: one and two more lanes.
    set(lobbyResonantOrbits, 1)
    for (const extra of [[{ ...bodies[1], id: 'desert~1' }], [{ ...bodies[1], id: 'desert~1' }, { ...bodies[4], id: 'ice~1' }]]) {
      const all = [...bodies, ...extra]
      const paths = orbitalPaths(all)
      const main = paths.filter(p => p.parent === undefined).sort((a, b) => a.orbit - b.orbit)
      for (const p of paths) for (const t of [0, 5000, 1.7e9]) for (const v of p.positionAt(t)) expect(Number.isFinite(v)).toBe(true)
      if (main[0].turns === undefined) continue
      const turns = main.map(p => p.turns!)
      // Whatever the search found for a chain it had not met, the planets are never all in one quarter.
      expect(bunching(turns, spreadPhases(turns), turns[0] * 360).most).toBeLessThan(turns.length)
      // And every lane is still clear of the next.
      for (let k = 0; k + 1 < main.length; k++) expect(main[k + 1].orbit * (1 - main[k + 1].path!.eccentricity)).toBeGreaterThan(main[k].orbit * (1 + main[k].path!.eccentricity))
    }
    // The search gives every player the same answer.
    expect(searchPhases([9, 7, 5, 3], 30, 400)).toEqual(searchPhases([9, 7, 5, 3], 30, 400))
  })
})

describe('Trojan companions', () => {
  it('ride exactly 60 degrees ahead of and behind two outer planets, on their own orbits, at every instant', () => {
    set(lobbyResonantOrbits, 1)
    const paths = orbitalPaths(bodies), trojans = trojanPaths(bodies)
    expect(trojans.length).toBe(4)
    expect(trojans.length).toBeLessThanOrEqual(TROJANS_MOST)
    // The two outermost planets with no moon of their own: Ice and Archipelago (Alpine has the Moon).
    expect([...new Set(trojans.map(t => bodies[t.parent].id))]).toEqual(['ice', 'archipelago'])
    for (const trojan of trojans) {
      const planet = paths[trojan.parent]
      expect(planet.parent).toBeUndefined()
      // Far smaller than its planet: it stays put, and is nothing to tap.
      expect(trojan.radius).toBeLessThanOrEqual(planet.radius * Math.max(...TROJAN_SIZE) + 1e-12)
      expect(trojan.radius).toBeLessThan(planet.radius * 0.3)
      for (const t of [0, 77, 4321, 98765.4, 1.7e9]) {
        const p = planet.positionAt(t), c = trojan.positionAt(t)
        for (const v of c) expect(Number.isFinite(v)).toBe(true)
        const cos = (p[0] * c[0] + p[1] * c[1] + p[2] * c[2]) / (Math.hypot(...p) * Math.hypot(...c))
        // Exactly a sixth of a turn round the Sun from its planet.
        expect(Math.acos(Math.min(1, Math.max(-1, cos)))).toBeCloseTo(TROJAN_ANGLE, 6)
        // On the planet's own orbit: where the planet itself is a sixth of a turn later or earlier.
        const there = planet.positionAt(t + trojan.lead * TROJAN_ANGLE / planet.rate!)
        expect(Math.hypot(c[0] - there[0], c[1] - there[1], c[2] - there[2])).toBeLessThan(1e-9)
        // Ahead means ahead: the one that leads is further round in the way the planet is going.
        const turn = (angle(c) - angle(p) + 1.5) % 1 - 0.5
        expect(Math.sign(turn)).toBe(trojan.lead)
      }
      // Never in another planet's lane: it keeps to its own orbit's near and far.
      const e = planet.path!.eccentricity
      for (let t = 0; t < 3000; t += 37) { const r = Math.hypot(...trojan.positionAt(t)); expect(r).toBeGreaterThanOrEqual(planet.orbit * (1 - e) - 1e-9); expect(r).toBeLessThanOrEqual(planet.orbit * (1 + e) + 1e-9) }
    }
  })

  it('hang 60 degrees from the Sun in their planet\'s sky, lit from the side, and fit the sky\'s slots', () => {
    set(lobbyResonantOrbits, 1)
    set(skyNeighbourWorlds, 1)
    const system = celestialSystem(bodies)
    for (const id of bodies.map(b => b.id!)) {
      const seen = projectCelestials(system, id, 5000, 9, 15, 0)
      expect(seen.length, id).toBeLessThanOrEqual(MAX_CELESTIAL_BODIES)
      expect(new Set(seen.map(b => b.id)).size, id).toBe(seen.length)
      const own = seen.filter(b => b.kind === 'trojan')
      expect(own.length, id).toBe(id === 'ice' || id === 'archipelago' ? 2 : 0)
    }
    for (const id of ['ice', 'archipelago']) for (const time of [0, 900, 44444]) for (const hour of [3, 11, 19]) {
      const sun: [number, number, number] = [0, 0, 0]
      const seen = surfaceSky(id, time, hour, 10, 0, sun).filter(b => b.kind === 'trojan')
      expect(seen.map(b => b.id).sort()).toEqual([`${id}:trojanL4`, `${id}:trojanL5`])
      for (const body of seen) {
        for (const v of [...body.direction, ...body.light, body.radius, body.phase]) expect(Number.isFinite(v)).toBe(true)
        const elongation = Math.acos(Math.min(1, Math.max(-1, body.direction[0] * sun[0] + body.direction[1] * sun[1] + body.direction[2] * sun[2]))) * 180 / Math.PI
        // The Sun, the planet and the companion make an equilateral triangle: 60 degrees, give or take the orbit's slight oval and the observer's place on the globe.
        expect(elongation, `${body.id} at ${time}, ${hour} h`).toBeGreaterThan(54)
        expect(elongation, `${body.id} at ${time}, ${hour} h`).toBeLessThan(66)
        // Lit from the side: a gibbous disc, three quarters of it in sunlight.
        expect(body.phase).toBeGreaterThan(0.2)
        expect(body.phase).toBeLessThan(0.8)
        expect(body.radius).toBeGreaterThan(0)
        expect(body.radius).toBeLessThan(0.012)
      }
    }
    // Off again: no companions in any sky.
    set(lobbyResonantOrbits, 0)
    const sun: [number, number, number] = [0, 0, 0]
    expect(surfaceSky('ice', 900, 11, 10, 0, sun).some(b => b.kind === 'trojan')).toBe(false)
  })
})
