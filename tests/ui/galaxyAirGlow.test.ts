import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { lobbyLook } from '../../src/world/lobbyLook'

const galaxy = readFileSync(new URL('../../src/ui/galaxy/Galaxy.ts', import.meta.url), 'utf8')

it('gates the added atmosphere light to the sunlit hemisphere and caps its depth', () => {
  const glow = galaxy.match(/float airGlow\(float sunFacing, float depth\) \{([^}]+)\}/)?.[1] ?? ''
  const lift = glow.match(/float daylight = ([\d.]+) \* smoothstep\(([\d.]+), ([\d.]+), sunFacing\);/)
  if (!lift) throw new Error('Expected a smooth daylight gate in the atmosphere shader')
  const [gain, begins, full] = lift.slice(1).map(Number)
  expect(gain).toBeGreaterThan(0)
  expect(begins).toBeGreaterThanOrEqual(0)
  expect(full).toBeGreaterThan(begins)
  expect(full).toBeLessThanOrEqual(1)
  expect(glow).toMatch(/\+ daylight \* min\(depth, 1\.0\)/)
})

it('shares the sun-facing response across both tinted limbs and leaves Moon airless', () => {
  expect(galaxy).toMatch(/else if \(b < 0\.0 && uAir\[i\]\.w > 0\.0\)[\s\S]*?airGlow\(sunFacing, uAir\[i\]\.w\);\s*vec3 air = uAir\[i\]\.rgb \* h;/)
  expect(galaxy).toMatch(/if \(airOf\.w > 0\.0\) \{[^}]+world \+= airOf\.rgb [^;]+airGlow\(facing, airOf\.w\);/)
  expect(lobbyLook('moon').airDepth).toBe(0)
})
