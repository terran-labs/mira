/**
 * A flight lands on the new planet's ground shader (#1221).
 *
 * The bug this catches: the game keeps one ground material for the whole visit and rebuilds it for each planet, but three
 * goes on drawing a rebuilt material's old shader unless the material's cache key changed too. The key named three of the
 * ground's switches, so Mars had no strata on a phone and Fire's lava lit no banks when a player flew there.
 *
 * Every ordered pair of planets is flown, there and back, on a phone's level 2 and a desktop's level 3. Where a fresh
 * ground has another shader the key must change; where it has the same one the key must not, or the same shader is built
 * twice. The key must also depend only on the planet, not on the one before it.
 *
 * A lava world wears its ground photographs only where the device grants the textures for them (#926), so both sizes are
 * flown twice: on a device that grants the default 16, where only a phone has room for them, and on one that grants all
 * the ground can use.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { texture } from 'three/tsl'
import { params } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { presetFor, qualityLevel, qualityProfile, type QualityLevel } from '../../src/core/quality'
import { BASELINE_SAMPLED_TEXTURES, GROUND_SAMPLED_TEXTURES, noteGrantedSampledTextures } from '../../src/core/textureBudget'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { type GroundNode, createTerrainMaterial, inlandWaterFor } from '../../src/world/terrain/material'
import { createEnvironment } from '../../src/world/Environment'
import { PLANETS } from '../../src/world/planetRecipes'
import { applyPlanet } from '../../src/world/planets'
import { type TerrainData, generateTerrain } from '../../src/world/terrain/generate'
import { KIND_VOLCANIC, currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { alpineLandscapeEnabled, alpineValleyActive } from '../../src/world/terrain/alpineValley'
import { terrainSnowHeight } from '../../src/world/terrain/alpineIce'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import type { DeviceClass } from '../../shared/device'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'

const saved = params.snapshot('all')
const grant = (textures: number, on: DeviceClass = 'desktop'): void => {
  noteGrantedSampledTextures({ backend: { isWebGPUBackend: true, device: { limits: { maxSampledTexturesPerShaderStage: textures } } } }, false, on)
}
afterAll(() => { params.applySnapshot(saved); grant(BASELINE_SAMPLED_TEXTURES) })

type Ground = ReturnType<typeof createTerrainMaterial>
const ids = PLANETS.map((p) => p.id)
const worlds = new Map<string, TerrainData>()
const enter = (id: string): TerrainData => {
  applyPlanet(id, canonicalSeed(id), { source: 'preset', resetWorld: true, fresh: id === 'alpine' })
  snapSeaLevel()
  if (!worlds.has(id)) worlds.set(id, generateTerrain(canonicalSeed(id), currentTerrainSettings()))
  return worlds.get(id)!
}
/** Put a ground on a planet as ProceduralTerrain.lightLake does after a flight. */
const land = (g: Ground, id: string): void => {
  const data = enter(id), s = data.settings, lake = data.lava.lake, hot = s.kind === KIND_VOLCANIC, lavaSea = worldSeaKind.value === 0
  g.setLook(s.look, lavaSea, hot && !!lake, terrainSnowHeight(data), alpineValleyActive(data), alpineLandscapeEnabled(data), s.alpineRelief)
  g.setInlandWater(inlandWaterFor(data, seaLevel(), worldSeaKind.value), data)
  if (lavaSea || (hot && lake)) g.setLavaBanks()
}
const coverage = new T.DataTexture(new Uint8Array(4), 1, 1)
const make = (): Ground => {
  const g = createTerrainMaterial(new ClipmapField().nodes())
  g.setCoverShade((at: GroundNode, col: GroundNode): GroundNode => col.mul(texture(coverage, at.xz).r))
  return g
}
/** Unnamed functions are numbered by a count kept across builds: number them by first mention instead. */
const canon = (s: string): string => {
  const seen = new Map<string, string>()
  return s.replace(/\bfn\d+\b/g, (m) => { if (!seen.has(m)) seen.set(m, `F${seen.size}`); return seen.get(m)! })
}

describe('the ground after a flight (#1221)', () => {
  it.each([
    ['phone', 1, 2, BASELINE_SAMPLED_TEXTURES], ['desktop', 2, 3, BASELINE_SAMPLED_TEXTURES],
    ['phone', 1, 2, GROUND_SAMPLED_TEXTURES], ['desktop', 2, 3, GROUND_SAMPLED_TEXTURES],
  ] as [string, 1 | 2, QualityLevel, number][])('is drawn with the new planet\'s shader: %s, profile %i, level %i, %i textures granted', (_size, prof, level, granted) => {
    grant(granted, prof === 1 ? 'phone' : 'desktop')
    params.set(qualityProfile.def.id, prof); params.set(qualityLevel.def.id, level)
    for (const [id, v] of Object.entries(presetFor(level))) params.set(id, v)
    enter(ids[0])
    const scene = new T.Scene(), camera = new T.PerspectiveCamera()
    const env = createEnvironment({ scene, camera, renderer: {}, worldDrawDue: () => false } as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
    const geo = new T.PlaneGeometry(4, 4, 2, 2), n = geo.getAttribute('position').count
    geo.setAttribute('volcanic', new T.BufferAttribute(new Float32Array(n), 1))
    geo.setAttribute('road', new T.BufferAttribute(new Float32Array(n), 1))
    const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    Object.assign(renderer, { _bindings: undefined, hasFeature: () => false, hasCompatibility: () => false })
    Object.assign(renderer.backend, { renderer })
    renderer.shadowMap.enabled = true
    const text = (g: Ground): string => {
      const mesh = new T.Mesh(geo, g.material); mesh.receiveShadow = true; scene.add(mesh)
      try {
        const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as { scene: T.Scene; camera: T.Camera; lightsNode: unknown; build(): void; fragmentShader: string }
        b.scene = scene; b.camera = camera; b.lightsNode = new T.LightsNode().setLights(scene.children.filter((o) => (o as T.Light).isLight) as T.Light[])
        b.build()
        return canon(b.fragmentShader)
      } finally { scene.remove(mesh) }
    }
    const key = (g: Ground): string => g.material.customProgramCacheKey()
    try {
      const fresh = new Map(ids.map((id) => {
        const g = make()
        try { land(g, id); return [id, { text: text(g), key: key(g) }] } finally { g.dispose() }
      }))
      expect(new Set([...fresh.values()].map((f) => f.text)).size, 'planets have grounds of their own').toBeGreaterThan(3)
      expect(fresh.get('volcanic')!.key.includes(':volcanic'), 'the lava world wears its photographs where they fit').toBe(prof === 1 || granted >= GROUND_SAMPLED_TEXTURES)
      const keepsOldShader: string[] = [], buildsTwice: string[] = [], dependsOnLast: string[] = []
      for (const from of ids) {
        const g = make()
        try {
          for (const to of ids) {
            if (to === from) continue
            land(g, from)
            const left = key(g)
            land(g, to)
            const landed = key(g), same = fresh.get(from)!.text === fresh.get(to)!.text
            if (!same && landed === left) keepsOldShader.push(`${from} to ${to}`)
            if (same && landed !== left) buildsTwice.push(`${from} to ${to}`)
            if (landed !== fresh.get(to)!.key) dependsOnLast.push(`${from} to ${to}`)
          }
        } finally { g.dispose() }
      }
      expect({ keepsOldShader, buildsTwice, dependsOnLast }).toEqual({ keepsOldShader: [], buildsTwice: [], dependsOnLast: [] })
    } finally { geo.dispose(); env.dispose?.() }
  })
})
