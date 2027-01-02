/**
 * Regression & contract tests for #2090: Desert & Rift SandGusts 3-variant procedural shader overhaul.
 *   - Uniform-only switching via `weather.sandGustLook` (`0` baseline, `1` Variant A, `2` Variant B,
 *     `3` Variant C): zero material rebuilds, zero buffer uploads, identical compiled WGSL across looks.
 *   - Zero bitmaps, zero fragment textures, zero fragment samplers in both `f32` and `f16` WGSL builds,
 *     clean `validateShaderMesh`, clean WGSL syntax/reserved-keyword checks, `registerAcrossWater`,
 *     shared atmosphere fog (`material.fog === true`), and `0 B` VRAM on non-Desert/Mars biomes.
 *   - Distinct geometric envelopes across Variants A, B (dual-layer saltation veil + rolling billow),
 *     and C (sweeping wind-sheared streamers), all strictly staying inside the `80 m` height patch
 *     and strictly above curved dune crests and slip-faces at every vertex and segment midpoint.
 *   - Full Desert (`look=1`) and Rift/Mars (`look=9`) biome activation, distinct tints, and calm/storm safety.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params, sandGustLook, sandGusts } from '../../shared/params'
import { flashSwitches } from '../../src/core/flashSwitches'
import { LOOK_DESERT_SAND } from '../../src/world/terrain/aeolianSand'
import { LOOK_GLACIAL } from '../../src/world/terrain/glacialFields'
import { LOOK_MARS } from '../../src/world/terrain/marsRegolith'
import { LOOK_ALPINE } from '../../src/world/terrain/settings'
import { waterSortOf } from '../../src/world/water/acrossSurface'
import {
  SAND_FLOW_RATES, SAND_GUST_COUNTS, SAND_GUST_HALF_SPAN, SAND_GUST_LOOKS, SAND_GUST_RIM_TINTS,
  SAND_GUST_TINTS, SAND_HEIGHT_RES, SAND_HEIGHT_SPAN, SAND_MIN_CLEARANCE, SAND_RIBBON_SEGMENTS,
  SandGusts, sampleSandHeightPatch, sandClearance, sandGustBillowRole, sandGustDirectScatterFactor,
  sandGustLookIndex, sandGustVariantVertexAt, type SandGustLookId,
} from '../../src/world/weather/SandGusts'
import { PALETTES } from '../../src/world/terrain/palettes'
import { validateShaderMesh, wgslReservedKeywordErrors, wgslSyntaxErrors } from '../lib/shaderScope'

const savedSandGusts = sandGusts.value
const savedSandGustLook = sandGustLook.value
const savedSandCraft0 = flashSwitches.sandCraft0

afterEach(() => {
  params.set(sandGusts.def.id, savedSandGusts)
  params.set(sandGustLook.def.id, savedSandGustLook)
  flashSwitches.sandCraft0 = savedSandCraft0
})

/** Steep undulating dunes matching Desert & Rift ridges. */
function duneFieldHeight(x: number, z: number): number {
  const mainDune = 12 * Math.sin(x * 0.11 + Math.sin(z * 0.05) * 1.1)
  const crossRidge = 5.5 * Math.cos(z * 0.14 - x * 0.06)
  const crestRipple = 1.8 * Math.sin(x * 0.24 + z * 0.19)
  return -60 + mainDune + crossRidge + crestRipple
}

function compileGustWgsl(mesh: T.Mesh, f16 = false) {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
  scene.add(mesh)
  try {
    const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as {
      scene: T.Scene
      camera: T.Camera
      build(): void
      vertexShader: string
      fragmentShader: string
      bindings: { fragment: Record<string, { isSampler?: boolean; isSampledTexture?: boolean }[]> }
    }
    b.scene = scene
    b.camera = camera
    b.build()
    const fragBindings = Object.values(b.bindings.fragment).flat()
    const fragSamplers = fragBindings.filter(x => x.isSampler && !x.isSampledTexture)
    const fragTextures = fragBindings.filter(x => x.isSampledTexture)
    return {
      vs: b.vertexShader,
      fs: b.fragmentShader,
      fragSamplers: fragSamplers.length,
      fragTextures: fragTextures.length,
    }
  } finally {
    scene.remove(mesh)
  }
}

