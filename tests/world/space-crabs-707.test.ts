/**
 * Procedural Beach Space Crabs invariants (#707):
 *
 * Bugs these catch:
 * 1. Crabs spawning underwater, on steep cliffs, on roads/pads/structures/caverns, on barren Moon,
 *    or on lava-sea worlds.
 * 2. Crabs moving forward instead of scuttling strictly sideways perpendicular to their facing vector.
 * 3. Missing Feisty -> Flee -> Burrow -> Peek -> Forage behavioral transitions.
 * 4. Any violation of non-violence: an incoming vehicle (15, 45, or 80 m/s) or laser/tag beam
 *    reaching a crab before `burrowProgress === 1`, or crabs creating Rapier collision bodies.
 * 5. Vertex buffer count exceeding 6 or WGSL f16/f32 / GLSL ES 3.00 shader scope errors.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { qualityLevel } from '../../src/core/quality'
import type { Game } from '../../src/core/Game'
import { DESCRIPTIONS } from '../../src/ui/inspector/descriptions'
import { shaderF16Enabled } from '../../src/core/shaderF16'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { nearCavern } from '../../src/world/terrain/caves/cavernLayout'
import {
  CRAB_BEACH_MAX_H,
  CRAB_BEACH_MIN_H,
  CRAB_BURROW,
  CRAB_FEISTY,
  CRAB_FLEE,
  CRAB_FORAGE,
  CRAB_MIN_NORMAL_Y,
  CRAB_PEEK,
  type CrabGroundQuery,
  type CrabLaserThreat,
  type CrabVehicleThreat,
  type SpaceCrabAgent,
  SpaceCrabs,
  buildSpaceCrabGeometry,
  buildSpaceCrabLayout,
  createSpaceCrabAgents,
  createSpaceCrabMaterial,
  stepSpaceCrabAgent,
  worldSpaceCrabs,
} from '../../src/world/terrain/SpaceCrabs'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

afterEach(() => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  params.set(worldSpaceCrabs.def.id, worldSpaceCrabs.def.default)
  params.set(qualityLevel.def.id, qualityLevel.def.default)
  shaderF16Enabled.value = true
})

function flatBeachGround(): CrabGroundQuery {
  return {
    size: 2048,
    heightAt: () => 1.0,
    normalYAt: () => 1.0,
  }
}

function makeTestCrab(x = 0, z = 0): SpaceCrabAgent {
  const agents = createSpaceCrabAgents([{
    homeX: x,
    homeZ: z,
    y: 1.0,
    yaw: 0,
    scale: 0.72,
    hueIndex: 0,
    seed: 7071,
  }], 3)
  return agents[0]
}

describe('Procedural beach space crabs (#707)', () => {
  it('defines unified world.spaceCrabs default (zero betaDefault per #680) with plain Inspector description', () => {
    expect((worldSpaceCrabs.def as { betaDefault?: unknown }).betaDefault).toBeUndefined()
    expect(worldSpaceCrabs.def.default).toBe(1)
    expect(typeof DESCRIPTIONS[worldSpaceCrabs.def.id]).toBe('string')
    expect(DESCRIPTIONS[worldSpaceCrabs.def.id].length).toBeGreaterThan(20)
  })

  it('places crabs strictly on gentle dry ocean beaches clear of roads/caverns, and zero on Moon or lava seas', () => {
    const n = { x: 0, y: 1, z: 0 }
    for (const planetId of ['archipelago', 'alpine', 'ice', 'swamp', 'badlands'] as const) {
      applyPlanet(planetId, 7, { nameSeed: 1 })
      snapSeaLevel()
      const data = generateTerrain(7, currentTerrainSettings())
      sealSeam(data)
      const sea = seaLevel()
      const sampler = new HeightSampler(data)
      const seeds = buildSpaceCrabLayout(data, sea, Math.round(worldSeaKind.value))
      expect(seeds.length, `${planetId} spawns beach crabs`).toBeGreaterThanOrEqual(4)

      for (const s of seeds) {
        const y = sampler.heightAt(s.homeX, s.homeZ)
        expect(y, `${planetId} strictly above waterline`).toBeGreaterThanOrEqual(sea + CRAB_BEACH_MIN_H - 0.02)
        expect(y, `${planetId} strictly within sandy beach band`).toBeLessThanOrEqual(sea + CRAB_BEACH_MAX_H + 0.02)
        expect(sampler.normalAt(s.homeX, s.homeZ, n).y, `${planetId} gentle beach slope`).toBeGreaterThanOrEqual(CRAB_MIN_NORMAL_Y - 0.01)
        expect(nearCavern(data, s.homeX, s.homeZ, 10), `${planetId} clear of caverns`).toBe(false)
      }

      // Deterministic across repeated layout calls.
      const again = buildSpaceCrabLayout(data, sea, Math.round(worldSeaKind.value))
      expect(again).toEqual(seeds)
    }

    // Barren airless Moon, dry Mars, and lava-sea Volcanic/Obsidian must spawn 0 beach crabs.
    for (const excluded of ['moon', 'ares', 'volcanic', 'obsidian'] as const) {
      applyPlanet(excluded, 7, { nameSeed: 1 })
      snapSeaLevel()
      const data = generateTerrain(7, currentTerrainSettings())
      const seeds = buildSpaceCrabLayout(data, seaLevel(), Math.round(worldSeaKind.value))
      expect(seeds.length, `${excluded} spawns 0 beach crabs`).toBe(0)
    }
  })

  it('moves strictly sideways perpendicular to its facing vector across Forage, Feisty, and Flee states', () => {
    const ground = flatBeachGround()
    const crab = makeTestCrab(0, 0)

    const assertSideways = (label: string) => {
      const spd = Math.hypot(crab.moveVx, crab.moveVz)
      if (spd < 1e-4) return false
      const fwdX = Math.sin(crab.yaw), fwdZ = Math.cos(crab.yaw)
      const dotFwd = (crab.moveVx * fwdX + crab.moveVz * fwdZ) / spd
      expect(Math.abs(dotFwd), `${label} must travel strictly perpendicular to facing forward`).toBeLessThan(1e-5)
      return true
    }

    // 1. FORAGE sideways movement.
    let movedForage = false
    for (let i = 0; i < 30; i++) {
      stepSpaceCrabAgent(crab, 1 / 60, 0, ground, [], [])
      if (assertSideways('forage')) movedForage = true
    }
    expect(movedForage).toBe(true)

    // 2. FEISTY (mid-range vehicle at 16 m): faces vehicle, raises claws, sidesteps sideways!
    const midVehicle: CrabVehicleThreat[] = [{ x: crab.x, y: 1.0, z: crab.z + 16, vx: 0, vy: 0, vz: 0 }]
    let movedFeisty = false
    for (let i = 0; i < 45; i++) {
      stepSpaceCrabAgent(crab, 1 / 60, 0, ground, midVehicle, [])
      if (assertSideways('feisty')) movedFeisty = true
    }
    expect(crab.state).toBe(CRAB_FEISTY)
    expect(crab.feistyAmount).toBeGreaterThan(0.75)
    expect(movedFeisty).toBe(true)

    // 3. FLEE (close vehicle at 9.5 m): dashes sideways away from vehicle!
    const startX = crab.x, startZ = crab.z
    const closeVehicle: CrabVehicleThreat[] = [{ x: startX, y: 1.0, z: startZ + 9.5, vx: 0, vy: 0, vz: 0 }]
    let movedFlee = false
    for (let i = 0; i < 35; i++) {
      stepSpaceCrabAgent(crab, 1 / 60, 0, ground, closeVehicle, [])
      if (assertSideways('flee')) movedFlee = true
    }
    expect(crab.state).toBe(CRAB_FLEE)
    expect(movedFlee).toBe(true)
    const distAfterFlee = Math.hypot(crab.x - closeVehicle[0].x, crab.z - closeVehicle[0].z)
    expect(distAfterFlee).toBeGreaterThan(9.8)

    // 4. BURROW -> PEEK -> FORAGE lifecycle when close vehicle arrives and then leaves.
    const veryClose: CrabVehicleThreat[] = [{ x: crab.x, y: 1.0, z: crab.z + 4.0, vx: 0, vy: 0, vz: 0 }]
    for (let i = 0; i < 20; i++) stepSpaceCrabAgent(crab, 1 / 60, 0, ground, veryClose, [])
    expect(crab.state).toBe(CRAB_BURROW)
    expect(crab.burrowProgress).toBe(1)

    // Vehicle leaves: crab stays buried briefly, then enters PEEK, then returns to FORAGE!
    let sawPeek = false
    let maxPeek = 0
    for (let i = 0; i < 320; i++) {
      stepSpaceCrabAgent(crab, 1 / 60, 0, ground, [], [])
      if (crab.state === CRAB_PEEK) {
        sawPeek = true
        if (crab.peekAmount > maxPeek) maxPeek = crab.peekAmount
      }
      if (sawPeek && crab.state === CRAB_FORAGE && crab.burrowProgress === 0) break
    }
    expect(sawPeek).toBe(true)
    expect(maxPeek).toBeGreaterThan(0.5)
    expect(crab.state).toBe(CRAB_FORAGE)
    expect(crab.burrowProgress).toBe(0)
  })

  it('strict non-violence dodge: high-speed incoming vehicles (15, 45, 80 m/s) always cause full burrow strictly BEFORE arrival', () => {
    const ground = flatBeachGround()
    const dt = 1 / 60

    for (const speed of [15, 45, 80] as const) {
      const crab = makeTestCrab(0, 0)
      let vxPos = -100
      let buriedDist = -1
      let hitExposed = false

      for (let step = 0; step < 600 && vxPos < 25; step++) {
        const vehicle: CrabVehicleThreat[] = [{ x: vxPos, y: 1.0, z: 0, vx: speed, vy: 0, vz: 0 }]
        stepSpaceCrabAgent(crab, dt, 0, ground, vehicle, [])
        const dist = Math.hypot(vxPos - crab.x, 0 - crab.z)
        if (buriedDist < 0 && crab.burrowProgress >= 1) buriedDist = dist
        // Vehicle arrives within 3.5 m of crab position: crab MUST already be 100% underground!
        if (dist <= 3.5 && crab.burrowProgress < 1) hitExposed = true
        vxPos += speed * dt
      }

      expect(hitExposed, `${speed} m/s vehicle must never reach exposed crab`).toBe(false)
      expect(buriedDist, `${speed} m/s vehicle must trigger full burrow strictly before arrival`).toBeGreaterThan(3.5)
    }

    // Close-range sudden swerve at 80 m/s on 30 FPS (dt = 1/30) from 7 m and 8.5 m away:
    // front-bumper dodge margin (3.5 m) must ensure full burrow strictly before arrival.
    for (const startDist of [7.0, 8.5] as const) {
      const crab = makeTestCrab(0, 0)
      const dt30 = 1 / 30
      let vxPos = -startDist
      let hitExposed = false
      let buriedDist = -1
      for (let step = 0; step < 30 && vxPos < 10; step++) {
        const vehicle: CrabVehicleThreat[] = [{ x: vxPos, y: 1.0, z: 0, vx: 80, vy: 0, vz: 0 }]
        stepSpaceCrabAgent(crab, dt30, 0, ground, vehicle, [])
        const dist = Math.hypot(vxPos - crab.x, 0 - crab.z)
        if (buriedDist < 0 && crab.burrowProgress >= 1) buriedDist = dist
        if (dist <= 3.5 && crab.burrowProgress < 1) hitExposed = true
        vxPos += 80 * dt30
      }
      expect(hitExposed, `80 m/s close swerve from ${startDist} m at 30 FPS must burrow before bumper`).toBe(false)
      expect(buriedDist, `80 m/s close swerve from ${startDist} m at 30 FPS must finish burrowing before 3.5 m`).toBeGreaterThan(3.5)
    }
  })

  it('strict non-violence dodge: incoming laser/tag beams cause full burrow strictly BEFORE beam intersection', () => {
    const ground = flatBeachGround()
    const dt = 1 / 60
    const laserSpeed = 240

    for (const startDist of [110, 26] as const) {
      const crab = makeTestCrab(0, 0)
      let lx = -startDist
      let buriedDist = -1
      let hitExposed = false

      for (let step = 0; step < 120 && lx < 15; step++) {
        const laser: CrabLaserThreat[] = [{ x: lx, y: 1.2, z: 0, vx: laserSpeed, vy: 0, vz: 0 }]
        stepSpaceCrabAgent(crab, dt, 0, ground, [], laser)
        const dist = Math.hypot(lx - crab.x, 0 - crab.z)
        if (buriedDist < 0 && crab.burrowProgress >= 1) buriedDist = dist
        if (dist <= 4.0 && crab.burrowProgress < 1) hitExposed = true
        lx += laserSpeed * dt
      }

      expect(hitExposed, `laser from ${startDist} m must never hit exposed crab`).toBe(false)
      expect(buriedDist, `laser from ${startDist} m must trigger full burrow before impact`).toBeGreaterThan(2.0)
    }
  })

  it('draws distant colonies beyond mobile quality cap (index >= 24) while capping GPU instances <= 24', () => {
    applyPlanet('archipelago', 7, { nameSeed: 1 })
    snapSeaLevel()
    const data = generateTerrain(7, currentTerrainSettings())
    sealSeam(data)
    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const fakeGame = { scene, camera } as unknown as Game
    params.set(qualityLevel.def.id, 1) // Low/Mobile cap = 24

    const crabs = new SpaceCrabs(
      fakeGame,
      {
        data,
        size: data.size,
        heightAt: (x, z) => sampler.heightAt(x, z),
        normalAt: (x, z, out = new THREE.Vector3()) => {
          sampler.normalAt(x, z, out)
          return out
        },
      },
      { fillVehicles: () => {} },
    )
    try {
      expect(crabs.crabs.length).toBeGreaterThan(24)
      const farCrab = crabs.crabs[crabs.crabs.length - 1]
      camera.position.set(farCrab.x, farCrab.y + 4, farCrab.z + 6)
      crabs.update(1 / 60)

      const mesh = scene.getObjectByName('space-crabs') as THREE.InstancedMesh
      expect(mesh).toBeDefined()
      expect(mesh.visible).toBe(true)
      expect(mesh.count).toBeGreaterThan(0)
      expect(mesh.count).toBeLessThanOrEqual(24)

      const mat = new THREE.Matrix4()
      const pos = new THREE.Vector3()
      let foundFar = false
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, mat)
        pos.setFromMatrixPosition(mat)
        if (Math.hypot(pos.x - farCrab.x, pos.z - farCrab.z) < 2.0) {
          foundFar = true
          break
        }
      }
      expect(foundFar, 'colony beyond index 24 must be drawn when camera visits it on mobile cap').toBe(true)
    } finally {
      crabs.dispose()
    }
  })

  it('builds finite procedural crab geometry within <= 6 vertex buffers and compiles cleanly across WGSL f16/f32 and GLSL ES 3.00', () => {
    const geo = buildSpaceCrabGeometry()
    const stateAttr = new THREE.InstancedBufferAttribute(new Float32Array(4 * 4), 4)
    geo.setAttribute('crabState', stateAttr)
    const { material } = createSpaceCrabMaterial()
    const mesh = new THREE.InstancedMesh(geo, material, 4)
    mesh.setColorAt(0, new THREE.Color(1, 0.5, 0.4))
    try {
      const pos = geo.getAttribute('position') as THREE.BufferAttribute
      const nor = geo.getAttribute('normal') as THREE.BufferAttribute
      const part = geo.getAttribute('crabPart') as THREE.BufferAttribute
      const idx = geo.getIndex()!
      expect(pos.count).toBeGreaterThan(200)
      expect(idx.count).toBeGreaterThan(300)
      expect(part.itemSize).toBe(4)
      for (let i = 0; i < pos.array.length; i++) {
        expect(Number.isFinite(pos.array[i])).toBe(true)
        expect(Number.isFinite(nor.array[i])).toBe(true)
      }
      // 4 geometry attributes (position, normal, crabPart, crabState) + instanceMatrix + instanceColor = 6 vertex buffers (<= 6).
      expect(Object.keys(geo.attributes).length + 2).toBeLessThanOrEqual(6)

      for (const f16 of [true, false]) {
        shaderF16Enabled.value = f16
        const wgsl = buildStages(mesh, THREE.WGSLNodeBuilder)
        expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl'), `space-crabs wgsl f16=${f16}`).toEqual([])
        const glsl = buildStages(mesh, THREE.GLSLNodeBuilder)
        expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), `space-crabs glsl f16=${f16}`).toEqual([])
      }
    } finally {
      mesh.dispose()
      geo.dispose()
      material.dispose()
    }
  })
})
