/**
 * Luminous energy FX and force fields (#558).
 *
 * Verifies:
 *  - Production default (`fx.luminousEnergy = 0`) preserves exact #541 behaviour.
 *  - Beta preview (`fx.luminousEnergy = 1`) scores the full [accent, body, trim] palette to pick
 *    the brightest chromatic hue, lifts dull/dark hues (including Omega Neptune Blue) to a
 *    guaranteed glowing energy floor while preserving hue, and falls back to `#49e6ff` when
 *    every channel is dark or achromatic.
 *  - Materialization (`ArrivalLook`), vehicle live energy accents, and Zorb/wing/canopy/arrival
 *    TSL shaders wire cleanly and compile in both WGSL and GLSL with zero scope errors.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { params } from '../../shared/params'
import { fxLuminousEnergy } from '../../shared/previewParams'
import { vehicleShading } from '../../src/core/quality'
import {
  DEFAULT_ENERGY_TINT,
  pickEnergyTint,
  pickLuminousEnergyTint,
} from '../../src/vehicles/effects/energyTint'
import { ArrivalLook, ArrivalMaterials } from '../../src/vehicles/effects/arrivalLook'
import { ZorbShield } from '../../src/vehicles/zorb'
import { Omega } from '../../src/vehicles/omega/Omega'
import { OMEGA_COLOURS } from '../../src/vehicles/omega/omegaBody'
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'
import { applyShowroom, setRole } from '../../src/vehicles/skins/showroom'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'
import { harness } from './harness'

beforeAll(initPhysics)

afterEach(() => {
  params.set(fxLuminousEnergy.def.id, 0)
  params.set(vehicleShading.def.id, vehicleShading.def.default)
})

const hex = (c: THREE.ColorRepresentation) => `#${new THREE.Color(c).getHexString()}`

function srgbHsl(c: THREE.ColorRepresentation): { h: number; s: number; l: number; linearPeak: number; linearLuma: number } {
  const col = new THREE.Color(c)
  const linearPeak = Math.max(col.r, col.g, col.b)
  const linearLuma = 0.2126 * col.r + 0.7152 * col.g + 0.0722 * col.b
  const hsl = { h: 0, s: 0, l: 0 }
  col.getHSL(hsl, THREE.SRGBColorSpace)
  return { ...hsl, linearPeak, linearLuma }
}

function hueDiffDeg(a: number, b: number): number {
  const d = Math.abs(a - b) * 360
  return Math.min(d, 360 - d)
}

/** The shared builder reports no shader-f16, so it always builds full precision. This one reports it, as a phone does. */
function buildHalfPrecision(mesh: THREE.Mesh): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (feature: string) => feature === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), sky = new THREE.HemisphereLight()
  scene.add(mesh, sky)
  const b = new THREE.WGSLNodeBuilder(mesh, renderer) as unknown as {
    scene: THREE.Scene
    camera: THREE.Camera
    lightsNode: THREE.LightsNode
    build(): void
    vertexShader: string
    fragmentShader: string
  }
  b.scene = scene
  b.camera = camera
  b.lightsNode = new THREE.LightsNode().setLights([sky])
  b.build()
  return { vertex: b.vertexShader, fragment: b.fragmentShader }
}

