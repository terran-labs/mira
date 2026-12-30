import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { float, vec3 } from 'three/tsl'
import { expect, it } from 'vitest'
import { springPoolLight } from '../../src/world/terrain/caves/mineralSpring'
import { CAVE_MIN_TINT } from '../../src/world/terrain/caves/skyAccessParams'
import { sumOf } from '../lib/shaderSum'

it('keeps sea ice and the cave drive report usable in headless Node', () => {
  const root = new URL('../../', import.meta.url)
  const seaIce = readFileSync(new URL('src/world/terrain/seaIce.ts', root), 'utf8')
  expect(seaIce).not.toMatch(/['"][^'"]*\/rockMaterial(?:\.ts)?['"]/)

  // Vite supplies import.meta.env in tests. Load the real CLI under tsx
  // with an empty sweep in this child only, so no worlds need to be built.
  const output = execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    await import('./src/world/terrain/settings.ts')
    const { ALL_WORLDS } = await import('./tests/vehicles2/caveDriveScenarios.ts')
    ALL_WORLDS.length = 0
    await import('./tools/cave-drive-report.ts')
  `], { cwd: root, encoding: 'utf8', timeout: 15000 })
  expect(output).toContain('Stopped short')
})

it('keeps spring water at the cave floor through dim light and grazing reflections', () => {
  const floor = vec3(...CAVE_MIN_TINT)
  const dark = vec3(0, 0, 0)
  for (const angle of [0, 0.5, 1]) {
    for (const gain of [0, 0.85, 0.9, 0.95, 1]) {
      const water = sumOf(springPoolLight(floor.mul(gain), floor, dark, float(angle)))
      CAVE_MIN_TINT.forEach((channel, i) => expect(water[i]).toBeCloseTo(channel))
    }
  }
})

it('preserves the lit bed and the reflected hall above the floor', () => {
  const floor = vec3(...CAVE_MIN_TINT)
  const bed = vec3(3, 4, 2), wall = vec3(1, 5, 3)
  expect(sumOf(springPoolLight(bed, floor, wall, float(0)))).toEqual(sumOf(bed))
  expect(sumOf(springPoolLight(bed, floor, wall, float(1)))).toEqual(sumOf(wall.add(floor)))
  expect(sumOf(springPoolLight(bed, vec3(0, 0, 0), wall, float(0.5)))).toEqual([2, 4.5, 2.5])
})
