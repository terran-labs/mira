/**
 * TRIAL (issue 954): High's clouds from a small map of the sky (sky.cloudMap, highCloudMap.ts).
 *
 * What must stay true: a cloud in a map painted from one place is found where it really stands from another, over a planet's
 * curve too, or clouds swim and double as the player drives; what the map cannot hold is never read; the shaders build for
 * both graphics systems; and a player who has it off has none of it.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { vec4 } from 'three/tsl'
import { params } from '../../shared/params'
import { presetCell, qualityProfile } from '../../src/core/quality'
import { postCloudThinEdge, postClouds } from '../../src/fx/post/params'
import { paintedDeckBuildId, paintedDeckKey } from '../../src/world/sky/paintedDeck'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { HighCloudMap, atHigh, carried, farShare, fromMap, mapLayout, toMap, type MapLayout } from '../../src/world/sky/highCloudMap'
import { skyCloudMap } from '../../src/world/sky/skyParams'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

afterEach(() => { params.set('terrain.look', params.get('terrain.look')!.def.default); params.set(skyCloudMap.def.id, skyCloudMap.def.default); params.set(qualityProfile.def.id, qualityProfile.def.default) })

type V3 = [number, number, number]
/** The way from an eye `eye` metres over the sea to a cloud `height` up, `x`, `z` metres away along the ground of a planet. */
const toward = (x: number, z: number, height: number, eye: number, radius: number): V3 => {
  const way = Math.hypot(x, z), a = way / radius, k = way ? (radius + height) * Math.sin(a) / way : 0
  return [x * k, height - eye - 2 * (radius + height) * Math.sin(a / 2) ** 2, z * k]
}
const unit = (v: V3): V3 => { const n = Math.hypot(...v); return [v[0] / n, v[1] / n, v[2] / n] }
const apart = (a: V3, b: V3): number => 2 * Math.asin(Math.min(1, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / 2))
/** The Mire's clouds, about: where they begin and end. */
const LOWEST = 240, TOP = 540

describe("the map of High's clouds (#954)", () => {
  for (const radius of [770, 3000, 1e6]) it(`finds a cloud again from another place and height, over a planet of ${radius} m`, () => {
    for (const was of [2, 120, 260, 400, 640, 1500]) for (const rise of [0, 60, -40]) for (const move of [[0, 0], [28, 0], [-60, 95]] as const) {
      const eye = Math.max(2, was + rise), layout = mapLayout(Math.min(was, eye), Math.max(was, eye), LOWEST, TOP, radius)
      for (const height of [LOWEST, 380, TOP]) for (let i = 0; i < 24; i++) {
        const way = 20 + 30 * i, turn = i * 2.4, x = Math.cos(turn) * way, z = Math.sin(turn) * way
        const now = toward(x, z, height, eye, radius), old = toward(x + move[0], z + move[1], height, was, radius), distance = Math.hypot(...now)
        if (distance < 20 || Math.hypot(...old) < 20) continue
        const found = unit(carried(unit(now), distance, eye, was, move, radius)), at = `${way} m away, ${height} up, eye ${eye} was ${was}, moved ${move}`
        // A tenth of a map's pixel. On a planet a thousand km round the 32 bits of a shader are what limits it, not this.
        expect(apart(found, unit(old)), at).toBeLessThan(6e-4)
        // The planet itself hides the rest.
        if (old[1] / Math.hypot(...old) < -Math.sin(Math.acos(radius / (radius + was))) && !layout.whole && layout.axis > 0) continue
        const [u, v] = toMap(found, layout)
        expect(apart(fromMap(u, v, layout), found), at).toBeLessThan(1e-3)
        expect(Math.hypot(u - 0.5, v - 0.5), at).toBeLessThan(0.5)
      }
    }
  })

  it('lays the sky out so that no cloud an eye can see is past its rim', () => {
    const lays = new Set<string>()
    for (const radius of [770, 3000, 1e6]) for (let eye = 0; eye < 3000; eye += 15) {
      const m: MapLayout = mapLayout(eye, eye + 30, LOWEST, TOP, radius)
      lays.add(`${m.axis} ${m.whole}`)
      const dip = Math.acos(radius / (radius + eye)), rim = m.whole ? Math.PI : 2 * Math.atan(m.reach)
      if (m.axis > 0) expect(rim, `up, ${eye}`).toBeGreaterThan(Math.PI / 2 + Math.min(dip, m.whole ? 1 : Math.PI))
      // From over them: out to the sight line that grazes the tops.
      else expect(rim, `down, ${eye}`).toBeGreaterThan(Math.asin(Math.min(1, (radius + TOP) / (radius + eye))))
    }
    expect([...lays].sort()).toEqual(['-1 false', '1 false', '1 true'])
  })

  it('holds every cloud once between the near map and the large ones', () => {
    expect([farShare(0), farShare(1000)]).toEqual([0, 1])
    for (let d = 0, last = 0; d < 400; d += 5) { const f = farShare(d); expect(f).toBeGreaterThanOrEqual(last); expect(f).toBeLessThanOrEqual(1); last = f }
  })

  for (const [name, Builder] of [['WGSL', THREE.WGSLNodeBuilder], ['GLSL', THREE.GLSLNodeBuilder]] as const) it(`builds in ${name}, painter, dome and cover`, () => {
    const lang = name === 'WGSL' ? 'wgsl' : 'glsl'
    const map = new HighCloudMap(() => null, new THREE.BoxGeometry(), vec4(0, 0, 0, 1)) as unknown as { painter: THREE.Mesh; gather: THREE.Mesh; dispose(): void }
    for (const quad of [map.painter, map.gather]) {
      const { vertex, fragment } = buildStages(quad, Builder)
      expect(shaderScopeErrors(vertex, fragment, lang), quad.name).toEqual([])
    }
    map.dispose()
    // Not the default world: Volcanic has a sky of its own, and never this map.
    params.set('terrain.look', 1)
    params.set(skyCloudMap.def.id, true)
    const sky = new AlienSkyMesh(), { vertex, fragment } = buildStages(sky, Builder)
    expect(shaderScopeErrors(vertex, fragment, lang), 'dome').toEqual([])
    const cover = sky.getObjectByName('High cloud cover') as THREE.Mesh
    expect(cover, 'the dome was built with the map').toBeDefined()
    const drawn = buildStages(cover, Builder)
    expect(shaderScopeErrors(drawn.vertex, drawn.fragment, lang), 'cover').toEqual([])
    // At the clouds' own depth, or a hill before them would be painted over.
    expect(drawn.fragment).toMatch(lang === 'wgsl' ? /frag_depth/ : /gl_FragDepth/)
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
