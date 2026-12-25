import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { Game } from '../../src/core/Game'
import { qualityLevel, vehicleShading } from '../../src/core/quality'
import { GlassPost } from '../../src/fx/post/GlassPost'
import { applyShowroom, setRole } from '../../src/vehicles/skins/showroom'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { Volcanics, WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { resetWaterSplitSurface, setWaterSplitSurface } from '../../src/world/water/sideOfSurface'

afterEach(() => {
  params.set(vehicleShading.def.id, 3)
  params.set(qualityLevel.def.id, 3)
  resetWaterSplitSurface()
  vi.restoreAllMocks()
})

describe('quality-step hygiene (#771, #719)', () => {
  it('converts transparent MeshPhysicalMaterial parts at shading tier 0 without Three iridescenceThicknessRange warnings', () => {
    const warns: string[] = []
    vi.spyOn(console, 'warn').mockImplementation((...args) => { warns.push(args.map(String).join(' ')) })

    setWaterSplitSurface(true, 0, false)
    params.set(vehicleShading.def.id, 0)

    const owner = new THREE.Group()
    const root = new THREE.Group()
    owner.add(root)
    owner.userData.vehicleColors = { accent: new THREE.Color(0x00ffcc) }

    const source = new THREE.MeshPhysicalMaterial({
      color: 0x336699,
      roughness: 0.15,
      metalness: 0.2,
      clearcoat: 0.9,
      iridescence: 0.35,
      iridescenceThicknessMinimum: 120,
      iridescenceThicknessMaximum: 380,
      transparent: true,
      opacity: 0.32,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
    setRole(source, 'glow')
    const visor = new THREE.Mesh(new THREE.SphereGeometry(0.6), source)
    root.add(visor)

    const dispose = applyShowroom(root, () => {})
    try {
      const mat = visor.material as unknown as THREE.MeshPhysicalNodeMaterial
      expect(mat.isMeshPhysicalNodeMaterial).toBe(true)
      expect(mat.color).toBe(source.color)
      expect(mat.clearcoat).toBeCloseTo(0.9)
      expect(mat.iridescence).toBeCloseTo(0.35)
      expect(mat.iridescenceThicknessMinimum).toBe(120)
      expect(mat.iridescenceThicknessMaximum).toBe(380)
      expect(warns.filter(w => w.includes('iridescenceThicknessRange'))).toEqual([])
    } finally {
      dispose()
    }
  })

  it('keeps Game.isApplyingQuality true through behind-the-veil settle frames', () => {
    const stub = Object.create(Game.prototype) as Game
    const internals = stub as unknown as { applyingQuality: boolean; settlingQuality: boolean }
    internals.applyingQuality = false
    internals.settlingQuality = false
    expect(stub.isApplyingQuality).toBe(false)

    internals.applyingQuality = true
    expect(stub.isApplyingQuality).toBe(true)

    // Behind-the-veil settle loop clears applyingQuality so tick() presents frames while the veil stays up.
    internals.settlingQuality = true
    internals.applyingQuality = false
    expect(stub.isApplyingQuality).toBe(true)

    internals.settlingQuality = false
    expect(stub.isApplyingQuality).toBe(false)
  })

  it('rebuilds sea clipmap/apron on ventless worlds during prepareClimb with WATER_RENDER_ORDER set immediately', () => {
    applyPlanet('archipelago')
    params.set(qualityLevel.def.id, 1)
    const data = generateTerrain(42, currentTerrainSettings())
    data.vents.length = 0
    const scene = new THREE.Scene()
    const sampler = new HeightSampler(data)
    const volcanics = new Volcanics(scene, sampler)
    const internals = volcanics as unknown as {
      bodyLevel: number
      clip: { group: THREE.Group; renderOrder: number } | null
      apron: THREE.Mesh | null
    }
    try {
      expect(internals.bodyLevel).toBe(1)
      expect(internals.clip).not.toBeNull()
      expect(internals.apron).not.toBeNull()
      for (const child of internals.clip!.group.children) {
        expect(child.renderOrder).toBe(WATER_RENDER_ORDER)
      }
      expect(internals.apron!.renderOrder).toBe(WATER_RENDER_ORDER)

      // Stepping quality while paused behind the veil must rebuild on ventless worlds before covered discovery.
      params.set(qualityLevel.def.id, 3)
      volcanics.prepareClimb()
      expect(internals.bodyLevel).toBe(3)
      for (const child of internals.clip!.group.children) {
        expect(child.renderOrder).toBe(WATER_RENDER_ORDER)
      }
      expect(internals.apron!.renderOrder).toBe(WATER_RENDER_ORDER)
    } finally {
      volcanics.dispose()
    }
  })

  // #1217. Bug caught: a rise taken as an entry begins built the old world's water again, just before the new world's.
  it('makes the water once when new ground is on its way, at the level of that moment', () => {
    applyPlanet('archipelago')
    const volcanics = new Volcanics(new THREE.Scene(), new HeightSampler(generateTerrain(42, currentTerrainSettings())))
    const internals = volcanics as unknown as { bodyLevel: number; clip: object | null }
    try {
      const old = internals.clip
      let pending = true
      volcanics.groundPending = () => pending
      params.set(qualityLevel.def.id, 4)
      volcanics.update()
      expect(internals.clip).toBe(old)
      volcanics.rebuild()
      const made = internals.clip
      expect(internals.bodyLevel).toBe(4)
      pending = false
      volcanics.update()
      expect(internals.clip).toBe(made)
      // Without new ground, a change of level alone still makes it.
      params.set(qualityLevel.def.id, 5)
      volcanics.update()
      expect(internals.bodyLevel).toBe(5)
    } finally { volcanics.dispose() }
  })

  it('routes flatMode GlassPost plain draws through renderPlain instead of cold plain.render()', () => {
    const glass = Object.create(GlassPost.prototype) as GlassPost
    const bounds = new THREE.Vector4(10, 20, 300, 400)
    const seenBounds: THREE.Vector4[] = []
    const graphRender = vi.fn(() => { seenBounds.push(bounds.clone()) })
    const plainRender = vi.fn()
    const internals = glass as unknown as {
      renderer: { getDrawingBufferSize: (v: THREE.Vector2) => THREE.Vector2 }
      buffer: THREE.Vector2
      lastPerPoint: number
      sourcePerPoint: { value: number }
      blurMipLevel: { value: number }
      graphReady: boolean
      driving: boolean
      drawPlain: boolean
      showing: boolean
      controls: {
        flatMode: boolean
        hasSurface: boolean
        available: boolean
        animating: boolean
        bounds: { value: THREE.Vector4 }
        viewport: { value: THREE.Vector4 }
        nativeCards: Set<unknown>
        invalidate: () => void
        update: () => void
        present: () => void
      }
      setDrivePresent: () => void
      clearRail: () => void
      record: () => void
    }
    internals.renderer = { getDrawingBufferSize: v => v.set(780, 1688) }
    internals.buffer = new THREE.Vector2()
    internals.lastPerPoint = NaN
    internals.sourcePerPoint = { value: 1 }
    internals.blurMipLevel = { value: 0 }
    internals.graphReady = true
    internals.driving = false
    internals.drawPlain = false
    internals.showing = false
    internals.controls = {
      flatMode: true,
      hasSurface: false,
      available: true,
      animating: false,
      bounds: { value: bounds },
      viewport: { value: new THREE.Vector4(390, 844, 1, 0) },
      nativeCards: new Set(),
      invalidate: () => {},
      update: () => {},
      present: () => {},
    }
    internals.setDrivePresent = () => {}
    internals.clearRail = () => {}
    internals.record = () => {}

    const graph = {
      pipeline: { render: graphRender },
      resting: undefined,
      blur: undefined,
      getRestore: undefined,
      flatMode: true,
    } as unknown as ReturnType<GlassPost['build']>
    const plain = { render: plainRender } as unknown as THREE.RenderPipeline

    glass.render(graph, plain, false)
    expect(plainRender).not.toHaveBeenCalled()
    expect(graphRender).toHaveBeenCalledTimes(1)
    expect(seenBounds[0].x).toBe(1e6)
    expect(bounds.x).toBe(10)
  })
})
