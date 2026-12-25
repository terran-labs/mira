import { afterEach, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { wrapDelta } from '../../shared/wrap'
import { sierraPlaytestURL } from '../../src/dev/theLab/alpine/entry'
import { applyPlanet, applyWorldLink } from '../../src/world/planets'
import { bearingAt, readArrivalView } from '../../src/world/terrain/arrivalView'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sierraBasinFrame } from '../../src/world/terrain/glacialBasinFrame'
import { designedArrival, materializationPointOf, spawnPointAt } from '../../src/world/terrain/spawn'

const previous = params.snapshot('world')
afterEach(() => params.applySnapshot(previous, 'preset'))

// #762: a player entering a new Alpine world faces the lake, wherever the seed turned it.
// #1104 (the owner, 24 December 2026): unless that bearing is closed or has water at the bumper,
// where the arrival faces an open bearing instead.
it.each([373048, 1, 4242, 90210])('enters facing the lake at revision 1 and due -Z at revision 0, unless that way is closed, on seed %i', seed => {
  applyWorldLink(sierraPlaytestURL(new URL('https://example.test/lab.html'), 1).searchParams.get('world')!)
  for (const revision of [0, 1]) {
    const data = generateTerrain(seed, { ...currentTerrainSettings(), alpineRevision: revision })
    const sampler = new HeightSampler(data)
    const designed = designedArrival(sampler)
    const view = readArrivalView(sampler, designed.x, designed.z, designed.heading)
    const spots = [materializationPointOf(sampler), ...[0, 1, 2, 3].map(i => spawnPointAt(sampler, i))]
    if (!view.kept) {
      if (!view.hemmed) for (const spot of spots) expect(bearingAt(view, spot.heading).closed, `seed ${seed}`).toBe(false)
      continue
    }
    if (revision === 0) {
      for (const spot of spots) expect(spot.heading).toBe(0)
      continue
    }
    const { centre } = sierraBasinFrame(data).lake
    for (const spot of spots) {
      const bearing = Math.atan2(wrapDelta(spot.x, centre.x, data.size), wrapDelta(spot.z, centre.z, data.size))
      // Heading h faces (-sin h, -cos h).
      const facing = Math.atan2(-Math.sin(spot.heading), -Math.cos(spot.heading))
      const off = Math.abs(((facing - bearing) * 180 / Math.PI + 540) % 360 - 180)
      expect(off, `seed ${seed}`).toBeLessThanOrEqual(30)
    }
  }
})

/**
 * #1104, the owner on 24 December 2026: "facing a pond and then a sheer cliff face. It felt
 * claustrophobic." The bug this catches: a fresh arrival that faces a wall while an open bearing
 * exists, or two players on one pad facing different ways. Alpine 373048 is such an arrival: its
 * designed bearing faces a small pond with the headwall behind it. And an arrival turned down a
 * corridor between two rock faces while a wider open view lies elsewhere (the #1009 range, Alpine
 * seed 7): among the bearings that pass, the widest open run wins. No distance, angle or weight
 * is pinned: the test asks the ring what it calls closed and how wide it calls a run. These are worlds without a
 * base; an arrival beside one is held by space-base-entry-542.test.ts.
 */
it.each([['alpine', 373048], ['alpine', 894493], ['volcanic', 1], ['desert', 7]] as const)(
  'a fresh arrival on %s %i never faces a closed bearing, and is the same twice', (planet, seed) => {
    applyPlanet(planet, seed, { fresh: true, resetWorld: true, nameSeed: 0, source: 'preset' })
    const data = generateTerrain(seed, { ...currentTerrainSettings(), spaceBases: 0 })
    const sampler = new HeightSampler(data)
    const designed = designedArrival(sampler)
    const pad = materializationPointOf(sampler)
    const view = readArrivalView(sampler, designed.x, designed.z, designed.heading)
    // An ascent keeps its route's bearing; a pad closed on every side is a pad fault, listed on the issue.
    const lane = designed.rule === 'route'
    if (!lane && !view.hemmed) expect(bearingAt(view, pad.heading).closed, `${planet} ${seed}`).toBe(false)
    // Turned off its designed bearing, it stands in the widest open run any passing bearing has.
    if (!lane && !view.kept && view.tier === 1) {
      const passing = view.ring.filter(b => b.coneOpen && !b.waterNear)
      expect(bearingAt(view, pad.heading).openRun, `${planet} ${seed}`).toBe(Math.max(...passing.map(b => b.openRun)))
    }
    // The same world and pad, read afresh, agree.
    expect(materializationPointOf(new HeightSampler(data))).toEqual(pad)
    expect(readArrivalView(new HeightSampler(data), designed.x, designed.z, designed.heading).heading).toBe(view.heading)
  })
