/**
 * Regression invariants for #599 (Archipelago surf-break visibility, shoaling, and sea-level parity):
 *  - Preserves dramatic outer-bay surf (`water.surfHeight = 6.5 m`) while extending clipmap
 *    cell-step and fragment distance fades to match the 50 m wavelength Nyquist limit so
 *    breakers stay visibly sculpted from beaches and telephoto shots at 80..220 m without
 *    geometric aliasing on coarse outer clipmap rings.
 *  - Shoals surf breaks by bed depth inside `sideOfSurface.ts` (`beyondSurfaceNode`,
 *    `waterHalfWeight`, `surfaceOffsetNode`, `seaSurfaceNode`) while keeping WGSL/GLSL vertex
 *    and fragment compilation clean and `render` bind group visibility intact.
 *  - Places surf breaks against the live sea level rather than hardcoded `0`.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { positionLocal, positionWorld, vec3 } from 'three/tsl'
import { params } from '../../shared/params'
import {
  ARCHIPELAGO_LOOK,
  SURF_CELL_FADE_MAX,
  SURF_CELL_FADE_MIN,
  SURF_SEA_RESYNC_STEP,
  SURF_VIS_FADE_MAX,
  SURF_VIS_FADE_MIN,
  SURF_WAVELENGTH,
  evalSurfField,
  evalSurfVertexHeight,
  placeSurfBreaks,
  setActiveSurfBreaks,
  shouldResyncSurfBreaks,
  type SurfBreak,
  type SurfSample,
} from '../../shared/water/surfBreaks'
import { waterSurfHeight } from '../../shared/water/surfParams'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { setSeaClock, seaLevel, seaSettled, snapSeaLevel } from '../../src/world/seaLevel'
import { buildBedTexture } from '../../src/world/water/bed'
import { CLIPMAP_LAYOUTS, MOBILE_CLIPMAP_LAYOUTS, type ClipmapLayout } from '../../src/world/water/clipmap'
import { beyondSurfaceNode, resetWaterSplitSurface, setWaterSplitBed, waterHalfWeight } from '../../src/world/water/sideOfSurface'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

afterEach(() => {
  resetWaterSplitSurface()
  setActiveSurfBreaks([], 2048)
  for (const p of params.all()) params.set(p.def.id, p.def.default)
  setSeaClock()
  snapSeaLevel()
})

/** Clipmap ring cell size at radial distance `dist` (metres) from the camera. */
function clipmapCellAtDistance(layout: ClipmapLayout, dist: number): number {
  const halfSpan = layout.cells / 2
  for (let l = 0; l < layout.levels; l++) {
    const cell = layout.base * 2 ** l
    if (dist <= halfSpan * cell) return cell
  }
  return layout.base * 2 ** (layout.levels - 1)
}

