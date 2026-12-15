import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { LOAD_KEY, PRESET_IDS, QualityController } from '../../src/core/quality'
import { setCopyDeviceForTest } from '../../src/core/midPassCopy'
import { createConeBatch, createConeHaze } from '../../src/vehicles/effects/cones'
import { RibbonBatch } from '../../src/vehicles/effects/RibbonBatch'
import { tyreMarkAlpha } from '../../src/vehicles/effects/sprites'
import { GroundPools } from '../../src/vehicles/effects/pools'
import { Waterline } from '../../src/world/water/waterline'
import { ArrivalMaterials } from '../../src/vehicles/effects/arrivalLook'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

type Store = {
  entries: Map<string, string>
  getItem(k: string): string | null
  setItem(k: string, v: string): void
  removeItem(k: string): void
}

const makeStore = (seed: Record<string, string> = {}): Store => {
  const entries = new Map(Object.entries(seed))
  return {
    entries,
    getItem: k => entries.get(k) ?? null,
    setItem: (k, v) => { entries.set(k, v) },
    removeItem: k => { entries.delete(k) },
  }
}

async function bootController(opts: {
  local?: Store
  session?: Store
  search?: string
} = {}) {
  const local = opts.local ?? makeStore()
  const session = opts.session ?? makeStore()
  const listeners = new Map<string, Set<() => void>>()
  const events: Array<{ reason?: string; level?: number }> = []
  vi.stubGlobal('window', {
    localStorage: local,
    sessionStorage: session,
    devicePixelRatio: 2,
    addEventListener(type: string, fn: () => void) {
      let set = listeners.get(type)
      if (!set) { set = new Set(); listeners.set(type, set) }
      set.add(fn)
    },
    removeEventListener(type: string, fn: () => void) {
      listeners.get(type)?.delete(fn)
    },
    dispatchEvent(e: { detail?: { reason?: string; level?: number } }) {
      if (e?.detail) events.push(e.detail)
      return true
    },
  })
  vi.stubGlobal('document', { hidden: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('navigator', {
    userAgent: 'anything',
    maxTouchPoints: 5,
    gpu: { requestAdapter: async () => ({ isFallbackAdapter: false, limits: { maxTextureDimension2D: 16384 } }) },
  })
  vi.stubGlobal('location', { search: opts.search ?? '' })
  const c = new QualityController()
  await c.initialize()
  const fire = (type: string) => {
    for (const fn of [...(listeners.get(type) ?? [])]) fn()
  }
  return { c, local, session, listeners, events, fire }
}

function buildWgslF16(mesh: THREE.Mesh): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (feature: string) => feature === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), sky = new THREE.HemisphereLight()
  scene.add(mesh, sky)
  try {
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
  } finally {
    scene.remove(mesh)
  }
}

