import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params, waterFallLook } from '../../shared/params'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import {
  buildFallSheet,
  createFallMaterial,
  drapedRivers,
  receivingWater,
  riverCrossing,
  riverPieces,
  seatLevel,
  stillOutletTrim,
  suppressFallRibbonSpans,
  waterRibbon,
  waterRiverLines,
} from '../../src/world/water/falls'
import { buildRiverSurface, buildStillSurface } from '../../src/world/water/surface'
import { shaderF16Enabled } from '../../src/core/shaderF16'
import { buildStages, countVertexBuffers, shaderScopeErrors, WEBGPU_MAX_VERTEX_BUFFERS } from '../lib/shaderScope'

const SAMPLER_WGSL = /\bsampler\b|\btexture_2d\b|\btexture_3d\b|\btexture_cube\b|\btexture_depth\b/g

afterEach(() => {
  params.set(waterFallLook.def.id, waterFallLook.def.default)
  params.set(shaderF16Enabled.def.id, shaderF16Enabled.def.default)
  applyPlanet('volcanic', 1)
})

function buildWorld(planet: 'archipelago' | 'alpine' | 'swamp', seed: number) {
  applyPlanet(planet, seed)
  const data = generateTerrain(seed, currentTerrainSettings())
  sealSeam(data)
  const ground = new HeightSampler(data)
  return { data, ground }
}

