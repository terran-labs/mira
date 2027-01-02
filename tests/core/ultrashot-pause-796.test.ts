/**
 * #796 P0 invariants:
 *  1. Ultra Shot on Alpine rev-1 KTX2 PBR after a volcanic boot world (where `setLavaBanks()`
 *     latched true) never exceeds `GROUND_SAMPLED_TEXTURES` during the Cinematic -> Ultra
 *     quality bump or after restoring Cinematic with CSM's one-way 4-cascade latch.
 *  2. All wildlife (Sierra mule deer, small fauna, swimming beaver, beach space crabs, and
 *     whale sharks) stays strictly frozen (0.000 m displacement) while paused or across
 *     Ultra Shot multi-frame redraws, even as wall-clock `dayNow()` / `roomTime()` advances.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as T from 'three/webgpu'
import { texture } from 'three/tsl'
import { params } from '../../shared/params'
import { faunaDetail, faunaRange } from '../../shared/faunaParams'
import '../../src/world/terrain/settings'
import { presetFor, qualityLevel, qualityProfile, type QualityLevel } from '../../src/core/quality'
import {
  BASELINE_SAMPLED_TEXTURES, GROUND_SAMPLED_TEXTURES, GROUND_TEXTURES_BESIDE_CASCADES,
  LIVE_ONLY_TEXTURES, noteGrantedSampledTextures,
} from '../../src/core/textureBudget'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { createTerrainMaterial, type GroundNode } from '../../src/world/terrain/material'
import { terrainPbrRocks } from '../../src/world/terrain/pbrTerrainPacks'
import { createEnvironment } from '../../src/world/Environment'
import { createAlpineFauna } from '../../src/world/creatures/worldFauna'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { generateTerrain } from '../../src/world/terrain/generate'
import { defaultTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { SpaceCrabs } from '../../src/world/terrain/SpaceCrabs'
import { WhaleSharks } from '../../src/world/water/whaleSharks/WhaleSharks'
import { WhaleSharkClock } from '../../src/world/water/whaleSharks/pose'
import { planWorldWhaleSharks, whaleSharkOptions } from '../../src/world/water/whaleSharks/world'
import { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'

const savedParams = params.snapshot('all')

afterEach(() => {
  params.applySnapshot(savedParams)
  setDayClock(() => Date.now() / 1000)
  noteGrantedSampledTextures({ backend: { isWebGPUBackend: true, device: { limits: { maxSampledTexturesPerShaderStage: BASELINE_SAMPLED_TEXTURES } } } })
})

function buildFragmentTextures(mesh: T.Mesh, scene: T.Scene, camera: T.Camera): string[] {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  renderer.shadowMap.enabled = true
  mesh.receiveShadow = true
  scene.add(mesh)
  try {
    const lights = scene.children.filter(o => (o as T.Light).isLight) as T.Light[]
    const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as { scene: T.Scene; camera: T.Camera; lightsNode: unknown; build(): void; fragmentShader: string }
    b.scene = scene; b.camera = camera; b.lightsNode = new T.LightsNode().setLights(lights)
    b.build()
    return [...b.fragmentShader.matchAll(/var\s+\w+\s*:\s*(texture_[\w<>, ]+)/g)].map(m => m[1])
  } finally {
    scene.remove(mesh)
  }
}

describe('Ultra Shot ground survival and pause wildlife freeze (#796)', () => {
  it('keeps Alpine KTX2 PBR ground within the granted texture budget across Volcanic -> Alpine -> Ultra Shot -> Cinematic restore', () => {
    const coverage = new T.DataTexture(new Uint8Array(4), 1, 1)
    const coverShade = (at: GroundNode, col: GroundNode): GroundNode => col.mul(texture(coverage, at.xz).r)
    noteGrantedSampledTextures({
      backend: { isWebGPUBackend: true, device: { limits: { maxSampledTexturesPerShaderStage: GROUND_SAMPLED_TEXTURES } } },
    })

    const applyLevel = (level: QualityLevel) => {
      params.set(qualityProfile.def.id, 2)
      params.set(qualityLevel.def.id, level)
      for (const [id, v] of Object.entries(presetFor(level))) params.set(id, v)
    }

    applyLevel(4)
    params.set(terrainPbrRocks.def.id, 1)

    const scene = new T.Scene()
    const camera = new T.PerspectiveCamera()
    const env = createEnvironment(
      { scene, camera, renderer: {}, worldDrawDue: () => false } as unknown as Game,
      { size: 2048, heightAt: () => 0 } as unknown as Terrain,
    )
    const field = new ClipmapField()
    field.setMicroGain(1)
    const ground = createTerrainMaterial(field.nodes())
    const geo = new T.PlaneGeometry(4, 4, 2, 2)
    const n = geo.getAttribute('position').count
    geo.setAttribute('volcanic', new T.BufferAttribute(new Float32Array(n), 1))
    geo.setAttribute('road', new T.BufferAttribute(new Float32Array(n), 1))
    const mesh = new T.Mesh(geo, ground.material)

    try {
      // Simulate default Volcanic boot world latching lava banks before switching to Alpine rev-1.
      ground.setLook(0, true, true, 1e6)
      ground.setLavaBanks()
      ground.setRoads([], 2048, [{ x: 0, z: 0 }])
      ground.setCoverShade(coverShade)

      // Enter Alpine rev-1 (granitic relief 4, KTX2 PBR active).
      ground.setLook(2, false, false, 95, false, true, 4)
      ground.setZoneTop(550)

      // 1. Cinematic (gfx=4, 3 cascades) -> 2. Ultra Shot (gfx=5, 4 cascades) -> 3. Restore Cinematic (gfx=4, latched 4 cascades).
      for (const [stage, level] of [['pre-ultrashot gfx=4', 4], ['ultrashot gfx=5', 5], ['post-restore gfx=4', 4]] as const) {
        applyLevel(level)
        const texs = buildFragmentTextures(mesh, scene, camera)
        const arrays = texs.filter(t => t.includes('texture_2d_array')).length
        const beside = texs.filter(t => !t.startsWith('texture_depth')).length + LIVE_ONLY_TEXTURES
        const depth = texs.filter(t => t.startsWith('texture_depth')).length
        expect(arrays, `${stage}: Alpine PBR texture_2d_array bound`).toBe(1)
        expect(beside, `${stage}: beside-cascade textures must not leak lava banks`).toBeLessThanOrEqual(GROUND_TEXTURES_BESIDE_CASCADES)
        expect(beside + depth, `${stage}: total fragment textures within granted ${GROUND_SAMPLED_TEXTURES}`).toBeLessThanOrEqual(GROUND_SAMPLED_TEXTURES)
      }
    } finally {
      env.dispose?.()
      ground.dispose()
      geo.dispose()
      coverage.dispose()
    }
  })

  it('freezes Sierra deer, small fauna, and swimming beaver completely during pause and Ultra Shot redraws', () => {
    let wallClock = 1000.0
    setDayClock(() => wallClock)
    params.set(qualityProfile.def.id, 2)
    params.set(faunaRange.def.id, 1)
    params.set(faunaDetail.def.id, 1)

    const scene = new T.Scene()
    const camera = new T.PerspectiveCamera()
    camera.position.set(0, 2, 0)
    const fakeGame = { scene, camera, isPaused: false } as unknown as Game
    const flatLand = (x: number, z: number) => (Math.hypot(x - 18, z - 18) < 10 ? -2 : 0.6)
    // Live water waves advance on wall-clock time; paused redraws must not bob aquatic wildlife.
    const liveWaveWater = () => 0.08 * Math.sin(wallClock * 2.5)

    const fauna = createAlpineFauna(fakeGame, flatLand, liveWaveWater)
    try {
      // Advance live frames so every animal is initialized and actively moving along its round.
      for (let i = 1; i <= 30; i++) {
        wallClock += 0.1
        fauna.update(i * 0.1)
      }

      const wildlife = scene.getObjectByName('Sierra wildlife')!
      expect(wildlife).toBeTruthy()
      const names = [
        'Mule deer doe', 'Spotted fawn', 'Mule deer buck',
        'Cottontail', 'Young cottontail', 'Chipmunk', 'Beaver on the bank',
        'Swimming beaver', 'River otter', 'Young river otter',
        'Painted pond turtle', 'Pond turtle', 'Common loon',
      ]
      const snapshot = () => names.map((name) => {
        const obj = wildlife.getObjectByName(name)
        return obj ? {
          name,
          x: obj.position.x,
          y: obj.position.y,
          z: obj.position.z,
          ry: obj.rotation.y,
        } : null
      })

      // Pause and record exact coordinates.
      ;(fakeGame as { isPaused: boolean }).isPaused = true
      const before = snapshot()
      const present = before.filter(Boolean)
      expect(present.length).toBeGreaterThanOrEqual(7)

      // Simulate 6 Ultra Shot warmup / settle / restore redraws over 10 wall-clock seconds,
      // with Ultra Shot raising faunaRange and live water waves advancing on wall-clock time.
      params.set(faunaRange.def.id, 1.5)
      for (let frame = 0; frame < 6; frame++) {
        wallClock += 1.5
        camera.position.set(frame * 0.5, 2.2, frame * 0.3)
        // Both frozen-time (dt=0, real Game.ultrashot behavior) and paused non-zero time must stay frozen.
        fauna.update(3.0)
      }

      const after = snapshot()
      for (let i = 0; i < names.length; i++) {
        const a = before[i], b = after[i]
        if (!a || !b) continue
        const dist = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z)
        expect(dist, `${a.name} moved ${dist.toFixed(6)} m while paused`).toBe(0)
        expect(b.ry, `${a.name} rotated while paused`).toBe(a.ry)
      }

      // Unpausing after a 9-second pause catches up smoothly instead of teleporting in one frame.
      ;(fakeGame as { isPaused: boolean }).isPaused = false
      params.set(faunaRange.def.id, 1)
      wallClock += 0.016
      fauna.update(3.016)
      const resumed = snapshot()
      for (let i = 0; i < names.length; i++) {
        const a = after[i], b = resumed[i]
        if (!a || !b) continue
        const dist = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z)
        expect(dist, `${a.name} jumped ${dist.toFixed(3)} m on first resumed frame`).toBeLessThan(0.5)
      }
    } finally {
      fauna.dispose()
    }
  })

  it('freezes Three.js nodeFrame shader time during paused capture redraws and resets lastTime on resume', () => {
    const nodeFrame = {
      frameId: 10,
      time: 42.5,
      deltaTime: 0.016,
      lastTime: performance.now() - 5000,
      update() {
        this.frameId++
        const now = performance.now()
        this.deltaTime = (now - this.lastTime) / 1000
        this.lastTime = now
        this.time += this.deltaTime
      },
    }
    const animStop = vi.fn()
    const renderer = {
      _nodes: { nodeFrame },
      _animation: { stop: animStop },
      render: vi.fn(() => { nodeFrame.update() }),
      setAnimationLoop: vi.fn(),
    }
    const fakeGame = Object.assign(Object.create(Game.prototype), {
      paused: true,
      started: true,
      canvas: { style: { visibility: '' }, width: 1280, height: 720 },
      systems: [],
      renderer,
      scene: new T.Scene(),
      camera: new T.PerspectiveCamera(),
      postChain: null,
      framePacer: { reset: vi.fn() },
      frameBound: () => {},
    }) as unknown as {
      drawWorldCapture(draws: number): boolean
      resume(): void
    }

    const frameBefore = nodeFrame.frameId
    expect(fakeGame.drawWorldCapture(4)).toBe(true)
    expect(renderer.render).toHaveBeenCalledTimes(4)
    expect(animStop).toHaveBeenCalledOnce()
    expect(nodeFrame.frameId).toBeGreaterThan(frameBefore)
    expect(nodeFrame.time).toBe(42.5)
    expect(nodeFrame.deltaTime).toBe(0.016)

    // Resume resets nodeFrame.lastTime so the next live render does not inject paused wall time.
    const beforeResume = performance.now()
    nodeFrame.lastTime = beforeResume - 8000
    fakeGame.resume()
    const afterResume = performance.now()
    expect(nodeFrame.lastTime).toBeGreaterThanOrEqual(beforeResume)
    expect(nodeFrame.lastTime).toBeLessThanOrEqual(afterResume)
  })

  it('freezes SpaceCrabs and WhaleSharks completely when paused or stepped with zero dt', () => {
    const settings = { ...defaultTerrainSettings(), kind: 0, look: 3, seaKind: 1, dry: 0 }
    const data = generateTerrain(7, settings)
    const sampler = new HeightSampler(data)
    const scene = new T.Scene()
    const camera = new T.PerspectiveCamera()
    const fakeGame = { scene, camera, isPaused: false } as unknown as Game
    let roomClock = 120.0

    // SpaceCrabs
    const crabs = new SpaceCrabs(
      fakeGame,
      {
        data,
        size: data.size,
        heightAt: (x, z) => sampler.heightAt(x, z),
        normalAt: (x, z, out = new T.Vector3()) => { sampler.normalAt(x, z, out); return out },
      },
      { fillVehicles: () => {}, roomTime: () => roomClock },
    )
    try {
      if (crabs.crabs.length > 0) {
        const first = crabs.crabs[0]
        camera.position.set(first.x + 5, first.y + 2, first.z + 5)
        for (let i = 0; i < 10; i++) { roomClock += 0.05; crabs.update(0.05) }
        const snap = crabs.crabs.map(c => ({ x: c.x, y: c.y, z: c.z, yaw: c.yaw, phase: c.scuttlePhase }))
        ;(fakeGame as { isPaused: boolean }).isPaused = true
        roomClock += 15.0
        crabs.update(0.016)
        crabs.update(0)
        crabs.crabs.forEach((c, idx) => {
          expect(c.x).toBe(snap[idx].x)
          expect(c.y).toBe(snap[idx].y)
          expect(c.z).toBe(snap[idx].z)
          expect(c.yaw).toBe(snap[idx].yaw)
          expect(c.scuttlePhase).toBe(snap[idx].phase)
        })
      }
    } finally {
      crabs.dispose()
    }

    // WhaleSharkClock zero-dt guard + WhaleSharks pause guard
    const wsClock = new WhaleSharkClock()
    expect(wsClock.step(0.016, 100, false)).toBe(100)
    // Even if room time jumps past SNAP_GAP (20s), a zero-dt capture frame must never snap.
    expect(wsClock.step(0, 150, false)).toBe(100)

    ;(fakeGame as { isPaused: boolean }).isPaused = false
    const plan = planWorldWhaleSharks(data, { sea: 0, seaKind: 1, frozen: false }, whaleSharkOptions())
    let sharkRoom = 200.0
    const sharks = new WhaleSharks(scene, {
      plan: () => plan,
      roomTime: () => sharkRoom,
      eye: out => out.set(0, 0, 0),
      view: out => out.set(0, 0, 0),
      people: () => [],
      towed: () => false,
      game: fakeGame,
    }, null)
    try {
      sharks.update(0.016)
      const beforeT = sharks.clock.t
      const beforeAt = new Float32Array((sharks.meshes[0].geometry.getAttribute('sharkAt').array as Float32Array))
      ;(fakeGame as { isPaused: boolean }).isPaused = true
      sharkRoom += 35.0
      sharks.update(0.016)
      sharks.fixedUpdate(0.016)
      expect(sharks.clock.t).toBe(beforeT)
      expect(Array.from(sharks.meshes[0].geometry.getAttribute('sharkAt').array as Float32Array)).toEqual(Array.from(beforeAt))
    } finally {
      sharks.dispose()
    }
  })
})
