/**
 * World arch placement (#993): what must stay true of the site on every world.
 *
 * A player would hit each of these as a bug: an arch that is not where another client thinks it
 * is, one under water or lava, one on top of the landing, or one whose opening faces a wall.
 * Nothing here pins where the arch stands; the ARCH-SITE lines are a report, not a check.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { params, worldLavaAltitude } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { wrapCoord } from '../../shared/wrap'
import {
  ARCH_APPROACH, ARCH_DECK_BACK, ARCH_DECK_FRONT, ARCH_DECK_HALF_WIDTH, ARCH_DECK_MAX_PROUD, ARCH_RAMP_MAX_LENGTH, ARCH_RAMP_SLOPE,
  ARCH_RUNOUT, ARCH_WALL_GRADE, ARCH_WALL_STEP, type ArchTally,
  archGroundOf, archHeading, archSillY, archSiteSearch,
} from '../../src/world/arch/archLayout'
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
  const sea = { level: worldLavaAltitude.value as number, frozen: params.get('world.seaFrozen')?.value === true }
  const ground = archGroundOf(data, sea)
  const why: ArchTally = { around: {}, counts: {}, proudRefused: [], nearMisses: [] }
  const start = performance.now()
  const found = archSiteSearch(ground, recipe, seed, why)
  const ms = performance.now() - start
  return { data, ground, why, ms, found, again: archSiteSearch(archGroundOf(data, sea), recipe, seed) }
}

describe('world arch site (#993)', () => {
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

    const bearing = (Math.atan2(found.dirX, -found.dirZ) * 180 / Math.PI + 360) % 360
    const facing = (Math.atan2(-Math.sin(ground.landing.heading), Math.cos(ground.landing.heading)) * 180 / Math.PI + 360) % 360
    console.log(`ARCH-SITE recipe=${recipe} seed=${seed} bases=${data.spaceBases?.length ?? 0} searchMs=${ms.toFixed(0)} distance=${distance.toFixed(1)} bearing=${bearing.toFixed(0)} landingFaces=${facing.toFixed(0)} wet=${site.wet} pass=${found.pass} rung=${found.rung} ahead=${found.ahead} sill=${sill.toFixed(2)} groundY=${site.groundY.toFixed(2)} proud=${(sill - site.groundY).toFixed(2)} x=${x.toFixed(1)} z=${z.toFixed(1)} heading=${archHeading(site).toFixed(3)} wallOver=${worst.toFixed(2)} footprintRadius=${found.footprintRadius} plantsOnLine=${found.standingOnLine} crest=${found.crest.toFixed(2)} outlook=${found.outlook.toFixed(2)} outlookBack=${found.outlookBack.toFixed(2)} turned=${(Math.acos(Math.min(1, facesLanding)) * 180 / Math.PI).toFixed(0)} arrival=${ground.landing.x.toFixed(1)},${ground.landing.z.toFixed(1)} pad0=${data.layout.spawns[0].x.toFixed(1)},${data.layout.spawns[0].z.toFixed(1)} arrivalIsPad0=${Math.abs(ground.landing.x - data.layout.spawns[0].x) < 0.5 && Math.abs(ground.landing.z - data.layout.spawns[0].z) < 0.5}`)
    // Why places ahead of the landing were ruled out, counted by reason (ok: strict, ahead and in sight).
    const proud = [...why.proudRefused].sort((a, b) => a - b)
    const spread = proud.length ? ` unevenProud(min/median/max)=${proud[0].toFixed(1)}/${proud[proud.length >> 1].toFixed(1)}/${proud[proud.length - 1].toFixed(1)}` : ''
    console.log(`ARCH-AHEAD recipe=${recipe} seed=${seed} ${Object.entries(why.counts).sort().map(([k, n]) => `${k}=${n}`).join(' ')}${spread} proudCap=${ARCH_DECK_MAX_PROUD}`)
    if (found.rung === 3) {
      const b = data.spaceBases?.[0]
      const from = b ? Math.hypot(wrapCoord(b.x - ground.landing.x, data.size), wrapCoord(b.z - ground.landing.z, data.size)) : 0
      console.log(`ARCH-AROUND recipe=${recipe} seed=${seed} ${Object.entries(why.around).sort().map(([k, n]) => `${k}=${n}`).join(' ')}${b ? ` base: ${from.toFixed(0)} m from the landing, footprint=${b.footprintRadius.toFixed(0)} plinth=${b.plinthRadius.toFixed(0)} grade=${(b.gradeRadius ?? 0).toFixed(0)}` : ''}`)
    }
    // On the last rung (no site ahead qualified): the three places ahead that only the proud cap refused, lowest first.
    if (found.rung === 3) {
      const near = [...why.nearMisses].sort((a, b) => a.proud - b.proud).slice(0, 3)
      for (const c of near) {
        const b = (Math.atan2(c.dirX, -c.dirZ) * 180 / Math.PI + 360) % 360
        console.log(`ARCH-NEAR recipe=${recipe} seed=${seed} proud=${c.proud.toFixed(2)} bearing=${b.toFixed(0)} distance=${c.distance.toFixed(1)}`)
      }
      if (!near.length) console.log(`ARCH-NEAR recipe=${recipe} seed=${seed} none: no place ahead is refused by the proud cap alone`)
    }
  }, 60_000)
})

describe('world arch setting and destinations (#993)', () => {
  it('is off by default', () => {
    expect(worldArch.def.default).toBe(false)
  })

  it('offers every other offered world once, never the world it stands on, in a stable order', () => {
    for (const id of offered) {
      const list = archDestinations(id)
      expect(list.map(d => d.recipe)).toEqual(offered.filter(o => o !== id))
      for (const d of list) expect(d.seed).toBe(canonicalSeed(d.recipe))
    }
    // The way back to a private world shows that world: its seed, in the same place in the list.
    const back = archDestinations('desert', { recipe: 'alpine', seed: 4242 })
    expect(back.map(d => d.recipe)).toEqual(archDestinations('desert').map(d => d.recipe))
    expect(back.find(d => d.recipe === 'alpine')?.seed).toBe(4242)
    expect(back.filter(d => d.recipe !== 'alpine')).toEqual(archDestinations('desert').filter(d => d.recipe !== 'alpine'))
    // The two lava worlds are one world (#690): its arch does not lead to itself.
    expect(archDestinations('obsidian').map(d => d.recipe)).not.toContain('volcanic')
    expect(archDestinations('kalraith').map(d => d.recipe)).not.toContain('volcanic')
  })
})
