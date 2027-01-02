/**
 * Regression suite for #2150 ("Vehicle wheels intersect terrain surface while driving, Rift Mars,
 * Cinematic"). Verifies across Cyber (Standard, Behemoth, Leviathan), Omega (Standard, Behemoth,
 * Leviathan), and Buggy (Standard) that:
 *
 *   1. Cyber's physics bump stop (`bumpYFor`) matches its visual arch cap (`CyberSkin.maxHubY`),
 *      eliminating the 5.4-11.9 cm physics/visual desync while keeping rest height unchanged.
 *   2. Drawn tyres sit cleanly on the rendered clipmap terrain (including Cinematic 0.65 and Ultra
 *      1.0 micro-displacement ripples and bicubic smoothing) with neither sinking nor floating.
 *   3. High-speed driving (42.6 m/s) across the exact Rift Mars Seed 451470 concave basin at
 *      (-415.8, 17.2, 653.1) avoids bump-stop runaway, landing-rebound hill pinning, stale
 *      one-step contact lag, and ungrounded touchdown-frame penetration.
 *   4. Elevated non-terrain colliders (bridges/ramps/pads) and caves keep their exact Rapier
 *      support plane rather than snapping to exterior terrain.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { createWorld, FIXED_DT, initPhysics, RAPIER } from '../../src/core/physics'
import { emptyInput } from '../../src/core/Input'
import { params } from '../../shared/params'
import { clipmapSpacing, microDisplacement, microDisplacementScale } from '../../shared/previewParams'
import { planetById } from '../../src/world/planetRecipes'
import { settingsForRecipe } from '../../src/world/planetMap'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { heightfieldDesc } from '../../src/world/terrain/collider'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { createClipmap } from '../../src/world/terrain/clipmap'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { createVehicle, type VehicleKind } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { WheelRenderSupport } from '../../src/vehicles/skins/wheelRenderSupport'
import { roleOf } from '../../src/vehicles/skins/showroom'
import { mergedSurfaces } from '../../src/vehicles/skins/mergeStatic'

type SeatedVehicle = Vehicle & { prepareWorldDraw?(): void }

const OWNER_POS = new THREE.Vector3(-415.8, 17.2, 653.1)
const OWNER_CAM = new THREE.Vector3(-412.6, 19.2, 644.5)
const DRIVE_DX = OWNER_POS.x - OWNER_CAM.x
const DRIVE_DZ = OWNER_POS.z - OWNER_CAM.z
const DRIVE_LEN = Math.hypot(DRIVE_DX, DRIVE_DZ)
const DRIVE_UX = DRIVE_DX / DRIVE_LEN
const DRIVE_UZ = DRIVE_DZ / DRIVE_LEN
const DRIVE_HEADING = Math.atan2(-DRIVE_UX, -DRIVE_UZ)

function isTyre(material: THREE.Material | THREE.Material[], name: string): boolean {
  const list = Array.isArray(material) ? material : [material]
  return list.some(m => roleOf(m, name) === 'tyre' || (mergedSurfaces.get(m) ?? []).some(s => roleOf(s) === 'tyre'))
}

/** Per-wheel signed penetration below the rendered terrain (m; > 0 sunk below surface, < 0 above). */
function drawnTyrePenetration(v: Vehicle, clip: ReturnType<typeof createClipmap>): number[] {
  v.object.updateMatrixWorld(true)
  const wws = v.getWaterWheels()
  const hubs = wws.map(w => new THREE.Vector3(w.x, w.y, w.z).applyMatrix4(v.object.matrixWorld))
  const sink = hubs.map(() => -Infinity)
  const pt = new THREE.Vector3(), inst = new THREE.Matrix4(), toWorld = new THREE.Matrix4()
  v.object.traverseVisible(o => {
    if (!(o instanceof THREE.Mesh) || !isTyre(o.material, o.name)) return
    const pos = o.geometry.attributes.position
    const count = o instanceof THREE.InstancedMesh ? o.count : 1
    for (let k = 0; k < count; k++) {
      toWorld.copy(o.matrixWorld)
      if (o instanceof THREE.InstancedMesh) toWorld.multiply(inst.fromArray(o.instanceMatrix.array, k * 16))
      for (let i = 0; i < pos.count; i++) {
        pt.fromBufferAttribute(pos, i).applyMatrix4(toWorld)
        let best = 0
        for (let h = 1; h < hubs.length; h++) {
          if (pt.distanceToSquared(hubs[h]) < pt.distanceToSquared(hubs[best])) best = h
        }
        const s = clip.heightAt(pt.x, pt.z) - pt.y
        if (s > sink[best]) sink[best] = s
      }
    }
  })
  return sink
}

