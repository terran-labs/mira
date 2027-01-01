import { expect, it } from 'vitest'
import '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { generateTerrain } from '../../src/world/terrain/generate'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { findDrops } from '../../src/world/terrain/lava'
import { waterRiverLines, waterRibbon, seatLevel } from '../../src/world/water/falls'
import { buildRiverSurface } from '../../src/world/water/surface'
import { bakeMapColours } from '../../src/world/terrain/mapColours'

// A host may plant before its first ribbon. A guest may already have built or
// replaced that ribbon. Probe the very same coordinates as a vehicle in between.
it.each([['swamp', 562949], ['desert', 558900], ['desert', 7], ['alpine', 373048]] as const)(
  '%s %i keeps planned water independent of the rendered ribbon and the vehicle cache', (world, seed) => {
    applyPlanet(world, seed, { fresh: true, resetWorld: true })
    snapSeaLevel()
    const data = generateTerrain(seed, currentTerrainSettings())
    sealSeam(data)
    const sampler = new HeightSampler(data)
    const t = Object.assign(Object.create(ProceduralTerrain.prototype), {
      data, sampler, version: 1, iceTop: -Infinity, bodies: { sea: {}, inland: {} },
    })
    const sea = t.seaHere()
    const lines = waterRiverLines(data, sampler, sea)!
    const probes = lines.flatMap(line => line.filter((_, i) => !(i % 6))
      .flatMap(p => [-3, -1, 1, 3].map(dx => ({ x: p.x + dx, z: p.z }))))
    expect(probes.length).toBeGreaterThan(0)
    const plan = () => probes.map(({ x, z }) => {
      t.liquidBodyAt(x, z)
      const level = t.restLevelAt(x, z)
      return [level, t.waterBelowIce(x, z)]
    })
    const map = () => bakeMapColours(data, sampler, { sea, lava: false, frozen: false, snow: Infinity }, lines)
    const before = plan(), colours = map()
    for (const step of [3, 1]) {
      for (const [i, strip] of lines.entries()) {
        const r = data.lava.rivers[i], v2 = !!data.settings.waterwaysV2
        const { riverLine, halfWidths, riverBlendAt } = waterRibbon(strip)
        if (riverLine.length < 2) continue
        buildRiverSurface(sampler, riverLine, r.width + (v2 ? 2.5 : 1.5), () => 1, findDrops(strip).length ? 1 : step, {
          seat: seatLevel(r, riverBlendAt), minY: sea, alongSurface: true, bankTucked: v2, halfWidths,
          waterBanks: { cell: data.cell, carvedHead: r.headwater?.kind === 'cleft', strip, half: r.width / 2 },
        }).dispose()
      }
      expect(plan().filter(([a, b], i) => a !== before[i][0] || b !== before[i][1]).length).toBe(0)
      expect(map().every((colour, i) => colour === colours[i])).toBe(true)
    }
  }, 30_000,
)
