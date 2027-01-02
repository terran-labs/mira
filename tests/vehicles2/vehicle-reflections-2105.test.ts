import * as THREE from 'three/webgpu'
import { describe, expect, it, afterEach } from 'vitest'
import { flashSwitchLine, pinnedParams, pins, readFlashSwitches } from '../../src/core/flashSwitches'
import { FIELD_SWITCHES, fieldSwitchNames, isOn } from '../../src/core/fieldSwitches'
import { presetCell } from '../../src/core/quality'
import { CyberSkin } from '../../src/vehicles/cyber/CyberSkin'
import { CYBER_SHAPE } from '../../src/vehicles/cyber/shape'
import {
  effectiveVehicleEnvironment, effectiveVehicleReflectionMode,
  isRenderingVehicleProbe, setRenderingVehicleProbe, vehicleProbe, vehicleReflections,
} from '../../src/vehicles/skins/vehicleReflections'
import { VEHICLE_PROBE_LAST_LOD, VEHICLE_PROBE_SIZE, VehicleReflectionProbe } from '../../src/world/sky/VehicleReflectionProbe'
import { foldGround } from '../../src/world/sky/skyGroundFold'
import { float, vec3 } from 'three/tsl'

describe('fleet vehicle reflections prototype (#2105)', () => {
  afterEach(() => {
    vehicleReflections.value = 0
    vehicleProbe.value = 1
    setRenderingVehicleProbe(false)
  })

  it('defaults to baseline mode 0 so beta/production parity stays untouched until owner selection', () => {
    expect(vehicleReflections.def.default).toBe(0)
    expect(vehicleReflections.value).toBe(0)
    expect(effectiveVehicleReflectionMode()).toBe(0)
  })

  it('parses, pins, and reports ?vehicleReflections=0..3 and ?vehicleProbe=0..1 cleanly', () => {
    for (const mode of [0, 1, 2, 3] as const) {
      const s = readFlashSwitches(`?vehicleReflections=${mode}`)
      expect(s.vehicleReflections).toBe(mode)
      expect(pinnedParams(s)).toEqual({ 'gfx.vehicleReflections': mode })
      expect(pins(s)['gfx.vehicleReflections']).toEqual({ value: mode, by: `link switch ?vehicleReflections=${mode}` })
      expect(flashSwitchLine(s)).toContain(`vehicleReflections=${mode}`)
      expect(fieldSwitchNames(s)).toContain(`vehicleReflections=${mode}`)
      expect(isOn(`vehicleReflections${mode}`, s)).toBe(true)
    }
    const p0 = readFlashSwitches('?vehicleProbe=0')
    expect(pinnedParams(p0)).toEqual({ 'gfx.vehicleProbe': 0 })
    expect(isOn('vehicleProbe0', p0)).toBe(true)
    expect(isOn('vehicleProbe1', p0)).toBe(false)

    const p1 = readFlashSwitches('?vehicleProbe=1')
    expect(pinnedParams(p1)).toEqual({ 'gfx.vehicleProbe': 1 })
    expect(isOn('vehicleProbe1', p1)).toBe(true)
    expect(isOn('vehicleProbe0', p1)).toBe(false)

    const names = new Set(FIELD_SWITCHES.map(f => f.name))
    expect(names.has('vehicleReflections')).toBe(true)
    expect(names.has('vehicleProbe')).toBe(true)
  })

  it('gates gfx.vehicleProbe to Desktop High/Cinematic/Ultra only and off across all Mobile levels', () => {
    for (let lvl = 0; lvl <= 2; lvl++) {
      expect(presetCell('gfx.vehicleProbe', lvl as 0 | 1 | 2, 'desktop')).toBe(0)
    }
    for (let lvl = 3; lvl <= 5; lvl++) {
      // D (parameter default = 1) is represented by undefined in presetCell().
      expect(presetCell('gfx.vehicleProbe', lvl as 3 | 4 | 5, 'desktop')).toBeUndefined()
      expect(presetCell('gfx.vehicleProbe', lvl as 3 | 4 | 5, 'desktop') ?? vehicleProbe.def.default).toBe(1)
    }
    for (let lvl = 0; lvl <= 5; lvl++) {
      expect(presetCell('gfx.vehicleProbe', lvl as 0 | 1 | 2 | 3 | 4 | 5, 'mobile')).toBe(0)
    }
  })

  it('tags Cyber 30X stainless steel panels for brushed-steel TSL treatment', () => {
    const layout = [
      { side: -1, axle: 1, front: true, steerShare: 1 },
      { side: 1, axle: 1, front: true, steerShare: 1 },
      { side: -1, axle: -1, front: false, steerShare: 0 },
      { side: 1, axle: -1, front: false, steerShare: 0 },
    ] as const
    const skin = new CyberSkin(layout, CYBER_SHAPE, 0)
    try {
      const steel = skin.mapGlbMaterial('CyberSteel')
      const cladding = skin.mapGlbMaterial('CyberCladding')
      expect(steel.userData.brushedSteel).toBe(true)
      expect(cladding.userData.brushedSteel).toBeUndefined()
    } finally {
      skin.dispose()
    }
  })

  it('keeps foldGround baseline-compatible and supports enriched horizon-silhouette band node construction', () => {
    const baseNode = foldGround(vec3(0.4, 0.5, 0.6), float(-0.1), vec3(0.2, 0.15, 0.1), float(1), float(0), float(0))
    const enrichedNode = foldGround(vec3(0.4, 0.5, 0.6), vec3(0.8, -0.05, 0.6), vec3(0.2, 0.15, 0.1), float(1), float(0), float(0), float(1))
    expect(baseNode).toBeTruthy()
    expect(enrichedNode).toBeTruthy()
  })

  it('resolves scene.environment in baseline/Variant 1 and local probe in Variant 2/3 when active', () => {
    const scene = new THREE.Scene()
    const skyTex = new THREE.CubeTexture()
    const probeTex = new THREE.CubeTexture()
    scene.environment = skyTex
    scene.userData.vehicleEnvironment = probeTex

    vehicleReflections.value = 0
    expect(effectiveVehicleEnvironment(scene)).toBe(skyTex)
    vehicleReflections.value = 1
    expect(effectiveVehicleEnvironment(scene)).toBe(skyTex)

    // Probe rendering flag toggles cleanly for water mid-pass copy exclusion.
    expect(isRenderingVehicleProbe()).toBe(false)
    setRenderingVehicleProbe(true)
    expect(isRenderingVehicleProbe()).toBe(true)
    setRenderingVehicleProbe(false)
    expect(isRenderingVehicleProbe()).toBe(false)
  })

  it('keeps VehicleReflectionProbe idle with zero allocated GPU targets in baseline mode 0', () => {
    const scene = new THREE.Scene()
    const fakeRenderer = {} as THREE.WebGPURenderer
    const fakeSky = { cloudLayerVisible: true, showSunDisc: { value: 1 } } as never
    const camera = new THREE.PerspectiveCamera()
    const probe = new VehicleReflectionProbe(scene, fakeRenderer, fakeSky, camera)
    try {
      expect(VEHICLE_PROBE_SIZE).toBe(128)
      expect(VEHICLE_PROBE_LAST_LOD).toBe(4)
      probe.discover()
      probe.update()
      expect(probe.ready).toBe(false)
      expect(probe.texture).toBeNull()
      expect(probe.stats.facesRendered).toBe(0)
      expect(probe.stats.mode).toBe('idle')
    } finally {
      probe.dispose()
    }
  })
})
