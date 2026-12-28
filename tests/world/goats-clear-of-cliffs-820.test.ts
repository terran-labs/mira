/**
 * Mountain goats among Alpine's cliffs (#820). What a player would see as a bug: a band that walks into a
 * cliff and grazes inside the rock, or a hoof trail that runs into the wall. The planner was once told of
 * each cliff only as the small circle the bots steer round, and on each of these worlds one band then
 * spent its day inside the rock. The last is a world saved before Alpine's second revision, where it was more common.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { goatBands, goatLinger, goatPace, goatScurry } from '../../shared/faunaParams'
import { planGoats } from '../../src/world/creatures/worldFauna/goatHabitat'
import { applyPlanet } from '../../src/world/planets'
import { composeBands } from '../../src/world/terrain/alpineCliffs/bands'
import { buildButtress } from '../../src/world/terrain/alpineCliffs/buttress'
import { CliffRock } from '../../src/world/terrain/alpineCliffs/cliffRock'
import { buildKnob } from '../../src/world/terrain/alpineCliffs/meadow'
import { generateTerrain } from '../../src/world/terrain/generate'
import { goatTrailWidth } from '../../src/world/terrain/goatTrails/GoatTrails'
import { goatTrailLines, trailLedges } from '../../src/world/terrain/goatTrails/lines'
import type { GraniteInstance } from '../../src/world/terrain/ShoreBoulders'
import { outsideCliffs } from '../../src/world/terrain/graniteBoulders/talus'
import { openGround } from '../../src/world/terrain/openGround'
import { DEFAULT_OUTCROP_RECIPES, plantAlpineOutcroppings } from '../../src/world/terrain/outcropRecipes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { TerrainOutcroppings } from '../../src/world/terrain/TerrainOutcroppings'

const TUNING = { bands: goatBands.def.default, scurry: goatScurry.def.default, linger: goatLinger.def.default, pace: goatPace.def.default }
afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

describe.each([[7, 2], [23, 2], [29, 1]])('on Alpine seed %i, revision %i', (seed, revision) => {
  applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
  const data = generateTerrain(seed, { ...currentTerrainSettings(), alpineRevision: revision }), sampler = new HeightSampler(data)
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  // The cliffs as the game builds them. With streamed colliders nothing asks for the physics world.
  const cliffs = new TerrainOutcroppings(new THREE.Scene(), {} as never, sampler, new THREE.PerspectiveCamera(), DEFAULT_OUTCROP_RECIPES, true)
  const walls = composeBands(sampler, plantAlpineOutcroppings(data, sampler))
  /** The walls, and the knobs of the meadows (#1033), each with the shell they are drawn with. */
  const shells = ([[buildButtress(0), wall => !wall.variant], [buildKnob(0), wall => !!wall.variant]] as [shell: THREE.BufferGeometry, own: (wall: (typeof walls)[number]) => boolean][])
  /** The points this far over the ground that are inside a cliff, by counting crossings of its shell: not the way the animals ask. */
  const inside = (spots: readonly (readonly [x: number, z: number])[], over: number) => {
    const points = spots.map(([x, z]) => ({ x, y: ground(x, z) + over, z, sy: 0 })) as unknown as GraniteInstance[]
    const free = new Set(shells.reduce((left, [shell, own]) => outsideCliffs(left, walls.filter(own), shell, data.size), points))
    return points.filter(point => !free.has(point)).map(({ x, z }) => `${x.toFixed(0)}, ${z.toFixed(0)}`)
  }
  const bands = planGoats(data, sampler, TUNING, openGround(data, [cliffs]).open)

  it('no goat walks or stands inside a cliff, nose to tail', () => {
    for (const [k, [, own]] of shells.entries()) {
      const mine = walls.filter(own)
      if (mine.length) expect(inside(mine.map(({ x, z }) => [x, z]), .75).length, `${k ? 'knobs' : 'walls'} found by standing in the middle of each`).toBeGreaterThan(mine.length / 2)
    }
    expect(bands.homes.length, 'bands').toBeGreaterThan(0)
    for (const [k, band] of bands.plan.groups.entries()) for (const [m, { spec: { scale }, legs }] of band.members.entries()) {
      const spots = legs.flatMap(({ path: { n, x, z, hx, hz } }) => Array.from({ length: n }, (_, i) => i).filter(i => i % 4 === 0 || i === n - 1)
        .flatMap(i => [-.6, 0, .6].map(along => [x[i] + along * scale * hx[i], z[i] + along * scale * hz[i]] as const)))
      expect(inside(spots, .75 * scale), `band ${k}, goat ${m}`).toEqual([])
    }
  })

  it('no hoof trail runs into a cliff', () => {
    const lines = goatTrailLines(bands, trailLedges(data), ground, data.size, { half: goatTrailWidth.def.default, trees: data.trees })
    expect(lines.length).toBeGreaterThan(0)
    for (const [k, { pts }] of lines.entries()) {
      expect(inside(Array.from({ length: pts.length / 2 }, (_, i) => [pts[2 * i], pts[2 * i + 1]] as const), .1), `trail ${k}`).toEqual([])
    }
  })

  // The bug: a brush stroke took a cliff away, and the goats still walked round where it had been.
  it('goats keep out of the cliffs that stand now, not those that stood when the world was made', () => {
    const spots = walls.flatMap(({ x, z }) => [-12, -6, 0, 6, 12].map(d => [x + d, z] as const))
    const rock = (of: (x: number, z: number, r: number) => boolean) => spots.map(([x, z]) => of(x, z, 1))
    const before = rock((x, z, r) => cliffs.rockOver(x, z, r)), left = walls.filter((_, k) => k % 2 > 0)
    const fresh = shells.map(([shell, own]) => new CliffRock(left.filter(own), shell, sampler))
    Object.assign(cliffs, { items: left })
    const now = rock((x, z, r) => cliffs.rockOver(x, z, r))
    expect(now).toEqual(rock((x, z, r) => fresh.some(rock => rock.over(x, z, r))))
    expect(now, 'half the cliffs gone').not.toEqual(before)
  })
})
