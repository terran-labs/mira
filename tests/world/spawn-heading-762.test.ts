import { afterEach, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { wrapDelta } from '../../shared/wrap'
import { sierraPlaytestURL } from '../../src/dev/theLab/alpine/entry'
import { applyWorldLink } from '../../src/world/planets'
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
