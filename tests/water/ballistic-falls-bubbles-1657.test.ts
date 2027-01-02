import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import {
  ballisticSheetHeight,
  ballisticSheetSpeed,
  ballisticSheetThickness,
  ballisticWidthFactor,
  buildFallSheet,
  createFallMaterial,
  drapedRivers,
  lipNotchProfile,
} from '../../src/world/water/falls'
import {
  BubbleField,
  type PlungePoolSite,
  UnderwaterBubbles,
  bubbleCapacity,
  bubblePlungeCapacity,
  capillarySpheroidAxes,
  plungeEntrainmentDepth,
  plungeImpactSpeed,
} from '../../src/world/water/bubbles'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { liquidFallSheetAtIceLine } from '../../src/world/terrain/alpineIce'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { trackedAcrossWater, unsortedTransparent, waterSortOf } from '../../src/world/water/acrossSurface'
import { buildRiverSurface } from '../../src/world/water/surface'
import { buildStages, countVertexBuffers, shaderScopeErrors, WEBGPU_MAX_VERTEX_BUFFERS } from '../lib/shaderScope'
import { params } from '../../shared/params'
import { shaderF16Enabled } from '../../src/core/shaderF16'

const SAMPLER_WGSL = /\bsampler\b|\btexture_2d\b|\btexture_3d\b|\btexture_cube\b|\btexture_depth\b/g

describe('#1657 Stage A ballistic waterfall sheet math and material', () => {
  it('accelerates monotonically and thins by exact volume conservation h(t) = v0 / v(t)', () => {
    const v0 = 3.2, g = 9.81
    let prevSpeed = 0
    let prevThin = 1.0001
    let prevY = 20.0001
    for (const age of [0, 0.15, 0.35, 0.7, 1.2, 1.8]) {
      const speed = ballisticSheetSpeed(v0, g, age)
      const thin = ballisticSheetThickness(v0, g, age)
      const y = ballisticSheetHeight(20, g, age)
      expect(Number.isFinite(speed) && speed > prevSpeed).toBe(true)
      expect(Number.isFinite(thin) && thin > 0 && thin <= 1 && thin < prevThin).toBe(true)
      expect(speed * thin).toBeCloseTo(v0, 6)
      expect(Number.isFinite(y) && y < prevY).toBe(true)
      prevSpeed = speed
      prevThin = thin
      prevY = y
    }
    expect(ballisticSheetThickness(v0, g, 0)).toBe(1)
  })

  it('keeps lip-notch discharge profile smooth, finite, bounded in [0, 1], and zero at banks', () => {
    expect(lipNotchProfile(0, 6)).toBe(0)
    expect(lipNotchProfile(1, 6)).toBe(0)
    expect(lipNotchProfile(NaN, 6)).toBe(0)
    let minInterior = 1, maxInterior = 0
    for (let i = 1; i < 40; i++) {
      const u = i / 40
      const v = lipNotchProfile(u, 6)
      expect(Number.isFinite(v) && v >= 0 && v <= 1).toBe(true)
      if (u > 0.2 && u < 0.8) {
        minInterior = Math.min(minInterior, v)
        maxInterior = Math.max(maxInterior, v)
      }
    }
    // Carved weir notches create genuine peaks and troughs across the lip interior.
    expect(maxInterior - minInterior).toBeGreaterThan(0.25)
  })

  it('attaches finite fallBallistics attributes, stays within bank envelope, and compiles with zero added samplers', () => {
    const g = buildFallSheet({ heightAt: () => -20 }, { x: 0, y: 14, z: 0 }, { x: 6, y: 0, z: 0 }, 5, 9.81, 8)!
    expect(g).not.toBeNull()
    const ball = g.getAttribute('fallBallistics')
    expect(ball).toBeDefined()
    expect(ball.itemSize).toBe(4)
    expect(ball.count).toBe(g.getAttribute('position').count)
    const duration = Math.sqrt(2 * 14 / 9.81)
    for (let i = 0; i < ball.count; i++) {
      expect(ball.getX(i)).toBeCloseTo(6 / duration, 4)
      expect(ball.getY(i)).toBeCloseTo(9.81, 4)
      expect(ball.getZ(i)).toBeCloseTo(duration, 4)
      expect(ball.getW(i)).toBeCloseTo(5, 4)
    }
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const wf = ballisticWidthFactor(6 / duration, 9.81, t * duration, duration, false)
      expect(wf).toBeGreaterThan(0.5)
      expect(wf).toBeLessThanOrEqual(1)
    }

    const mat = createFallMaterial()
    const baseMat = new THREE.MeshStandardNodeMaterial({ transparent: true, depthWrite: false })
    baseMat.userData.leanFog = 'fx'
    const mesh = new THREE.Mesh(g, mat)
    const baseMesh = new THREE.Mesh(g, baseMat)
    const prevF16 = shaderF16Enabled.value
    try {
      expect(mat.userData.leanFog).toBe('fx')
      expect(mat.forceSinglePass).toBe(true)
      expect(countVertexBuffers(mesh).count).toBeLessThanOrEqual(WEBGPU_MAX_VERTEX_BUFFERS)
      for (const f16 of [true, false]) {
        params.set(shaderF16Enabled.def.id, f16)
        const wgsl = buildStages(mesh, THREE.WGSLNodeBuilder)
        const baseWgsl = buildStages(baseMesh, THREE.WGSLNodeBuilder)
        expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl')).toEqual([])
        // Zero extra textures or samplers added beyond a plain leanFog='fx' standard material.
        expect((wgsl.fragment.match(SAMPLER_WGSL) ?? []).length).toBe((baseWgsl.fragment.match(SAMPLER_WGSL) ?? []).length)
      }
      params.set(shaderF16Enabled.def.id, false)
      const glsl = buildStages(mesh, THREE.GLSLNodeBuilder)
      expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])
    } finally {
      params.set(shaderF16Enabled.def.id, prevF16)
      g.dispose()
      mat.dispose()
      baseMat.dispose()
    }
  })
})