describe('Surf-break distant visibility and Nyquist parity (#599)', () => {
  const brk: SurfBreak = {
    cx: 0,
    cz: 0,
    ux: 0,
    uz: -1,
    rx: 160,
    rz: 120,
    wavelength: SURF_WAVELENGTH,
    phase0: Math.PI * 0.5,
    groupPhase0: Math.PI * 0.5,
    heightScale: 1,
  }

  it('keeps water.surfHeight = 6.5 m default intact and extends fade thresholds cleanly to Nyquist', () => {
    expect(waterSurfHeight.def.default).toBe(6.5)
    expect(SURF_CELL_FADE_MIN).toBeGreaterThanOrEqual(8.0)
    expect(SURF_CELL_FADE_MAX).toBeGreaterThan(SURF_CELL_FADE_MIN)
    expect(SURF_CELL_FADE_MAX).toBeLessThanOrEqual(15.0)
    expect(SURF_VIS_FADE_MIN).toBeGreaterThanOrEqual(200)
    expect(SURF_VIS_FADE_MAX).toBeGreaterThan(SURF_VIS_FADE_MIN)
  })

  it('keeps 50 m outer-bay breakers at full amplitude from 110..200 m on Desktop and 110 m on Mobile, then zeroes on 16 m rings', () => {
    const sample: SurfSample = { height: 0, dhdx: 0, dhdz: 0, dhdt: 0, crest: 0, foam: 0, weight: 0 }
    evalSurfField([brk], 2048, 0, 0, 20, 0, 9.81, 6.5, sample)
    expect(Math.abs(sample.height)).toBeGreaterThan(2.0)

    // Desktop Medium (2), Desktop High (3), and Mobile High (3) cell sizes at beach / telephoto distances.
    const deskMed110 = clipmapCellAtDistance(CLIPMAP_LAYOUTS[2], 110)
    const deskHigh110 = clipmapCellAtDistance(CLIPMAP_LAYOUTS[3], 110)
    const deskHigh200 = clipmapCellAtDistance(CLIPMAP_LAYOUTS[3], 200)
    const mobileHigh110 = clipmapCellAtDistance(MOBILE_CLIPMAP_LAYOUTS[3], 110)

    expect(deskMed110).toBeLessThanOrEqual(8)
    expect(deskHigh110).toBeLessThanOrEqual(4)
    expect(deskHigh200).toBeLessThanOrEqual(8)
    expect(mobileHigh110).toBeLessThanOrEqual(8)

    for (const cell of [0.5, 1.0, 2.0, deskHigh110, deskHigh200, mobileHigh110, 8.0]) {
      const vh = evalSurfVertexHeight([brk], 2048, 0, 0, 20, 0, 9.81, 6.5, cell)
      expect(vh, `full parity at cellStep=${cell}m`).toBeCloseTo(sample.height, 9)
    }

    // Smooth monotonic attenuation through the fade band and strict zero on 16 m outer rings (Nyquist guard).
    const midCell = (SURF_CELL_FADE_MIN + SURF_CELL_FADE_MAX) * 0.5
    const vhMid = evalSurfVertexHeight([brk], 2048, 0, 0, 20, 0, 9.81, 6.5, midCell)
    expect(Math.abs(vhMid)).toBeGreaterThan(0.25 * Math.abs(sample.height))
    expect(Math.abs(vhMid)).toBeLessThan(0.75 * Math.abs(sample.height))

    const vhOuter = evalSurfVertexHeight([brk], 2048, 0, 0, 20, 0, 9.81, 6.5, 16.0)
    expect(vhOuter).toBe(0)
  })
})

describe('Water-split surf shoaling shader compilation and bind groups (#599)', () => {
  it('compiles fragment and vertex sideOfSurface callers with bed-sampled surfShoal in WGSL and GLSL and preserves renderGroup visibility', () => {
    const bed = buildBedTexture({ heights: new Float32Array(16).fill(-20), resolution: 4, size: 2048 }, 0)
    setWaterSplitBed(bed)

    const geo = new THREE.BoxGeometry(2, 2, 2)
    const fragMat = new THREE.MeshBasicNodeMaterial({ transparent: true })
    fragMat.opacityNode = beyondSurfaceNode(positionWorld)
    const fragMesh = new THREE.Mesh(geo, fragMat)

    const vertMat = new THREE.MeshBasicNodeMaterial({ transparent: true })
    vertMat.positionNode = positionLocal.add(vec3(0, waterHalfWeight(positionWorld, 'auto'), 0))
    const vertMesh = new THREE.Mesh(geo, vertMat)

    const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    Object.assign(renderer, { _bindings: undefined })
    Object.assign(renderer.backend, { renderer })
    renderer.hasFeature = () => false
    ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), sky = new THREE.HemisphereLight()
    scene.add(fragMesh, vertMesh, sky)

    try {
      for (const [label, mesh] of [['fragment', fragMesh], ['vertex', vertMesh]] as const) {
        for (const [lang, Builder] of [['wgsl', THREE.WGSLNodeBuilder], ['glsl', THREE.GLSLNodeBuilder]] as const) {
          const st = buildStages(mesh, Builder)
          expect(shaderScopeErrors(st.vertex, st.fragment, lang), `${label} (${lang})`).toEqual([])
          const activeStage = label === 'fragment' ? st.fragment : st.vertex
          // Confirms bed texture fetch (explicit LOD 0 for vertex+fragment validity) and smoothstep shoaling are emitted.
          expect(activeStage, `${label} (${lang}) emits explicit LOD-0 bed fetch`).toMatch(/textureSampleLevel|textureLod/)
          expect(activeStage, `${label} (${lang}) emits surfShoal smoothstep`).toContain('smoothstep')
        }

        const b = new THREE.WGSLNodeBuilder(mesh, renderer) as unknown as {
          scene: THREE.Scene
          camera: THREE.Camera
          lightsNode: THREE.LightsNode
          build(): void
          getBindings(): Array<{ name: string; bindings: Array<{ visibility: number }> }>
        }
        b.scene = scene
        b.camera = camera
        b.lightsNode = new THREE.LightsNode().setLights([sky])
        b.build()
        const renderGroupBindings = b.getBindings().find((g) => g.name === 'render')
        expect(renderGroupBindings, `${label} render group`).toBeDefined()
        expect(renderGroupBindings!.bindings, `${label} single render UBO`).toHaveLength(1)
        for (const binding of renderGroupBindings!.bindings) {
          expect(binding.visibility, `${label} all-stage visibility`).toBe(7)
        }
      }
    } finally {
      scene.remove(fragMesh, vertMesh, sky)
      geo.dispose()
      fragMat.dispose()
      vertMat.dispose()
      setWaterSplitBed(null)
      bed.texture.dispose()
    }
  }, 60_000)

  it('treats setWaterSplitBed reuse as idempotent and guards degenerate bed sizes cleanly', () => {
    const bed = buildBedTexture({ heights: new Float32Array(16).fill(-20), resolution: 4, size: 2048 }, 0)
    try {
      setWaterSplitBed(bed)
      // Re-passing the exact same WaterBed (e.g. quality-only rebuild reuse) must stay a clean no-op.
      expect(() => setWaterSplitBed(bed)).not.toThrow()
      // Degenerate zero/negative bed sizes must not divide by zero.
      expect(() => setWaterSplitBed({ texture: bed.texture, size: 0, reference: 0 })).not.toThrow()
      expect(() => setWaterSplitBed(null)).not.toThrow()
      expect(() => setWaterSplitBed(null)).not.toThrow()
    } finally {
      setWaterSplitBed(null)
      bed.texture.dispose()
    }
  })
})

