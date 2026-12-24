import { afterAll, describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import '../../src/world/terrain/settings'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { applyRealHoleOpenings, terrainSurfaceAt } from '../../src/world/terrain/caves/realHoles'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { floorAt, groundBefore, toLocal, toWorld } from '../../src/world/terrain/caves/cavernShape'

afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

describe('multi-lake cliff shelter floor apron and cliff-toe alignment', () => {
  it.each([4, 7, 1, 373048, 4242])('keeps Alpine rev-2 seed %i shelter compact, symmetric, drivable from the meadow, and >= 4 m covered across all 3 lanes', (seed) => {
    applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
    const data = generateTerrain(seed, { ...currentTerrainSettings() })
    applyRealHoleOpenings(data)
    const shelter = (data.caverns ?? []).find((c) => c.shelter)
    expect(shelter).toBeDefined()
    const sh = shelter!

    // Multi-lake real-hole shelters omit the 8 m exterior apron so the floor cut terminates tightly at the cliff toe.
    expect(sh.apron).toBe(0)
    expect(sh.realHole).toBe(true)

    // Approach-axis drivability invariant (0..18 m in front of the mouth across +-2 m wheel tracks):
    // shelter floor stays grounded at the meadow toe without a 4-5 m cliff-bank perch or sheer step.
    for (const lat of [-2, 0, 2]) {
      let prevH = terrainSurfaceAt(data, sh.x - sh.dirZ * lat, sh.z + sh.dirX * lat)
      for (let a = 0; a <= 18; a += 2) {
        const ax = sh.x - sh.dirX * a - sh.dirZ * lat
        const az = sh.z - sh.dirZ * a + sh.dirX * lat
        const h = terrainSurfaceAt(data, ax, az)
        expect(sh.y - h).toBeLessThanOrEqual(2.4)
        expect(h - sh.y).toBeLessThanOrEqual(0.5)
        if (a > 0) {
          expect(Math.abs(h - prevH) / 2).toBeLessThanOrEqual(0.45)
        }
        prevH = h
      }
    }

    // 3-lane roof cover invariant (>= 4 m at both shoulders and crown).
    const crown = floorAt(sh, sh.portal) + sh.tunnelHeight
    for (const lane of [-sh.tunnelHalf, 0, sh.tunnelHalf]) {
      const p = toWorld(sh, sh.portal, lane, { x: 0, z: 0 })
      const cover = groundBefore(sh, data.cell, data.size / 2, p.x, p.z) - crown
      expect(cover).toBeGreaterThanOrEqual(4)
    }

    // Measure exterior rock floor vertices in front of the portal: no wide (> 18 m) flanking meadow scar.
    const vol = buildCavernVolume(data, sh, 1)
    const loc = { s: 0, t: 0 }
    let maxAbsT = 0
    for (let i = 0; i < vol.rock.positions.length / 3; i++) {
      const ny = vol.rock.normals[i * 3 + 1]
      if (ny <= 0.7 || vol.rock.skin[i] >= 0.14) continue
      const wx = sh.centreX + vol.rock.positions[i * 3]
      const wy = vol.rock.positions[i * 3 + 1]
      const wz = sh.centreZ + vol.rock.positions[i * 3 + 2]
      toLocal(sh, wx, wz, loc)
      if (loc.s < sh.portal && Math.abs(wy - floorAt(sh, loc.s)) < 0.8) {
        const at = Math.abs(loc.t)
        if (at > maxAbsT) maxAbsT = at
      }
    }
    expect(maxAbsT).toBeLessThanOrEqual(18)
  })
})
