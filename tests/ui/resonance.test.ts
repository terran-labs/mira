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
import { afterEach, describe, expect, it, vi } from 'vitest'
import { lobbyResonantOrbits, skyNeighbourWorlds } from '../../shared/previewParams'
import { balanceLobbyMoonLanes, Galaxy, LobbyOrbitMotion, orbitLayout, orbitalPaths, trojanPaths } from '../../src/ui/galaxy/Galaxy'
import { OUTER_TURNS, TURNS_MOST, bunching, laplaceAngles, laplaceHeld, laplaceTriple, resonantOrbit, resonantTurns, searchPhases, spreadPhases } from '../../src/ui/galaxy/resonance'
import * as resonance from '../../src/ui/galaxy/resonance'
import { orbitMinGap, orbitOuterTightness } from '../../src/ui/galaxy/orbitSpacing'
import { lobbyOrbitPlanets, ORDINARY_BODY, PLANETS } from '../../src/world/planets'
import { dayFloor } from '../../src/world/sky/dayParams'
import { planetDayLength } from '../../src/world/sky/dayCycle'
import * as ephemeris from '../../src/world/sky/ephemeris'
import { lobbyLook } from '../../src/world/lobbyLook'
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
  it('defaults on in production and beta, for the whole room', () => {
    expect(lobbyResonantOrbits.def.default).toBe(1)
    expect(lobbyResonantOrbits.def.scope).toBe('world')
  })
  it('leaves the legacy non-resonant system intact while off', () => {
    set(lobbyResonantOrbits, 0)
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

it('keeps the same in-world ephemeris after hiding the Mars lobby globe', () => {
  const worlds = PLANETS.filter(recipe => recipe.id !== 'obsidian' && recipe.id !== 'badlands')
    .map(recipe => ({ id: recipe.id, recipe: recipe.id, label: recipe.label, land: recipe.swatch[0], sea: recipe.swatch[1], glow: false, seed: 1 }))
  const sky = vi.spyOn(ephemeris, 'enterCelestialSystem').mockImplementation(() => {})
  try {
    const enterMars = (roster: typeof worlds) => {
      const galaxy: Galaxy = Object.assign(Object.create(Galaxy.prototype), {
        options: { worlds: roster }, lookOf: (world: typeof worlds[number]) => lobbyLook(world.recipe),
      })
      galaxy.setSurfaceWorld('ares')
    }
    enterMars(worlds)
    enterMars(worlds.filter(world => world.id !== 'ares'))
    const actual = sky.mock.calls[0][0]
    const paths = celestialSystem(actual).paths
    const order = actual.map((body, i) => ({ id: body.id, path: paths[i] }))
      .filter(({ path }) => path.parent === undefined).sort((a, b) => a.path.orbit - b.path.orbit)
    expect(order.map(p => p.id)).toEqual(['volcanic', 'desert', 'ares', 'swamp', 'archipelago', 'alpine', 'ice'])
    expect(sky.mock.calls).toHaveLength(2)
    expect(sky.mock.calls[1]).toEqual(sky.mock.calls[0])
  } finally {
    sky.mockRestore()
  }
})

describe('the resonant lobby envelope', () => {
  it.each([0, 1])('compacts outer reach and preserves the surface sky in orbit mode %i', (mode) => {
    const live = lobbyOrbitPlanets().map(planet => ({ ...(planet.body ?? ORDINARY_BODY), id: planet.id }))
    const original = orbitOuterTightness.value
    set(lobbyResonantOrbits, mode)
    try {
      set(orbitOuterTightness, 0)
      const wide = orbitalPaths(live, false, 'lobby')
      const wideSky = orbitalPaths(live, true)
      const lanes = wide.flatMap((path, index) => path.path ? [index] : []).sort((a, b) => wide[a].orbit - wide[b].orbit)
      const inner = lanes[0], outer = lanes[lanes.length - 1], next = lanes[lanes.length - 2]
      set(orbitOuterTightness, orbitOuterTightness.def.default)
      const tight = orbitalPaths(live, false, 'lobby')
      const sky = orbitalPaths(live, true)
      const time = 123.4
      for (const i of lanes) {
        expect(tight[i].path!.normal).toEqual(wide[i].path!.normal)
        expect(tight[i].path!.nearest).toEqual(wide[i].path!.nearest)
        expect(tight[i].path!.eccentricity).toBeGreaterThan(0)
        expect(tight[i].rate).toBeGreaterThan(0)
        if (mode) {
          expect(tight[i].turns).toBeGreaterThan(0)
          expect(tight[i].rate! / tight[outer].rate!).toBeCloseTo(tight[i].turns! / tight[outer].turns!, 12)
        } else expect(tight[i].turns).toBeUndefined()
      }
      expect(tight[outer].reach).toBeLessThan(wide[outer].reach)
      expect(tight[next].orbit).toBeLessThan(wide[next].orbit)
      expect(tight[inner].orbit * (1 - tight[inner].path!.eccentricity)).toBeGreaterThanOrEqual(1.4)
      expect(sky.map(path => path.positionAt(time))).toEqual(wideSky.map(path => path.positionAt(time)))
    } finally {
      set(orbitOuterTightness, original)
    }
  })

  it.each([0, 1])('gives close pairs room to pass without squeezing their neighbors in orbit mode %i', (mode) => {
    set(lobbyResonantOrbits, mode)
    const live = lobbyOrbitPlanets().map(planet => ({ ...(planet.body ?? ORDINARY_BODY), id: planet.id }))
    const paths = orbitalPaths(live, false, 'lobby')
    const lanes = paths.flatMap((path, index) => path.path ? [index] : []).sort((a, b) => paths[a].orbit - paths[b].orbit)
    const outer = paths[lanes[lanes.length - 1]]
    const moon = paths.findIndex(path => path.parent !== undefined)
    const parent = paths[moon].parent!
    const cycle = 2 * Math.PI * (outer.turns ?? 2) / outer.rate!
    const length = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((v, i) => v - b[i]))
    const span = (i: number) => paths[i].reach - paths[i].sweepOrbit! * (1 + paths[i].path!.eccentricity)
    let bestShift = 0, crowded = 0, opened = 0
    for (let step = 0; step < 600; step++) {
      const time = cycle * step / 600
      const base = paths.map(path => path.positionAt(time))
      const moved = orbitLayout(live, time, false, 'lobby')
      const next = orbitLayout(live, time + 0.01, false, 'lobby')
      expect(length(moved[moon].position, moved[parent].position)).toBeCloseTo(length(base[moon], base[parent]), 12)
      const shifts = lanes.map(i => moved[i].orbit - paths[i].orbit)
      expect(shifts.reduce((sum, shift) => sum + shift, 0)).toBeCloseTo(0, 12)
      let consecutiveClose = false
      for (const [j, inner] of lanes.entries()) {
        const place = moved[inner], path = place.path!
        const projected = place.position.reduce((dot, value, k) => dot + value * path.nearest[k], 0)
        const radius = Math.hypot(...place.position)
        expect(radius).toBeCloseTo(place.orbit * (1 - path.eccentricity ** 2) / (1 + path.eccentricity * projected / radius), 12)
        expect(Math.abs(next[inner].orbit - place.orbit)).toBeLessThan(0.001)
        expect(place.orbit).toBeLessThanOrEqual(place.sweepOrbit!)
        if (j === 0) expect(place.orbit * (1 - path.eccentricity)).toBeGreaterThanOrEqual(1.4 - 1e-10)
        const other = lanes[j + 1]
        if (other === undefined) continue
        const border = moved[other].orbit * (1 - moved[other].path!.eccentricity) - span(other)
        expect(border - (place.orbit * (1 + path.eccentricity) + span(inner))).toBeGreaterThanOrEqual(orbitMinGap.value - 1e-10)
        const unadjusted = length(base[inner], base[other])
        const close = unadjusted - span(inner) - span(other) < 1.1
        if (close && consecutiveClose) crowded++
        consecutiveClose = close
        if (close) opened = Math.max(opened, length(place.position, moved[other].position) - unadjusted)
        bestShift = Math.max(bestShift, Math.abs(shifts[j]))
      }
    }
    if (mode) {
      for (const phase of [-0.01, 0, 0.01]) {
        const before = orbitLayout(live, phase, false, 'lobby')
        const after = orbitLayout(live, phase + cycle, false, 'lobby')
        for (const i of lanes) {
          expect(after[i].orbit).toBeCloseTo(before[i].orbit, 10)
          expect(length(after[i].position, before[i].position)).toBeLessThan(1e-9)
        }
      }
    }
    expect(crowded).toBeGreaterThan(0)
    expect(opened).toBeGreaterThan(0)
    expect(bestShift).toBeGreaterThan(0)
  })

  it.each([0, 1])('draws narrower lunar lanes without globe contact in orbit mode %i', mode => {
    set(lobbyResonantOrbits, mode)
    const live = lobbyOrbitPlanets().map(planet => ({ ...(planet.body ?? ORDINARY_BODY), id: planet.id }))
    const paths = orbitalPaths(live, false, 'lobby')
    const primaries = paths.map((path, i) => ({ ...path, i })).filter(path => path.path)
      .sort((a, b) => a.orbit - b.orbit)
    const outer = primaries.at(-1)!
    const moon = paths.findIndex(path => path.parent !== undefined)
    const parent = paths[moon].parent!
    const period = 2 * Math.PI * (outer.turns ?? 2) / outer.rate!
    const distance = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((value, i) => value - b[i]))
    let mostCompaction = 0, leastCompaction = Infinity
    for (let step = 0; step < 720; step++) {
      const safe = orbitLayout(live, period * step / 720, false, 'lobby')
      const drawn = balanceLobbyMoonLanes(safe, 1)
      expect(balanceLobbyMoonLanes(safe, 0)).toBe(safe)
      expect(distance(drawn[moon].position, drawn[parent].position)).toBeCloseTo(distance(safe[moon].position, safe[parent].position), 12)
      for (const [i, place] of drawn.entries()) {
        for (const other of drawn.slice(0, i)) {
          expect(distance(place.position, other.position)).toBeGreaterThan(place.radius + other.radius)
        }
        if (!place.path) continue
        const scale = place.orbit / safe[i].orbit
        expect(place.rate).toBe(safe[i].rate)
        expect(distance(place.position, safe[i].position.map(value => value * scale))).toBeLessThan(1e-10)
      }
      const reduction = safe[outer.i].orbit - drawn[outer.i].orbit
      mostCompaction = Math.max(mostCompaction, reduction)
      leastCompaction = Math.min(leastCompaction, reduction)
    }
    expect(mostCompaction).toBeGreaterThan(0)
    expect(leastCompaction).toBeLessThan(mostCompaction)
  })

  it('keeps a phased room globe on the adjusted lane of its anchor', () => {
    set(lobbyResonantOrbits, 1)
    const live = lobbyOrbitPlanets().map(planet => ({ ...(planet.body ?? ORDINARY_BODY), id: planet.id }))
    const anchor = live.findIndex(planet => planet.id === 'ice')
    const bodies = [...live, { ...live[anchor], id: 'ice~1', roomOrbit: { anchor: 'ice', phase: 65 } }]
    const raw = orbitalPaths(bodies, false, 'lobby')
    let moved = false
    const cycle = 2 * Math.PI * raw[anchor].turns! / raw[anchor].rate!
    for (let sample = 0; sample < 240; sample++) {
      const time = cycle * sample / 240
      const places = orbitLayout(bodies, time, false, 'lobby')
      const companion = places[places.length - 1], ring = places[anchor]
      const base = raw.at(-1)!.positionAt(time)
      const radialScale = ring.orbit / raw[anchor].orbit
      expect(companion.orbit).toBe(ring.orbit)
      companion.position.forEach((coord, i) => expect(coord).toBeCloseTo(base[i] * radialScale, 12))
      moved ||= radialScale !== 1
    }
    expect(moved).toBe(true)
  })

  it.each([0, 1])('holds the drawn phase through live retunes in orbit mode %i', mode => {
    const live = lobbyOrbitPlanets().map(planet => ({ ...(planet.body ?? ORDINARY_BODY), id: planet.id }))
    const original = orbitOuterTightness.value
    const distance = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((v, i) => v - b[i]))
    const direction = (point: readonly number[]) => {
      const length = Math.hypot(...point)
      return point.map(v => v / length)
    }
    set(lobbyResonantOrbits, mode)
    try {
      const motion = new LobbyOrbitMotion()
      const epoch = 1_797_444_000
      set(orbitOuterTightness, 0.99)
      const initial = motion.sample(live, epoch, 0)
      set(orbitOuterTightness, 1)
      const changed = motion.sample(live, epoch, 0)
      // A slider edit must preserve the presented centers even if it selects a different chain.
      changed.forEach((p, i) => expect(distance(p.position, initial[i].position)).toBeLessThan(1e-10))

      const midway = motion.sample(live, epoch, 125, true)
      set(orbitOuterTightness, 0.5)
      const retargeted = motion.sample(live, epoch, 125, true)
      retargeted.forEach((p, i) => expect(distance(p.position, midway[i].position)).toBeLessThan(1e-10))

      const settled = motion.sample(live, epoch, 1000, true)
      const still = motion.sample(live, epoch, 1600, true)
      const target = orbitalPaths(live, false, 'lobby')
      expect(target.some((p, i) => p.path && p.path.eccentricity !== initial[i].path!.eccentricity)).toBe(true)
      const releasedTime = epoch + 0.025
      const afterRelease = motion.sample(live, releasedTime, 1625)
      for (const [i, place] of settled.entries()) {
        if (!place.path) continue
        expect(distance(direction(place.position), direction(initial[i].position))).toBeLessThan(1e-9)
        expect(still[i].position).toEqual(place.position)
        expect(place.path.eccentricity).toBeCloseTo(target[i].path!.eccentricity, 12)
        // The new rate applies on release from the held angle, with no catch-up snap.
        const a = direction(still[i].position), b = direction(afterRelease[i].position)
        expect(distance(a, b)).toBeCloseTo(2 * Math.sin(target[i].rate! * (releasedTime - epoch) / 2), 8)
      }
      expect(motion.moving).toBe(false)

      const seek = motion.sample(live, 0, 1630, true)
      const canonicalCapture = orbitLayout(live, 0, false, 'lobby')
      seek.forEach((place, i) => expect(distance(place.position, canonicalCapture[i].position)).toBeLessThan(1e-9))
    } finally {
      set(orbitOuterTightness, original)
    }
  })

  it('keeps the ordinary fallback when the solver cannot fit a resonant chain', () => {
    const planets = [0.33, 0.51, 0.84, 1.18].map((size, i) => ({ ...ORDINARY_BODY, size, heat: 1 - i / 4 }))
    set(lobbyResonantOrbits, 0)
    const ordinary = orbitalPaths(planets, false, 'lobby')
    const solve = vi.spyOn(resonance, 'resonantTurns').mockReturnValue(null)
    set(lobbyResonantOrbits, 1)
    try {
      const fallback = orbitalPaths(planets, false, 'lobby')
      expect(solve).toHaveBeenCalled()
      for (const [i, place] of fallback.entries()) {
        expect(place.turns).toBeUndefined()
        expect(place.path).toEqual(ordinary[i].path)
        expect(place.positionAt(123.4)).toEqual(ordinary[i].positionAt(123.4))
      }
    } finally {
      solve.mockRestore()
    }
  })
})

