import { afterEach, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { applyPlanet } from '../../src/world/planets'
import { bearingAt, readArrivalView } from '../../src/world/terrain/arrivalView'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { designedArrival, materializationPointOf } from '../../src/world/terrain/spawn'

const previous = params.snapshot('world')
afterEach(() => params.applySnapshot(previous, 'preset'))

/**
 * #1104, the owner on 24 December 2026: "facing a pond and then a sheer cliff face. It felt
 * claustrophobic." The bug this catches: a fresh arrival that faces a wall while an open bearing
 * exists, or two players on one pad facing different ways. Alpine 373048 is such an arrival: its
 * designed bearing faces a 38 m pond with the headwall behind it. No distance, angle or weight is
 * pinned: the test asks the ring what it calls closed.
 */
it.each([['alpine', 373048], ['alpine', 894493], ['volcanic', 1], ['desert', 7]] as const)(
  'a fresh arrival on %s %i never faces a closed bearing, and is the same twice', (planet, seed) => {
    applyPlanet(planet, seed, { fresh: true, resetWorld: true, nameSeed: 0, source: 'preset' })
    const data = generateTerrain(seed, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const designed = designedArrival(sampler)
    const pad = materializationPointOf(sampler)
    const view = readArrivalView(sampler, designed.x, designed.z, designed.heading)
    // A pad on a built lane keeps the lane's bearing; a pad closed on every side is a pad fault, listed on the issue.
    const lane = designed.rule === 'route' || designed.rule === 'base'
    if (!lane && !view.hemmed) expect(bearingAt(view, pad.heading).closed, `${planet} ${seed} arrives at ${pad.heading}`).toBe(false)
    expect(Number.isFinite(pad.heading)).toBe(true)
    // The same world and pad, read afresh, agree.
    expect(materializationPointOf(new HeightSampler(data))).toEqual(pad)
    expect(readArrivalView(new HeightSampler(data), designed.x, designed.z, designed.heading).heading).toBe(view.heading)
  })
