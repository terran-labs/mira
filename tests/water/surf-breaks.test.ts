/**
 * Phase 1 Archipelago Surf Breaks tests:
 *  - World-scoped params (`water.surfBreaks`, `water.surfHeight`) and Room replication
 *  - Deterministic Archipelago placement over deep channels, clear of spawn pads and shores
 *  - Exact CPU kinematics (`evalSurfField`, analytic derivatives, wrapping, shoaling, set envelope)
 *  - WGSL and GLSL `shaderScopeErrors` and shared water shader code
 *  - Wave-face physics for Rey (hoverboard), Hovercraft, and Cybertruck (Boat Mode)
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { positionWorld } from 'three/tsl'
import { params, worldGravity } from '../../shared/params'
import { PROTOCOL_VERSION } from '../../shared/protocol'
import {
  ARCHIPELAGO_LOOK,
  SURF_SHOAL_MAX,
  SURF_SHOAL_MIN,
  SURF_WAVELENGTH,
  evalSurfField,
  evalSurfVertexHeight,
  getActiveSurfBreaks,
  packSurfUniformFrame,
  placeSurfBreaks,
  setActiveSurfBreaks,
  surfMaxAmplitude,
  type SurfBreak,
  type SurfSample,
} from '../../shared/water/surfBreaks'
import { waterSurfBreaks, waterSurfHeight } from '../../shared/water/surfParams'
import { wrapDelta } from '../../shared/wrap'
import { Room, type Peer } from '../../server/room'
import { initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { createVehicle } from '../../src/vehicles'
import type { Cyber } from '../../src/vehicles/cyber/Cyber'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import type { Hovercraft } from '../../src/vehicles/Hovercraft'
import type { Rey } from '../../src/vehicles/rey/Rey'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { apronGeometry } from '../../src/world/terrain/volcanics'
import { drawnSeaHeight } from '../../src/world/water/drawnSurface'
import { liquidWaveOffset, liquidWaveSlope, liquidWaveSpeed } from '../../src/world/water/liquidWaves'
import { setWaterClock } from '../../src/world/water/seaWaves'
import { beyondSurfaceNode } from '../../src/world/water/sideOfSurface'
import { createWaterSurface } from '../../src/world/water/surface'
import { harness } from '../vehicles2/harness'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

beforeAll(initPhysics)

afterEach(() => {
  setActiveSurfBreaks([], 2048)
  setWaterClock(() => 0)
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

function fakePeer() {
  const sent: Array<Record<string, unknown>> = []
  const peer: Peer = {
    send(data) {
      if (typeof data === 'string') sent.push(JSON.parse(data) as Record<string, unknown>)
    },
    close() {},
  }
  return { peer, sent }
}

describe('surf break parameters and Room server replication', () => {
  it('registers world-scoped water.surfBreaks (betaDefault 1) and water.surfHeight and accepts Room updates', () => {
    expect(waterSurfBreaks.def.scope).toBe('world')
    expect(waterSurfBreaks.def.default).toBe(0)
    expect(waterSurfBreaks.def.betaDefault).toBe(1)
    expect(waterSurfHeight.def.scope).toBe('world')
    expect(waterSurfHeight.def.default).toBe(6.5)

    const room = new Room('surf-room', { channel: 'beta', now: () => 1000 })
    const host = fakePeer()
    const guest = fakePeer()
    room.connect(host.peer)
    room.receive(host.peer, JSON.stringify({
      type: 'hello', v: PROTOCOL_VERSION, name: 'Host',
      params: { 'water.surfBreaks': 1, 'water.surfHeight': 7.5 },
    }))
    room.connect(guest.peer)
    room.receive(guest.peer, JSON.stringify({
      type: 'hello', v: PROTOCOL_VERSION, name: 'Guest', largeWelcome: true, sparseWorld: true,
    }))

    const welcome = guest.sent.find((m) => m.type === 'welcome') as { params: Record<string, unknown> }
    expect(welcome.params['water.surfBreaks']).toBe(1)
    expect(welcome.params['water.surfHeight']).toBe(7.5)
    expect(room.snapshot().params['water.surfBreaks']).toBe(1)
    expect(room.snapshot().params['water.surfHeight']).toBe(7.5)
  })
})

describe('deterministic Archipelago surf break placement', () => {
  it('places 2 to 3 deep-water surf breaks per Archipelago seed, clear of islands and spawn pads', () => {
    const seeds = [1, 5, 11]
    for (const seed of seeds) {
      applyPlanet('archipelago', seed)
      const data = generateTerrain(seed, currentTerrainSettings())
      sealSeam(data)
      const sampler = new HeightSampler(data)
      const breaksA = placeSurfBreaks(data, 0)
      const breaksB = placeSurfBreaks(data, 0)

      expect(breaksA, `seed ${seed} determinism`).toEqual(breaksB)
      expect(breaksA.length, `seed ${seed} break count`).toBeGreaterThanOrEqual(2)
      expect(breaksA.length, `seed ${seed} break count`).toBeLessThanOrEqual(3)

      const pad0 = data.layout.spawns[0]
      const d0 = Math.hypot(
        wrapDelta(breaksA[0].cx, pad0.x, data.size),
        wrapDelta(breaksA[0].cz, pad0.z, data.size),
      )
      expect(d0, `seed ${seed} break 0 reach`).toBeLessThan(850)

      for (const b of breaksA) {
        expect(Math.hypot(b.ux, b.uz)).toBeCloseTo(1, 5)
        for (const sp of data.layout.spawns) {
          const ds = Math.hypot(wrapDelta(b.cx, sp.x, data.size), wrapDelta(b.cz, sp.z, data.size))
          expect(ds, `seed ${seed} spawn clearance`).toBeGreaterThanOrEqual(155)
        }
        // Sample grid inside full ellipse r <= 1.0: every point lies over deep seabed (depth >= 6 m).
        for (let ia = -4; ia <= 4; ia++) {
          for (let ic = -4; ic <= 4; ic++) {
            const na = ia / 4, nc = ic / 4
            if (na * na + nc * nc > 1.0) continue
            const along = na * b.rx, across = nc * b.rz
            const wx = b.cx + along * b.ux - across * b.uz
            const wz = b.cz + along * b.uz + across * b.ux
            const depth = -sampler.heightAt(wx, wz)
            expect(depth, `seed ${seed} deep channel check`).toBeGreaterThanOrEqual(5.8)
          }
        }
      }
    }
  }, 60_000)

  it('places zero surf breaks on non-Archipelago and dry worlds', () => {
    applyPlanet('alpine', 4)
    const alpineData = generateTerrain(4, currentTerrainSettings())
    expect(placeSurfBreaks(alpineData, 0)).toEqual([])

    applyPlanet('archipelago', 1)
    const drySettings = { ...currentTerrainSettings(), dry: 1 }
    const dryArch = generateTerrain(1, drySettings)
    expect(placeSurfBreaks(dryArch, 0)).toEqual([])

    for (const planet of ['alpine', 'volcanic', 'desert', 'ice', 'swamp', 'moon', 'ares'] as const) {
      applyPlanet(planet, 4)
      const settings = currentTerrainSettings()
      expect(settings.look).not.toBe(ARCHIPELAGO_LOOK)
      expect(placeSurfBreaks({ ...alpineData, settings }, 0)).toEqual([])
    }
  }, 30_000)
})

describe('surf break kinematics, wrapping, shoaling, and set envelope', () => {
  const sampleBreak: SurfBreak = {
    cx: 120,
    cz: -240,
    ux: Math.cos(0.45),
    uz: Math.sin(0.45),
    rx: 145,
    rz: 112,
    wavelength: SURF_WAVELENGTH,
    phase0: 0.9,
    groupPhase0: 1.25,
    heightScale: 1.0,
  }
  const tile = 2048

  it('matches finite-difference slopes and vertical speed, wraps seamlessly, and zeroes outside ellipse/shallows', () => {
    const out: SurfSample = { height: 0, dhdx: 0, dhdz: 0, dhdt: 0, crest: 0, foam: 0, weight: 0 }
    const eps = 1e-3
    const px = sampleBreak.cx + 22
    const pz = sampleBreak.cz - 15
    const t = 4.25
    const hVal = 6.5

    evalSurfField([sampleBreak], tile, px, pz, 24, t, 9.81, hVal, out)
    const sPx = { ...out }
    evalSurfField([sampleBreak], tile, px + eps, pz, 24, t, 9.81, hVal, out)
    const hXp = out.height
    evalSurfField([sampleBreak], tile, px - eps, pz, 24, t, 9.81, hVal, out)
    const hXm = out.height
    evalSurfField([sampleBreak], tile, px, pz + eps, 24, t, 9.81, hVal, out)
    const hZp = out.height
    evalSurfField([sampleBreak], tile, px, pz - eps, 24, t, 9.81, hVal, out)
    const hZm = out.height
    evalSurfField([sampleBreak], tile, px, pz, 24, t + eps, 9.81, hVal, out)
    const hTp = out.height
    evalSurfField([sampleBreak], tile, px, pz, 24, t - eps, 9.81, hVal, out)
    const hTm = out.height

    expect(sPx.dhdx).toBeCloseTo((hXp - hXm) / (2 * eps), 4)
    expect(sPx.dhdz).toBeCloseTo((hZp - hZm) / (2 * eps), 4)
    expect(sPx.dhdt).toBeCloseTo((hTp - hTm) / (2 * eps), 4)

    // Seamless torus periodicity across +/- tile.
    evalSurfField([sampleBreak], tile, px + tile, pz - tile * 2, 24, t, 9.81, hVal, out)
    expect(out.height).toBeCloseTo(sPx.height, 9)
    expect(out.dhdx).toBeCloseTo(sPx.dhdx, 9)
    expect(out.dhdz).toBeCloseTo(sPx.dhdz, 9)
    expect(out.dhdt).toBeCloseTo(sPx.dhdt, 9)

    // Strictly zero outside ellipse and in shallow surf shoaling guard.
    evalSurfField([sampleBreak], tile, sampleBreak.cx + 300, sampleBreak.cz, 24, t, 9.81, hVal, out)
    expect(out.height).toBe(0)
    expect(out.foam).toBe(0)
    evalSurfField([sampleBreak], tile, px, pz, SURF_SHOAL_MIN, t, 9.81, hVal, out)
    expect(out.height).toBe(0)

    // Vertex twin matches evalSurfField when clipmap resolution resolves 50 m wavelength.
    const vh = evalSurfVertexHeight([sampleBreak], tile, px, pz, 24, t, 9.81, hVal, 0.5)
    expect(vh).toBeCloseTo(sPx.height, 10)
  })

  it('produces steeper asymmetric front walls than back slopes and alternates pumping sets with calmer lulls', () => {
    const out: SurfSample = { height: 0, dhdx: 0, dhdz: 0, dhdt: 0, crest: 0, foam: 0, weight: 0 }
    // Orient break directly along -Z so travelling front faces face toward -Z.
    const brk: SurfBreak = {
      cx: 0, cz: 0, ux: 0, uz: -1, rx: 180, rz: 140,
      wavelength: SURF_WAVELENGTH, phase0: 0, groupPhase0: Math.PI * 0.5, heightScale: 1,
    }
    let minH = Infinity
    let maxH = -Infinity
    let maxFrontSlope = 0
    let maxBackSlope = 0
    for (let i = 0; i < 400; i++) {
      const z = -25 + (i / 400) * SURF_WAVELENGTH
      evalSurfField([brk], tile, 0, z, 24, 0, 9.81, 6.5, out)
      if (out.height < minH) minH = out.height
      if (out.height > maxH) maxH = out.height
      // Along +u (-Z), front wall falls toward -Z => dh/dz > 0 (dH/dAlong < 0).
      const dH_dAlong = -out.dhdz
      if (dH_dAlong < 0 && -dH_dAlong > maxFrontSlope) maxFrontSlope = -dH_dAlong
      if (dH_dAlong > 0 && dH_dAlong > maxBackSlope) maxBackSlope = dH_dAlong
    }
    const frontDeg = (Math.atan(maxFrontSlope) * 180) / Math.PI
    const backDeg = (Math.atan(maxBackSlope) * 180) / Math.PI
    expect(maxH).toBeGreaterThan(Math.abs(minH))
    expect(maxH - minH).toBeGreaterThan(5.8)
    expect(frontDeg).toBeGreaterThanOrEqual(24)
    expect(frontDeg).toBeGreaterThan(backDeg + 3)

    // Group modulation produces high sets (~1.0) and calmer lulls (~0.40) over time.
    const periodGroup = (6 * 2 * Math.PI) / Math.sqrt(9.81 * (2 * Math.PI / SURF_WAVELENGTH))
    let peakSetH = 0
    let lullMaxH = 0
    for (let step = 0; step < 240; step++) {
      const t = (step / 240) * periodGroup
      let cycleMax = 0
      for (let z = -25; z <= 25; z += 1) {
        evalSurfField([brk], tile, 0, z, 24, t, 9.81, 6.5, out)
        if (Math.abs(out.height) > cycleMax) cycleMax = Math.abs(out.height)
      }
      if (cycleMax > peakSetH) peakSetH = cycleMax
    }
    for (let step = 0; step < 60; step++) {
      const t = (periodGroup * 0.5) + ((step - 30) / 60) * 5.6
      for (let z = -25; z <= 25; z += 1) {
        evalSurfField([brk], tile, 0, z, 24, t, 9.81, 6.5, out)
        if (Math.abs(out.height) > lullMaxH) lullMaxH = Math.abs(out.height)
      }
    }
    expect(peakSetH).toBeGreaterThan(lullMaxH * 1.4)
  })

  it('gates liquidWaveOffset, liquidWaveSlope, packSurfUniformFrame, and surfMaxAmplitude cleanly on water.surfBreaks', () => {
    const brk: SurfBreak = {
      cx: 0, cz: 0, ux: 0, uz: -1, rx: 150, rz: 120,
      wavelength: SURF_WAVELENGTH, phase0: 1.4, groupPhase0: 1.5, heightScale: 1,
    }
    setActiveSurfBreaks([brk], 2048)
    setWaterClock(() => 0)
    const body = { kind: 'sea' as const, liquid: 'water' as const, frozen: false }

    params.set('water.waveHeight', 0)
    params.set('water.surfBreaks', 0)
    expect(liquidWaveOffset(body, 0, 0, 20)).toBe(0)
    expect(liquidWaveSpeed(body, 0, 0, 20)).toBe(0)
    expect(liquidWaveSlope(body, 0, 0, 20)).toEqual({ sx: 0, sz: 0 })
    expect(surfMaxAmplitude()).toBe(0)

    params.set('water.surfBreaks', 1)
    expect(surfMaxAmplitude()).toBeGreaterThan(3.5)
    expect(Math.abs(liquidWaveOffset(body, 0, 0, 20))).toBeGreaterThan(2.0)

    const geom = [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()]
    const dir = [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()]
    const phase = [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()]
    const world = new THREE.Vector4()
    expect(packSurfUniformFrame(0, 9.81, false, false, geom, dir, phase, world, 1)).toBe(1)
    expect(phase[0].z).toBeCloseTo(6.5 / 2.141795, 4)
    expect(packSurfUniformFrame(0, 9.81, false, false, geom, dir, phase, world, 0)).toBe(0)
    expect(phase[0].z).toBe(0)
  })
})

describe('WGSL and GLSL water shaders', () => {
  it('shares sea and river shader code without sharing their captured bindings', () => {
    const sea = createWaterSurface('sea')
    const river = createWaterSurface('river')
    const ground = { size: 200, heightAt: () => -20 }
    const geo = apronGeometry(ground, 100)
    const seaMesh = new THREE.Mesh(geo, sea.material)
    const riverMesh = new THREE.Mesh(geo, river.material)

    const splitMat = new THREE.MeshBasicNodeMaterial({ transparent: true })
    const wNode = beyondSurfaceNode(positionWorld)
    const dNode = drawnSeaHeight(positionWorld.xz)
    splitMat.opacityNode = wNode.mul(0.5).add(dNode.mul(0.01)).clamp(0, 1)
    const boxGeo = new THREE.BoxGeometry(2, 2, 2)
    const splitMesh = new THREE.Mesh(boxGeo, splitMat)

    try {
      // The apron has the inland layout. The node builder must still bind each material’s mode
      // and wave state separately, or the WebGL 2 river can disappear into the seabed.
      expect(sea.material.customProgramCacheKey()).not.toBe(river.material.customProgramCacheKey())
      const seaWgsl = buildStages(seaMesh, THREE.WGSLNodeBuilder)
      const riverWgsl = buildStages(riverMesh, THREE.WGSLNodeBuilder)
      expect(shaderScopeErrors(seaWgsl.vertex, seaWgsl.fragment, 'wgsl'), 'Sea WGSL').toEqual([])
      expect(seaWgsl.vertex).toBe(riverWgsl.vertex)
      expect(seaWgsl.fragment).toBe(riverWgsl.fragment)

      const seaGlsl = buildStages(seaMesh, THREE.GLSLNodeBuilder)
      const riverGlsl = buildStages(riverMesh, THREE.GLSLNodeBuilder)
      expect(shaderScopeErrors(seaGlsl.vertex, seaGlsl.fragment, 'glsl'), 'Sea GLSL').toEqual([])
      expect(seaGlsl.vertex).toBe(riverGlsl.vertex)
      expect(seaGlsl.fragment).toBe(riverGlsl.fragment)

      for (const [lang, Builder] of [['wgsl', THREE.WGSLNodeBuilder], ['glsl', THREE.GLSLNodeBuilder]] as const) {
        const st = buildStages(splitMesh, Builder)
        expect(shaderScopeErrors(st.vertex, st.fragment, lang), `Split/Drawn (${lang})`).toEqual([])
      }
    } finally {
      geo.dispose()
      boxGeo.dispose()
      splitMat.dispose()
      sea.material.dispose()
      river.material.dispose()
    }
  }, 60_000)

  it('keeps shared renderGroup bindings on beyondSurfaceNode visible to all shader stages', () => {
    const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    Object.assign(renderer, { _bindings: undefined })
    Object.assign(renderer.backend, { renderer })
    renderer.hasFeature = () => false
    ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), sky = new THREE.HemisphereLight()
    const geo = new THREE.BoxGeometry(2, 2, 2)
    const mat = new THREE.MeshBasicNodeMaterial({ transparent: true })
    mat.opacityNode = beyondSurfaceNode(positionWorld)
    const mesh = new THREE.Mesh(geo, mat)
    scene.add(mesh, sky)
    try {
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
      expect(renderGroupBindings).toBeDefined()
      expect(renderGroupBindings!.bindings).toHaveLength(1)
      for (const binding of renderGroupBindings!.bindings) {
        expect(binding.visibility).toBe(7)
      }
    } finally {
      scene.remove(mesh, sky)
      geo.dispose()
      mat.dispose()
    }
  })
})

function setupSurfTestTerrain(brk: SurfBreak, baseSea = 12) {
  let simT = 0
  const sScratch: SurfSample = { height: 0, dhdx: 0, dhdz: 0, dhdt: 0, crest: 0, foam: 0, weight: 0 }
  const h = harness(9.81, false)
  h.terrain.heightAt = () => -20
  h.terrain.liquidKindAt = () => 'water'
  h.terrain.liquidHeightAt = (x: number, z: number) => {
    evalSurfField([brk], 2048, x, z, 32, simT, 9.81, 6.5, sScratch)
    return baseSea + sScratch.height
  }
  h.terrain.liquidVerticalSpeedAt = (x: number, z: number) => {
    evalSurfField([brk], 2048, x, z, 32, simT, 9.81, 6.5, sScratch)
    return sScratch.dhdt
  }
  h.terrain.liquidNormalAt = (x: number, z: number, out: THREE.Vector3) => {
    evalSurfField([brk], 2048, x, z, 32, simT, 9.81, 6.5, sScratch)
    return out.set(-sScratch.dhdx, 1, -sScratch.dhdz).normalize()
  }
  const input = new Input(new EventTarget() as unknown as Window)
  ;(h.game as unknown as { input: Input; time: number }).input = input
  ;(h.game as unknown as { time: number }).time = 0
  return {
    h,
    input,
    get t() { return simT },
    step(v: { fixedUpdate(dt: number): void; postPhysics(dt: number): void }, n = 1) {
      for (let i = 0; i < n; i++) {
        v.fixedUpdate(0.02)
        h.world.step()
        v.postPhysics(0.02)
        simT += 0.02
        ;(h.game as unknown as { time: number }).time = simT
      }
    },
  }
}

describe('vehicle wave-face surf physics (Rey, Hovercraft, Cybertruck)', () => {
  const waveBreak: SurfBreak = {
    cx: 0, cz: -40, ux: 0, uz: -1, rx: 320, rz: 260,
    wavelength: SURF_WAVELENGTH, phase0: 1.65, groupPhase0: Math.PI * 0.5, heightScale: 1.0,
  }

  it('Rey hoverboard paddles into a travelling surf wave, tilts into the slope, accelerates past paddle speed, and gets lip-ollie boost', () => {
    const sim = setupSurfTestTerrain(waveBreak, 12)
    // Start slightly ahead of crest peak (facing -Z) with hoverboard engaged.
    const surf0 = sim.h.terrain.liquidHeightAt!(0, -6)
    const rey = createVehicle(sim.h.game, sim.h.terrain, 'rey', new THREE.Vector3(0, surf0 + 1.8, -6), 0) as Rey
    rey.isLocal = true
    sim.input.state.special = true
    try {
      // Paddle into the set wave with W for 1.6 s, then release throttle to surf purely on wave-face gravity.
      sim.input.state.y = 1
      sim.step(rey, 80)
      sim.input.state.y = 0
      let maxSpeed = 0
      let minUpY = 1
      for (let i = 0; i < 160; i++) {
        sim.step(rey, 1)
        const v = rey.body.linvel()
        const sp = Math.hypot(v.x, v.z)
        if (sp > maxSpeed) maxSpeed = sp
        const q = rey.body.rotation()
        const upY = 1 - 2 * (q.x * q.x + q.z * q.z)
        if (upY < minUpY) minUpY = upY
        expect(Number.isFinite(v.x + v.y + v.z)).toBe(true)
      }
      expect(maxSpeed).toBeGreaterThan(11.5)
      expect(minUpY).toBeGreaterThan(0.75)

      // Lip-ollie comparison: jumping on rising steep wave lip clears higher delta-vy than calm flat pool.
      const flatSim = setupSurfTestTerrain({ ...waveBreak, heightScale: 0 }, 12)
      const rFlat = createVehicle(flatSim.h.game, flatSim.h.terrain, 'rey', new THREE.Vector3(0, 13.8, 0), 0) as Rey
      rFlat.isLocal = true
      flatSim.input.state.special = true
      flatSim.step(rFlat, 40)
      const yFlat0 = rFlat.body.translation().y
      flatSim.input.state.brakes = true
      flatSim.step(rFlat, 15)
      const flatGain = rFlat.body.translation().y - yFlat0
      rFlat.dispose()
      flatSim.h.world.free()

      const lipSim = setupSurfTestTerrain(waveBreak, 12)
      // At z = 3.2 m with phase0 = 1.65, theta = -2*pi/50 * 3.2 + 1.65 ≈ 1.25 (steeply rising / cresting face).
      const lipY = lipSim.h.terrain.liquidHeightAt!(0, 3.2)
      const rLip = createVehicle(lipSim.h.game, lipSim.h.terrain, 'rey', new THREE.Vector3(0, lipY + 1.6, 3.2), 0) as Rey
      rLip.isLocal = true
      lipSim.input.state.special = true
      lipSim.step(rLip, 4)
      const yLip0 = rLip.body.translation().y
      lipSim.input.state.brakes = true
      lipSim.step(rLip, 15)
      const lipGain = rLip.body.translation().y - yLip0
      expect(lipGain).toBeGreaterThan(flatGain)
      rLip.dispose()
      lipSim.h.world.free()
    } finally {
      rey.dispose()
      sim.h.world.free()
    }
  }, 30_000)

  it('Hovercraft follows tilted wave normals cleanly down 6.5 m faces without catapulting or capsizing', () => {
    const sim = setupSurfTestTerrain(waveBreak, 12)
    const surf0 = sim.h.terrain.liquidHeightAt!(0, -4)
    const hc = createVehicle(sim.h.game, sim.h.terrain, 'hovercraft', new THREE.Vector3(0, surf0 + 1.6, -4), 0) as Hovercraft
    hc.isLocal = true
    try {
      sim.step(hc, 30)
      sim.input.state.y = 0.35
      let maxClearance = 0
      let minUpY = 1
      for (let i = 0; i < 300; i++) {
        sim.step(hc, 1)
        const p = hc.body.translation()
        const v = hc.body.linvel()
        const wSurf = sim.h.terrain.liquidHeightAt!(p.x, p.z)
        expect([p.x, p.y, p.z, v.x, v.y, v.z].every(Number.isFinite)).toBe(true)
        maxClearance = Math.max(maxClearance, p.y - wSurf)
        const q = hc.body.rotation()
        const upY = 1 - 2 * (q.x * q.x + q.z * q.z)
        if (upY < minUpY) minUpY = upY
      }
      expect(maxClearance).toBeLessThan(8.5)
      expect(minUpY).toBeGreaterThan(0.7)
    } finally {
      hc.dispose()
      sim.h.world.free()
    }
  }, 30_000)

  it('Cybertruck Boat Mode catches steep wave faces with horizontal buoyancy push and resists pearling', () => {
    const calmSim = setupSurfTestTerrain({ ...waveBreak, heightScale: 0 }, 12)
    const calmCyber = createVehicle(calmSim.h.game, calmSim.h.terrain, 'cyber', new THREE.Vector3(0, 12.08, -48), 0, CYBER_CONFIG.standard) as Cyber
    calmCyber.isLocal = true
    let calmSustainedMax = 0
    try {
      calmCyber.body.setLinvel({ x: 0, y: 0, z: -7 }, true)
      calmSim.input.state.y = 1.0
      for (let i = 0; i < 240; i++) {
        calmSim.step(calmCyber, 1)
        const v = calmCyber.body.linvel()
        if (i >= 45 && -v.z > calmSustainedMax) calmSustainedMax = -v.z
      }
    } finally {
      calmCyber.dispose()
      calmSim.h.world.free()
    }

    const sim = setupSurfTestTerrain(waveBreak, 12)
    // Start on the steep front wall of the peak set wave at z = -48 (heading -Z with paddle-in speed).
    const surf0 = sim.h.terrain.liquidHeightAt!(0, -48)
    const cyber = createVehicle(sim.h.game, sim.h.terrain, 'cyber', new THREE.Vector3(0, surf0 + 0.08, -48), 0, CYBER_CONFIG.standard) as Cyber
    cyber.isLocal = true
    try {
      cyber.body.setLinvel({ x: 0, y: 0, z: -7 }, true)
      sim.input.state.y = 1.0
      let maxFwdSpeed = 0
      let minUpY = 1
      for (let i = 0; i < 240; i++) {
        sim.step(cyber, 1)
        const p = cyber.body.translation()
        const v = cyber.body.linvel()
        expect([p.x, p.y, p.z, v.x, v.y, v.z].every(Number.isFinite)).toBe(true)
        if (-v.z > maxFwdSpeed) maxFwdSpeed = -v.z
        const q = cyber.body.rotation()
        const upY = 1 - 2 * (q.x * q.x + q.z * q.z)
        if (upY < minUpY) minUpY = upY
      }
      expect(maxFwdSpeed).toBeGreaterThan(calmSustainedMax + 3.0)
      expect(maxFwdSpeed).toBeGreaterThan(10.0)
      expect(minUpY).toBeGreaterThan(0.65)
    } finally {
      cyber.dispose()
      sim.h.world.free()
    }
  }, 30_000)
})