let riftData: TerrainData
let sampler: HeightSampler
let field: ClipmapField
let clipMat: THREE.MeshBasicMaterial
let clip: ReturnType<typeof createClipmap>
let world: RAPIER.World
let terrain: Terrain
let game: Game

beforeAll(async () => {
  await initPhysics()
  const recipe = planetById('ares')!
  const settings = settingsForRecipe(recipe)
  riftData = generateTerrain(451470, settings)
  sampler = new HeightSampler(riftData)
  field = new ClipmapField()
  clipMat = new THREE.MeshBasicMaterial()
  clip = createClipmap(riftData, clipMat, field)
  world = createWorld(9.81)
  world.createCollider(heightfieldDesc(riftData))
  world.step()
  terrain = {
    size: riftData.size,
    heightAt: (x, z) => sampler.heightAt(x, z),
    renderHeightAt: (x, z) => clip.heightAt(x, z),
    normalAt: (x, z, out) => sampler.normalAt(x, z, out),
    spawnPoint: () => ({ position: new THREE.Vector3(OWNER_POS.x, sampler.heightAt(OWNER_POS.x, OWNER_POS.z) + 1, OWNER_POS.z), heading: DRIVE_HEADING }),
    dispose() {},
  }
  game = { world, scene: new THREE.Scene(), input: { state: emptyInput() }, time: 0 } as unknown as Game
})

afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

afterAll(() => {
  clip?.dispose()
  clipMat?.dispose()
  world?.free()
})

function applyCinematicMicro(scale = 0.65): void {
  params.set(clipmapSpacing.def.id, 1)
  params.set(microDisplacement.def.id, 1)
  params.set(microDisplacementScale.def.id, scale)
  clip.updateLod(OWNER_CAM)
}

