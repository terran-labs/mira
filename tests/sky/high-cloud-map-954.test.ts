/**
 * TRIAL (issue 954): High's clouds from a small map of the sky (sky.cloudMap, highCloudMap.ts).
 *
 * What must stay true: a cloud in a map painted from one place is found where it really stands from another, over a planet's
 * curve too, or clouds swim and double as the player drives; what the map cannot hold is never read; the shaders build for
 * both graphics systems; and a player who has it off has none of it.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { presetCell, qualityProfile } from '../../src/core/quality'
import { postCloudThinEdge, postClouds } from '../../src/fx/post/params'
import { paintedDeckBuildId, paintedDeckKey } from '../../src/world/sky/paintedDeck'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { HighCloudMap, atHigh, heldLift, mapDirection, mapPlace, mapReach } from '../../src/world/sky/highCloudMap'
import { skyCloudMap } from '../../src/world/sky/skyParams'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

afterEach(() => { params.set(skyCloudMap.def.id, skyCloudMap.def.default); params.set(qualityProfile.def.id, qualityProfile.def.default) })

type V3 = [number, number, number]
/** The direction from an eye `eye` metres over the sea to a cloud `height` up, `x`, `z` metres away along the ground of a planet. */
const toward = (x: number, z: number, height: number, eye: number, radius: number): V3 => {
  const way = Math.hypot(x, z), a = way / radius, k = way ? (radius + height) * Math.sin(a) / way : 0
  const v: V3 = [x * k, height - eye - 2 * (radius + height) * Math.sin(a / 2) ** 2, z * k], n = Math.hypot(...v)
  return [v[0] / n, v[1] / n, v[2] / n]
}

describe("the map of High's clouds (#954)", () => {
  for (const radius of [770, 3000, 1e6]) it(`finds a cloud again after a drive, over a planet of ${radius} m`, () => {
    for (const eye of [2, 60, 180]) for (const was of [2, 90]) for (const move of [[0, 0], [28, 0], [-60, 95], [250, -120]] as const)
      for (const height of [280, 330, 460]) for (let i = 0; i < 24; i++) {
        const way = 20 + 45 * i, turn = i * 2.4, x = Math.cos(turn) * way, z = Math.sin(turn) * way
        const reach = mapReach(was, radius), old = toward(x + move[0], z + move[1], height, was, radius), now = toward(x, z, height, eye, radius)
        const [u, v] = mapPlace(now, height, eye, was, move, radius, reach), seen = mapDirection(u * 2 - 1, v * 2 - 1, reach)
        const at = `${way} m away, ${height} up, eye ${eye} was ${was}, moved ${move}`
        expect(Number.isFinite(u) && Number.isFinite(v), at).toBe(true)
        // A tenth of a map's pixel. On a planet a thousand km round the 32 bits of a shader are what limits it, not this.
        expect(Math.acos(Math.min(1, seen[0] * old[0] + seen[1] * old[1] + seen[2] * old[2])), at).toBeLessThan(6e-4)
      }
  })

  it('keeps the map on the player\'s own horizon, and overhead, however high they fly', () => {
    for (const radius of [770, 3000, 1e6]) for (const held of [2, 120, 200]) for (const eye of [held, held + 40, held + 400, held + 5000]) {
      const lift = heldLift(eye, held, radius), up = (y: number) => 1 - (1 - y) * lift, horizon = (h: number) => -Math.sin(Math.acos(radius / (radius + h)))
      expect(up(1)).toBe(1)
      expect(up(horizon(eye))).toBeCloseTo(horizon(held), 9)
      if (eye === held) expect(lift).toBe(1)
    }
  })

  it('holds the sky down to the horizon its own place sees', () => {
    for (const radius of [770, 3000, 1e6]) for (const eye of [0, 5, 140, 240]) {
      const rim = 2 * Math.atan(mapReach(eye, radius)), dip = Math.acos(radius / (radius + eye))
      expect(rim).toBeGreaterThan(Math.PI / 2 + dip)
      expect(rim).toBeLessThan(Math.PI)
    }
  })

  for (const [name, Builder] of [['WGSL', THREE.WGSLNodeBuilder], ['GLSL', THREE.GLSLNodeBuilder]] as const) it(`builds in ${name}, painter and dome`, () => {
    const lang = name === 'WGSL' ? 'wgsl' : 'glsl'
    const map = new HighCloudMap(() => null) as unknown as { painter: THREE.Mesh; gather: THREE.Mesh; dispose(): void }
    for (const quad of [map.painter, map.gather]) {
      const { vertex, fragment } = buildStages(quad, Builder)
      expect(shaderScopeErrors(vertex, fragment, lang), quad.name).toEqual([])
    }
    map.dispose()
    params.set(skyCloudMap.def.id, true)
    const sky = new AlienSkyMesh(), { vertex, fragment } = buildStages(sky, Builder)
    expect(shaderScopeErrors(vertex, fragment, lang), 'dome').toEqual([])
    sky.dispose()
  })

  it("paints a computer's clouds on a phone, whose own High marches none", () => {
    const computer = [postClouds, postCloudThinEdge].map(atHigh)
    params.set(qualityProfile.def.id, 1)
    expect(presetCell(postClouds.def.id, 3)).toBe(0)
    expect([postClouds, postCloudThinEdge].map(atHigh)).toEqual(computer)
    expect(Math.min(...computer)).toBeGreaterThan(0)
  })

  it('is off for players, and a change of it builds the sun mask again', () => {
    expect(skyCloudMap.def.default).toBe(false)
    expect([paintedDeckKey(), paintedDeckBuildId()]).toEqual(['', 0])
    params.set(skyCloudMap.def.id, true)
    expect(paintedDeckKey()).not.toBe('')
    expect(paintedDeckBuildId()).not.toBe(0)
  })
})
