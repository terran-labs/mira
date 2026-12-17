/**
 * Issue #568: Giant Mire succulent groves (mixed tall branching jade paddles + low spiral rosettes).
 * Verifies Mire-only placement, driving corridor & wide-vehicle clearance, mushroom coexistence,
 * #681 fog parity (full weatherFog desktop / leanFog='fx' mobile), #151 mobile/GPU hygiene,
 * WGSL f16/f32 + GLSL compilation, toroidal wrap matrix sync, and Rapier trunk collider streaming.
 */
import * as THREE from 'three/webgpu'
import { uniform } from 'three/tsl'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { wrapDelta } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { FIXED_DT, initPhysics, RAPIER } from '../../src/core/physics'
import { qualityProfile } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import type { Terrain } from '../../src/world/Terrain'
import { buildGrottoLayout } from '../../src/world/terrain/Grottos'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { materializationPointOf } from '../../src/world/terrain/spawn'
import {
  buildMixedSucculentLayout,
  buildSucculentGeometries,
  LOOK_MIRE,
  SucculentGroves,
  succulentContact,
  type SucculentInstance,
} from '../../src/world/terrain/SucculentGroves'
import { Omega } from '../../src/vehicles/omega/Omega'
import { smallMushroom } from '../../src/world/terrain/mushroomContact'
import { SpringFlora, mushroomShapes } from '../../src/world/terrain/springFlora'
import { mushroomSpringUpgrade } from '../../shared/previewParams'
import { makeBed } from '../vehicles/harness'
import { Underwater } from '../../src/world/water/underwater'
import { heightFog, weatherFog } from '../../src/world/weather/fog'
import { createFogBanks } from '../../src/world/weather/fogBanks'
import { countVertexBuffers, shaderScopeErrors, validateShaderMesh, WEBGPU_MAX_VERTEX_BUFFERS } from '../lib/shaderScope'
import { sharedTerrain } from './sharedTerrain'

beforeAll(async () => { await initPhysics() })

function buildWithMireFog(
  mesh: THREE.Mesh,
  Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder,
  f16: boolean,
): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera()
  const sky = new THREE.HemisphereLight()
  const terrain = {
    size: 2048,
    heightAt: () => 5,
    liquidKindAt: () => null,
    liquidHeightAt: () => 0,
  } as unknown as Terrain
  const banks = createFogBanks(terrain)
  const fogColor = uniform(new THREE.Color(0x6ea07a))
  const sunDir = new THREE.Vector3(0.4, 0.6, 0.5).normalize()
  const sunCol = new THREE.Color(1, 0.96, 0.9)
  const haze = heightFog(
    fogColor,
    uniform(0.00067),
    { direction: () => sunDir, color: () => sunCol, sky: () => sky.color, fxColor: fogColor },
    banks.input,
  )
  scene.fogNode = weatherFog(haze)
  const game = { scene, camera } as unknown as Game
  const underwater = new Underwater(game, terrain)
  const prevParent = mesh.parent
  if (prevParent) prevParent.remove(mesh)
  scene.add(mesh, sky)
  try {
    const b = new Builder(mesh, renderer) as unknown as {
      scene: THREE.Scene
      camera: THREE.Camera
      lightsNode: THREE.LightsNode
      fogNode: unknown
      build(): void
      vertexShader: string
      fragmentShader: string
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new THREE.LightsNode().setLights([sky])
    b.fogNode = scene.fogNode
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(mesh)
    if (prevParent) prevParent.add(mesh)
    underwater.dispose()
    banks.dispose()
  }
}