describe('Surf-break placement respects live sea level (#599)', () => {
  it('triggers resync only once settled across a 0.5 m sea-level step (matching world.lavaAltitude step)', () => {
    expect(SURF_SEA_RESYNC_STEP).toBe(0.5)
    expect(shouldResyncSurfBreaks(true, 0.5, 0)).toBe(true)
    expect(shouldResyncSurfBreaks(true, -0.5, 0)).toBe(true)
    expect(shouldResyncSurfBreaks(true, 0.25, 0)).toBe(false)
    expect(shouldResyncSurfBreaks(false, 5.0, 0)).toBe(false)
    expect(shouldResyncSurfBreaks(true, Number.NaN, 0)).toBe(false)

    // Real seaLevel.ts glide: mid-glide at t = 0 (initial speed 0!) is NOT settled; after glide settles, 0.5 m triggers resync.
    let now = 10
    setSeaClock(() => now)
    params.set('world.lavaAltitude', 0)
    snapSeaLevel()
    expect(seaSettled()).toBe(true)

    params.set('world.lavaAltitude', 0.5)
    expect(seaSettled()).toBe(false)
    expect(shouldResyncSurfBreaks(seaSettled(), seaLevel(), 0)).toBe(false)

    now += 2.0
    expect(seaSettled()).toBe(true)
    expect(seaLevel()).toBeCloseTo(0.5, 6)
    expect(shouldResyncSurfBreaks(seaSettled(), seaLevel(), 0)).toBe(true)
  })

  it('places breaks against non-zero sea levels and places none when the ocean is drained below the seabed', () => {
    applyPlanet('archipelago')
    const settings = currentTerrainSettings()
    expect(settings.look).toBe(ARCHIPELAGO_LOOK)
    const data = generateTerrain(7, settings)
    sealSeam(data)
    const sampler = new HeightSampler(data)

    const sea0Breaks = placeSurfBreaks(data, 0)
    const seaHighBreaks = placeSurfBreaks(data, 12)
    expect(sea0Breaks.length).toBeGreaterThan(0)
    expect(seaHighBreaks.length).toBeGreaterThan(0)

    for (const [sea, breaks] of [[-10, placeSurfBreaks(data, -10)], [0, sea0Breaks], [12, seaHighBreaks]] as const) {
      for (const b of breaks) {
        const centerDepth = sea - sampler.heightAt(b.cx, b.cz)
        expect(centerDepth, `sea=${sea} center depth`).toBeGreaterThanOrEqual(5.8)
        for (const [ox, oz] of [[60, 0], [-60, 0], [0, 60], [0, -60]] as const) {
          expect(sea - sampler.heightAt(b.cx + ox, b.cz + oz), `sea=${sea} clearance depth`).toBeGreaterThanOrEqual(5.8)
        }
      }
    }

    // Draining the ocean far below the deepest seabed must place zero surf breaks.
    expect(placeSurfBreaks(data, -120)).toHaveLength(0)
  })
})
