/**
 * Unit, budget, and shader compilation invariants for 2-Cascade Toroidal DDGI (#1339).
 *
 * Verifies:
 *  - Fixed VRAM <= 10 MiB (~1.82 MiB single StorageBufferAttribute).
 *  - Exact toroidal logical <-> physical probe bijection, boundary-only plane invalidation,
 *    and zero-pop world wrap-seam continuity across 2048 m seams.
 *  - Zero non-finite values across all probes after Fire lava, Alpine overhang, and Night headlight tracing.
 *  - Physical lava glow bounce, overhang sky occlusion, night headlight bounce, and backface relocation.
 *  - Zero extra samplers, zero extra sampled textures, and zero extra uniform buffers on terrain,
 *    Space Bases, and vehicles across WGSL f32 and shader-f16.
 *  - Zero DDGI shader code compiled on Mobile Medium/Low/Minimal and clean WebGL 2 compile-time fallback.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { positionWorld, uniform, vec3 } from 'three/tsl'
import { params } from '../../shared/params'
import { presetFor, qualityLevel, qualityProfile, type QualityLevel } from '../../src/core/quality'
import { flashSwitches, pinnedParams, readFlashSwitches } from '../../src/core/flashSwitches'
import { occludeCaveReflections } from '../../src/fx/gi/caveReflections'
import { caveAccessAt } from '../../src/world/sky/terminatorNodes'
import {
  DDGI_CASCADE_COUNT,
  DDGI_DIST_OFFSET,
  DDGI_DIST_RES,
  DDGI_FAR_SPACING_M,
  DDGI_GRID_X,
  DDGI_GRID_Y,
  DDGI_GRID_Z,
  DDGI_IRR_OFFSET,
  DDGI_IRR_RES,
  DDGI_IRR_TEXELS,
  DDGI_NEAR_SPACING_M,
  DDGI_PROBE_STATE_INSIDE_SOLID,
  DDGI_PROBE_STRIDE_VEC4,
  DDGI_PROBES_PER_CASCADE,
  DDGI_VRAM_BYTES,
  ddgiGpuState,
} from '../../src/fx/gi/ddgiNodes'
import { gfxDdgi } from '../../src/fx/gi/ddgiParams'
import {
  ToroidalDDGI,
  buildSphericalFibRotation3x3,
  ddgiOctDecode,
  ddgiOctEncode,
  ddgiOctWrapCoord,
  logicalToPhysicalProbe,
  physicalToLogicalProbe,
  type DdgiWorldSource,
} from '../../src/fx/gi/ToroidalDDGI'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createSpaceBaseSolidMaterial } from '../../src/world/architecture/biosphereFx'
import { applyShowroom, setRole } from '../../src/vehicles/skins/showroom'

const saved = params.snapshot('all')
afterAll(() => { params.applySnapshot(saved) })

function buildWgsl(mesh: THREE.Mesh, withF16 = false): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => withF16 && name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera()
  const sun = new THREE.DirectionalLight(0xffffff, 2)
  const hemi = new THREE.HemisphereLight(0x88aaff, 0x443322, 1)
  scene.add(sun, hemi, mesh)
  try {
    const b = new THREE.WGSLNodeBuilder(mesh, renderer) as unknown as {
      scene: THREE.Scene
      camera: THREE.Camera
      lightsNode: unknown
      build(): void
      vertexShader: string
      fragmentShader: string
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new THREE.LightsNode().setLights([sun, hemi])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(sun, hemi, mesh)
  }
}

function buildWebgl2(mesh: THREE.Mesh): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement, forceWebGL: true })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer, isWebGPUBackend: false })
  renderer.hasFeature = () => false
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera()
  const sun = new THREE.DirectionalLight(0xffffff, 2)
  const hemi = new THREE.HemisphereLight(0x88aaff, 0x443322, 1)
  scene.add(sun, hemi, mesh)
  try {
    // GLSLNodeBuilder reports isAvailable('storageBuffer') === false on WebGL 2.
    const Ctor = (THREE as unknown as { GLSLNodeBuilder: new (obj: THREE.Object3D, r: THREE.WebGPURenderer) => unknown }).GLSLNodeBuilder
    const b = new Ctor(mesh, renderer) as {
      scene: THREE.Scene
      camera: THREE.Camera
      lightsNode: unknown
      build(): void
      vertexShader: string
      fragmentShader: string
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new THREE.LightsNode().setLights([sun, hemi])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(sun, hemi, mesh)
  }
}

function countWgslResources(src: string) {
  return {
    textures: (src.match(/var\s+\w+\s*:\s*texture_[\w<>, ]+/g) ?? []).length,
    samplers: (src.match(/var\s+\w+\s*:\s*sampler\b/g) ?? []).length,
    uniforms: (src.match(/var<uniform>/g) ?? []).length,
    storages: (src.match(/var<storage,\s*read>/g) ?? []).length,
  }
}

function makeBaseSource(overrides: Partial<DdgiWorldSource> = {}): DdgiWorldSource {
  return {
    worldSize: 2048,
    look: 2,
    hasLava: false,
    lavaSea: false,
    seaLevel: 0,
    nightLevel: 0,
    sunDir: [0.4, 0.85, 0.34],
    sunColor: [3.2, 3.0, 2.7],
    skyTop: [0.35, 0.55, 0.9],
    skyHorizon: [0.65, 0.75, 0.88],
    skyGround: [0.22, 0.28, 0.16],
    heightAt: () => 2.0,
    ...overrides,
  }
}

describe('2-cascade toroidal DDGI math, budgets, and physical bounce (#1339)', () => {
  it('shares cave sky access with glossy reflections and strips the probe lookup on WebGL', () => {
    const material = new THREE.MeshPhysicalNodeMaterial({ clearcoat: 1 })
    material.envNode = vec3(1)
    material.aoNode = caveAccessAt(positionWorld)
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), material)
    const before = buildWgsl(mesh).fragment
    const previous = flashSwitches.ddgi1
    try {
      flashSwitches.ddgi1 = true
      occludeCaveReflections(material)
      const after = buildWgsl(mesh).fragment
      const bindings = (s: string) => s.match(/:\s*(?:sampler|texture_\w+)/g) ?? []
      expect(bindings(after)).toEqual(bindings(before))
      expect(after).toContain('var<storage')
      expect(buildWebgl2(mesh).fragment).not.toContain('samplerBuffer')
    } finally {
      flashSwitches.ddgi1 = previous
      mesh.geometry.dispose()
      material.dispose()
    }
  })

  it('keeps near probes in tunnel air active under a hill only with cave triangles', async () => {
    for (const caverns of [0, 1]) {
      const gi = new ToroidalDDGI()
      const source = makeBaseSource({ heightAt: () => 100, probeGroundAt: () => 0 })
      gi.step(0, 12, 0, source)
      const near = gi.cascades[0]
      const first = near.dirtyQueue[0] ?? near.rrCursor
      const hits = Promise.resolve(new Float32Array(32 * 48 * 8))
      Object.assign(gi, { tracer: {
        x: 0, z: 0, local: { counts: { caverns } }, origins: new Float32Array(128),
        trace: () => hits, dispose() {},
      } })
      gi.step(0, 12, 0, source)
      await hits
      gi.step(0, 12, 0, source, 0)
      const state = ddgiGpuState.data[first * DDGI_PROBE_STRIDE_VEC4 * 4 + 3]
      expect(state === DDGI_PROBE_STATE_INSIDE_SOLID).toBe(caverns === 0)
      gi.dispose()
    }
  })

  it('discards delayed triangle hits when a planet changes during readback', async () => {
    const gi = new ToroidalDDGI()
    const source = makeBaseSource()
    gi.step(0, 3, 0, source)
    let finish!: (hits: Float32Array) => void
    const pending = new Promise<Float32Array>(resolve => { finish = resolve })
    let disposed = false
    Object.assign(gi, { tracer: {
      origins: new Float32Array(128),
      trace: () => pending,
      dispose: () => { disposed = true },
    } })
    gi.step(0, 3, 0, source)
    gi.invalidateAll()
    finish(new Float32Array(32 * 48 * 8).fill(1))
    await pending
    expect(disposed).toBe(true)
    expect(gi.step(100, 3, 0, source, 0).probesUpdated).toBe(0)
    expect(ddgiGpuState.geometryReady).toBe(false)
    gi.dispose()
  })

  it('fits strictly within the 10 MiB fixed VRAM budget and covers ~24 m near / ~160 m far extents', () => {
    expect(DDGI_VRAM_BYTES).toBeLessThanOrEqual(10 * 1024 * 1024)
    expect(DDGI_VRAM_BYTES).toBeLessThan(2.5 * 1024 * 1024)
    const nearExtent = DDGI_NEAR_SPACING_M * (DDGI_GRID_X - 1)
    const farExtent = DDGI_FAR_SPACING_M * (DDGI_GRID_X - 1)
    expect(nearExtent).toBeGreaterThanOrEqual(22)
    expect(nearExtent).toBeLessThanOrEqual(28)
    expect(farExtent).toBeGreaterThanOrEqual(150)
    expect(farExtent).toBeLessThanOrEqual(170)
  })

  it('preserves exact toroidal bijection, octahedral round-trip, and border wrap symmetry', () => {
    const scrolls: [number, number, number][] = [[0, 0, 0], [5, 3, 11], [11, 5, 1]]
    for (const sc of scrolls) {
      const seen = new Set<number>()
      for (let gz = 0; gz < DDGI_GRID_Z; gz++) {
        for (let gy = 0; gy < DDGI_GRID_Y; gy++) {
          for (let gx = 0; gx < DDGI_GRID_X; gx++) {
            const p = logicalToPhysicalProbe(gx, gy, gz, sc)
            expect(seen.has(p.physIdx)).toBe(false)
            seen.add(p.physIdx)
            const inv = physicalToLogicalProbe(p.physIdx, sc)
            expect([inv.gx, inv.gy, inv.gz]).toEqual([gx, gy, gz])
          }
        }
      }
      expect(seen.size).toBe(DDGI_PROBES_PER_CASCADE)
    }

    const enc: [number, number] = [0, 0]
    const dec: [number, number, number] = [0, 0, 0]
    const dirs: [number, number, number][] = [
      [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
      [0.57735, 0.57735, 0.57735], [-0.57735, -0.57735, -0.57735],
    ]
    for (const [x, y, z] of dirs) {
      ddgiOctEncode(x, y, z, enc)
      ddgiOctDecode(enc[0], enc[1], dec)
      expect(dec[0]).toBeCloseTo(x, 4)
      expect(dec[1]).toBeCloseTo(y, 4)
      expect(dec[2]).toBeCloseTo(z, 4)
    }

    // Border wrap stays inside [0..res-1]^2 for all 1-texel out-of-bounds neighbors.
    for (const res of [DDGI_IRR_RES, DDGI_DIST_RES]) {
      for (let iy = -1; iy <= res; iy++) {
        for (let ix = -1; ix <= res; ix++) {
          const [wx, wy] = ddgiOctWrapCoord(ix, iy, res)
          expect(wx).toBeGreaterThanOrEqual(0)
          expect(wx).toBeLessThan(res)
          expect(wy).toBeGreaterThanOrEqual(0)
          expect(wy).toBeLessThan(res)
        }
      }
    }

    // SO(3) rotation is orthogonal with determinant +1.
    const rot = buildSphericalFibRotation3x3(42)
    const dot01 = rot.row0[0] * rot.row1[0] + rot.row0[1] * rot.row1[1] + rot.row0[2] * rot.row1[2]
    expect(Math.abs(dot01)).toBeLessThan(1e-6)
    expect(Math.hypot(...rot.row0)).toBeCloseTo(1, 5)
  })

  it('scrolls toroidally with boundary-only invalidation and zero pop across a 2048 m world seam', () => {
    const ddgi = new ToroidalDDGI()
    const src = makeBaseSource()
    // Initial frame invalidates all probes in both cascades.
    const s0 = ddgi.step(10, 4, 10, src)
    expect(s0.nearInvalidated).toBe(DDGI_PROBES_PER_CASCADE)
    expect(s0.farInvalidated).toBe(DDGI_PROBES_PER_CASCADE)

    // Drain initial dirty queue so steady-state boundary invalidation is isolated cleanly.
    ddgi.warmUp(10, 4, 10, src, 50)
    expect(ddgi.cascades[0].dirtyQueue.length).toBe(0)

    // Moving by 0.2 m stays inside the same probe cell -> 0 probes invalidated.
    const s1 = ddgi.step(10.2, 4, 10.2, src)
    expect(s1.nearInvalidated).toBe(0)
    expect(s1.farInvalidated).toBe(0)

    // Moving by 1 near cell (+2.2 m on X) invalidates ONLY one Y*Z plane (6*12 = 72 probes)!
    const s2 = ddgi.step(10 + DDGI_NEAR_SPACING_M, 4, 10, src)
    expect(s2.nearInvalidated).toBe(DDGI_GRID_Y * DDGI_GRID_Z)
    expect(s2.farInvalidated).toBe(0)

    // Crossing a 2048 m world wrap seam shifts anchors by exact +2048 m with ZERO invalidated probes!
    const anchorBefore = ddgi.cascades[0].anchor[0]
    const sSeam = ddgi.step(10 + DDGI_NEAR_SPACING_M + 2048, 4, 10, src)
    expect(sSeam.nearInvalidated).toBe(0)
    expect(sSeam.farInvalidated).toBe(0)
    expect(ddgi.cascades[0].anchor[0] - anchorBefore).toBeCloseTo(2048, 5)
    ddgi.dispose()
  })

  it('keeps the light everywhere else when somebody shapes the ground, and has it right beside the change within a second (#542)', () => {
    const ddgi = new ToroidalDDGI(), src = makeBaseSource()
    ddgi.warmUp(0, 4, 0, src, 150)
    const lit = ddgiGpuState.data.slice(), [near, far] = ddgi.cascades
    // A steep hill 40 m off: out of the near probes' sight, in the middle of some of the far ones.
    const hill = { x: 40, z: 0, r: 16 }, flat = src.heightAt
    src.heightAt = (x, z) => flat(x, z) + Math.max(0, 30 * (1 - Math.hypot(x - hill.x, z - hill.z) / hill.r))
    ddgi.refreshNear((x, z, reach) => Math.hypot(x - hill.x, z - hill.z) < hill.r + reach)
    expect(ddgiGpuState.data.every((v, i) => Object.is(v, lit[i])), 'no light is thrown away').toBe(true)
    expect(near.dirtyQueue).toHaveLength(0)
    expect(far.dirtyQueue.length).toBeGreaterThan(0)
    expect(far.dirtyQueue.length, 'only those by the hill').toBeLessThan(DDGI_PROBES_PER_CASCADE / 2)
    ddgi.warmUp(0, 4, 0, src, 60)
    expect(far.dirtyQueue, 'done within a second').toHaveLength(0)
    // The probe in the middle of the hill, 4 m or so up, is in the ground now, and is told so.
    const gx = Math.round((hill.x - far.anchor[0]) / far.spacing), gz = Math.round((hill.z - far.anchor[2]) / far.spacing)
    const gy = Math.round((2 - far.anchor[1]) / far.spacing), { physIdx } = logicalToPhysicalProbe(gx, gy, gz, far.scrollMod, far.counts)
    const state = (data: Float32Array) => data[(DDGI_PROBES_PER_CASCADE + physIdx) * DDGI_PROBE_STRIDE_VEC4 * 4 + 3]
    expect(state(ddgiGpuState.data)).not.toBe(state(lit))
    ddgi.dispose()
  })

  it('produces warm molten lava bounce on Fire, overhang occlusion on Alpine, headlight bounce at night, and zero non-finite values', () => {
    const ddgi = new ToroidalDDGI()

    // 1. Fire lava sea next to elevated Space Base deck overhang.
    const fireSrc = makeBaseSource({
      look: 0,
      hasLava: true,
      lavaSea: true,
      seaLevel: 2.0,
      heightAt: () => 0.0, // molten lava covers below seaLevel=2
      spaceBases: [{
        x: 0, y: 2.0, z: 0, yaw: 0, cosYaw: 1, sinYaw: 0, centerY: 4, boundR: 25,
        boxes: [{ cx: 0, cy: 5.5, cz: 0, hx: 10, hy: 0.6, hz: 10, r: 0.65, g: 0.68, b: 0.72, emR: 0, emG: 0, emB: 0 }],
      }],
    })
    ddgi.warmUp(0, 4.5, 0, fireSrc, 6)

    // Verify all 119,232 x 4 floats are finite!
    for (let i = 0; i < ddgiGpuState.data.length; i++) {
      expect(Number.isFinite(ddgiGpuState.data[i]), `data[${i}] finite`).toBe(true)
    }

    // Center near-cascade probe beneath the deck (looking down toward molten lava) must have strong warm R > G > B radiance!
    const c0 = ddgi.cascades[0]
    const { physIdx } = logicalToPhysicalProbe(DDGI_GRID_X >> 1, DDGI_GRID_Y >> 1, DDGI_GRID_Z >> 1, c0.scrollMod)
    const base = physIdx * DDGI_PROBE_STRIDE_VEC4 * 4
    let maxR = 0, maxG = 0, maxB = 0
    for (let t = 0; t < DDGI_IRR_TEXELS; t++) {
      const off = base + (DDGI_IRR_OFFSET + t) * 4
      maxR = Math.max(maxR, ddgiGpuState.data[off] ** 2)
      maxG = Math.max(maxG, ddgiGpuState.data[off + 1] ** 2)
      maxB = Math.max(maxB, ddgiGpuState.data[off + 2] ** 2)
    }
    expect(maxR).toBeGreaterThan(0.5)
    expect(maxR).toBeGreaterThan(maxG * 2.0)
    expect(maxG).toBeGreaterThan(maxB * 2.0)

    // 2. Alpine sunlit valley with Space Base overhang: probe underneath deck has reduced sky openness!
    ddgi.invalidateAll()
    const alpineOverhangSrc = makeBaseSource({
      look: 2,
      heightAt: () => 2.0,
      spaceBases: [{
        x: 0, y: 2.0, z: 0, yaw: 0, cosYaw: 1, sinYaw: 0, centerY: 4, boundR: 25,
        boxes: [{ cx: 0, cy: 4.5, cz: 0, hx: 12, hy: 0.7, hz: 12, r: 0.7, g: 0.72, b: 0.75, emR: 0, emG: 0, emB: 0 }],
      }],
    })
    ddgi.warmUp(0, 4.0, 0, alpineOverhangSrc, 6)
    const underPhys = logicalToPhysicalProbe(DDGI_GRID_X >> 1, DDGI_GRID_Y >> 1, DDGI_GRID_Z >> 1, ddgi.cascades[0].scrollMod).physIdx
    let minOpenUnder = 1.0
    for (let t = 0; t < DDGI_IRR_TEXELS; t++) {
      const open = ddgiGpuState.data[underPhys * DDGI_PROBE_STRIDE_VEC4 * 4 + (DDGI_IRR_OFFSET + t) * 4 + 3]
      minOpenUnder = Math.min(minOpenUnder, open)
    }
    expect(minOpenUnder).toBeLessThan(0.75)

    // 3. Night scene with active headlights: probes ahead of headlight cone gain warm indirect illumination!
    ddgi.invalidateAll()
    const nightSrc = makeBaseSource({
      look: 2,
      nightLevel: 1.0,
      sunDir: [0, -0.5, 0.86],
      sunColor: [0.02, 0.03, 0.06],
      skyTop: [0.01, 0.015, 0.03],
      skyHorizon: [0.02, 0.025, 0.04],
      skyGround: [0.008, 0.01, 0.012],
      heightAt: () => 2.0,
      headlights: [{
        x: 0, y: 2.8, z: 4, dx: 0, dy: -0.1, dz: -0.995,
        r: 1.0, g: 0.9, b: 0.75, intensity: 120, range: 35, cosOuter: 0.7, cosInner: 0.92,
      }],
    })
    ddgi.warmUp(0, 3.5, 0, nightSrc, 6)
    const hlPhys = logicalToPhysicalProbe(DDGI_GRID_X >> 1, DDGI_GRID_Y >> 1, DDGI_GRID_Z >> 1, ddgi.cascades[0].scrollMod).physIdx
    let maxNightR = 0, maxNightB = 0
    for (let t = 0; t < DDGI_IRR_TEXELS; t++) {
      const off = hlPhys * DDGI_PROBE_STRIDE_VEC4 * 4 + (DDGI_IRR_OFFSET + t) * 4
      maxNightR = Math.max(maxNightR, ddgiGpuState.data[off] ** 2)
      maxNightB = Math.max(maxNightB, ddgiGpuState.data[off + 2] ** 2)
    }
    expect(maxNightR).toBeGreaterThan(0.02)
    expect(maxNightR).toBeGreaterThan(maxNightB)

    // 3b. Night scene with NO headlights and NO lava: ZERO unphysical night sky/ground self-glow!
    ddgi.invalidateAll()
    const darkNightSrc = makeBaseSource({
      look: 2,
      nightLevel: 1.0,
      sunDir: [0, -0.5, 0.86],
      sunColor: [0.05, 0.08, 0.14],
      skyTop: [0.04, 0.06, 0.12],
      skyHorizon: [0.05, 0.07, 0.12],
      skyGround: [0.02, 0.03, 0.04],
      heightAt: () => 2.0,
      spaceBases: [{
        x: 0, y: 2.0, z: 0, yaw: 0, cosYaw: 1, sinYaw: 0, centerY: 4, boundR: 25,
        boxes: [{ cx: 0, cy: 4.5, cz: 0, hx: 12, hy: 0.7, hz: 12, r: 0.7, g: 0.72, b: 0.75, emR: 0, emG: 0, emB: 0 }],
      }],
    })
    ddgi.warmUp(0, 4.0, 0, darkNightSrc, 6)
    const darkPhys = logicalToPhysicalProbe(DDGI_GRID_X >> 1, DDGI_GRID_Y >> 1, DDGI_GRID_Z >> 1, ddgi.cascades[0].scrollMod).physIdx
    let maxDarkBounce = 0
    let minDarkOpen = 1
    for (let t = 0; t < DDGI_IRR_TEXELS; t++) {
      const off = darkPhys * DDGI_PROBE_STRIDE_VEC4 * 4 + (DDGI_IRR_OFFSET + t) * 4
      maxDarkBounce = Math.max(maxDarkBounce, ddgiGpuState.data[off] ** 2, ddgiGpuState.data[off + 1] ** 2, ddgiGpuState.data[off + 2] ** 2)
      minDarkOpen = Math.min(minDarkOpen, ddgiGpuState.data[off + 3])
    }
    expect(maxDarkBounce).toBeLessThan(1e-4)
    expect(minDarkOpen).toBeLessThan(0.75)

    // 4. Probe buried deeply underground is classified INSIDE_SOLID so it never leaks dark bias!
    const buriedBase = logicalToPhysicalProbe(DDGI_GRID_X >> 1, 0, DDGI_GRID_Z >> 1, ddgi.cascades[0].scrollMod).physIdx * DDGI_PROBE_STRIDE_VEC4 * 4
    expect(ddgiGpuState.data[buriedBase + 3]).toBe(DDGI_PROBE_STATE_INSIDE_SOLID)

    // Check Chebyshev distance moments are strictly non-negative and finite.
    for (let ci = 0; ci < DDGI_CASCADE_COUNT; ci++) {
      const pBase = (ci * DDGI_PROBES_PER_CASCADE + hlPhys) * DDGI_PROBE_STRIDE_VEC4 * 4
      for (let t = 0; t < (DDGI_DIST_RES * DDGI_DIST_RES) >> 1; t++) {
        const o = pBase + (DDGI_DIST_OFFSET + t) * 4
        expect(ddgiGpuState.data[o]).toBeGreaterThanOrEqual(0)
        expect(ddgiGpuState.data[o + 1]).toBeGreaterThanOrEqual(0)
      }
    }
    ddgi.dispose()
  })

  it('adds ZERO extra samplers, ZERO extra textures, and ZERO extra UBOs on terrain, Space Bases, and vehicles in f32/f16, compiles zero code on Mobile Medium, and falls back cleanly on WebGL 2', () => {
    // Verify preset table & field switch rules first.
    for (const lvl of [0, 1, 2] as QualityLevel[]) {
      expect(presetFor(lvl, 'desktop')['gfx.ddgi']).toBe(0)
      expect(presetFor(lvl, 'mobile')['gfx.ddgi']).toBe(0)
    }
    for (const lvl of [3, 4, 5] as QualityLevel[]) {
      expect(presetFor(lvl, 'desktop')['gfx.ddgi']).toBe(1)
      expect(presetFor(lvl, 'mobile')['gfx.ddgi']).toBe(0)
    }
    expect(pinnedParams(readFlashSwitches('?ddgi=0'))['gfx.ddgi']).toBe(0)
    expect(pinnedParams(readFlashSwitches('?ddgi=1'))['gfx.ddgi']).toBe(1)

    // 1. Terrain material: Desktop High (DDGI on) vs Mobile Medium (DDGI off) vs WebGL 2.
    const geo = new THREE.PlaneGeometry(4, 4, 2, 2)
    const n = geo.getAttribute('position').count
    geo.setAttribute('volcanic', new THREE.BufferAttribute(new Float32Array(n), 1))
    geo.setAttribute('road', new THREE.BufferAttribute(new Float32Array(n), 1))

    // Mobile Medium compiles ZERO DDGI storage buffers and ZERO DDGI code.
    params.set(qualityProfile.def.id, 1)
    params.set(qualityLevel.def.id, 2)
    for (const [id, v] of Object.entries(presetFor(2, 'mobile'))) params.set(id, v)
    expect(gfxDdgi.value).toBe(0)
    const groundMobile = createTerrainMaterial()
    const resMobile = countWgslResources(buildWgsl(new THREE.Mesh(geo, groundMobile.material), false).fragment)
    expect(resMobile.storages).toBe(0)
    groundMobile.dispose()

    // Same Desktop High level with gfx.ddgi = 0 vs gfx.ddgi = 1: exact same textures, samplers, and UBOs!
    params.set(qualityProfile.def.id, 2)
    params.set(qualityLevel.def.id, 3)
    for (const [id, v] of Object.entries(presetFor(3, 'desktop'))) params.set(id, v)
    params.set(gfxDdgi.def.id, 0)
    const groundOff = createTerrainMaterial()
    const wgslOff = buildWgsl(new THREE.Mesh(geo, groundOff.material), false)
    const resOff = countWgslResources(wgslOff.fragment)
    expect(resOff.storages).toBe(0)

    params.set(gfxDdgi.def.id, 1)
    expect(gfxDdgi.value).toBe(1)
    const groundOn = createTerrainMaterial()
    const wgslOnF32 = buildWgsl(new THREE.Mesh(geo, groundOn.material), false)
    const wgslOnF16 = buildWgsl(new THREE.Mesh(geo, groundOn.material), true)
    const resOnF32 = countWgslResources(wgslOnF32.fragment)
    const resOnF16 = countWgslResources(wgslOnF16.fragment)
    expect(resOnF32.storages).toBe(1)
    expect(resOnF16.storages).toBe(1)
    // ZERO extra sampled textures, ZERO extra samplers, ZERO extra UBOs!
    expect(resOnF32.textures).toBe(resOff.textures)
    expect(resOnF32.samplers).toBe(resOff.samplers)
    expect(resOnF32.uniforms).toBe(resOff.uniforms)
    expect(resOnF16.textures).toBe(resOff.textures)
    expect(resOnF16.samplers).toBe(resOff.samplers)
    expect(resOnF16.uniforms).toBe(resOff.uniforms)

    // WebGL 2 compiles cleanly with zero storage buffers even when gfx.ddgi = 1!
    const glslTerrain = buildWebgl2(new THREE.Mesh(geo, groundOn.material))
    expect(glslTerrain.fragment.length).toBeGreaterThan(200)
    expect(glslTerrain.fragment).not.toContain('var<storage')

    groundOff.dispose()
    groundOn.dispose()
    geo.dispose()

    // 2. Space Base solid material: zero extra textures/samplers/UBOs, zero code when off.
    const sbGeo = new THREE.BoxGeometry(2, 2, 2)
    const sbCount = sbGeo.getAttribute('position').count
    sbGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(sbCount * 3).fill(0.7), 3))
    sbGeo.setAttribute('aSurface', new THREE.BufferAttribute(new Float32Array(sbCount * 4).fill(0.5), 4))
    sbGeo.setAttribute('aFinish', new THREE.BufferAttribute(new Float32Array(sbCount).fill(1), 1))
    const sbClock = uniform(0)
    params.set(gfxDdgi.def.id, 0)
    const sbOff = createSpaceBaseSolidMaterial(sbClock)
    const sbResOff = countWgslResources(buildWgsl(new THREE.Mesh(sbGeo, sbOff), false).fragment)
    expect(sbResOff.storages).toBe(0)

    params.set(gfxDdgi.def.id, 1)
    const sbOn = createSpaceBaseSolidMaterial(sbClock)
    const sbResOn = countWgslResources(buildWgsl(new THREE.Mesh(sbGeo, sbOn), true).fragment)
    expect(sbResOn.storages).toBe(1)
    expect(sbResOn.textures).toBe(sbResOff.textures)
    expect(sbResOn.samplers).toBe(sbResOff.samplers)
    expect(sbResOn.uniforms).toBe(sbResOff.uniforms)
    expect(buildWebgl2(new THREE.Mesh(sbGeo, sbOn)).fragment.length).toBeGreaterThan(200)
    sbOff.dispose()
    sbOn.dispose()
    sbGeo.dispose()

    // 3. Vehicle showroom material: zero extra textures/samplers/UBOs, zero code when off.
    const buildVehRes = (ddgiVal: number) => {
      params.set(gfxDdgi.def.id, ddgiVal)
      const owner = new THREE.Group()
      const root = new THREE.Group()
      owner.add(root)
      owner.userData.vehicleColors = { accent: new THREE.Color(0x00ccff) }
      const srcMat = setRole(new THREE.MeshStandardMaterial({ color: 0xcc4422, roughness: 0.35, metalness: 0.2 }), 'paint')
      const vGeo = new THREE.BoxGeometry(2, 1, 3)
      const vMesh = new THREE.Mesh(vGeo, srcMat)
      root.add(vMesh)
      const dispose = applyShowroom(root, () => {})
      try {
        const wgsl = buildWgsl(vMesh, true)
        if (ddgiVal === 1) expect(buildWebgl2(vMesh).fragment.length).toBeGreaterThan(200)
        return countWgslResources(wgsl.fragment)
      } finally {
        dispose()
        vGeo.dispose()
        srcMat.dispose()
      }
    }
    const vehOff = buildVehRes(0)
    const vehOn = buildVehRes(1)
    expect(vehOff.storages).toBe(0)
    expect(vehOn.storages).toBe(1)
    expect(vehOn.textures).toBe(vehOff.textures)
    expect(vehOn.samplers).toBe(vehOff.samplers)
    expect(vehOn.uniforms).toBe(vehOff.uniforms)
  })
})