describe('crashCap pagehide protection, mobile cones depth prune, and X-Ray material names (Wave 39D, #445 / #151)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    setCopyDeviceForTest(undefined)
    params.set('gfx.auto', true)
    params.set('gfx.cap60', false)
    params.set('gfx.frameCap', 0)
    params.set('gfx.maxPixelRatio', 2)
    params.set('gfx.quality', 4)
    for (const id of PRESET_IDS) {
      const def = params.get(id)?.def
      if (def) params.set(id, def.default)
    }
  })

  it('clears LOAD_KEY on pagehide/beforeunload so normal reloads do not trip crashCap, and unsubscribes on dispose()', async () => {
    const session = makeStore()
    const first = await bootController({ session })
    expect(first.c.getQualityState()).toMatchObject({ level: 3, ceiling: 5 })
    expect(session.entries.get(LOAD_KEY)).toBe('3')
    expect(first.listeners.get('pagehide')?.size).toBe(1)
    expect(first.listeners.get('beforeunload')?.size).toBe(1)

    // Normal reload/tab switch fires pagehide -> clears LOAD_KEY.
    first.fire('pagehide')
    expect(session.entries.has(LOAD_KEY)).toBe(false)
    first.c.dispose()
    expect(first.listeners.get('pagehide')?.size).toBe(0)
    expect(first.listeners.get('beforeunload')?.size).toBe(0)

    // Dispatching pagehide after dispose must NOT touch LOAD_KEY.
    session.setItem(LOAD_KEY, '3')
    first.fire('pagehide')
    expect(session.entries.get(LOAD_KEY)).toBe('3')
    session.removeItem(LOAD_KEY)

    // Next boot sees no stale LOAD_KEY -> stays at High (3) with ceiling 5.
    const second = await bootController({ session })
    expect(second.c.getQualityState()).toMatchObject({ level: 3, ceiling: 5 })
    second.fire('beforeunload')
    expect(session.entries.has(LOAD_KEY)).toBe(false)
    second.c.dispose()
  })

  it('still drops unpinned Auto after a genuine crash (no pagehide), while ?gfx=N ignores stale crashCap', async () => {
    // Genuine crash: stale LOAD_KEY = '3' left behind without pagehide firing.
    const crashSession = makeStore({ [LOAD_KEY]: '3' })
    const autoRecovery = await bootController({ session: crashSession })
    expect(autoRecovery.c.getQualityState()).toMatchObject({ level: 2, ceiling: 2 })
    autoRecovery.c.dispose()

    // Explicit ?gfx=3 override must NOT be clamped by stale LOAD_KEY = '1' or '3' and must not set level-drop.
    const staleSession = makeStore({ [LOAD_KEY]: '1' })
    const pinned = await bootController({ session: staleSession, search: '?gfx=3' })
    expect(pinned.c.getQualityState()).toMatchObject({ level: 3, ceiling: 5, pinned: true })
    expect(pinned.events.some(e => e.reason === 'level-drop')).toBe(false)
    // Transient ?gfx=N must not overwrite LOAD_KEY either.
    expect(staleSession.entries.get(LOAD_KEY)).toBe('1')
    pinned.c.dispose()
  })

  it('prunes dead GatedViewportDepthTexture and CONE_SOFT_DEPTH on mobile cones.ts while keeping desktop soft depth', () => {
    setCopyDeviceForTest({ webkit: false, touch: false })
    const desktopBatch = createConeBatch(createConeHaze())
    setCopyDeviceForTest({ webkit: false, touch: true })
    const mobileBatch = createConeBatch(createConeHaze())

    try {
      const desktopF32 = buildStages(desktopBatch, THREE.WGSLNodeBuilder)
      const mobileF32 = buildStages(mobileBatch, THREE.WGSLNodeBuilder)
      const desktopF16 = buildWgslF16(desktopBatch)
      const mobileF16 = buildWgslF16(mobileBatch)
      const desktopGlsl = buildStages(desktopBatch, THREE.GLSLNodeBuilder)
      const mobileGlsl = buildStages(mobileBatch, THREE.GLSLNodeBuilder)

      expect(shaderScopeErrors(desktopF32.vertex, desktopF32.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(mobileF32.vertex, mobileF32.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(desktopF16.vertex, desktopF16.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(mobileF16.vertex, mobileF16.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(desktopGlsl.vertex, desktopGlsl.fragment, 'glsl')).toEqual([])
      expect(shaderScopeErrors(mobileGlsl.vertex, mobileGlsl.fragment, 'glsl')).toEqual([])

      // Desktop binds viewport depth texture; mobile prunes it completely.
      expect(desktopF16.fragment).toContain('texture_depth')
      expect(mobileF16.fragment).not.toContain('texture_depth')
      expect(mobileF16.fragment.length).toBeLessThan(desktopF16.fragment.length - 800)
      expect(mobileGlsl.fragment.length).toBeLessThan(desktopGlsl.fragment.length - 800)
    } finally {
      desktopBatch.geometry.dispose()
      ;(desktopBatch.material as THREE.Material).dispose()
      mobileBatch.geometry.dispose()
      ;(mobileBatch.material as THREE.Material).dispose()
    }
  })

  it('gives clean non-empty X-Ray names to headlamp cones, ribbons, headlamp pools, waterline lens, and arrival materials', () => {
    const scene = new THREE.Scene()
    const cones = createConeBatch(createConeHaze())
    const skidRibbon = new RibbonBatch(4, tyreMarkAlpha)
    const trailRibbon = new RibbonBatch(4)
    const pools = new GroundPools(4)
    const waterline = new Waterline(scene)
    const arrival = new ArrivalMaterials()

    try {
      expect((cones.material as THREE.Material).name).toBe('headlamp-cones')
      expect((skidRibbon.mesh.material as THREE.Material).name).toBe('vehicle-skid-marks')
      expect((trailRibbon.mesh.material as THREE.Material).name).toBe('vehicle-trails')
      expect((pools.mesh.material as THREE.Material).name).toBe('headlamp-pools')
      expect(waterline.mesh.material.name).toBe('waterline-lens')
      expect(arrival.ghost.name).toBe('arrival-ghost')
      expect(arrival.flash.name).toBe('arrival-flash')
      expect(arrival.volume.name).toBe('arrival-volume')
      expect(arrival.ground.name).toBe('arrival-ground')
      expect(arrival.beam.name).toBe('arrival-beam')
    } finally {
      cones.geometry.dispose()
      ;(cones.material as THREE.Material).dispose()
      skidRibbon.dispose()
      trailRibbon.dispose()
      pools.dispose()
      waterline.dispose()
      arrival.dispose()
    }
  })
})
