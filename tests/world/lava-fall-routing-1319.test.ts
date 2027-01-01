/**
 * Blocking invariants for #1319: Lava falls have smooth curvature-limited routing,
 * zero sawtooth width spikes or miter folds, full outer-bank terrain encapsulation,
 * zero hovering vertical edges, and zero extra fragment textures/pipelines.
 */
import * as T from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { RIVER_DRAPE_DEPTH } from '../../src/world/terrain/lava'
import {
  clipRiverAboveLevel,
  computeContainedHalfWidths,
  confluenceLine,
  drapedRivers,
  receivingWater,
  seatLevel,
} from '../../src/world/water/falls'
import { buildRiverSurface } from '../../src/world/water/surface'
import { createLavaMaterial } from '../../src/fx/material'
import { shaderScopeErrors } from '../lib/shaderScope'

const FIRE_SEEDS = [402744, 1, 2, 3, 4] as const

afterEach(() => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
})

function buildLavaStages(
  mesh: T.Mesh,
  Builder: typeof T.WGSLNodeBuilder | typeof T.GLSLNodeBuilder,
  f16: boolean,
): { vertex: string; fragment: string } {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera()
  const sky = new T.HemisphereLight()
  scene.add(mesh, sky)
  try {
    const b = new Builder(mesh, renderer) as unknown as {
      scene: T.Scene
      camera: T.Camera
      lightsNode: T.LightsNode
      build(): void
      vertexShader: string
      fragmentShader: string
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new T.LightsNode().setLights([sky])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(mesh)
  }
}

describe('lava fall routing, bank encapsulation, and edge shader (#1319)', () => {
  it('routes smooth monotonic lava flows with zero sawtooth width spikes, miter folds, or hovering edges across Fire seeds', () => {
    let totalRivers = 0
    for (const seed of FIRE_SEEDS) {
      applyPlanet('volcanic', seed, { nameSeed: seed === 402744 ? 100581182 : 1 })
      const data = generateTerrain(seed, currentTerrainSettings())
      sealSeam(data)
      const ground = new HeightSampler(data)
      const sea = 0
      const lines = drapedRivers(data.lava, ground, sea, true)
      const stillAt = receivingWater(data.lava, sea, true)

      expect(data.lava.rivers.length, `seed ${seed} rivers`).toBeGreaterThanOrEqual(2)

      for (let ri = 0; ri < data.lava.rivers.length; ri++) {
        const r = data.lava.rivers[ri]
        const label = `volcanic ${seed} river ${ri}`
        totalRivers++

        // 1. Centerline is strictly downhill and curvature-limited (no sharp 45-63 deg doglegs).
        let maxTurnDeg = 0
        for (let i = 1; i < r.points.length; i++) {
          expect(r.points[i].y, `${label} monotonic pt ${i}`).toBeLessThanOrEqual(r.points[i - 1].y + 1e-6)
          if (i + 1 < r.points.length) {
            const ax = r.points[i].x - r.points[i - 1].x
            const az = r.points[i].z - r.points[i - 1].z
            const bx = r.points[i + 1].x - r.points[i].x
            const bz = r.points[i + 1].z - r.points[i].z
            const la = Math.hypot(ax, az)
            const lb = Math.hypot(bx, bz)
            if (la > 1e-5 && lb > 1e-5) {
              const dot = Math.max(-1, Math.min(1, (ax * bx + az * bz) / (la * lb)))
              maxTurnDeg = Math.max(maxTurnDeg, Math.acos(dot) * (180 / Math.PI))
            }
          }
        }
        expect(maxTurnDeg, `${label} max centerline turn angle`).toBeLessThanOrEqual(34)

        const rawLine = confluenceLine(lines[ri], stillAt)
        const riverLine = clipRiverAboveLevel(rawLine, sea)
        if (riverLine.length < 2) continue

        // 2. Contained half-widths transition smoothly with zero sawtooth spikes.
        const halfWidths = computeContainedHalfWidths(ground, riverLine, r.width * 0.5, stillAt, true, true)
        let maxWidthSlope = 0
        for (let i = 1; i < halfWidths.length; i++) {
          const run = Math.max(0.25, Math.hypot(riverLine[i].x - riverLine[i - 1].x, riverLine[i].z - riverLine[i - 1].z))
          maxWidthSlope = Math.max(
            maxWidthSlope,
            Math.abs(halfWidths[i].left - halfWidths[i - 1].left) / run,
            Math.abs(halfWidths[i].right - halfWidths[i - 1].right) / run,
          )
        }
        expect(maxWidthSlope, `${label} max width jump per metre`).toBeLessThanOrEqual(0.45)

        // 3. Full bank encapsulation: buried outer skirts, zero hovering grid crossings,
        //    zero hovering vertical walls, and zero folded miter triangles.
        const seatFn = seatLevel(r, stillAt)
        const ribbon = buildRiverSurface(ground, riverLine, r.width + 2.5, () => 0, 1.5, {
          seat: seatFn,
          minY: sea,
          alongSurface: true,
          bankTucked: true,
          lavaBanks: { cell: data.cell },
          skirt: 1.25,
          halfWidths,
        })
        try {
          const pos = ribbon.getAttribute('position')
          const uvAttr = ribbon.getAttribute('uv')
          const edgeAttr = ribbon.getAttribute('edge')
          let cols = 0
          while (cols < pos.count && uvAttr.getY(cols) === 0) cols++
          const rows = cols > 0 ? Math.floor(pos.count / cols) : 0
          expect(cols, `${label} cross-section columns`).toBeGreaterThanOrEqual(5)

          let foldedTris = 0
          const index = ribbon.getIndex()!
          for (let t = 0; t < index.count; t += 3) {
            const i0 = index.getX(t)
            const i1 = index.getX(t + 1)
            const i2 = index.getX(t + 2)
            const area = (
              (pos.getX(i1) - pos.getX(i0)) * (pos.getZ(i2) - pos.getZ(i0)) -
              (pos.getX(i2) - pos.getX(i0)) * (pos.getZ(i1) - pos.getZ(i0))
            ) * 0.5
            if (area > 0.02) foldedTris++
          }
          expect(foldedTris, `${label} folded miter triangles`).toBe(0)

          for (let row = 0; row < rows; row++) {
            const base = row * cols
            for (const [oCol, iCol] of [[0, 1], [cols - 1, cols - 2]] as const) {
              const oi = base + oCol
              const ii = base + iCol
              const ox = pos.getX(oi), oy = pos.getY(oi), oz = pos.getZ(oi)
              const ix = pos.getX(ii), iy = pos.getY(ii), iz = pos.getZ(ii)
              const og = ground.heightAt(ox, oz)
              const ig = ground.heightAt(ix, iz)
              const stillY = Math.max(stillAt(ox, oz), seatFn(ox, oz))
              if (stillY >= oy - 0.25 || oy <= sea + 0.05) continue

              // Outer skirt vertex strictly buried below terrain with edge = 0.
              expect(oy, `${label} row ${row} col ${oCol} outer skirt buried`).toBeLessThanOrEqual(og - 0.25)
              expect(edgeAttr.getX(oi), `${label} row ${row} col ${oCol} outer edge`).toBe(0)

              // Outer skirt edge stays tucked below terrain across intermediate samples too.
              if (row > 0) {
                const poi = oi - cols
                const px = pos.getX(poi), py = pos.getY(poi), pz = pos.getZ(poi)
                const prevStillY = Math.max(stillAt(px, pz), seatFn(px, pz))
                if (prevStillY < py - 0.25 && py > sea + 0.05) {
                  for (const t of [0.25, 0.5, 0.75]) {
                    const mx = px + (ox - px) * t
                    const my = py + (oy - py) * t
                    const mz = pz + (oz - pz) * t
                    expect(my, `${label} row ${row} col ${oCol} t=${t} tucked`).toBeLessThanOrEqual(ground.heightAt(mx, mz) + 0.05)
                  }
                }
              }

              // Inner edge never hovers above an uncontained low flank as a vertical wall.
              expect(iy, `${label} row ${row} col ${iCol} max drape`).toBeLessThanOrEqual(ig + RIVER_DRAPE_DEPTH + 1e-3)
              const innerStillY = Math.max(stillAt(ix, iz), seatFn(ix, iz))
              if (innerStillY < iy - 0.25 && og < iy - 0.25) {
                expect(iy - ig, `${label} row ${row} col ${iCol} conformed to low flank`).toBeLessThanOrEqual(0.35)
              }
            }
          }
        } finally {
          ribbon.dispose()
        }
      }
    }
    expect(totalRivers).toBeGreaterThanOrEqual(15)
  }, 120_000)

  it('keeps lavaSea and lavaRiver byte-identical in WGSL with +0 fragment textures/samplers', () => {
    const geo = new T.PlaneGeometry(4, 4, 2, 2)
    geo.rotateX(-Math.PI / 2)
    const n = geo.attributes.position.count
    geo.setAttribute('edge', new T.BufferAttribute(new Float32Array(n).fill(1e4), 1))
    geo.setAttribute('confluence', new T.BufferAttribute(new Float32Array(n * 2).fill(1), 2))

    const lavaSea = createLavaMaterial({ shoreline: true, far: true, clipmap: true })
    const lavaRiver = createLavaMaterial({ river: true, shoreline: true, confluence: true })
    const seaMesh = new T.Mesh(geo, lavaSea.material)
    const riverMesh = new T.Mesh(geo, lavaRiver.material)

    try {
      lavaSea.update(0.016, 0, 1, 1)
      lavaRiver.update(0.016, 0, 1, 1)

      const seaF16 = buildLavaStages(seaMesh, T.WGSLNodeBuilder, true)
      const riverF16 = buildLavaStages(riverMesh, T.WGSLNodeBuilder, true)
      const seaF32 = buildLavaStages(seaMesh, T.WGSLNodeBuilder, false)
      const riverGlsl = buildLavaStages(riverMesh, T.GLSLNodeBuilder, false)

      expect(shaderScopeErrors(seaF16.vertex, seaF16.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(riverF16.vertex, riverF16.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(seaF32.vertex, seaF32.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(riverGlsl.vertex, riverGlsl.fragment, 'glsl')).toEqual([])

      // Byte-identical unified WGSL -> zero extra WebGPU pipelines.
      expect(seaF16.vertex).toBe(riverF16.vertex)
      expect(seaF16.fragment).toBe(riverF16.fragment)

      // Zero extra fragment textures or samplers (only bedMap).
      const fragTextures = [...riverF16.fragment.matchAll(/var\s+\w+\s*:\s*(texture_[\w<>, ]+)/g)]
      const fragSamplers = [...riverF16.fragment.matchAll(/var\s+\w+\s*:\s*(sampler\b)/g)]
      expect(fragTextures.length).toBeLessThanOrEqual(1)
      expect(fragSamplers.length).toBeLessThanOrEqual(1)
    } finally {
      geo.dispose()
      lavaSea.material.dispose()
      lavaRiver.material.dispose()
    }
  })
})