describe('luminous energy FX and force fields (#558)', () => {
  it('enables luminous energy by default (1) with exact #541 parity when turned off (0)', () => {
    expect(fxLuminousEnergy.def.default).toBe(1)
    expect(fxLuminousEnergy.def.scope).toBe('client')

    params.set(fxLuminousEnergy.def.id, 0)
    expect(pickEnergyTint(OMEGA_COLOURS.trim, [OMEGA_COLOURS.paint])).toBe(hex(OMEGA_COLOURS.paint))
    expect(pickEnergyTint('#606670', ['#ff6e30'])).toBe('#606670')
    expect(pickEnergyTint('#050505', ['#111111', '#1a1a1a'])).toBe(DEFAULT_ENERGY_TINT)
  })

  it('scores full palette to choose brightest chromatic channel and lifts dark/dull hues while preserving hue', () => {
    params.set(fxLuminousEnergy.def.id, 1)

    // Bright vivid accents stay crisp and untouched.
    expect(pickEnergyTint('#49e6ff', ['#1768b4', '#1e2228'])).toBe('#49e6ff')
    expect(pickEnergyTint('#ff6e30', ['#121417'])).toBe('#ff6e30')
    expect(pickEnergyTint('#38f2ff', ['#101215'])).toBe('#38f2ff')

    // Dull steel grey accent loses to vivid orange body.
    expect(pickEnergyTint('#606670', ['#ff6e30', '#181a1e'])).toBe('#ff6e30')

    // Bright third trim channel wins over dark accent and dark body (already-bright gold stays exact).
    expect(pickEnergyTint('#0a0c0e', ['#121417', '#ffba33'])).toBe('#ffba33')
    const goldLift = srgbHsl(pickEnergyTint('#0a0c0e', ['#121417', '#ffaa22']))
    expect(hueDiffDeg(goldLift.h, srgbHsl('#ffaa22').h)).toBeLessThan(2)
    expect(goldLift.l).toBeGreaterThanOrEqual(0.57)

    // Omega Neptune Blue + black trim: preserves Neptune Blue hue and lifts brightness & saturation.
    const rawNeptune = srgbHsl(OMEGA_COLOURS.paint)
    const liftedNeptuneHex = pickEnergyTint(OMEGA_COLOURS.trim, [OMEGA_COLOURS.paint, OMEGA_COLOURS.trim])
    const liftedNeptune = srgbHsl(liftedNeptuneHex)
    expect(hueDiffDeg(liftedNeptune.h, rawNeptune.h)).toBeLessThan(3)
    expect(liftedNeptune.l).toBeGreaterThanOrEqual(0.57)
    expect(liftedNeptune.s).toBeGreaterThanOrEqual(0.83)
    expect(liftedNeptune.linearPeak).toBeGreaterThan(0.8)
    expect(liftedNeptune.linearLuma).toBeGreaterThan(rawNeptune.linearLuma * 2.5)

    // Dark muted navy, crimson, and olive all preserve hue and clear the glowing energy floor.
    for (const darkHex of ['#0e1f44', '#4a0c12', '#364226', '#2c0f3d']) {
      const src = srgbHsl(darkHex)
      const dst = srgbHsl(pickLuminousEnergyTint('#111317', [darkHex]))
      expect(hueDiffDeg(dst.h, src.h), darkHex).toBeLessThan(4)
      expect(dst.l, darkHex).toBeGreaterThanOrEqual(0.57)
      expect(dst.s, darkHex).toBeGreaterThanOrEqual(0.83)
      expect(dst.linearPeak, darkHex).toBeGreaterThan(0.8)
    }

    // All-black, stealth charcoal, monochrome grey, and pure black/white fall back to electric cyan.
    expect(pickEnergyTint('#050505', ['#111111', '#1a1a1a'])).toBe(DEFAULT_ENERGY_TINT)
    expect(pickEnergyTint('#1f232a', ['#606670', '#8a9099'])).toBe(DEFAULT_ENERGY_TINT)
    expect(pickEnergyTint('#000000', ['#ffffff'])).toBe(DEFAULT_ENERGY_TINT)
  })

  it('wires luminous energy tint into live vehicle accents and ArrivalLook when enabled', () => {
    const h = harness()
    try {
      const omega = new Omega(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0, 0)
      omega.setColors(OMEGA_COLOURS.paint, OMEGA_COLOURS.trim)
      const live = omega.object.userData.vehicleColors as { accent: THREE.Color }

      // Production default: unmodified Neptune Blue.
      expect(omega.energyTint()).toBe(hex(OMEGA_COLOURS.paint))
      expect(live.accent.getHexString()).toBe(new THREE.Color(OMEGA_COLOURS.paint).getHexString())

      // Live toggle to beta preview refreshes liveColors.accent on next update.
      params.set(fxLuminousEnergy.def.id, 1)
      omega.update(1 / 60, 1)
      const liftedHex = pickLuminousEnergyTint(OMEGA_COLOURS.trim, [OMEGA_COLOURS.paint, OMEGA_COLOURS.trim])
      expect(omega.energyTint()).toBe(liftedHex)
      expect(`#${live.accent.getHexString()}`).toBe(liftedHex)

      // ArrivalLook uses luminous tint when enabled, raw accent when disabled.
      const mats = new ArrivalMaterials()
      const look = new ArrivalLook(2, h.terrain, mats)
      look.start(omega, false)
      const state = (look as unknown as { state: { accent: THREE.Color } }).state
      expect(`#${state.accent.getHexString()}`).toBe(liftedHex)

      params.set(fxLuminousEnergy.def.id, 0)
      look.start(omega, false)
      expect(`#${state.accent.getHexString()}`).toBe(hex(OMEGA_COLOURS.trim))

      look.dispose()
      mats.dispose()
      omega.dispose()
    } finally {
      h.world.free()
    }
  })

  it('compiles all touched force-field, Zorb, canopy, wing, and arrival shaders in WGSL and GLSL cleanly', async () => {
    const h = harness()
    const builders: [string, typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder][] = [
      ['wgsl', THREE.WGSLNodeBuilder],
      ['glsl', THREE.GLSLNodeBuilder],
    ]
    const zorb = new ZorbShield(h.game.scene)
    const arrivalMats = new ArrivalMaterials()
    const buggySkin = new MiraBuggySkin()
    await buggySkin.ready
    params.set(vehicleShading.def.id, 2)
    params.set(fxLuminousEnergy.def.id, 1)
    const canopyGroup = new THREE.Group()
    canopyGroup.userData.vehicleColors = { accent: new THREE.Color('#49e6ff') }
    const canopyMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 0.5, 1),
      setRole(new THREE.MeshStandardMaterial({ color: '#49e6ff' }), 'canopy'),
    )
    canopyGroup.add(canopyMesh)
    const detachCanopy = applyShowroom(canopyGroup, () => {})

    try {
      const boxGeom = new THREE.BoxGeometry(1, 1, 1)
      const wingEnergyMat = (buggySkin as unknown as { coveredWingMeshes: THREE.Mesh[] }).coveredWingMeshes[0]
      const meshes: [string, THREE.Mesh][] = [
        ['zorb-shield', zorb.mesh],
        ['zorb-morph', zorb.morph],
        ['arrival-volume', new THREE.Mesh(boxGeom, arrivalMats.volumeFor(2))],
        ['arrival-ground', new THREE.Mesh(boxGeom, arrivalMats.ground)],
        ['arrival-beam', new THREE.Mesh(boxGeom, arrivalMats.beam)],
        ['arrival-flash', new THREE.Mesh(boxGeom, arrivalMats.flash)],
        ['buggy-wing-energy', wingEnergyMat],
        ['showroom-canopy', canopyMesh],
      ]

      for (const [name, mesh] of meshes) {
        for (const [lang, Builder] of builders) {
          const { vertex, fragment } = buildStages(mesh, Builder)
          expect(shaderScopeErrors(vertex, fragment, lang as 'wgsl' | 'glsl'), `${name} (${lang})`).toEqual([])
        }
      }
      boxGeom.dispose()
    } finally {
      detachCanopy()
      zorb.dispose()
      arrivalMats.dispose()
      buggySkin.dispose()
      h.world.free()
    }
  })

  it("compiles the Buggy's energy wing at half precision, the version phones run", async () => {
    const skin = new MiraBuggySkin()
    try {
      await skin.ready
      const wing = skin.coveredWingMeshes[0]
      expect(wing).toBeDefined()
      const { vertex, fragment } = buildHalfPrecision(wing)
      // Without this line a build that fell back to full precision would pass unseen.
      expect(fragment).toContain('enable f16;')
      expect(shaderScopeErrors(vertex, fragment, 'wgsl')).toEqual([])
    } finally {
      skin.dispose()
    }
  })
})