describe('#1657 Stage A plunge-pool bubble entrainment and capillary spheroids', () => {
  it('scales plunge impact speed and entrainment depth monotonically with drop height and respects pool floor', () => {
    expect(plungeImpactSpeed(12)).toBeGreaterThan(plungeImpactSpeed(3))
    const dLow = plungeEntrainmentDepth(3, 10)
    const dHigh = plungeEntrainmentDepth(18, 10)
    expect(dLow).toBeGreaterThan(0)
    expect(dHigh).toBeGreaterThan(dLow)
    expect(dHigh).toBeLessThan(10)
    // Clamps strictly above shallow beds and zeroes on dry ground.
    expect(plungeEntrainmentDepth(18, 1.0)).toBeLessThanOrEqual(0.85)
    expect(plungeEntrainmentDepth(18, 0.1)).toBe(0)
    expect(plungeEntrainmentDepth(NaN, NaN)).toBe(0)
  })

  it('produces bounded, finite, volume-conserving oblate capillary spheroids with damped wobble', () => {
    const tiny = capillarySpheroidAxes(0.012, 0.5, 0)
    expect(Math.abs(tiny.x - 1)).toBeLessThan(0.1)
    expect(Math.abs(tiny.y - 1)).toBeLessThan(0.1)

    let minY = Infinity, maxY = -Infinity
    let meanBigX = 0, meanBigY = 0
    const samples = 64
    for (let i = 0; i < samples; i++) {
      const a = capillarySpheroidAxes(0.065, i * 0.05, i * 0.7)
      expect(Number.isFinite(a.x) && Number.isFinite(a.y)).toBe(true)
      expect(a.x).toBeGreaterThanOrEqual(0.86)
      expect(a.x).toBeLessThanOrEqual(1.34)
      expect(a.y).toBeGreaterThanOrEqual(0.62)
      expect(a.y).toBeLessThanOrEqual(1.16)
      // Volume conservation sx^2 * sy ~= 1.
      expect(a.x * a.x * a.y).toBeCloseTo(1, 2)
      minY = Math.min(minY, a.y)
      maxY = Math.max(maxY, a.y)
      meanBigX += a.x
      meanBigY += a.y
    }
    // Larger bubbles are flattened oblate spheroids on average and visibly wobble.
    expect(meanBigX / samples).toBeGreaterThan(meanBigY / samples + 0.15)
    expect(maxY - minY).toBeGreaterThan(0.05)
  })

  it('entrains downward-plunging outward-scattering bubbles above the pool floor and preserves #736 water sort', () => {
    const water = { heightAt: () => -8, liquidKindAt: () => 'water' as const, liquidHeightAt: () => 0 }
    const field = new BubbleField()
    const eye = { x: 0, y: -2.5, z: 0 }
    field.step(0, eye, water, 112)
    field.emitPlunge(0, 0, 0, 14, 5, 1, 0, 24, water, 112)
    expect(field.particles.length).toBeGreaterThan(8)
    for (const p of field.particles) {
      expect(p.plunge).toBe(true)
      expect(p.vy).toBeLessThan(0)
      expect(p.y).toBeGreaterThan(-8)
      expect(p.y).toBeLessThan(0)
    }
    // Step forward: downward momentum carries plunge bubbles deeper and outward, never piercing bed at -8.
    const startAvgX = field.particles.reduce((s, p) => s + p.x, 0) / field.particles.length
    for (let i = 0; i < 12; i++) field.step(0.05, eye, water, 112)
    const plunge = field.particles.filter(p => p.plunge)
    expect(plunge.length).toBeGreaterThan(0)
    const afterAvgX = plunge.reduce((s, p) => s + p.x, 0) / plunge.length
    expect(afterAvgX).toBeGreaterThan(startAvgX)
    for (const p of plunge) expect(p.y).toBeGreaterThanOrEqual(-8)

    // UnderwaterBubbles compiles with 0 samplers, encodes vec4 capillary spheroid look, and keeps #736 water sort.
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(0, -2.5, 0)
    const terrain = { ...water, size: 100 }
    const bubbles = new UnderwaterBubbles(scene, terrain, camera)
    const prevF16 = shaderF16Enabled.value
    try {
      expect(trackedAcrossWater().get(bubbles.mesh)).toBe('below')
      expect(waterSortOf(bubbles.mesh)).toBe('tracked')
      expect(unsortedTransparent(scene)).toEqual([])
      // Initialize BubbleField's camera anchor before emitting plunge bubbles, matching live frame flow.
      bubbles.update(0, true, false, 0)
      bubbles.field.emitPlunge(0, 0, 0, 14, 5, 1, 0, 12, water, 112)
      bubbles.update(0.05, true, false, 0)
      const look = bubbles.mesh.geometry.getAttribute('bubbleLook')
      expect(look.itemSize).toBe(4)
      expect(bubbles.mesh.geometry.instanceCount).toBeGreaterThan(0)
      // At least one larger bubble exhibits oblate scaleX > scaleY.
      let foundOblate = false
      for (let i = 0; i < bubbles.mesh.geometry.instanceCount; i++) {
        const sx = look.getX(i), sy = look.getY(i), fade = look.getZ(i), glint = look.getW(i)
        expect(Number.isFinite(sx + sy + fade + glint)).toBe(true)
        expect(sx).toBeGreaterThan(0)
        expect(sy).toBeGreaterThan(0)
        expect(glint).toBeGreaterThanOrEqual(0)
        if (sx > sy * 1.02) foundOblate = true
      }
      expect(foundOblate).toBe(true)
      for (const f16 of [true, false]) {
        params.set(shaderF16Enabled.def.id, f16)
        const wgsl = buildStages(bubbles.mesh, THREE.WGSLNodeBuilder)
        expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl')).toEqual([])
        expect(wgsl.fragment.match(SAMPLER_WGSL) ?? []).toEqual([])
      }
    } finally {
      params.set(shaderF16Enabled.def.id, prevF16)
      bubbles.dispose()
      expect(trackedAcrossWater().has(bubbles.mesh)).toBe(false)
    }
  })

  it('finds plunge sites without resampling terrain on the first dive and resets plungeCarry on clear()', () => {
    try {
      for (const planet of ['alpine', 'archipelago'] as const) {
        applyPlanet(planet, 1)
        snapSeaLevel()
        const data = generateTerrain(1, currentTerrainSettings())
        const sampler = new HeightSampler(data)
        // Simulate world build pre-populating drapedRivers via HeightSampler (as volcanics.ts does).
        drapedRivers(data.lava, sampler, seaLevel(), !!data.settings.riverSeating)
        const scene = new THREE.Scene()
        const camera = new THREE.PerspectiveCamera()
        let heightQueries = 0
        const terrain = {
          heightAt: (x: number, z: number) => {
            heightQueries++
            return sampler.heightAt(x, z)
          },
          liquidKindAt: () => 'water' as const,
          liquidHeightAt: () => seaLevel(),
          size: data.size,
          data,
        }
        const bubbles = new UnderwaterBubbles(scene, terrain, camera)
        try {
          const internal = bubbles as unknown as { resolvePlungeSites(): PlungePoolSite[]; plungeCarry: number }
          const beforeDive = heightQueries
          const sites = internal.resolvePlungeSites()
          expect(sites.length, planet).toBeGreaterThan(0)
          // Rebuilding the cached river lines would sample the bed along every river.
          expect(heightQueries - beforeDive, planet).toBe(0)
          for (const { x, y, z } of sites) {
            expect([x, y, z].every(Number.isFinite), planet).toBe(true)
          }
          internal.plungeCarry = 3.7
          bubbles.clear()
          expect(internal.plungeCarry).toBe(0)
        } finally {
          bubbles.dispose()
        }
      }
    } finally {
      for (const p of params.all()) params.set(p.def.id, p.def.default)
      snapSeaLevel()
    }
  })

  it('caps plunge bubbles at <= 50% of capacity across 10 s at High without starving submerged vehicle trails', () => {
    const water = { heightAt: () => -10, liquidKindAt: () => 'water' as const, liquidHeightAt: () => 0 }
    const capacity = bubbleCapacity(2) // High = 240
    const maxPlunge = bubblePlungeCapacity(capacity) // 120
    expect(capacity).toBe(240)
    expect(maxPlunge).toBe(120)

    const field = new BubbleField()
    const eye = { x: 0, y: -3, z: 0 }
    field.step(0, eye, water, capacity)

    // Run two nearby waterfalls continuously for 10 full seconds (200 steps @ 0.05 s).
    for (let step = 0; step < 200; step++) {
      field.emitPlunge(0, 0, 0, 18, 6, 1, 0, 8, water, capacity)
      field.emitPlunge(4, 0, 3, 14, 5, 0, 1, 8, water, capacity)
      field.step(0.05, eye, water, capacity, true, false, 0, 64)
      let livePlunge = 0
      for (const p of field.particles) if (p.plunge) livePlunge++
      expect(livePlunge).toBeLessThanOrEqual(maxPlunge)
    }

    // Now drive a submerged vehicle beside the falls: it must receive and retain its full bubble trail.
    for (let step = 0; step < 20; step++) {
      field.emitPlunge(0, 0, 0, 18, 6, 1, 0, 8, water, capacity)
      field.emit(1, -3, 0, 6, 1.4, water, capacity, false, 1.25, true)
      field.step(0.05, eye, water, capacity, true, false, 0, 64)
    }
    const plungeCount = field.particles.filter(p => p.plunge).length
    const vehicleCount = field.particles.filter(p => p.vehicle).length
    expect(plungeCount).toBeGreaterThan(20)
    expect(plungeCount).toBeLessThanOrEqual(maxPlunge)
    expect(vehicleCount).toBeGreaterThanOrEqual(40)
  })

  it('remaps flight to [0, 1] on ice-line-clipped waterfall sheets and feathers steep cliffside river margins', () => {
    const full = buildFallSheet({ heightAt: () => -20 }, { x: 0, y: 20, z: 0 }, { x: 6, y: 0, z: 0 }, 5, 9.81, 8)!
    const clipped = liquidFallSheetAtIceLine(full, 10)!
    expect(clipped).not.toBeNull()
    expect(clipped).not.toBe(full)
    const flight = clipped.getAttribute('flight')
    const uv = clipped.getAttribute('uv')
    let minF = Infinity, maxF = -Infinity, minUvY = Infinity
    for (let i = 0; i < flight.count; i++) {
      minF = Math.min(minF, flight.getX(i))
      maxF = Math.max(maxF, flight.getX(i))
      minUvY = Math.min(minUvY, uv.getY(i))
    }
    expect(minF).toBeCloseTo(0, 5)
    expect(maxF).toBeCloseTo(1, 5)
    // Physical fall age uv.y remains preserved above 0 after clipping.
    expect(minUvY).toBeGreaterThan(1)
    clipped.dispose()
    full.dispose()

    // Steep cliffside waterBanks margin (slope = 2.89) at shallow clearance tapers smoothly instead of popping.
    const steepPoints = Array.from({ length: 6 }, (_, i) => ({ x: i * 1.5, y: 20 - i * 4.335, z: 0 }))
    const cliffGround = {
      heightAt: (x: number, z: number) => {
        const y = 20 - x * 2.89
        return Math.abs(z) > 2.0 ? y - 0.12 : y - 1.5
      },
    }
    const ribbon = buildRiverSurface(cliffGround, steepPoints, 10, () => 4, 1, {
      alongSurface: true,
      bankTucked: true,
      waterBanks: { cell: 4, carvedHead: false },
    })
    const pos = ribbon.getAttribute('position'), edge = ribbon.getAttribute('edge'), rUv = ribbon.getAttribute('uv')
    let shallowOuterCount = 0
    for (let i = 0; i < pos.count; i++) {
      const absU = Math.abs(rUv.getX(i))
      const depth = pos.getY(i) - cliffGround.heightAt(pos.getX(i), pos.getZ(i))
      if (absU > 3.5 && absU < 4.5 && depth > 0 && depth < 0.08) {
        expect(edge.getX(i)).toBeLessThan(0.05)
        shallowOuterCount++
      }
    }
    expect(shallowOuterCount).toBeGreaterThan(0)
    ribbon.dispose()

    // Ordinary rapids (slope = 0.6 <= 1.2) keep exact un-faded edge and position values bit-for-bit.
    const rapidPoints = Array.from({ length: 6 }, (_, i) => ({ x: i * 1.5, y: 20 - i * 0.9, z: 0 }))
    const rapidGround = {
      heightAt: (x: number, z: number) => {
        const y = 20 - x * 0.6
        return Math.abs(z) > 2.0 ? y - 0.12 : y - 1.5
      },
    }
    const rapidRibbon = buildRiverSurface(rapidGround, rapidPoints, 10, () => 4, 1, {
      alongSurface: true,
      bankTucked: true,
      waterBanks: { cell: 4, carvedHead: false },
    })
    const rp = rapidRibbon.getAttribute('position'), re = rapidRibbon.getAttribute('edge'), ruv = rapidRibbon.getAttribute('uv')
    const rSlope = rapidRibbon.getAttribute('slope')
    let checkedRapidOuter = 0
    for (let i = 0; i < rp.count; i++) {
      const absU = Math.abs(ruv.getX(i))
      const g = rapidGround.heightAt(rp.getX(i), rp.getZ(i))
      expect(rSlope.getX(i)).toBeCloseTo(0.6, 5)
      // Non-skirt outer wet column (absU = 3.75, half = 5, skirt = 1.25 -> un-faded edge = 5 - 3.75 = 1.25).
      if (absU > 3.5 && absU < 4.5 && rp.getY(i) > g) {
        expect(re.getX(i)).toBeCloseTo(5 - absU, 6)
        expect(rp.getY(i)).toBeGreaterThan(g)
        checkedRapidOuter++
      }
    }
    expect(checkedRapidOuter).toBeGreaterThan(0)
    rapidRibbon.dispose()
  })

  it('isolates plunge shading via signed fade and reuses nearbyPool without per-frame allocation', () => {
    const water = { heightAt: () => -10, liquidKindAt: () => 'water' as const, liquidHeightAt: () => 0 }
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(0, -2, 0)
    const stubData = { lava: { rivers: [{ points: [] }], pools: [], lake: null }, settings: { kind: 1, dry: 0 } }
    const bubbles = new UnderwaterBubbles(scene, { ...water, size: 100, data: stubData as never }, camera)
    try {
      bubbles.update(0, true, false, 0)
      bubbles.field.emit(0, -2, 0, 6, 0.4, water, 112, false, 1.25, true)
      bubbles.field.emitPlunge(0, 0, 0, 14, 5, 1, 0, 6, water, 112)
      bubbles.update(0.05, true, false, 0)
      const look = bubbles.mesh.geometry.getAttribute('bubbleLook')
      let negCount = 0, posCount = 0
      for (let i = 0; i < bubbles.mesh.geometry.instanceCount; i++) {
        const z = look.getZ(i)
        if (z < 0) negCount++
        else if (z > 0) posCount++
      }
      expect(negCount).toBeGreaterThan(0)
      expect(posCount).toBeGreaterThan(0)

      // Inject 3 synthetic plunge sites and verify nearbyPool slots are reused across repeated ticks.
      const internal = bubbles as unknown as {
        plungeSites: { x: number; y: number; z: number; height: number; width: number; dirX: number; dirZ: number }[]
        plungeSource: unknown
        nearbyPool: unknown[]
      }
      internal.plungeSites = [
        { x: 10, y: 0, z: 0, height: 10, width: 4, dirX: 1, dirZ: 0 },
        { x: 2, y: 0, z: 0, height: 12, width: 4, dirX: 1, dirZ: 0 },
        { x: 6, y: 0, z: 0, height: 8, width: 4, dirX: 1, dirZ: 0 },
      ]
      internal.plungeSource = stubData
      bubbles.plungePools(0.05)
      const slotRefs = internal.nearbyPool.slice()
      expect(slotRefs.length).toBe(3)
      for (let t = 0; t < 10; t++) bubbles.plungePools(0.05)
      expect(internal.nearbyPool.length).toBe(3)
      for (const s of internal.nearbyPool) expect(slotRefs).toContain(s)
    } finally {
      bubbles.dispose()
    }
  })
})
