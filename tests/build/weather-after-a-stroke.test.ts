/**
 * The clouds and the fog over land somebody has just shaped (#542, #954).
 *
 * The bugs this catches: a brush stroke stopped the picture while both maps were worked out at once. Or, worked out over
 * many frames, they are left half written, forgotten, or other than somebody who joins now is shown.
 */
import { expect, it } from 'vitest'
import type { Terrain } from '../../src/world/Terrain'
import { createFogBanks } from '../../src/world/weather/fogBanks'
import { createFogCloudBridge } from '../../src/world/weather/fogBridge'
import { createWeatherMap } from '../../src/world/weather/weatherMap'

it('keeps the weather it has until that of the new land is whole, and is then what anybody else is shown', () => {
  const told = new Set<() => void>()
  let hill = 0
  const terrain = {
    size: 2048, onRegenerate: (l: () => void) => { told.add(l); return () => told.delete(l) }, regeneratedByReshape: () => true,
    heightAt: (x: number, z: number) => 14 * Math.sin(x / 190) * Math.cos(z / 240) + 6 + hill * Math.max(0, 1 - Math.hypot(x - 300, z + 200) / 260),
  } as unknown as Terrain
  const enter = () => {
    const fog = createFogBanks(terrain), cloud = createWeatherMap(terrain), bridge = createFogCloudBridge(fog, cloud)
    bridge.update()
    // One map at a time, the fog's first, as the game works at them (weatherState.ts).
    const frame = () => {
      if (!fog.step(1)) { if (!cloud.building) return false; cloud.step(1) }
      bridge.update()
      return true
    }
    return { fog, cloud, frame, shown: () => [cloud.map.data.slice(), fog.map!.data.slice()], dispose() { fog.dispose(); cloud.dispose() } }
  }
  const here = enter(), before = here.shown()
  hill = 70
  for (const l of [...told]) l()
  expect(here.shown(), 'nothing is worked out in the frame of the stroke').toEqual(before)
  let frames = 0
  while (here.frame()) { expect(++frames, 'it comes to an end').toBeLessThan(5000); if (here.cloud.building) expect(here.shown()[0], 'half a map').toEqual(before[0]) }
  const joined = enter()
  expect(joined.shown()[0]).not.toEqual(before[0])
  expect(here.shown()).toEqual(joined.shown())
  here.dispose()
  joined.dispose()
}, 60_000)
