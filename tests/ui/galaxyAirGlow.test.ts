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

// #1057: a night fill ramped on its own against the sun angle, and cut off just past the shadow
// line, was brighter than the first sunlight there and drew a light ring along the line with a
// dark ring beside it. The fill may fade only by the sun's own curve.
it('fades the night fill by the sunlight curve, with no ramp of its own along the shadow line', () => {
  const light = galaxy.match(/float facing = dot\(shadeN, light\)[\s\S]*?world \+= nightBase[^\n]*\n/)?.[0] ?? ''
  expect(light).toMatch(/vec3 fill = [^;]*\* \(1\.0 - day\);/)
  expect(light).toMatch(/world \+= nightBase \* \(0\.025 \+ 0\.15 \* nightLift\) \* fill;/)
  // Sunlight is the only term in the block shaped by the sun angle.
  const ramps = [...light.matchAll(/(?:smoothstep|hermite|invHermite)\([^)]*facing/g)]
  expect(ramps).toEqual([])
})
