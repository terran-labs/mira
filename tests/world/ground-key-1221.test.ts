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
 * The same holds for a switch thrown on one planet. The broken beds (#898) are the case tried: thrown by hand they are
 * another shader, but a phone's level that drops them in play may only set uniforms.
 *
 * Badlands' burrow banks are drawn with the ground's colour by a material of their own, built once for each world. When
 * the ground's beds change under them their bands have to change too, or three patches of even stripes lie in broken ones.
 *
 * A lava world wears its ground photographs only where the device grants the textures for them (#926), so both sizes are
 * flown twice: on a device that grants the default 16, where only a phone has room for them, and on one that grants all
 * the ground can use.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { float, texture } from 'three/tsl'
import { params } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { presetFor, qualityLevel, qualityProfile, type QualityLevel } from '../../src/core/quality'
import { terrainBedBreakup } from '../../shared/previewParams'
import { BASELINE_SAMPLED_TEXTURES, GROUND_SAMPLED_TEXTURES, noteGrantedSampledTextures } from '../../src/core/textureBudget'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { type GroundNode, createTerrainMaterial, inlandWaterFor } from '../../src/world/terrain/material'
import { residentTerrainPbrPack } from '../../src/world/terrain/pbrTerrainPacks'
import { createEnvironment } from '../../src/world/Environment'
import { PLANETS } from '../../src/world/planetRecipes'
import { applyPlanet } from '../../src/world/planets'
import { type TerrainData, generateTerrain } from '../../src/world/terrain/generate'
import { KIND_VOLCANIC, currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { alpineLandscapeEnabled, alpineValleyActive } from '../../src/world/terrain/alpineValley'
import { LOOK_BADLANDS } from '../../src/world/terrain/regionalGeology'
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

const setLevel = (prof: 1 | 2, level: QualityLevel): void => {
  params.set(qualityProfile.def.id, prof); params.set(qualityLevel.def.id, level)
  for (const [id, v] of Object.entries(presetFor(level))) params.set(id, v)
}
const key = (g: Ground): string => g.material.customProgramCacheKey()

/** A material as it is drawn: its fragment shader, and the numbers that shader is given. */
interface Drawn { text: string; given: unknown[] }

describe('the ground after a flight (#1221)', () => {
  /** Run with a reader of what a material draws. */
  const withDrawn = (run: (drawn: (material: T.Material) => Drawn) => void): void => {
    const scene = new T.Scene(), camera = new T.PerspectiveCamera()
    const env = createEnvironment({ scene, camera, renderer: {}, worldDrawDue: () => false } as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
    const geo = new T.PlaneGeometry(4, 4, 2, 2), n = geo.getAttribute('position').count
    geo.setAttribute('volcanic', new T.BufferAttribute(new Float32Array(n), 1))
    geo.setAttribute('road', new T.BufferAttribute(new Float32Array(n), 1))
    const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    Object.assign(renderer, { _bindings: undefined, hasFeature: () => false, hasCompatibility: () => false })
    Object.assign(renderer.backend, { renderer })
    renderer.shadowMap.enabled = true
    const build = (material: T.Material): Drawn => {
      const mesh = new T.Mesh(geo, material); mesh.receiveShadow = true; scene.add(mesh)
      try {
        const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as {
          scene: T.Scene; camera: T.Camera; lightsNode: unknown; build(): void; fragmentShader: string
          uniforms: { fragment: { value: number | { toArray?(): number[] } | null }[] }
        }
        b.scene = scene; b.camera = camera; b.lightsNode = new T.LightsNode().setLights(scene.children.filter((o) => (o as T.Light).isLight) as T.Light[])
        b.build()
        const given = b.uniforms.fragment.map(({ value }) => typeof value === 'number' ? value : value?.toArray?.() ?? null)
        return { text: canon(b.fragmentShader), given }
      } finally { scene.remove(mesh) }
    }
    // The first time this renderer meets a helper function three writes it in another place than ever after, so what one
    // graph draws is read from its second build.
    const drawn = (material: T.Material): Drawn => { build(material); return build(material) }
    try { run(drawn) } finally { geo.dispose(); env.dispose?.() }
  }
  const withText = (run: (text: (g: Ground) => string) => void): void => withDrawn((drawn) => run((g) => drawn(g.material).text))

  it.each([
    ['phone', 1, 2, BASELINE_SAMPLED_TEXTURES], ['desktop', 2, 3, BASELINE_SAMPLED_TEXTURES],
    ['phone', 1, 2, GROUND_SAMPLED_TEXTURES], ['desktop', 2, 3, GROUND_SAMPLED_TEXTURES],
  ] as [string, 1 | 2, QualityLevel, number][])('is drawn with the new planet\'s shader: %s, profile %i, level %i, %i textures granted', (_size, prof, level, granted) => {
    grant(granted, prof === 1 ? 'phone' : 'desktop')
    setLevel(prof, level)
    enter(ids[0])
    withText((text) => {
      const fresh = new Map(ids.map((id) => {
        const g = make()
        try { land(g, id); return [id, { text: text(g), key: key(g), pack: residentTerrainPbrPack() }] } finally { g.dispose() }
      }))
      expect(new Set([...fresh.values()].map((f) => f.text)).size, 'planets have grounds of their own').toBeGreaterThan(3)
      expect(fresh.get('volcanic')!.pack, 'the lava world wears its photographs where they fit').toBe(prof === 1 || granted >= GROUND_SAMPLED_TEXTURES ? 'volcanic' : null)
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
    })
  }, 180_000)

  // Fire breaks its beds at 1. The Moon has none, and breaks into blocks at 2 only. Mars is left alone at both.
  it.each(['volcanic', 'moon', 'ares'])('has a key of its own for each shader the bed breakup makes, and no other: %s', (id) => {
    setLevel(2, 3)
    enter(id)
    withText((text) => {
      const g = make()
      try {
        land(g, id)
        const built = [0, 1, 2].map((on) => { params.set(terrainBedBreakup.def.id, on); return { text: text(g), key: key(g) } })
        for (const [a, b] of [[0, 1], [1, 2], [0, 2]]) expect(built[a].key === built[b].key, `${a} and ${b}`).toBe(built[a].text === built[b].text)
        expect(new Set(built.map((b) => b.text)).size).toBe(id === 'ares' ? 1 : 2)
      } finally { g.dispose() }
    })
  })

  it('keeps its key when a phone drops to a level without broken beds', () => {
    setLevel(1, 4)
    enter('volcanic')
    const g = make()
    try {
      land(g, 'volcanic')
      const built = key(g), version = g.material.version
      setLevel(1, 3)
      expect(terrainBedBreakup.value, 'High leaves the beds whole').toBe(0)
      expect([key(g), g.material.version]).toEqual([built, version])
    } finally { g.dispose() }
  })

  // Built once for each world, so what a level changes in play has to reach them without a rebuild.
  it('takes the burrow banks with it when its beds change', () => {
    withDrawn((drawn) => {
      const banks: T.Material[] = []
      const bank = (g: Ground): T.Material => {
        const m = new T.MeshStandardNodeMaterial()
        m.colorNode = g.openGround(float(1), float(0), LOOK_BADLANDS).col
        banks.push(m)
        return m
      }
      setLevel(1, 4)
      params.set(terrainBedBreakup.def.id, 0)
      enter('volcanic')
      const g = make()
      try {
        // In the game's order: the ground lands, then the banks are built.
        land(g, 'volcanic')
        land(g, 'badlands')
        const old = bank(g), whole = drawn(old), wholeKey = key(g)
        params.set(terrainBedBreakup.def.id, 1)
        const broken = drawn(old), brokenKey = key(g)
        expect(brokenKey, 'the ground breaks its beds').not.toBe(wholeKey)
        expect(broken.text, 'the banks build nothing').toBe(whole.text)
        expect(broken, 'as banks built now').toEqual(drawn(bank(g)))
        const moved = broken.given.flatMap((v, i) => JSON.stringify(v) === JSON.stringify(whole.given[i]) ? [] : [i])
        expect(moved, 'one number breaks their bands').toHaveLength(1)
        const bands = (): unknown => drawn(old).given[moved[0]]
        const [even, uneven] = [whole.given[moved[0]], broken.given[moved[0]]]

        // A drop to High leaves the ground as it was built, and its bands with it.
        setLevel(1, 3)
        expect([terrainBedBreakup.value, key(g), bands()], 'after a drop').toEqual([0, brokenKey, uneven])
        // The next world at High has whole beds, and a climb to Cinematic in play breaks them.
        land(g, 'volcanic')
        land(g, 'badlands')
        expect(bands(), 'landed at High').toBe(even)
        setLevel(1, 4)
        expect([key(g), bands()], 'after a climb').toEqual([brokenKey, uneven])
      } finally { g.dispose(); for (const m of banks) m.dispose() }
    })
  })
})