describe('Giant Mire succulent groves (#568)', () => {
  afterEach(() => {
    params.set(qualityProfile.def.id, qualityProfile.def.default)
    applyPlanet('volcanic', 1)
    snapSeaLevel()
  })

  it('builds deterministic mixed jade-paddle + spiral-rosette groves strictly on Mire with clear driving corridors, wide-vehicle headroom, and mushroom spacing', () => {
    applyPlanet('swamp', 562949)
    snapSeaLevel()
    const data = sharedTerrain(562949, currentTerrainSettings())
    expect(Math.round(data.settings.look)).toBe(LOOK_MIRE)
    const sampler = new HeightSampler(data)
    const sea = 0
    const liquidTop = (x: number, z: number) => (data.lava ? lavaSurfaceAt(data.lava, x, z, sea) : sea)
    const wet = (x: number, z: number) => sampler.heightAt(x, z) <= liquidTop(x, z)

    const layoutA = buildMixedSucculentLayout(data, sampler, liquidTop, wet)
    const layoutB = buildMixedSucculentLayout(data, sampler, liquidTop, wet)
    expect(layoutA).toEqual(layoutB)
    // Both kinds stay (the owner: "These weird lobe tree things are kind of cool").
    expect(layoutA.paddles.length).toBeGreaterThan(0)
    expect(layoutA.rosettes.length).toBeGreaterThan(0)
    expect(layoutA.groveCenters.length).toBeGreaterThan(0)

    const pad0 = materializationPointOf(sampler)
    const slopeAt = (x: number, z: number) => {
      const gx = (sampler.heightAt(x + 2, z) - sampler.heightAt(x - 2, z)) / 4
      const gz = (sampler.heightAt(x, z + 2) - sampler.heightAt(x, z - 2)) / 4
      return Math.hypot(gx, gz)
    }
    const grottos = buildGrottoLayout(data, (x, z) => sampler.heightAt(x, z), slopeAt, liquidTop, wet, 1, 0, 0.5)
    // Slightly rarer than the mushrooms (#568, the owner on 16 December 2026).
    const mushrooms = grottos.reduce((n, g) => n + g.plants.length, 0)
    expect(layoutA.paddles.length + layoutA.rosettes.length).toBeLessThan(mushrooms)
    const half = data.size * 0.5
    const roadDistAt = (x: number, z: number) => {
      const ix = Math.max(0, Math.min(data.resolution - 1, Math.round((x + half) / data.cell)))
      const iz = Math.max(0, Math.min(data.resolution - 1, Math.round((z + half) / data.cell)))
      return data.roadDist[iz * data.resolution + ix]
    }

    const all = [...layoutA.paddles, ...layoutA.rosettes]
    for (let i = 0; i < all.length; i++) {
      const a = all[i]
      // Dry bank margin & finite coordinates
      expect(Number.isFinite(a.x + a.y + a.z + a.scale)).toBe(true)
      expect(wet(a.x, a.z)).toBe(false)
      expect(a.y - liquidTop(a.x, a.z)).toBeGreaterThanOrEqual(2.0)
      // Road & spawn pad clearance
      expect(roadDistAt(a.x, a.z)).toBeGreaterThanOrEqual(a.kind === 'paddles' ? 18 : 11.5)
      expect(Math.hypot(wrapDelta(a.x, pad0.x, data.size), wrapDelta(a.z, pad0.z, data.size))).toBeGreaterThanOrEqual(46)
      // Mushroom grotto clearance
      for (const g of grottos) {
        expect(Math.hypot(wrapDelta(a.x, g.x, data.size), wrapDelta(a.z, g.z, data.size))).toBeGreaterThanOrEqual(15)
      }
      // Tall paddle drive-under clearance (Cyber Leviathan / Omega headroom >= 3.99 m, trunk collider strictly below canopy)
      if (a.kind === 'paddles') {
        expect(a.minCanopyClearY).toBeGreaterThanOrEqual(3.99)
        expect(a.colliderHalfH * 2 - 0.15).toBeLessThan(a.minCanopyClearY)
      }
      // Trunk-to-trunk gap leaves wide driving corridors between every pair of succulents
      for (let j = i + 1; j < all.length; j++) {
        const b = all[j]
        const gap = Math.hypot(wrapDelta(a.x, b.x, data.size), wrapDelta(a.z, b.z, data.size)) - a.trunkRadius - b.trunkRadius
        expect(gap).toBeGreaterThan(4.5)
      }
    }
  })

  it('produces zero succulent plants, meshes, and colliders on non-Mire planets', () => {
    for (const [planet, seed] of [['alpine', 7], ['archipelago', 7], ['desert', 558900], ['volcanic', 1], ['ares', 42]] as const) {
      applyPlanet(planet, seed)
      snapSeaLevel()
      const data = sharedTerrain(seed, currentTerrainSettings())
      const sampler = new HeightSampler(data)
      const scene = new THREE.Scene()
      const camera = new THREE.PerspectiveCamera()
      const groves = new SucculentGroves(scene, undefined, sampler, camera, () => 0, () => false)
      try {
        expect(groves.active, planet).toBe(false)
        expect(groves.layout().length, planet).toBe(0)
        expect(groves.group.children.length, planet).toBe(0)
      } finally {
        groves.dispose()
      }
    }
  })

  it('enforces #681 fog parity, #151 mobile shadow/buffer hygiene, and compiles cleanly in WGSL f16/f32 and GLSL', () => {
    const pGeo = buildSucculentGeometries('paddles')
    const rGeo = buildSucculentGeometries('rosettes')
    expect(pGeo.metrics.lod1Triangles).toBeLessThan(pGeo.metrics.lod0Triangles)
    expect(rGeo.metrics.lod1Triangles).toBeLessThan(rGeo.metrics.lod0Triangles)
    pGeo.lod0.dispose(); pGeo.lod1.dispose()
    rGeo.lod0.dispose(); rGeo.lod1.dispose()

    applyPlanet('swamp', 562949)
    snapSeaLevel()
    const data = sharedTerrain(562949, currentTerrainSettings())
    const sampler = new HeightSampler(data)

    // Desktop: full weatherFog (leanFog unset), receiveShadow = true
    params.set(qualityProfile.def.id, 2)
    const sceneD = new THREE.Scene()
    const camD = new THREE.PerspectiveCamera()
    const grovesD = new SucculentGroves(sceneD, undefined, sampler, camD, () => 0, (x, z) => sampler.heightAt(x, z) <= 0)
    try {
      expect(grovesD.active).toBe(true)
      expect(grovesD.material.userData.leanFog).toBeUndefined()
      const meshesD: THREE.Mesh[] = []
      grovesD.group.traverse((o) => { if (o instanceof THREE.Mesh) meshesD.push(o) })
      expect(meshesD.length).toBeGreaterThan(0)
      for (const m of meshesD) {
        expect(m.receiveShadow, m.name).toBe(true)
        expect(m.castShadow, m.name).toBe(false)
        const vb = countVertexBuffers(m)
        expect(vb.count, `${m.name} buffers`).toBeLessThanOrEqual(WEBGPU_MAX_VERTEX_BUFFERS)
      }
      const sampleD = meshesD[0]
      expect(validateShaderMesh(sampleD), 'desktop WGSL f32 + GLSL').toEqual([])
      const fogF32 = buildWithMireFog(sampleD, THREE.WGSLNodeBuilder, false)
      expect(shaderScopeErrors(fogF32.vertex, fogF32.fragment, 'wgsl'), 'desktop Mire fog WGSL f32').toEqual([])
      const fogGlsl = buildWithMireFog(sampleD, THREE.GLSLNodeBuilder, false)
      expect(shaderScopeErrors(fogGlsl.vertex, fogGlsl.fragment, 'glsl'), 'desktop Mire fog GLSL').toEqual([])
    } finally {
      grovesD.dispose()
    }

    // Mobile: leanFog = 'fx', receiveShadow = false, WGSL f16 clean
    params.set(qualityProfile.def.id, 1)
    const sceneM = new THREE.Scene()
    const camM = new THREE.PerspectiveCamera()
    const grovesM = new SucculentGroves(sceneM, undefined, sampler, camM, () => 0, (x, z) => sampler.heightAt(x, z) <= 0)
    try {
      expect(grovesM.material.userData.leanFog).toBe('fx')
      const meshesM: THREE.Mesh[] = []
      grovesM.group.traverse((o) => { if (o instanceof THREE.Mesh) meshesM.push(o) })
      expect(meshesM.length).toBeGreaterThan(0)
      for (const m of meshesM) expect(m.receiveShadow, `mobile ${m.name}`).toBe(false)
      const fogF16 = buildWithMireFog(meshesM[0], THREE.WGSLNodeBuilder, true)
      expect(shaderScopeErrors(fogF16.vertex, fogF16.fragment, 'wgsl'), 'mobile leanFog=fx WGSL f16').toEqual([])
    } finally {
      grovesM.dispose()
    }
  })

  it('wraps grove roots across the torus seam with synced matrixWorld, switches LOD, and streams Rapier trunk colliders cleanly with spring physics off', () => {
    applyPlanet('swamp', 562949)
    snapSeaLevel()
    const springsWere = params.get('world.scenerySpringPhysics')!.value
    params.set('world.scenerySpringPhysics', 0)
    const data = sharedTerrain(562949, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const groves = new SucculentGroves(scene, world, sampler, camera, () => 0, (x, z) => sampler.heightAt(x, z) <= 0)
    try {
      const c0 = groves.centers()[0]
      expect(c0).toBeDefined()
      // Move camera to Grove 0: LOD0 active, colliders streamed in
      camera.position.set(c0.x, 10, c0.z)
      groves.update()
      groves.syncColliders(c0.x, c0.z)
      expect(groves.colliderCount()).toBeGreaterThan(0)

      // Shift camera one full tile away across the torus seam: grove wraps cleanly and matrixWorld matches position
      const wrappedX = c0.x + data.size
      camera.position.set(wrappedX, 10, c0.z)
      groves.update()
      const root0 = groves.group.children[0]
      expect(Math.abs(root0.position.x - wrappedX)).toBeLessThan(1)
      expect(Math.abs(root0.matrixWorld.elements[12] - root0.position.x)).toBeLessThan(1e-3)

      // Move far away from all groves: colliders prune cleanly
      groves.syncColliders(c0.x + 900, c0.z + 900)
      expect(groves.colliderCount()).toBeLessThan(groves.layout().length)
    } finally {
      groves.dispose()
      expect(groves.colliderCount()).toBe(0)
      world.free()
      params.set('world.scenerySpringPhysics', springsWere)
    }
  })
})

/**
 * Reported on v26.12.1601 (#568): a truck driving into a tall paddle stopped against an unmoving
 * trunk, and the small rosettes were fixed stumps under the wheels; both should bend as the
 * mushrooms do. Bugs these catch: a paddle that a truck stops dead against without it bending, a
 * rosette that is a fixed stump under the wheels, and either one left bent after the truck has gone.
 */
describe('Mire succulents bend on rooted springs like mushrooms (#568, issue 710)', () => {
  const paddleAt = (x: number, z: number, scale = 1.3): SucculentInstance => ({
    x, y: 0, z, scale, yaw: 0.4, trunkRadius: 0.72 * scale, canopyRadius: 4.4 * scale,
    minCanopyClearY: 3.8 * scale, groveId: 0, kind: 'paddles', colliderHalfH: 1.9 * scale,
  })
  const rosetteAt = (x: number, z: number, scale = 0.84): SucculentInstance => ({
    x, y: 0, z, scale, yaw: 1.1, trunkRadius: 0.95 * scale, canopyRadius: 3.8 * scale,
    minCanopyClearY: 2.1 * scale, groveId: 0, kind: 'rosettes', colliderHalfH: 0.75 * scale,
  })

  /**
   * One Omega drive at a single succulent on flat ground: throttle `drive` for `driveSeconds`,
   * then back off and let it stand. Returns the plant's peak bend, its bend when the truck left,
   * and how the truck fared.
   */
  async function omegaMeets(plant: SucculentInstance, drive: number, driveSeconds: number) {
    const bed = await makeBed()
    const flora = new SpringFlora(bed.game.world, 1024)
    const oldUpgrade = mushroomSpringUpgrade.value
    mushroomSpringUpgrade.value = 1
    const contact = succulentContact(plant)
    let bend = 0, peak = 0, peakSpeed = 0, minZ = Infinity, minUp = 1, impact = -1
    const omega = bed.add(new Omega(bed.game, bed.terrain, new THREE.Vector3(0, 1.8, 0), 0, 0))
    // A local vehicle drives from the game's input, as a player's does.
    omega.isLocal = true
    const input = (bed.game.input as unknown as { state: { y: number; x: number; brakes: boolean } }).state
    try {
      flora.register({
        x: plant.x, y: plant.y, z: plant.z, yaw: plant.yaw, radius: contact.height + contact.cap, mushroom: contact,
        wake: contact.height + contact.cap + 16, visible: () => true,
        shapes: () => mushroomShapes(contact.height, contact.stem, contact.cap),
        draw(q) { bend = 2 * Math.acos(Math.min(1, Math.max(-1, q.w))); peak = Math.max(peak, bend) },
      })
      const step = () => {
        flora.step(omega.body, FIXED_DT)
        const v = omega.body.linvel()
        peakSpeed = Math.max(peakSpeed, Math.hypot(v.x, v.z))
        const z = omega.body.translation().z
        minZ = Math.min(minZ, z)
        if (impact < 0 && z - plant.z < 4) impact = Math.hypot(v.x, v.z)
        // Orientation through the whole contact and recovery, not just where it ends up.
        const q = omega.body.rotation()
        minUp = Math.min(minUp, 1 - 2 * (q.x * q.x + q.z * q.z))
      }
      bed.run(0.5, step)
      Object.assign(input, { y: drive, x: 0, brakes: false })
      bed.run(driveSeconds, step)
      const pressed = bend
      // Release: reverse away, then stand.
      Object.assign(input, { y: -0.6 })
      bed.run(1.2, step)
      Object.assign(input, { y: 0, brakes: true })
      bed.run(3.5, step)
      const t = omega.body.translation(), r = omega.body.rotation()
      const upY = 1 - 2 * (r.x * r.x + r.z * r.z)
      return { peak, pressed, end: bend, peakSpeed, minZ, minUp, impact, upY, finite: [t.x, t.y, t.z].every(Number.isFinite) }
    } finally {
      mushroomSpringUpgrade.value = oldUpgrade
      flora.dispose()
    }
  }

  it('sizes each succulent as the mushroom of its height: paddles firm with an open drive-under canopy, rosettes young and soft', () => {
    for (const scale of [1.05, 1.3, 1.52]) {
      const c = succulentContact(paddleAt(0, 0, scale))
      expect(smallMushroom(c)).toBe(false)
      expect(c.neckHeight).toBeGreaterThan(3.98)
      expect(c.height).toBeGreaterThan(c.neckHeight)
    }
    for (const scale of [0.56, 0.7, 0.84]) expect(smallMushroom(succulentContact(rosetteAt(0, 0, scale)))).toBe(true)
  })

  it('a paddle hit head on bends at its root and springs back upright once the truck backs off', async () => {
    const r = await omegaMeets(paddleAt(0, -16), 1, 2.6)
    console.log('paddle direct', r)
    expect(r.finite).toBe(true)
    // Rooted and solid: the truck never drives through the trunk, and is never tipped over by it.
    expect(r.minZ).toBeGreaterThan(-16)
    expect(r.minUp).toBeGreaterThan(0.5)
    expect(r.peak).toBeGreaterThan(0.05)
    expect(r.end).toBeLessThan(0.02)
  })

  it('a paddle grazed at its trunk edge still answers the contact and returns', async () => {
    const r = await omegaMeets(paddleAt(1.6, -16), 1, 2.6)
    console.log('paddle glancing', r)
    expect(r.finite).toBe(true)
    expect(r.peak).toBeGreaterThan(0.01)
    expect(r.end).toBeLessThan(0.02)
  })

  // As an elder mushroom's firm stem, a paddle takes a moving push: a truck that stalls against
  // it stops pressing it over. What must hold is the bend on contact and the return on release.
  it('a paddle pushed slowly bends on contact, holds the truck, and returns on release', async () => {
    const r = await omegaMeets(paddleAt(0, -7), 0.2, 6)
    console.log('paddle pressure', r)
    expect(r.finite).toBe(true)
    expect(r.upY).toBeGreaterThan(0.9)
    expect(r.peak).toBeGreaterThan(0.02)
    expect(r.end).toBeLessThan(0.02)
  })

  // A truck landing upright hid a full inversion in the air (6741dcc72): orientation is checked
  // through the whole contact and recovery. Upright here means never tipped past 60 degrees.
  it.each([
    ['15 m/s', -14, 3.5, 14],
    ['20 m/s', -32, 4.5, 19],
  ] as const)('a rosette driven over at %s bends under the truck, stays under it upright throughout, and stands back up', async (_speed, z, seconds, atLeast) => {
    const r = await omegaMeets(rosetteAt(0, z), 1, seconds)
    expect(r.finite).toBe(true)
    expect(r.impact).toBeGreaterThan(atLeast)
    expect(r.minZ).toBeLessThan(z - 2)
    expect(r.minUp).toBeGreaterThan(0.5)
    expect(r.peak).toBeGreaterThan(0.1)
    expect(r.end).toBeLessThan(0.02)
  })

  it('gives only rosettes a reduced launch: paddles keep the mushrooms\' full one', () => {
    for (const scale of [1.05, 1.52]) expect(succulentContact(paddleAt(0, 0, scale)).pop).toBeUndefined()
    for (const scale of [0.56, 0.84]) expect(succulentContact(rosetteAt(0, 0, scale)).pop).toBeLessThan(1)
  })

  it('grows no succulents when the grotto system reports no mushrooms', () => {
    applyPlanet('swamp', 562949)
    snapSeaLevel()
    const data = sharedTerrain(562949, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const groves = new SucculentGroves(new THREE.Scene(), undefined, sampler, new THREE.PerspectiveCamera(), () => 0, () => false, () => [])
    try {
      expect(groves.layout().length).toBe(0)
      expect(groves.active).toBe(false)
    } finally {
      groves.dispose()
    }
  })

  it('grows none for a known zero mushroom count and a default share when the count is unavailable', () => {
    applyPlanet('swamp', 562949)
    snapSeaLevel()
    const data = sharedTerrain(562949, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const none = buildMixedSucculentLayout(data, sampler, () => 0, () => false, [])
    expect(none.paddles.length + none.rosettes.length).toBe(0)
    const unknown = buildMixedSucculentLayout(data, sampler, () => 0, () => false, [{ x: 900, z: 900 }])
    expect(unknown.paddles.length).toBeGreaterThan(0)
    expect(unknown.rosettes.length).toBeGreaterThan(0)
  })

  it('keeps one grove without a physics world across updates, and follows the spring switch with one', () => {
    applyPlanet('swamp', 562949)
    snapSeaLevel()
    const data = sharedTerrain(562949, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const springsWere = params.get('world.scenerySpringPhysics')!.value
    const camera = new THREE.PerspectiveCamera()
    const loose = new SucculentGroves(new THREE.Scene(), undefined, sampler, camera, () => 0, (x, z) => sampler.heightAt(x, z) <= 0)
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const groves = new SucculentGroves(new THREE.Scene(), world, sampler, camera, () => 0, (x, z) => sampler.heightAt(x, z) <= 0)
    try {
      params.set('world.scenerySpringPhysics', 1)
      // No world: no springs can be made, so updates must not rebuild the grove each time.
      const root = loose.group.children[0]
      expect(loose.active).toBe(true)
      for (let i = 0; i < 5; i++) {
        camera.position.set(i * 40, 10, 0)
        loose.update()
      }
      expect(loose.group.children[0]).toBe(root)
      expect(loose.floraSprings).toBeUndefined()

      // With a world: the switch moves the grove between springs and static trunks.
      const c0 = groves.centers()[0]
      expect(groves.floraSprings).toBeDefined()
      params.set('world.scenerySpringPhysics', 0)
      groves.update()
      expect(groves.floraSprings).toBeUndefined()
      groves.syncColliders(c0.x, c0.z)
      expect(groves.colliderCount()).toBeGreaterThan(0)
      params.set('world.scenerySpringPhysics', 1)
      groves.update()
      expect(groves.floraSprings).toBeDefined()
      expect(groves.colliderCount()).toBe(0)
    } finally {
      params.set('world.scenerySpringPhysics', springsWere)
      loose.dispose()
      groves.dispose()
      world.free()
    }
  })

  it('plants springs, not static trunks, in a real Mire grove while spring physics is on', () => {
    applyPlanet('swamp', 562949)
    snapSeaLevel()
    const data = sharedTerrain(562949, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const groves = new SucculentGroves(new THREE.Scene(), world, sampler, new THREE.PerspectiveCamera(), () => 0, (x, z) => sampler.heightAt(x, z) <= 0)
    try {
      expect(groves.layout().length).toBeGreaterThan(0)
      expect(groves.floraSprings).toBeDefined()
      const c0 = groves.centers()[0]
      groves.syncColliders(c0.x, c0.z)
      expect(groves.colliderCount()).toBe(0)
    } finally {
      groves.dispose()
      world.free()
    }
  })
})