describe('the resonant chain', () => {
  it('gives every planet whole turns, on the orbit Kepler gives that period, inside the kept outer orbit', () => {
    // Compare the solver against the same untrimmed reference. The ordinary lobby can
    // compact its outer lanes independently.
    set(lobbyResonantOrbits, 0)
    const off = primaries(orbitalPaths(bodies, true))
    set(lobbyResonantOrbits, 1)
    const on = primaries(orbitalPaths(bodies, true))
    expect(on.map(x => x.id)).toEqual(off.map(x => x.id))
    const turns = on.map(x => x.p.turns!)
    expect(turns).toEqual([46, 28, 19, 13, 10, 8, 6, 4, 3])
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
    // With Alpine next to Glacial the outer three make six, four and three turns.
    expect(laplaceTriple(turns, turns.length - 3)).toEqual([2, -6, 4])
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

  it('keeps the twelve minute day floor (#669) and a lively lobby', () => {
    expect(dayFloor.def.default).toBe(720)
    set(lobbyResonantOrbits, 1)
    for (const { p, id } of primaries(orbitalPaths(bodies))) {
      const year = 2 * Math.PI / p.rate!
      // Every planet goes round in minutes: the innermost in about four, the outermost in under an hour (it was three quarters before a ninth lane).
      expect(year, id).toBeGreaterThan(150)
      expect(year, id).toBeLessThan(3600)
      expect(planetDayLength(id!), id).toBeGreaterThanOrEqual(dayFloor.def.default)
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

describe('Trojan companions removed (#467)', () => {
  it('emits zero Trojan spheres in the lobby and in every planet sky whether resonant orbits are on or off', () => {
    for (const flag of [0, 1]) {
      set(lobbyResonantOrbits, flag)
      set(skyNeighbourWorlds, 1)
      expect(trojanPaths(bodies)).toEqual([])
      const system = celestialSystem(bodies)
      for (const id of bodies.map(b => b.id!)) {
        const seen = projectCelestials(system, id, 5000, 9, 15, 0)
        expect(seen.length, id).toBeLessThanOrEqual(MAX_CELESTIAL_BODIES)
        expect(seen.some(b => b.kind === 'trojan'), id).toBe(false)
      }
      const sun: [number, number, number] = [0, 0, 0]
      for (const id of ['ice', 'archipelago']) {
        expect(surfaceSky(id, 900, 11, 10, 0, sun).some(b => b.kind === 'trojan')).toBe(false)
      }
    }
  })
})
