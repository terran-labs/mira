/**
 * World arch placement (#993): what must stay true of the site on every world.
 *
 * A player would hit each of these as a bug: an arch that is not where another client thinks it
 * is, one under water or lava, one on top of the landing, or one whose opening faces a wall.
 * The reference worlds keep their known approaches when a way round is already open.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { wrapCoord } from '../../shared/wrap'
import {
  ARCH_APPROACH, ARCH_DECK_BACK, ARCH_DECK_FRONT, ARCH_DECK_HALF_WIDTH, ARCH_RAMP_MAX_LENGTH, ARCH_RAMP_SLOPE,
  ARCH_RUNOUT, ARCH_WALL_GRADE, ARCH_WALL_STEP, type ArchTally,
  archGroundOf, archHeading, archOpeningSky, archSillY, archSiteSearch, archSiteSteps,
} from '../../src/world/arch/archLayout'
import { ARCH_OPENING_HEIGHT } from '../../src/world/arch/contract'
import { archGrade, wayRoundSteps } from '../../src/world/arch/archWayRound'
import { archOnPlanet, archWorldSea, archWorldSettings, asPlayed } from '../../src/world/arch/archGround'
import { generateTerrain } from '../../src/world/terrain/generate'
import { SCULPT } from '../../src/world/terrain/sculpt'
import { archSeaNow, groundKey } from '../../src/world/terrain/handWork'
import { archDestinations, worldArch } from '../../src/world/arch/params'
import { LOBBY_ORBIT_HIDDEN, PLANETS } from '../../src/world/planetRecipes'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import '../../src/world/water/params'
import { sharedTerrain } from './sharedTerrain'

const previous = params.snapshot('world')
afterAll(() => { params.applySnapshot(previous, 'preset'); snapSeaLevel() })

const offered = PLANETS.filter(p => !LOBBY_ORBIT_HIDDEN.has(p.id)).map(p => p.id)
// Every offered world at its public seed, and three other seeds on the worlds with the least
// dry ground round the landing (the islands, the lava sea) and on the frozen sea.
const cases: [string, number][] = [
  ...offered.map((id): [string, number] => [id, canonicalSeed(id)]),
  ...['archipelago', 'volcanic', 'ice'].flatMap((id): [string, number][] => [[id, 1], [id, 4242], [id, 90210]]),
]

function search(recipe: string, seed: number) {
  // A public Alpine world is created with the Sierra settings (its forest, its lakes, no sea): `fresh`.
  applyPlanet(recipe, seed, { source: 'preset', fresh: true })
  // A public world is played with its space bases (main.ts sets 2 on entry) and its landing is the
  // featured base's, so the arch is looked for there. A world a player makes has none.
  params.set('world.spaceBases', seed === canonicalSeed(recipe) ? 2 : 0, 'preset')
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings())
  const sea = archSeaNow()
  const ground = archGroundOf(data, sea)
  const why: ArchTally = { around: {} }
  const found = archSiteSearch(ground, recipe, seed, why)
  // As the game looks: from the world alone, uncounted.
  const start = performance.now()
  const again = archSiteSearch(archGroundOf(data, sea), recipe, seed)
  return { data, ground, why, found, again, ms: performance.now() - start }
}

function finish<T>(steps: Generator<void, T>): T {
  for (;;) { const step = steps.next(); if (step.done) return step.value }
}

describe('world arch site (#993)', () => {
  it('rejects a way round the bottom of a cliff that cannot reach either ramp', () => {
    const heightAt = (x: number, z: number) => -5 * Math.min(1, Math.max(0, (Math.hypot(x, z) - 20) / 4))
    expect(finish(wayRoundSteps({ heightAt }, 0, 0, 0, 1, 0, false, archGrade()))).toBe(false)
  })

  it('leaves a way round on Desert 16 in the worker, on entry and after a rebuild', () => {
    const recipe = 'desert', seed = 16
    applyPlanet(recipe, seed, { source: 'preset', fresh: true, resetWorld: true, nameSeed: 1 })
    snapSeaLevel()
    const settings = currentTerrainSettings(), sea = archSeaNow()
    const worker = archOnPlanet({ recipe, sea: archWorldSea({ recipe, seed }) }).find(generateTerrain(seed, settings))
    const ground = archGroundOf(asPlayed(generateTerrain(seed, settings)), sea)
    const { site } = archSiteSearch(ground, recipe, seed)
    expect(site).toEqual(worker)
    expect(finish(archSiteSteps(ground, recipe, seed)).site).toEqual(site)

    // At the old winner the shortest climb round either side was too steep for the hovercraft.
    expect(finish(wayRoundSteps(ground, -469, 576, 0.9631721185398331, -0.2688856077730638, 42.299001173607905 - ARCH_OPENING_HEIGHT / 2, false, archGrade()))).toBe(false)
    const { p, n } = site.pose
    expect(finish(wayRoundSteps(ground, p[0], p[2], n[0], n[2], archSillY(site), site.wet, archGrade()))).toBe(true)
  }, 60_000)

  it('keeps the ring and shaped ground in place when a host changes gravity', () => {
    const recipe = 'desert', seed = 16
    applyPlanet(recipe, seed, { source: 'preset', fresh: true, resetWorld: true, nameSeed: 1 })
    snapSeaLevel()
    const prior = params.snapshot('world')
    params.set(worldArch.def.id, true, 'preset')
    const data = asPlayed(generateTerrain(seed, currentTerrainSettings()))
    const site = () => archSiteSearch(archGroundOf(data, archSeaNow()), recipe, seed).site
    const key = () => groundKey(seed, currentTerrainSettings(), [{ t: SCULPT.raise, x: 120, z: 100, r: 20, a: 3 }])
    const before = site(), shaped = key()
    try {
      params.set('world.gravity', 1.62, 'preset')
      expect(site()).toEqual(before)
      expect(key()).toBe(shaped)
    } finally { params.applySnapshot(prior, 'preset') }
  }, 60_000)

  it.each([
    // Desert moved 8 m because the old front bend exceeded the hovercraft’s climbing limit.
    // Fire now lands beside the finished roads (#1699), 352 m from the old site.
    ['volcanic', 982014, -662, -392], ['desert', 558900, -125, -625], ['alpine', 373048, -916, 280],
    ['archipelago', 8526, -270, -527], ['ice', 526290, -879, 192], ['moon', 594610, 736, -742],
    ['moon', 753131, -15, 644], ['swamp', 562949, -570, 320], ['swamp', 296442, -212, 32],
  ] as const)('keeps the open approach on %s %i', (recipe, seed, x, z) => {
    const world = { recipe, seed }
    const ground = archGroundOf(asPlayed(generateTerrain(seed, archWorldSettings(world))), archWorldSea(world))
    const { pose } = archSiteSearch(ground, recipe, seed).site
    expect([pose.p[0], pose.p[2]]).toEqual([x, z])
    if (recipe === 'alpine') {
      expect(pose.p[1]).toBe(43.617173295578965)
      expect(pose.n).toEqual([0.34310365024006334, 0, 0.9392975488054593])
    }
  }, 60_000)

  it.each([['ice', 7], ['desert', 5], ['archipelago', 8526]] as const)('%s %i keeps the paving over the ground through a rebuild', (recipe, seed) => {
    applyPlanet(recipe, seed, { source: 'preset', fresh: true, resetWorld: true, nameSeed: 1 })
    snapSeaLevel()
    const sea = archSeaNow()
    const data = generateTerrain(seed, currentTerrainSettings())
    const workerSite = archOnPlanet({ recipe, sea }).find(data)
    const ground = archGroundOf(data, sea)
    const { site } = archSiteSearch(ground, recipe, seed)
    expect(workerSite).toEqual(site)
    const { p, n } = site.pose
    let highest = -Infinity
    for (let i = -ARCH_DECK_HALF_WIDTH * 10; i <= ARCH_DECK_HALF_WIDTH * 10; i++)
      for (let j = -ARCH_DECK_BACK * 10; j <= ARCH_DECK_FRONT * 10; j++)
        highest = Math.max(highest, ground.heightAt(p[0] + (n[2] * i + n[0] * j) / 10, p[2] + (n[2] * j - n[0] * i) / 10))
    expect(highest - archSillY(site)).toBeLessThanOrEqual(0.05)
  }, 60_000)

  it.each(cases)('%s seed %i: finite, canonical, dry or above the surface, clear of the landing, the same twice', (recipe, seed) => {
    const { data, ground, found, again, why, ms } = search(recipe, seed)
    const { site } = found
    const [x, y, z] = site.pose.p
    const [nx, ny, nz] = site.pose.n
    for (const v of [x, y, z, nx, ny, nz, site.groundY, ...site.pose.up]) expect(Number.isFinite(v)).toBe(true)
    expect(Math.abs(Math.sqrt(nx * nx + ny * ny + nz * nz) - 1)).toBeLessThan(1e-9)

    // The same world gives the same site, with nothing sent.
    expect(again.site).toEqual(site)

    // Canonical: inside the wrap tile.
    const half = data.size / 2
    expect(x).toBeGreaterThanOrEqual(-half); expect(x).toBeLessThan(half)
    expect(z).toBeGreaterThanOrEqual(-half); expect(z).toBeLessThan(half)

    // Not on the landing.
    const dx = wrapCoord(x - ground.landing.x, data.size), dz = wrapCoord(z - ground.landing.z, data.size)
    const distance = Math.sqrt(dx * dx + dz * dz)
    expect(distance).toBeGreaterThanOrEqual(100)

    // Never under the surface: the sill, where wheels cross, stands on or above the ground and any liquid.
    const sill = archSillY(site)
    expect(sill).toBeGreaterThanOrEqual(site.groundY)
    const liquid = ground.liquidAt(x, z)
    if (liquid > -Infinity) {
      expect(site.wet).toBe(true)
      expect(sill).toBeGreaterThan(liquid)
    }

    // The front faces back toward the landing: a new arrival sees into it, never its edge or its back.
    const facesLanding = -(dx * nx + dz * nz) / distance
    expect(facesLanding).toBeGreaterThan(0.7)

    // The opening does not face a wall, in front or behind, over the run this kind of site promises.
    const front = found.pass === 1 ? 32 : ARCH_APPROACH
    const back = found.pass === 1 ? 20 : ARCH_RUNOUT
    let worst = -Infinity
    for (const [sign, length] of [[1, front], [-1, back]] as const) {
      for (let d = 8; d <= length; d += 4) {
        const over = ground.heightAt(x + nx * d * sign, z + nz * d * sign) - sill - (ARCH_WALL_STEP + ARCH_WALL_GRADE * d)
        if (over > worst) worst = over
      }
    }
    // The last-resort pass promises only the least bad place: its walls are reported, not required.
    if (found.pass < 3) expect(worst).toBeLessThanOrEqual(1e-6)

    // What every other world sees of this one: sky over whatever stands there, never rock from edge to edge.
    // The least is Alpine's with its base, whose landing lies in a valley.
    const sky = archOpeningSky(ground, site)
    if (found.pass < 3) expect(sky).toBeGreaterThan(0.2)

    const bearing = (Math.atan2(found.dirX, -found.dirZ) * 180 / Math.PI + 360) % 360
    const facing = (Math.atan2(-Math.sin(ground.landing.heading), Math.cos(ground.landing.heading)) * 180 / Math.PI + 360) % 360
    console.log(`ARCH-SITE recipe=${recipe} seed=${seed} bases=${data.spaceBases?.length ?? 0} searchMs=${ms.toFixed(0)} distance=${distance.toFixed(1)} bearing=${bearing.toFixed(0)} landingFaces=${facing.toFixed(0)} wet=${site.wet} pass=${found.pass} shows=${found.shows.toFixed(1)} sill=${sill.toFixed(2)} groundY=${site.groundY.toFixed(2)} proud=${(sill - site.groundY).toFixed(2)} x=${x.toFixed(1)} z=${z.toFixed(1)} heading=${archHeading(site).toFixed(3)} wallOver=${worst.toFixed(2)} footprintRadius=${found.footprintRadius} plantsOnLine=${found.standingOnLine} crest=${found.crest.toFixed(2)} outlook=${found.outlook.toFixed(2)} outlookBack=${found.outlookBack.toFixed(2)} sky=${sky.toFixed(2)} skyBack=${archOpeningSky(ground, site, false).toFixed(2)} turned=${(Math.acos(Math.min(1, facesLanding)) * 180 / Math.PI).toFixed(0)} arrival=${ground.landing.x.toFixed(1)},${ground.landing.z.toFixed(1)} pad0=${data.layout.spawns[0].x.toFixed(1)},${data.layout.spawns[0].z.toFixed(1)} arrivalIsPad0=${Math.abs(ground.landing.x - data.layout.spawns[0].x) < 0.5 && Math.abs(ground.landing.z - data.layout.spawns[0].z) < 0.5}`)
    // Why places within the nearer ring were ruled out, counted by reason.
    const b = data.spaceBases?.[0]
    const from = b ? Math.hypot(wrapCoord(b.x - ground.landing.x, data.size), wrapCoord(b.z - ground.landing.z, data.size)) : 0
    console.log(`ARCH-AROUND recipe=${recipe} seed=${seed} ${Object.entries(why.around).sort().map(([k, n]) => `${k}=${n}`).join(' ')}${b ? ` base: ${from.toFixed(0)} m from the landing, footprint=${b.footprintRadius.toFixed(0)} plinth=${b.plinthRadius.toFixed(0)} grade=${(b.gradeRadius ?? 0).toFixed(0)}` : ''}`)
  }, 60_000)
})

describe('world arch on a sea of ice (#993)', () => {
  // The owner of a world may thaw its sea and raise or lower it; the arch is found again each time.
  const id = 'ice', seed = canonicalSeed(id)
  it.each([true, false].flatMap(frozen => [-12, 0, 6, 15].map((level): [boolean, number] => [frozen, level])))('frozen %s, sea at %i m: drivable to the arch and through it', (frozen, level) => {
    applyPlanet(id, seed, { source: 'preset', fresh: true })
    params.set('world.spaceBases', 2, 'preset')
    params.set('world.seaFrozen', frozen, 'preset')
    params.set('world.lavaAltitude', level, 'preset')
    snapSeaLevel()
    const ground = archGroundOf(sharedTerrain(seed, currentTerrainSettings()), { level, frozen })
    const found = archSiteSearch(ground, id, seed)
    const [x, , z] = found.site.pose.p, [nx, , nz] = found.site.pose.n, sill = archSillY(found.site)
    // Along the way in and out: nowhere deeper than wheels can go, off the arch's own deck and ramps.
    let deepest = 0
    for (let d = -ARCH_RUNOUT; d <= ARCH_APPROACH; d += 4) {
      const h = ground.heightAt(x + nx * d, z + nz * d), l = ground.liquidAt(x + nx * d, z + nz * d)
      const built = sill - Math.max(0, d > 0 ? d - ARCH_DECK_FRONT : -d - ARCH_DECK_BACK) * ARCH_RAMP_SLOPE
      deepest = Math.max(deepest, l - Math.max(h, built))
    }
    console.log(`ARCH-ICE frozen=${frozen} level=${level} pass=${found.pass} wet=${found.site.wet} sill=${sill.toFixed(2)} proud=${(sill - found.site.groundY).toFixed(2)} distance=${found.distance.toFixed(0)} deepest=${deepest.toFixed(2)} x=${x.toFixed(0)} z=${z.toFixed(0)}`)
    expect(sill).toBeGreaterThanOrEqual(ground.heightAt(x, z) - 1e-6)
    expect(deepest).toBeLessThan(0.7)
  }, 60_000)
})

describe('world arch setting and destinations (#993)', () => {
  it('is off by default', () => {
    expect(worldArch.def.default).toBe(false)
  })

  it('drives outwards once around the solar system from every world and reverses each crossing', () => {
    const lap = ['volcanic', 'desert', 'ares', 'swamp', 'archipelago', 'alpine', 'moon', 'ice']
    expect(new Set(lap)).toEqual(new Set(offered))
    for (const start of offered) {
      let here = start
      for (let i = 1; i <= lap.length; i++) {
        const [next] = archDestinations(here)
        expect(next.recipe).toBe(lap[(lap.indexOf(start) + i) % lap.length])
        expect(next.seed).toBe(canonicalSeed(next.recipe))
        expect(archDestinations(next.recipe)[1].recipe).toBe(here)
        here = next.recipe
      }
      expect(here).toBe(start)
    }
    // A private home keeps its seed and its place.
    const back = archDestinations('moon', { recipe: 'alpine', seed: 4242 })
    expect(back.map(d => d.recipe)).toEqual(archDestinations('moon').map(d => d.recipe))
    expect(back.find(d => d.recipe === 'alpine')?.seed).toBe(4242)
    expect(back[0]).toEqual(archDestinations('moon')[0])
    // The two lava worlds are one world (#690): its arch does not lead to itself.
    expect(archDestinations('obsidian').map(d => d.recipe)).not.toContain('volcanic')
    expect(archDestinations('kalraith').map(d => d.recipe)).not.toContain('volcanic')
  })
})
