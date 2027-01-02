/**
 * A Fire tree's foot on Fire's brown soil (#1067).
 *
 * The bugs this catches: the foot knew only the glass under the soil, so a tree in brown earth stood on a grey blue hem.
 * Then it asked for the soil as it looks from no distance at all and under full leaf litter, and one tree fern or cycad
 * in ten stood on a pale sandy apron, three times as bright as the earth beside it.
 */
import * as THREE from 'three/webgpu'
import { cameraPosition, float, vec3 } from 'three/tsl'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { fireGround } from '../../src/world/terrain/fireGround'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { runShader } from '../lib/shaderSum'

/** The ground's shared noise as three crossing waves, so its graph can be worked out: as wide and as strong as the real one. */
vi.mock('../../src/core/shaderF16', async (load) => {
  const real = await load<typeof import('../../src/core/shaderF16')>()
  const { dot, sin, vec3: v } = await import('three/tsl')
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const fastNoise3 = (p: any) => ([[3.1, 0.7, 1.3, 0], [-1.1, 0.4, 3.3, 2], [2.2, -0.6, -2.5, 4]] as const)
    .map(([x, y, z, w]) => sin(dot(v(p), v(x, y, z)).add(w)).mul(0.265)).reduce((a, b) => a.add(b) as never)
  return { ...real, useShaderF16: () => false, fastNoise3 }
})

const ground = createTerrainMaterial()
ground.setLook(0, false, false, 1e6)
ground.setSea(0)
afterAll(() => { ground.dispose() })

type Colour = readonly number[]
const none = float(0), level = vec3(0, 1, 0), HEIGHT = 30, EYE = 1.6
const mean = (all: Colour[]): number[] => [0, 1, 2].map((i) => all.reduce((sum, c) => sum + c[i], 0) / all.length)
const light = (c: Colour) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]

/** A point of the map a foot takes its colour from, `away` metres from the camera, where `soil` of the ground is earth and `litter` lies. */
const painted = (x: number, z: number, away: number, soil = 1, litter = 1): number[] => runShader(() => ground.footGround(vec3(x, HEIGHT, z), {
  height: float(HEIGHT), normal: level, rock: none, occlusion: float(1), cavity: none, canopy: float(soil), litter: float(litter),
}, { fire: true }), new Map<unknown, number[]>([[cameraPosition, [x - away, HEIGHT + EYE, z]]]))

/** What a foot shows there: the map has a point every quarter of a metre near the camera and every two metres further out (footColour.ts). */
function foot(x: number, z: number, away: number, litter: number): number[] {
  const pitch = away < 15 ? 0.25 : 2, [i, j] = [x, z].map((v) => Math.floor(v / pitch)), [u, v] = [x / pitch - i, z / pitch - j]
  const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([a, b]) => painted((i + a) * pitch, (j + b) * pitch, away, 1, litter).map((c) => c * (a ? u : 1 - u) * (b ? v : 1 - v) * 4))
  return mean(corners)
}

/** The soil the ground draws there, or its mean within `reach` metres, seen from `away` metres. Its photographs, which average to 1, are not in it. */
function earth(x: number, z: number, away: number, litter: number, reach: number): number[] {
  const steps = reach ? [-1, -0.5, 0, 0.5, 1] : [0], around = steps.flatMap((a) => steps.map((b) => [x + a * reach, z + b * reach]))
  return mean(around.map(([px, pz]) => runShader(() => {
    const at = vec3(px, HEIGHT, pz), noise = (scale: number) => waves(at.mul(scale))
    const { flow, tone } = fireGround(none, none, none, noise(0.012), noise(0.09), noise(0.7), none, float(0.025), float(1),
      { at, distance: float(Math.hypot(away, EYE)), litter: float(litter), normal: level, shade: none })
    return flow.floorTint.rgb.mul(tone)
  })))
}
const { fastNoise3: waves } = await import('../../src/core/shaderF16')

// From beside the car to far off, under a crown's litter and where none lies.
describe.each([[6, 1], [25, 1], [25, 0], [45, 1]])('a foot on soil, %i m away with litter %i', (away, litter) => {
  const places = Array.from({ length: 9 }, (_, i) => [37.3 * i + 11.7, 91.9 * ((i * 5) % 12) + 4.1])
  it('is as light and as warm as the soil beside it', () => {
    for (const [x, z] of places) {
      // Close by, a foot in a patch of leaves has the leaves. Further out it has the mean, which no one patch quite is.
      const own = foot(x, z, away, litter), beside = earth(x, z, away, litter, away < 15 ? 0 : 1.5), where = `at ${x.toFixed(0)}, ${z.toFixed(0)}`
      for (const gap of [light(own) / light(beside), own[0] / own[2] / (beside[0] / beside[2])]) {
        expect(gap, where).toBeGreaterThan(0.75)
        expect(gap, where).toBeLessThan(1.25)
      }
    }
  })
})

it('is brown on soil, and keeps the cool colour of glass where there is none', () => {
  const [red, , blue] = painted(40, 60, 30), glass = painted(40, 60, 30, 0)
  expect(red).toBeGreaterThan(blue * 1.3)
  expect(glass[2]).toBeGreaterThan(glass[0])
})

it('changes by nothing on ground too thin in soil to hold a root', () => {
  // `soil` in fireGround.ts is none below 0.19.
  painted(40, 60, 30, 0.12).forEach((v, i) => expect(v).toBeCloseTo(painted(40, 60, 30, 0)[i], 6))
})
