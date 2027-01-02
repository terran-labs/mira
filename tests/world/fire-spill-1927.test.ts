import { expect, it } from 'vitest'
import '../../src/core/quality'
import { drain } from '../../src/core/sliced'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { lavaFeeders, lavaSurfaceAt, riverTriangleProbe } from '../../src/world/terrain/lava'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { computeContainedHalfWidths, receivingWater, seatLevel, waterRiverLines } from '../../src/world/water/falls'
import { buildRiverSurface } from '../../src/world/water/surface'
import { spillRibbon } from '../../src/world/terrain/obsidianBlades/falls'

it('keeps wheel contact at both rounded spill joints without wetting the banks', () => {
  // Each end rounds inward when written to the mesh, leaving the exact
  // planned cross section just outside the last row of triangles.
  const rows = [-204.000005, -201, -197.999995].map(z => ({
    x: 0, y: 12, z, dx: 0, dz: 1, left: 3, right: 3,
  }))
  const { surface } = spillRibbon({ heightAt: () => 10 }, rows, rows, 22)!
  for (const { z } of rows) {
    expect(surface(0, z)).toBeCloseTo(12)
    expect(surface(2, z)).toBeCloseTo(12)
    expect(surface(6, z)).toBe(-Infinity)
  }
})

it('keeps solid rock below the Fire spill and wheels on the visible lava at both mesh densities', () => {
  const seed = 151831
  applyPlanet('volcanic', seed, { nameSeed: 0, fresh: true, resetWorld: true, source: 'preset' })
  const data = generateTerrain(seed, currentTerrainSettings())
  sealSeam(data)
  const ground = new HeightSampler(data)
  const lines = waterRiverLines(data, ground, 0)!
  const i = data.lava.rivers.findIndex(r => r.overflow)
  const river = data.lava.rivers[i]
  const ribbon = lavaFeeders.get(lines[i])!.ribbon
  const still = receivingWater(data.lava, 0, true)
  const { start, end } = river.drops[0].steepest
  const a = river.points[start], b = river.points[end]
  const dx = b.x - a.x, dz = b.z - a.z, length = Math.sqrt(dx * dx + dz * dz)
  const ux = dx / length, uz = dz / length
  const contact = (x: number, z: number) => lavaSurfaceAt(data.lava, x, z, -Infinity, lines)

  for (const step of [1, 4]) {
    const mesh = buildRiverSurface(ground, ribbon, river.width + 2.5, () => 0, step, {
      seat: seatLevel(river, still), minY: 0, alongSurface: true, bankTucked: true,
      lavaBanks: { cell: data.cell }, skirt: 1.25,
      halfWidths: computeContainedHalfWidths(ground, ribbon, river.width / 2, still, true, true),
    })
    const p = mesh.getAttribute('position')
    const read = drain(riverTriangleProbe(p.array as Float32Array, mesh.index!.array as Uint16Array | Uint32Array))
    let mismatch = 0, maxError = 0, narrowest = Infinity
    // Read the actual mesh independently. Sweep from one dry bank to
    // the other, including the rolled shoulders and the old full width.
    for (let s = 0; s < length; s += .25) {
      let width = 0, inStream = false, streams = 0
      for (let t = -river.width; t <= river.width; t += .125) {
        const x = a.x + s * ux - t * uz, z = a.z + s * uz + t * ux
        const bed = ground.heightAt(x, z), drawn = read(x, z), liquid = contact(x, z)
        if ((drawn > bed) !== (liquid > bed)) mismatch++
        if (drawn > bed) {
          if (!inStream) streams++
          width += .125
          maxError = Math.max(maxError, Math.abs(drawn - liquid))
        }
        inStream = drawn > bed
      }
      expect(streams).toBe(1)
      narrowest = Math.min(narrowest, width)
    }
    expect(narrowest).toBeGreaterThanOrEqual(6 - .125)
    expect(mismatch).toBe(0)
    expect(maxError).toBeLessThan(.1)
    mesh.dispose()
  }
})