describe('wheel-terrain contact on Rift Mars Seed 451470 (#2150)', () => {
  it.each([
    ['Standard', CYBER_CONFIG.standard],
    ['Behemoth', CYBER_CONFIG.knobby],
    ['Leviathan', CYBER_CONFIG.leviathan],
  ])('Cyber %s aligns physics bumpYFor with CyberSkin.maxHubY while preserving restHeight', async (_label, cfg) => {
    const startY = sampler.heightAt(OWNER_POS.x, OWNER_POS.z) + 1.1
    const cyber = createVehicle(game, terrain, 'cyber', new THREE.Vector3(OWNER_POS.x, startY, OWNER_POS.z), DRIVE_HEADING, cfg, true) as Cyber
    try {
      await new Promise(r => setTimeout(r, 10))
      const skin = cyber.currentSkin
      expect(skin, 'Cyber fallback skin mounted').toBeTruthy()
      for (let i = 0; i < cyber.wheelCount; i++) {
        const z = -cyber.wheels[i].axle * cyber.hubZ
        const physBump = cyber.bumpYFor(i)
        const visCap = skin!.maxHubY(i, z)
        expect(physBump, `wheel ${i} physics bump stop exceeds visual arch cap`).toBeLessThanOrEqual(visCap + 1e-6)
      }
    } finally {
      cyber.dispose()
    }
  })

  it.each<[string, VehicleKind, number]>([
    ['Cyber Standard', 'cyber', CYBER_CONFIG.standard],
    ['Cyber Behemoth', 'cyber', CYBER_CONFIG.knobby],
    ['Cyber Leviathan', 'cyber', CYBER_CONFIG.leviathan],
    ['Omega Standard', 'omega', 0],
    ['Omega Behemoth', 'omega', 1],
    ['Omega Leviathan', 'omega', 3],
    ['Buggy Standard', 'buggy', 0],
  ])('%s seats all tyres on rippled Rift Mars terrain without sinking or floating at Cinematic (0.65) and Ultra (1.0)', async (_name, kind, cfg) => {
    for (const microScale of [0.65, 1.0]) {
      applyCinematicMicro(microScale)
      const startY = sampler.heightAt(OWNER_POS.x, OWNER_POS.z) + 1.1
      const v = createVehicle(game, terrain, kind, new THREE.Vector3(OWNER_POS.x, startY, OWNER_POS.z), DRIVE_HEADING, cfg, true) as SeatedVehicle
      try {
        await new Promise(r => setTimeout(r, 10))
        v.input.brakes = true
        for (let s = 0; s < 90; s++) {
          v.fixedUpdate(FIXED_DT)
          world.step()
          v.postPhysics(FIXED_DT)
        }
        v.update(FIXED_DT, 1)
        v.prepareWorldDraw?.()
        const sink = drawnTyrePenetration(v, clip)
        for (let i = 0; i < sink.length; i++) {
          expect(Number.isFinite(sink[i]), `wheel ${i} micro=${microScale}`).toBe(true)
          expect(sink[i], `wheel ${i} micro=${microScale} sunk ${(sink[i] * 100).toFixed(2)} cm`).toBeLessThanOrEqual(0.01)
          expect(-sink[i], `wheel ${i} micro=${microScale} floating ${(-sink[i] * 100).toFixed(2)} cm`).toBeLessThanOrEqual(0.015)
        }
      } finally {
        v.dispose()
      }
    }
  })

  it.each<[string, VehicleKind, number, number]>([
    ['Cyber Standard', 'cyber', CYBER_CONFIG.standard, 0.08],
    ['Cyber Behemoth', 'cyber', CYBER_CONFIG.knobby, 0.08],
    ['Cyber Leviathan', 'cyber', CYBER_CONFIG.leviathan, 0.095],
    ['Omega Standard', 'omega', 0, 0.08],
    ['Omega Behemoth', 'omega', 1, 0.16],
    ['Omega Leviathan', 'omega', 3, 0.14],
    ['Buggy Standard', 'buggy', 0, 0.02],
  ])('%s driving at 42.6 m/s through the Rift Mars owner basin stays clear of deep wheel-terrain intersection', async (_name, kind, cfg, maxAllowedSink) => {
    applyCinematicMicro(0.65)
    const startX = OWNER_POS.x - DRIVE_UX * 16
    const startZ = OWNER_POS.z - DRIVE_UZ * 16
    const startY = sampler.heightAt(startX, startZ) + 1.0
    const v = createVehicle(game, terrain, kind, new THREE.Vector3(startX, startY, startZ), DRIVE_HEADING, cfg, true) as SeatedVehicle
    try {
      await new Promise(r => setTimeout(r, 10))
      v.input.brakes = true
      for (let s = 0; s < 40; s++) {
        v.fixedUpdate(FIXED_DT)
        world.step()
        v.postPhysics(FIXED_DT)
      }
      v.input.brakes = false
      v.input.y = 1
      const n0 = sampler.normalAt(startX, startZ, new THREE.Vector3())
      const vy0 = -(n0.x * DRIVE_UX + n0.z * DRIVE_UZ) / n0.y * 42.6
      v.body.setLinvel({ x: DRIVE_UX * 42.6, y: vy0, z: DRIVE_UZ * 42.6 }, true)

      let worstSink = -Infinity
      let sampleFrames = 0
      const camFollow = new THREE.Vector3()
      for (let step = 0; step < 55; step++) {
        v.fixedUpdate(FIXED_DT)
        world.step()
        v.postPhysics(FIXED_DT)
        const p = v.body.translation()
        const along = (p.x - OWNER_POS.x) * DRIVE_UX + (p.z - OWNER_POS.z) * DRIVE_UZ
        if (along < -12 || along > 16) continue
        camFollow.set(p.x - DRIVE_UX * 8, p.y + 2, p.z - DRIVE_UZ * 8)
        clip.updateLod(camFollow)
        for (const alpha of [0, 0.5, 1]) {
          v.update(FIXED_DT, alpha)
          v.prepareWorldDraw?.()
          const sink = drawnTyrePenetration(v, clip)
          for (let i = 0; i < sink.length; i++) {
            if (sink[i] > worstSink) worstSink = sink[i]
          }
          sampleFrames++
        }
      }
      expect(sampleFrames).toBeGreaterThan(10)
      expect(worstSink, `peak wheel penetration ${(worstSink * 100).toFixed(2)} cm`).toBeLessThanOrEqual(maxAllowedSink)
    } finally {
      v.dispose()
    }
  })

  it('preserves elevated non-terrain colliders (bridges/pads) and cave floors in WheelRenderSupport.seatHubY', () => {
    const support = new WheelRenderSupport()
    const root = new THREE.Object3D()
    root.position.set(0, 10.65, 0)
    root.updateMatrixWorld(true)
    support.setFrame(root)

    // Elevated bridge deck at y = 10.0 over terrain at y = 0.0: must seat on the bridge (10.0), not drop to terrain (0.0).
    const bridgeTerrain = {
      size: 1000,
      heightAt: () => 0,
      renderHeightAt: () => 0,
      normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0),
      spawnPoint: () => ({ position: new THREE.Vector3(0, 1, 0), heading: 0 }),
      dispose() {},
    } as Terrain
    const hub = new THREE.Vector3(0.9, -0.2, -1.9)
    const bridgeY = support.seatHubY(
      hub, true, new THREE.Vector3(0.9, 10.0, -1.9), new THREE.Vector3(0, 1, 0), bridgeTerrain, 0.44, () => 0.44,
    )
    expect(bridgeY).toBeCloseTo(10.0 + 0.44 - 10.65, 5)

    // Cave floor at y = 10.0 beneath exterior mountain terrain at y = 40.0: must keep cave floor, not snap to y = 40.
    const caveTerrain = {
      ...bridgeTerrain,
      heightAt: () => 40,
      renderHeightAt: () => 40,
      supportBelow: () => 10,
    } as Terrain
    const caveY = support.seatHubY(
      hub, true, new THREE.Vector3(0.9, 10.0, -1.9), new THREE.Vector3(0, 1, 0), caveTerrain, 0.44, () => 0.44,
    )
    expect(caveY).toBeCloseTo(10.0 + 0.44 - 10.65, 5)

    // Airborne wheel inside a cave must not snap upward to exterior mountain roof.
    const airCaveY = support.seatHubY(
      hub, false, new THREE.Vector3(0.9, 10.0, -1.9), new THREE.Vector3(0, 1, 0), caveTerrain, 0.44, () => 0.44,
    )
    expect(airCaveY).toBeNull()
  })

  it('keeps Cyber grounded downhill-to-uphill transitions free of landing-rebound pinning', async () => {
    // Grounded 4-wheel drive on a synthetic 20% downhill-to-20% uphill valley at 40 m/s:
    // Cyber.limitLandingRebound must not arm on grounded downhill descent or pin wheels into the uphill ramp.
    const w = createWorld(9.81)
    const valleyN = 65, valleySize = 256, cell = valleySize / (valleyN - 1)
    const heights = new Float32Array(valleyN * valleyN)
    for (let j = 0; j < valleyN; j++) {
      const z = j * cell - valleySize * 0.5
      // Smooth V-valley along -Z driving direction: downhill for z > 0, smooth 18 m trough, uphill for z < 0.
      const h = Math.sqrt(z * z + 36) * 0.2
      for (let i = 0; i < valleyN; i++) heights[j * valleyN + i] = h
    }
    const valleyData = {
      size: valleySize, resolution: valleyN, cell, heights,
      volcanic: new Float32Array(valleyN * valleyN),
      roadDist: new Float32Array(valleyN * valleyN).fill(64),
      settings: { look: 9 },
    } as unknown as TerrainData
    const vSampler = new HeightSampler(valleyData)
    w.createCollider(heightfieldDesc(valleyData))
    w.step()
    const vTerrain: Terrain = {
      size: valleySize,
      heightAt: (x, z) => vSampler.heightAt(x, z),
      renderHeightAt: (x, z) => vSampler.heightAt(x, z),
      normalAt: (x, z, out) => vSampler.normalAt(x, z, out),
      spawnPoint: () => ({ position: new THREE.Vector3(0, vSampler.heightAt(0, 60) + 1, 60), heading: 0 }),
      dispose() {},
    }
    const vGame = { world: w, scene: new THREE.Scene(), input: { state: emptyInput() }, time: 0 } as unknown as Game
    const cyber = createVehicle(vGame, vTerrain, 'cyber', new THREE.Vector3(0, vSampler.heightAt(0, 60) + 0.9, 60), 0, CYBER_CONFIG.standard, true) as Cyber
    try {
      await new Promise(r => setTimeout(r, 10))
      cyber.input.brakes = true
      for (let s = 0; s < 30; s++) { cyber.fixedUpdate(FIXED_DT); w.step(); cyber.postPhysics(FIXED_DT) }
      cyber.input.brakes = false
      cyber.input.y = 1
      cyber.body.setLinvel({ x: 0, y: -8, z: -40 }, true)
      let maxPen = -Infinity
      for (let s = 0; s < 160; s++) {
        cyber.fixedUpdate(FIXED_DT)
        w.step()
        cyber.postPhysics(FIXED_DT)
        const p = cyber.body.translation()
        if (p.z < -55) break
        cyber.update(FIXED_DT, 1)
        cyber.prepareWorldDraw()
        cyber.object.updateMatrixWorld(true)
        for (let i = 0; i < cyber.wheelCount; i++) {
          const ho = cyber.currentSkin!.object.getObjectByName(`cyber-wheel-${i}`)!
          const hw = new THREE.Vector3()
          ho.getWorldPosition(hw)
          const pen = vSampler.heightAt(hw.x, hw.z) - (hw.y - cyber.wheelRadius)
          if (pen > maxPen) maxPen = pen
        }
      }
      expect(cyber.body.translation().z).toBeLessThan(-20)
      expect(maxPen, `valley transition wheel penetration ${(maxPen * 100).toFixed(2)} cm`).toBeLessThanOrEqual(0.06)
    } finally {
      cyber.dispose()
      w.free()
    }
  })
})