describe('#2090 SandGusts 3-variant procedural wind-streamer overhaul', () => {
  it('switches across baseline and Variants A, B, C purely via uniform with zero shader rebuilds or extra samplers', () => {
    expect(sandGustLookIndex(0)).toBe(SAND_GUST_LOOKS.baseline)
    expect(sandGustLookIndex(1)).toBe(SAND_GUST_LOOKS.filaments)
    expect(sandGustLookIndex(2)).toBe(SAND_GUST_LOOKS.saltationBillow)
    expect(sandGustLookIndex(3)).toBe(SAND_GUST_LOOKS.cinematic)
    expect(sandGustLookIndex(-4)).toBe(0)
    expect(sandGustLookIndex(99)).toBe(3)
    expect(sandGustLookIndex(Number.NaN)).toBe(SAND_GUST_LOOKS.filaments)

    const scene = new T.Scene()
    const camera = new T.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    camera.position.set(-885.5, duneFieldHeight(-885.5, -327.4) + 3.2, -327.4)
    let look = LOOK_MARS
    const ground = {
      size: 2048,
      heightAt: duneFieldHeight,
      liquidHeightAt: () => -150,
      lookIndex: () => look,
    }
    const sky = {
      sunColor: new T.Color(1, 0.84, 0.68),
      lightDirection: new T.Vector3(0.55, 0.184, 0.81).normalize(),
      horizonColor: new T.Color(0.68, 0.64, 0.72),
    }

    params.set(sandGusts.def.id, 2)
    flashSwitches.sandCraft0 = false
    const gusts = new SandGusts({ scene, camera }, ground, sky)
    try {
      expect(waterSortOf(gusts.mesh)).toBe('tracked')
      expect(gusts.mesh.material.fog).toBe(true)

      const matUuid = gusts.mesh.material.uuid
      const matVer = gusts.mesh.material.version
      const posAttr = gusts.mesh.geometry.getAttribute('position') as T.BufferAttribute
      const posVer = posAttr.version

      // Compile WGSL at look=0 and confirm switching through 1, 2, 3 emits byte-identical shaders (uniform-only).
      params.set(sandGustLook.def.id, 0)
      gusts.update(0.016)
      expect(gusts.activeLook).toBe(0)
      const baseF32 = compileGustWgsl(gusts.mesh, false)
      const baseF16 = compileGustWgsl(gusts.mesh, true)

      for (const built of [baseF32, baseF16]) {
        expect(built.fragTextures).toBe(0)
        expect(built.fragSamplers).toBe(0)
        expect(built.vs).toContain('instance_index')
        expect(wgslSyntaxErrors(built.vs, 'vertex')).toEqual([])
        expect(wgslSyntaxErrors(built.fs, 'fragment')).toEqual([])
        expect(wgslReservedKeywordErrors(built.vs, 'vertex')).toEqual([])
        expect(wgslReservedKeywordErrors(built.fs, 'fragment')).toEqual([])
      }
      expect(baseF16.fs).toContain('simplex3F16')

      for (const lookId of [1, 2, 3, 0, 2, 1] as const) {
        params.set(sandGustLook.def.id, lookId)
        gusts.update(0.016)
        expect(gusts.activeLook).toBe(lookId)
        expect(gusts.mesh.visible).toBe(true)
        expect(gusts.mesh.material.uuid).toBe(matUuid)
        expect(gusts.mesh.material.version).toBe(matVer)
        expect(posAttr.version).toBe(posVer)
      }

      // Verify compiled WGSL stays byte-identical before running WebGL validateShaderMesh (which mutates TextureNode flipY).
      const afterF16 = compileGustWgsl(gusts.mesh, true)
      expect(afterF16.vs).toBe(baseF16.vs)
      expect(afterF16.fs).toBe(baseF16.fs)
      expect(validateShaderMesh(gusts.mesh)).toEqual([])

      // Both Rift (look=9) and Desert (look=1) stay active; Alpine/Glacial release VRAM to 0 B.
      look = LOOK_DESERT_SAND
      gusts.update(0.016)
      expect(gusts.mesh.visible).toBe(true)
      expect(gusts.heightBytes).toBe(SAND_HEIGHT_RES * SAND_HEIGHT_RES * 4)

      for (const inactiveLook of [LOOK_ALPINE, LOOK_GLACIAL]) {
        look = inactiveLook
        gusts.update(0.016)
        expect(gusts.mesh.visible).toBe(false)
        expect(gusts.heightBytes).toBe(0)
      }
    } finally {
      gusts.dispose()
    }
  })

  it('produces genuinely distinct ribbon envelopes for Variants A, B (saltation + billow), and C inside the 80 m height patch', () => {
    const flat = () => ({ h: 10, slope: 0 })
    const evalLenThick = (look: SandGustLookId, h2: number, h3: number, isBillow: 0 | 1 = 0) =>
      sandGustVariantVertexAt({
        look, isBillow, wx: 0, wz: 0, windDx: 1, windDz: 0, quadX: 0, quadY: -1,
        h0: 0.25, h1: 0.5, h2, h3, storm: 0.17, liftScale: 1.5, veilScale: 1.12,
        hop: 0.5, bendPhase: 1.0, sampleGround: flat,
      })

    // Variant A (Silky Filaments): longer 9 to 18 m ribbons than baseline 3.7 to 8 m.
    const baseMin = evalLenThick(0, 0, 0)
    const baseMax = evalLenThick(0, 1, 1)
    const varAMin = evalLenThick(1, 0, 0)
    const varAMax = evalLenThick(1, 1, 1)
    expect(varAMin.halfLen * 2).toBeGreaterThanOrEqual(8.5)
    expect(varAMax.halfLen * 2).toBeGreaterThanOrEqual(16.5)
    expect(varAMax.halfLen).toBeGreaterThan(baseMax.halfLen * 1.8)
    expect(varAMin.halfLen).toBeGreaterThan(baseMin.halfLen * 1.8)

    // Variant B (Dual-layer Saltation Veil + Rolling Billow): billows are clearly taller & broader than low saltation veils.
    const varBSalt = evalLenThick(2, 0.5, 0.5, 0)
    const varBBillow = evalLenThick(2, 0.5, 0.5, 1)
    expect(varBBillow.halfThick).toBeGreaterThan(varBSalt.halfThick * 3.0)
    expect(varBBillow.clearance).toBeGreaterThan(varBSalt.clearance + 0.05)

    // Lifetime-fixed Variant B sub-layer split allocates both low saltation veils and rolling billows cleanly.
    let saltCount = 0
    let billowCount = 0
    for (let idx = 0; idx < SAND_GUST_COUNTS.full; idx++) {
      if (sandGustBillowRole(idx) === 1) billowCount++
      else saltCount++
    }
    expect(saltCount).toBeGreaterThan(billowCount)
    expect(billowCount / SAND_GUST_COUNTS.full).toBeGreaterThan(0.28)
    expect(billowCount / SAND_GUST_COUNTS.full).toBeLessThan(0.45)

    // Variant C (Cinematic Streamers): longest sweeping ribbons with forward downwind wind-shear lean.
    const varCBot = sandGustVariantVertexAt({
      look: 3, wx: 0, wz: 0, windDx: 1, windDz: 0, quadX: 0, quadY: -1,
      h0: 0.25, h1: 0.5, h2: 0.6, h3: 0.8, storm: 0.17, liftScale: 1.5, veilScale: 1.12,
      hop: 0.5, bendPhase: 0, sampleGround: flat,
    })
    const varCTop = sandGustVariantVertexAt({
      look: 3, wx: 0, wz: 0, windDx: 1, windDz: 0, quadX: 0, quadY: 1,
      h0: 0.25, h1: 0.5, h2: 0.6, h3: 0.8, storm: 0.17, liftScale: 1.5, veilScale: 1.12,
      hop: 0.5, bendPhase: 0, sampleGround: flat,
    })
    expect(varCBot.halfLen * 2).toBeGreaterThanOrEqual(16.0)
    // Top edge shears downwind ahead of bottom edge along +X wind axis.
    expect(varCTop.vx - varCBot.vx).toBeGreaterThan(1.0)

    // Maximum active vertex reach stays strictly inside the 80 m height patch half-span (40 m).
    const maxActiveCenter = SAND_GUST_HALF_SPAN * 0.96
    const patchHalfSpan = SAND_HEIGHT_SPAN * 0.5
    expect(maxActiveCenter + varCTop.halfLen + (varCTop.vx - varCBot.vx)).toBeLessThan(patchHalfSpan)

    // Dual-clock flow rates are finite and positive, and Desert/Mars tints stay distinct.
    expect(SAND_FLOW_RATES.base).toBeGreaterThan(0)
    expect(SAND_FLOW_RATES.storm).toBeGreaterThan(0)
    expect(SAND_GUST_TINTS.desert).not.toEqual(SAND_GUST_TINTS.mars)
    expect(SAND_GUST_RIM_TINTS.desert).not.toEqual(SAND_GUST_RIM_TINTS.mars)
  })

  it('keeps every vertex and segment midpoint strictly above curved Rift & Desert dunes across all 3 new variants', () => {
    const scene = new T.Scene()
    const camera = new T.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    // Exact Esis Major Rift coordinates from owner feedback (#2090).
    const camX = -885.5
    const camZ = -327.4
    camera.position.set(camX, duneFieldHeight(camX, camZ) + 3.0, camZ)

    const ground = {
      size: 2048,
      heightAt: duneFieldHeight,
      liquidHeightAt: () => -150,
      lookIndex: () => LOOK_MARS,
    }
    const sky = {
      sunColor: new T.Color(1, 0.84, 0.68),
      lightDirection: new T.Vector3(0.55, 0.184, 0.81).normalize(),
      horizonColor: new T.Color(0.68, 0.64, 0.72),
    }

    params.set(sandGusts.def.id, 2)
    flashSwitches.sandCraft0 = false
    const gusts = new SandGusts({ scene, camera }, ground, sky)
    try {
      gusts.update(0.016)
      const patch = gusts.heightPatchState
      expect(patch.data).not.toBeNull()
      const data = patch.data!
      const samplePatch = (x: number, z: number) =>
        sampleSandHeightPatch(data, patch.res, patch.cell, patch.minIx, patch.minIz, x, z)

      const cases: readonly { look: SandGustLookId; isBillow: 0 | 1 }[] = [
        { look: 1, isBillow: 0 },
        { look: 2, isBillow: 0 },
        { look: 2, isBillow: 1 },
        { look: 3, isBillow: 0 },
      ]
      const offsets: readonly [number, number][] = [[0, 0], [-14, 12], [15, -11], [-10, -16], [12, 14]]
      const headings = [0, 0.75, 1.57, 2.4, 3.9, 5.1]

      for (const { look, isBillow } of cases) {
        for (const [ox, oz] of offsets) {
          const wx = camX + ox
          const wz = camZ + oz
          for (const heading of headings) {
            const windDx = Math.cos(heading)
            const windDz = Math.sin(heading)
            const botVerts: { vx: number; vy: number; vz: number }[] = []
            const topVerts: { vx: number; vy: number; vz: number }[] = []

            for (let k = 0; k <= SAND_RIBBON_SEGMENTS; k++) {
              const quadX = -1 + (2 * k) / SAND_RIBBON_SEGMENTS
              const vBot = sandGustVariantVertexAt({
                look, isBillow, wx, wz, windDx, windDz, quadX, quadY: -1,
                h0: 0.25, h1: 0.7, h2: 0.4, h3: 0.85,
                storm: 0.17, liftScale: 1.5, veilScale: 1.12, hop: 0.0, bendPhase: 1.2,
                sampleGround: samplePatch,
              })
              const vTop = sandGustVariantVertexAt({
                look, isBillow, wx, wz, windDx, windDz, quadX, quadY: 1,
                h0: 0.25, h1: 0.7, h2: 0.4, h3: 0.85,
                storm: 0.17, liftScale: 1.5, veilScale: 1.12, hop: 0.0, bendPhase: 1.2,
                sampleGround: samplePatch,
              })

              const botClearance = vBot.vy - duneFieldHeight(vBot.vx, vBot.vz)
              const topClearance = vTop.vy - duneFieldHeight(vTop.vx, vTop.vz)
              expect(botClearance).toBeGreaterThan(SAND_MIN_CLEARANCE * 0.55)
              expect(topClearance).toBeGreaterThan(SAND_MIN_CLEARANCE + vTop.halfThick * 1.4)
              botVerts.push({ vx: vBot.vx, vy: vBot.vy, vz: vBot.vz })
              topVerts.push({ vx: vTop.vx, vy: vTop.vy, vz: vTop.vz })
            }

            // Every segment midpoint along both edges must stay strictly above the curved dune surface.
            for (let k = 0; k < SAND_RIBBON_SEGMENTS; k++) {
              for (const edge of [botVerts, topVerts]) {
                const a = edge[k]
                const b = edge[k + 1]
                const midClearance = 0.5 * (a.vy + b.vy) - duneFieldHeight(0.5 * (a.vx + b.vx), 0.5 * (a.vz + b.vz))
                expect(midClearance).toBeGreaterThan(0.015)
              }
            }
          }
        }
      }
    } finally {
      gusts.dispose()
    }
  })

  it('prevents dark-brown smudges over sunlit dunes and Rey at noon and sunset across Desert and Rift (#2129)', () => {
    const linLum = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b
    const srgbHexLinLum = (hex: number) => {
      const c = new T.Color(hex)
      return linLum(c.r, c.g, c.b)
    }

    // Suspended airborne sand albedo stays strictly brighter than both Desert and Rift sunlit dune groundLight.
    const desertGustLum = linLum(...SAND_GUST_TINTS.desert)
    const desertDuneLum = srgbHexLinLum(PALETTES[LOOK_DESERT_SAND].groundLight)
    const marsGustLum = linLum(...SAND_GUST_TINTS.mars)
    const marsDuneLum = srgbHexLinLum(PALETTES[LOOK_MARS].groundLight)
    expect(desertGustLum).toBeGreaterThan(desertDuneLum)
    expect(marsGustLum).toBeGreaterThan(marsDuneLum)

    // Even at worst-case forward=0 (noon looking horizontally away from sun, hour 11.8, sunY=0.98)
    // and sunset (sunY=0.15, forward=0), direct airborne scatter + dune bounce stays strictly above
    // flat sunlit dune Lambertian direct irradiance (sunY / PI), while night stays grounded without glow.
    const noonScatter = sandGustDirectScatterFactor(0.98, 0.0, 0.92)
    const noonDuneLambert = 0.98 / Math.PI
    expect(noonScatter).toBeGreaterThan(noonDuneLambert * 1.45)

    const sunsetScatter = sandGustDirectScatterFactor(0.15, 0.0, 0.92)
    const sunsetDuneLambert = 0.15 / Math.PI
    expect(sunsetScatter).toBeGreaterThan(sunsetDuneLambert * 2.0)

    const nightScatter = sandGustDirectScatterFactor(-0.3, 0.0, 0.92)
    expect(nightScatter).toBeLessThan(noonScatter)
    expect(nightScatter).toBeCloseTo(0.92 * 0.34, 4)

    // Camera-to-Rey close-up corridor (3 m, #2129) clears foreground veils past Rey while easing back
    // to 2.4 m when looking away across open dunes.
    const cam = new T.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    cam.position.set(-71, 20, -766)
    cam.lookAt(-71, 20, -769)
    const reyClose = new T.Vector3(-71, 20, -769) // 3.0 m straight ahead
    expect(sandClearance(cam, reyClose)).toBeGreaterThan(3.5)

    // Looking 90 degrees away across open dunes eases cleanly back to 2.4 m.
    cam.lookAt(-60, 20, -766)
    expect(sandClearance(cam, reyClose)).toBeCloseTo(2.4, 4)
    expect(sandClearance(cam, null)).toBe(2.4)
  })
})