describe('#2094 universal single-surface waterfalls across Tropic, Alpine, and Mire', () => {
  it('suppresses draped river-ribbon triangles across every plunging fall span while preserving physics', () => {
    const cases: readonly ['archipelago' | 'alpine' | 'swamp', number][] = [
      ['archipelago', 585700],
      ['archipelago', 1],
      ['alpine', 7],
      ['swamp', 3],
    ]
    let totalSpans = 0
    for (const [planet, seed] of cases) {
      const { data, ground } = buildWorld(planet, seed)
      const sea = data.settings.dry ? -Infinity : 0
      const lines = waterRiverLines(data, ground, sea)!
      const waterAt = receivingWater(data.lava, sea)
      const poolAndSea = receivingWater({ lake: null, rivers: data.lava.rivers, pools: data.lava.pools }, sea)
      const v2 = !!data.settings.waterwaysV2

      for (let ri = 0; ri < data.lava.rivers.length; ri++) {
        const r = data.lava.rivers[ri]
        if (r.points.length < 2) continue
        const beforePhysics = lines[ri].map(p => ({ x: p.x, y: p.y, z: p.z }))
        const pieces = riverPieces(ground, r.points, r.width, r.overflow ? poolAndSea : waterAt, 9.81, 6, lines[ri], v2, !!r.cascade)
        expect(pieces.spans.length, `${planet} ${seed} river ${ri} spans match sheets`).toBe(pieces.sheets.length)
        if (!pieces.spans.length) continue
        totalSpans += pieces.spans.length

        const { riverLine, riverBlendAt, halfWidths } = waterRibbon(lines[ri])
        const suppressed = suppressFallRibbonSpans(riverLine, halfWidths, pieces.spans, Infinity)
        // Physical draped river line must stay bit-for-bit untouched for buoyancy and water FX.
        expect(lines[ri]).toEqual(beforePhysics)
        for (const span of pieces.spans) {
          const midX = (span.lip.x + span.foot.x) * 0.5
          const midZ = (span.lip.z + span.foot.z) * 0.5
          const bed = ground.heightAt(midX, midZ)
          const phys = lavaSurfaceAt(data.lava, midX, midZ, sea, lines, bed)
          expect(Number.isFinite(phys) || phys === -Infinity).toBe(true)
        }

        const ribbon = buildRiverSurface(ground, suppressed.riverLine, r.width + (v2 ? 2.5 : 1.5), () => 2, 1, {
          seat: seatLevel(r, riverBlendAt),
          minY: sea,
          alongSurface: true,
          bankTucked: v2,
          waterBanks: { cell: data.cell, carvedHead: r.headwater?.kind === 'cleft' },
          halfWidths: suppressed.halfWidths,
        })
        const pos = ribbon.getAttribute('position')
        const conf = ribbon.getAttribute('confluence')
        const idx = ribbon.getIndex()!

        // Strictly zero rendered triangles may have all three vertices faded out.
        for (let t = 0; t < idx.count; t += 3) {
          const a = idx.getX(t), b = idx.getX(t + 1), c = idx.getX(t + 2)
          const maxFade = Math.max(conf.getY(a), conf.getY(b), conf.getY(c))
          expect(maxFade, `${planet} ${seed} river ${ri} zero-fade triangle omitted`).toBeGreaterThan(1e-4)
        }

        // Verify that the interior of every plunging fall span has zero surviving ribbon triangles
        // overlapping behind the waterfall sheet.
        for (const span of pieces.spans) {
          const dx = span.foot.x - span.lip.x, dz = span.foot.z - span.lip.z
          const run = Math.hypot(dx, dz)
          const drop = span.lip.y - span.foot.y
          if (drop < 2.5 || run < 0.2) continue
          const dirX = dx / run, dirZ = dz / run
          let overlapping = 0
          let sampleDiag = ''
          for (let t = 0; t < idx.count; t += 3) {
            const a = idx.getX(t), b = idx.getX(t + 1), c = idx.getX(t + 2)
            const cx = (pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3
            const cy = (pos.getY(a) + pos.getY(b) + pos.getY(c)) / 3
            const cz = (pos.getZ(a) + pos.getZ(b) + pos.getZ(c)) / 3
            // Inside the middle 50% of the vertical drop and inside the waterfall width.
            if (cy > span.lip.y - drop * 0.28 || cy < span.foot.y + drop * 0.28) continue
            const rx = cx - span.lip.x, rz = cz - span.lip.z
            const along = rx * dirX + rz * dirZ
            const lat = Math.abs(-rx * dirZ + rz * dirX)
            if (along > -1 && along < run + 1 && lat < span.width * 0.5) {
              const avgFade = (conf.getY(a) + conf.getY(b) + conf.getY(c)) / 3
              if (avgFade > 0.05) {
                overlapping++
                if (!sampleDiag) {
                  sampleDiag = ` (lip=${span.lip.y.toFixed(2)} foot=${span.foot.y.toFixed(2)} run=${run.toFixed(2)} triY=${cy.toFixed(2)} along=${along.toFixed(2)} lat=${lat.toFixed(2)} fade=${avgFade.toFixed(3)})`
                }
              }
            }
          }
          expect(overlapping, `${planet} ${seed} river ${ri} ribbon overlap behind fall${sampleDiag}`).toBe(0)
        }

        ribbon.dispose()
        for (const s of pieces.sheets) s.dispose()
      }
    }
    expect(totalSpans).toBeGreaterThan(0)
  }, 120_000)

  it('trims shelf-pool and lake-outlet rims cleanly behind every spill crest with zero overhanging vertices', () => {
    const cases: readonly ['archipelago' | 'alpine' | 'swamp', number][] = [
      ['archipelago', 585700],
      ['archipelago', 1],
      ['alpine', 7],
      ['swamp', 3],
    ]
    let trimmedBodies = 0
    for (const [planet, seed] of cases) {
      const { data, ground } = buildWorld(planet, seed)
      const sea = data.settings.dry ? -Infinity : 0
      const lines = drapedRivers(data.lava, ground, sea, true)
      const crossing = riverCrossing(data.lava)
      const lip = (x: number, z: number) => !crossing(x, z)
      const bodies = data.lava.lake ? [data.lava.lake, ...data.lava.pools] : data.lava.pools

      for (const b of bodies) {
        if (b.surface <= sea + 0.02) continue
        const trim = stillOutletTrim(data.lava, lines, { x: b.x, y: b.surface, z: b.z, radius: b.radius })
        if (!trim) continue
        trimmedBodies++
        const disc = buildStillSurface(ground, b.x, b.surface, b.z, b.radius, 1, lip, false, sea, trim)
        const pos = disc.getAttribute('position')
        const conf = disc.getAttribute('confluence')
        const idx = disc.getIndex()!

        // Collect all rendered vertex indices referenced by surviving triangles.
        const rendered = new Set<number>()
        for (let t = 0; t < idx.count; t += 3) {
          const a = idx.getX(t), bIdx = idx.getX(t + 1), c = idx.getX(t + 2)
          expect(Math.max(conf.getY(a), conf.getY(bIdx), conf.getY(c))).toBeGreaterThan(1e-4)
          rendered.add(a); rendered.add(bIdx); rendered.add(c)
        }

        // Zero rendered vertices may protrude past any outlet spill crest in the outlet corridor.
        for (const vi of rendered) {
          const vx = pos.getX(vi), vy = pos.getY(vi), vz = pos.getZ(vi)
          expect(Number.isFinite(vx + vy + vz)).toBe(true)
          for (const o of trim.outlets) {
            const rx = vx - o.crestX, rz = vz - o.crestZ
            const s = rx * o.dirX + rz * o.dirZ
            const lat = Math.abs(-rx * o.dirZ + rz * o.dirX)
            if (lat <= o.halfWidth + 2.5) {
              expect(s, `${planet} ${seed} disc overhang past spill crest`).toBeLessThanOrEqual(0.05)
            }
          }
        }
        disc.dispose()
      }
    }
    expect(trimmedBodies).toBeGreaterThan(0)
  }, 120_000)

  it('builds tangent-continuous rounded crest rolls, tucks plunge feet below receiving water, and rejects shallow chutes', () => {
    const empty = { heightAt: () => -20 }
    const lip = { x: 0, y: 16, z: 0 }
    const foot = { x: 5, y: 2, z: 0 }
    const sheet = buildFallSheet(empty, lip, foot, 6, 9.81, 8, false, 1, Math.sin, {
      roundedCrest: true,
      inDirX: 1,
      inDirZ: 0,
      inSlope: 0,
      plungeTuck: 0.45,
    })!
    expect(sheet).not.toBeNull()
    const pos = sheet.getAttribute('position')
    const norm = sheet.getAttribute('normal')
    const flight = sheet.getAttribute('flight')

    // All vertex positions and normals are finite and valid.
    for (let i = 0; i < pos.count; i++) {
      expect(Number.isFinite(pos.getX(i) + pos.getY(i) + pos.getZ(i))).toBe(true)
      const nx = norm.getX(i), ny = norm.getY(i), nz = norm.getZ(i)
      expect(Number.isFinite(nx + ny + nz)).toBe(true)
      expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 3)
    }
    // Lead-in starts flush at lip.y (zero +0.04 step) with horizontal water normal (ny -> 1).
    expect(pos.getY(0)).toBeCloseTo(lip.y, 4)
    expect(norm.getY(0)).toBeGreaterThan(0.95)
    // Normals turn smoothly row-to-row across the crest roll (no sharp crease > 35 deg per step).
    for (let i = 2; i < norm.count; i += 2) {
      const dot = norm.getX(i - 2) * norm.getX(i) + norm.getY(i - 2) * norm.getY(i) + norm.getZ(i - 2) * norm.getZ(i)
      expect(dot).toBeGreaterThan(0.8)
    }
    // Plunge bottom tucks smoothly below foot.y (zero floating bottom edge).
    expect(pos.getY(pos.count - 1)).toBeLessThan(foot.y)
    expect(pos.getY(pos.count - 1)).toBeCloseTo(foot.y - 0.45, 2)
    expect(flight.getX(0)).toBe(0)
    expect(flight.getX(flight.count - 1)).toBe(1)
    sheet.dispose()

    // Shallow non-plunging chute stays a single continuous ribbon (no separate overlay sheet).
    const shallow = buildFallSheet(empty, { x: 0, y: 10, z: 0 }, { x: 8, y: 6, z: 0 }, 6, 9.81, 8)
    expect(shallow).toBeNull()
  })

  it('compiles all 4 water.fallLook styles cleanly across WGSL f16/f32 and GLSL with zero added samplers and zero rebuilds on switch', () => {
    const g = buildFallSheet({ heightAt: () => -20 }, { x: 0, y: 14, z: 0 }, { x: 5, y: 0, z: 0 }, 6, 9.81, 8)!
    const mat = createFallMaterial()
    const baseMat = new THREE.MeshStandardNodeMaterial({ transparent: true, depthWrite: false })
    baseMat.userData.leanFog = 'fx'
    const mesh = new THREE.Mesh(g, mat)
    const baseMesh = new THREE.Mesh(g, baseMat)
    try {
      expect(waterFallLook.def.id).toBe('water.fallLook')
      expect(waterFallLook.def.min).toBe(0)
      expect(waterFallLook.def.max).toBe(3)
      expect(mat.userData.leanFog).toBe('fx')
      expect(mat.forceSinglePass).toBe(true)
      expect(countVertexBuffers(mesh).count).toBeLessThanOrEqual(WEBGPU_MAX_VERTEX_BUFFERS)

      // Switching water.fallLook across 0, 1, 2, 3 updates only uniform value (zero material version bumps).
      const startVersion = mat.version
      for (const look of [0, 1, 2, 3, 1]) {
        params.set(waterFallLook.def.id, look)
        expect(waterFallLook.value).toBe(look)
        expect(mat.version).toBe(startVersion)
      }

      for (const f16 of [true, false]) {
        params.set(shaderF16Enabled.def.id, f16)
        const wgsl = buildStages(mesh, THREE.WGSLNodeBuilder)
        const baseWgsl = buildStages(baseMesh, THREE.WGSLNodeBuilder)
        expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl')).toEqual([])
        expect((wgsl.fragment.match(SAMPLER_WGSL) ?? []).length).toBe((baseWgsl.fragment.match(SAMPLER_WGSL) ?? []).length)
      }
      params.set(shaderF16Enabled.def.id, false)
      const glsl = buildStages(mesh, THREE.GLSLNodeBuilder)
      expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])
    } finally {
      g.dispose()
      mat.dispose()
      baseMat.dispose()
    }
  })
})
