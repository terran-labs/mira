/**
 * Shaping the ground moves no animal whose own home it does not touch (#542, #820, #863, #1012).
 *
 * The bug this catches: a family looks over the whole world for its home. Looking at ground somebody
 * had shaped, one hollow dug across the map gave every band of goats another ledge, and a player who
 * joined later met them somewhere else than the one who had watched the hollow being dug.
 */
import { describe, expect, it } from 'vitest'
import { PLANETS } from '../../src/world/planets'
import { settingsForRecipe } from '../../src/world/planetMap'
import type { Game } from '../../src/core/Game'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { SCULPT, type SculptStamp } from '../../src/world/terrain/sculpt'
import { openGround } from '../../src/world/terrain/openGround'
import { planGoats } from '../../src/world/creatures/worldFauna/goatHabitat'
import { planResidents } from '../../src/world/creatures/glacialFauna/residents'
import { planMire } from '../../src/world/creatures/mireFauna/bank'
import { wrapDelta } from '../../shared/wrap'

type Home = { x: number; z: number }
/** The homes of one world's families, each with everything that decides what its animals do. */
type Homes = (Home & { all: unknown })[]

const FAMILIES: Record<string, (data: TerrainData) => Homes> = {
  alpine(data) {
    const { plan, homes } = planGoats(data, new HeightSampler(data), { bands: 5, scurry: .5, linger: 1, pace: 1 }, openGround(data, []), openGround(data.made ?? data, []))
    return homes.map(({ x, z }, k) => ({ x, z, all: plan.groups[k] }))
  },
  ice(data) {
    const { yeti, bears } = planResidents(data, new HeightSampler(data), 1, openGround(data, []))
    return [yeti, ...bears].flatMap(home => home ? [{ x: home.x, z: home.z, all: home.group }] : [])
  },
  swamp(data) {
    const plan = planMire({ data, sampler: new HeightSampler(data), game: {} as Game, liquidHeightAt: () => 0, clear: openGround(data, []), clearAsMade: openGround(data.made ?? data, []) })
    return plan ? [{ x: plan.bank.x, z: plan.bank.z, all: plan }] : []
  },
}

/** What a plan says, without the functions it carries: those are new on every world. */
const said = (homes: Homes): Homes => JSON.parse(JSON.stringify(homes))

describe.each(Object.keys(FAMILIES))('the families of %s', id => {
  it('stay where they live unless their own home is dug up, and are found there by everybody', () => {
    const planet = PLANETS.find(p => p.id === id)!, settings = settingsForRecipe(planet), homesOf = (data: TerrainData) => said(FAMILIES[id](data))
    const world = (sculpt?: SculptStamp[]) => { const d = generateTerrain(11, settings, sculpt ? { sculpt, made: true } : {}); sealSeam(d); if (d.made) sealSeam(d.made); return d }
    const plain = world(), before = homesOf(plain)
    expect(before.length, 'families on this world').toBeGreaterThan(0)
    const away = (at: Home, homes: Homes) => Math.min(...homes.map(h => Math.hypot(wrapDelta(at.x, h.x, plain.size), wrapDelta(at.z, h.z, plain.size))))
    const hollow = (at: Home): SculptStamp[] => [{ t: SCULPT.carve, x: at.x, z: at.z, r: 40, a: 14 }, { t: SCULPT.raise, x: at.x + 50, z: at.z, r: 24, a: 9 }]

    // Places all over the map, on land and under water, away from every home.
    const far: Home[] = []
    for (let k = 0; far.length < 12 && k < 400; k++) {
      const at = { x: ((k * .618034) % 1 - .5) * plain.size * .9, z: ((k * .381966 + .37) % 1 - .5) * plain.size * .9 }
      if (away(at, before) > 170) far.push(at)
    }
    expect(homesOf(world(far.flatMap(hollow))), 'after shaping the ground everywhere else').toEqual(before)

    // One home dug up: its family goes elsewhere or stands on what is left, and nobody else moves.
    const dug = before[before.length - 1], spoil = hollow(dug), others = before.slice(0, -1)
    const once = homesOf(world(spoil))
    for (const home of others) expect(once, 'a family whose home was left alone').toContainEqual(home)
    // Whoever comes later finds the same, whatever else was shaped and in whatever order.
    expect(homesOf(world([...spoil, ...hollow(far[0])]))).toEqual(once)
    expect(homesOf(world([...hollow(far[0]), ...spoil]))).toEqual(once)
    console.info(`${id}: ${before.length} homes, ${once.length} once one is dug up; that one is now ${Math.round(away(dug, once))} m away`)
  }, 120_000)
})
