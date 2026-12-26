/**
 * Real Mira Procedural Scene Builder for the ThreeRT Native Raytraced Demo.
 *
 * Uses Mira's genuine procedural generators (zero prebuilt binaries, zero stock test boxes):
 *   - Real Mira vehicles via `createVehicle()` + Rapier suspension settling + live wheel/steering updates
 *   - Real Mira terrain patches via `generateTerrain()` + `HeightSampler` + `paletteFor()`
 *   - Real Mira Space Bases via `generateWorldSpaceBase()` + `buildSpaceBaseGeometry()` + `buildSpaceBaseThreeGroup()`
 *   - Real Mira procedural conifers & volcanic crystals via `treeShape(SPECIES.*)`
 */
import * as THREE from 'three/webgpu'
import { emptyInput } from '../../core/Input'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, createWorld, groups, initPhysics } from '../../core/physics'
import type { Game } from '../../core/Game'
import { createVehicle, type VehicleKind } from '../../vehicles'
import type { Vehicle } from '../../vehicles/Vehicle'
import type { Terrain } from '../../world/Terrain'
import { generateWorldSpaceBase } from '../../world/architecture/archetypes'
import { buildSpaceBaseGeometry, buildSpaceBaseThreeGroup } from '../../world/architecture/meshBuilder'
import { SPECIES } from '../../world/terrain/forest'
import { generateTerrain } from '../../world/terrain/generate'
import { paletteFor } from '../../world/terrain/palettes'
import { HeightSampler } from '../../world/terrain/sampler'
import { KIND_ALPINE, KIND_VOLCANIC, currentTerrainSettings } from '../../world/terrain/settings'
import { treeShape } from '../../world/terrain/trees'
import type { ThreeRtEnvironmentConfig } from './threeRtBridge'

export type DemoSceneId = 'alpine-base' | 'volcanic-fire' | 'showroom'
export type DemoVehicleId = 'omega' | 'buggy' | 'cyber' | 'jet' | 'hovercraft'
export type DemoTimeId = 'golden' | 'noon' | 'twilight' | 'night'

export interface CameraPreset {
  pos: [number, number, number]
  target: [number, number, number]
}

export interface BuiltMiraDemoScene {
  scene: THREE.Scene
  vehicleRoot: THREE.Group
  vehicle: Vehicle
  headlights: THREE.SpotLight[]
  headlightLenses: THREE.Mesh[]
  sunLight: THREE.DirectionalLight
  hemiLight: THREE.HemisphereLight
  defaultCamera: CameraPreset
  envConfig: ThreeRtEnvironmentConfig
  triangleEstimate: number
  /** Update dynamic animation (auto-cruise driving or WASD, wheel spin, steering). */
  step(dt: number, opts: { driveMode: 'parked' | 'cruise' | 'wasd'; keys: ReadonlySet<string>; headlightsOn: boolean }): void
  applyTimeOfDay(timeId: DemoTimeId, headlightsOn: boolean): ThreeRtEnvironmentConfig
  dispose(): void
}

function seededRng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
}

function waitVehicleLoaded(vehicle: Vehicle): Promise<unknown> {
  const v = vehicle as unknown as { modelReady?: Promise<void>; skin?: { ready?: Promise<void> } | null; model?: { ready?: Promise<void> } }
  const waits = [v.modelReady, v.skin?.ready, v.model?.ready].filter((p): p is Promise<void> => !!p)
  return Promise.race([Promise.allSettled(waits), new Promise(resolve => setTimeout(resolve, 12000))])
}

/**
 * Build a real Mira procedural terrain patch (vertex-colored by biome slope, elevation, snow, and
 * flat arrival court) from `generateTerrain()`, flattened cleanly around the vehicle/courtyard pad.
 */
function buildMiraTerrainPatch(
  kind: number,
  look: number,
  seed: number,
  size = 130,
  segs = 84,
  flatRadius = 15,
  blendRadius = 32,
): { mesh: THREE.Mesh; heightAt: (x: number, z: number) => number } {
  const settings = {
    ...currentTerrainSettings(),
    kind,
    look,
    planetSize: 0,
    treeCover: 0.5,
    spaceBases: 0,
    arrivalCourt: 0,
  }
  const data = generateTerrain(seed, settings)
  const sampler = new HeightSampler(data)
  const pal = paletteFor(look)

  // Sample around a scenic mid-slope offset on the island.
  const ox = 160, oz = 120
  const baseH = sampler.heightAt(ox, oz)
  const sampleLocal = (x: number, z: number): number => {
    const r = Math.hypot(x, z)
    if (r <= flatRadius) return 0
    const raw = (sampler.heightAt(ox + x, oz + z) - baseH) * 0.55
    // Gently frame the courtyard with scenic surrounding hills on the back side (-Z).
    const backBowl = Math.max(0, -z - 12) * 0.14
    const t = Math.min(1, Math.max(0, (r - flatRadius) / Math.max(1, blendRadius - flatRadius)))
    const smooth = t * t * (3 - 2 * t)
    return (raw + backBowl) * smooth
  }

  const geo = new THREE.PlaneGeometry(size, size, segs, segs)
  geo.rotateX(-Math.PI / 2)
  const pos = geo.getAttribute('position') as THREE.BufferAttribute
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i)
    pos.setY(i, sampleLocal(x, z))
  }
  geo.computeVertexNormals()

  const norm = geo.getAttribute('normal') as THREE.BufferAttribute
  const colors = new Float32Array(pos.count * 3)
  const cGroundA = new THREE.Color(pal.groundDark)
  const cGroundB = new THREE.Color(pal.groundLight)
  const cRock = new THREE.Color(pal.rockDark)
  const cDarkRock = new THREE.Color(pal.darkRockA)
  const cRoad = new THREE.Color(pal.roadDark)
  const cSnow = new THREE.Color(pal.snow)
  const tmp = new THREE.Color()

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i)
    const ny = norm.getY(i)
    const r = Math.hypot(x, z)
    const n = 0.5 + 0.5 * Math.sin(x * 0.13 + z * 0.11) * Math.cos(x * 0.07 - z * 0.17)
    tmp.copy(cGroundA).lerp(cGroundB, n * 0.75)

    // Steep slopes show bedrock/basalt.
    const slope = Math.min(1, Math.max(0, (0.93 - ny) / 0.25))
    tmp.lerp(kind === KIND_VOLCANIC ? cDarkRock : cRock, slope)

    // High crests get snow in Alpine or obsidian ash in Volcanic.
    if (kind === KIND_ALPINE && y > 6.5) {
      tmp.lerp(cSnow, Math.min(1, (y - 6.5) / 7))
    }

    // Composite courtyard apron under the vehicle.
    if (r < flatRadius + 2) {
      const apron = Math.min(1, Math.max(0, (flatRadius + 2 - r) / 5))
      tmp.lerp(cRoad, apron * 0.82)
    }

    colors[i * 3] = tmp.r
    colors[i * 3 + 1] = tmp.g
    colors[i * 3 + 2] = tmp.b
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))

  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: kind === KIND_VOLCANIC ? 0.78 : 0.86,
    metalness: kind === KIND_VOLCANIC ? 0.08 : 0.02,
  })
  const mesh = new THREE.Mesh(geo, mat)
  mesh.name = 'mira-terrain-patch'
  mesh.receiveShadow = true
  mesh.castShadow = true
  return { mesh, heightAt: sampleLocal }
}

/** Build instanced real Mira procedural flora (Alpine conifers/pines or Volcanic glowing crystals). */
function buildMiraFloraGroup(
  sceneId: DemoSceneId,
  heightAt: (x: number, z: number) => number,
  seed: number,
): THREE.Group {
  const group = new THREE.Group()
  group.name = 'mira-flora'
  const rand = seededRng(seed)

  if (sceneId === 'alpine-base') {
    const specs: { species: number; count: number; minR: number; maxR: number; minS: number; maxS: number }[] = [
      { species: SPECIES.alpineFir, count: 28, minR: 16, maxR: 54, minS: 0.85, maxS: 1.55 },
      { species: SPECIES.alpinePine, count: 22, minR: 18, maxR: 56, minS: 0.8, maxS: 1.45 },
      { species: SPECIES.conifer, count: 16, minR: 22, maxR: 58, minS: 0.9, maxS: 1.4 },
    ]
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.88,
      metalness: 0.0,
      side: THREE.DoubleSide,
    })
    const dummy = new THREE.Object3D()
    for (const spec of specs) {
      const geo = treeShape(spec.species, 'near', true, false)
      const im = new THREE.InstancedMesh(geo, mat, spec.count)
      im.castShadow = true
      im.receiveShadow = true
      let placed = 0
      for (let attempt = 0; attempt < spec.count * 6 && placed < spec.count; attempt++) {
        const ang = rand() * Math.PI * 2
        // Leave the front camera corridor (+Z) open so sightlines to the vehicle & Space Base stay clean.
        if (Math.sin(ang) > 0.55 && Math.abs(Math.cos(ang)) < 0.65) continue
        const rad = spec.minR + rand() * (spec.maxR - spec.minR)
        const x = Math.cos(ang) * rad
        const z = Math.sin(ang) * rad
        // Keep clear of Space Base footprint at (-18, -36)
        if (Math.hypot(x + 18, z + 36) < 20) continue
        const y = heightAt(x, z) - 0.35
        const sc = spec.minS + rand() * (spec.maxS - spec.minS)
        dummy.position.set(x, y, z)
        dummy.rotation.set((rand() - 0.5) * 0.06, rand() * Math.PI * 2, (rand() - 0.5) * 0.06)
        dummy.scale.setScalar(sc)
        dummy.updateMatrix()
        im.setMatrixAt(placed++, dummy.matrix)
      }
      im.count = placed
      im.instanceMatrix.needsUpdate = true
      group.add(im)
    }
  } else if (sceneId === 'volcanic-fire') {
    const crystalGeo = treeShape(SPECIES.crystal)
    const crystalMat = new THREE.MeshStandardMaterial({
      color: 0x55fff0,
      vertexColors: true,
      roughness: 0.2,
      metalness: 0.1,
      emissive: new THREE.Color(0x18f0df),
      emissiveIntensity: 3.4,
    })
    const im = new THREE.InstancedMesh(crystalGeo, crystalMat, 18)
    const dummy = new THREE.Object3D()
    let placed = 0
    for (let i = 0; i < 40 && placed < 18; i++) {
      const ang = rand() * Math.PI * 2
      if (Math.sin(ang) > 0.65 && Math.abs(Math.cos(ang)) < 0.5) continue
      const rad = 11 + rand() * 34
      const x = Math.cos(ang) * rad, z = Math.sin(ang) * rad
      const y = heightAt(x, z) - 0.1
      dummy.position.set(x, y, z)
      dummy.rotation.set((rand() - 0.5) * 0.2, rand() * Math.PI * 2, (rand() - 0.5) * 0.2)
      dummy.scale.setScalar(0.9 + rand() * 1.4)
      dummy.updateMatrix()
      im.setMatrixAt(placed++, dummy.matrix)
    }
    im.count = placed
    im.instanceMatrix.needsUpdate = true
    group.add(im)

    // Charred volcanic snags
    const snagGeo = treeShape(SPECIES.snag)
    const snagMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.02,
    })
    const snags = new THREE.InstancedMesh(snagGeo, snagMat, 16)
    let sp = 0
    for (let i = 0; i < 40 && sp < 16; i++) {
      const ang = rand() * Math.PI * 2
      if (Math.sin(ang) > 0.55) continue
      const rad = 18 + rand() * 36
      const x = Math.cos(ang) * rad, z = Math.sin(ang) * rad
      dummy.position.set(x, heightAt(x, z) - 0.2, z)
      dummy.rotation.set(0, rand() * Math.PI * 2, 0)
      dummy.scale.setScalar(0.9 + rand() * 1.3)
      dummy.updateMatrix()
      snags.setMatrixAt(sp++, dummy.matrix)
    }
    snags.count = sp
    snags.instanceMatrix.needsUpdate = true
    group.add(snags)
  }

  return group
}

/** Compute time-of-day physical sun direction, colour, and EV100 exposure. */
function makeTimeConfig(sceneId: DemoSceneId, timeId: DemoTimeId): {
  env: ThreeRtEnvironmentConfig
  sunDir: THREE.Vector3
  rasterBg: number
  rasterSunIntensity: number
  rasterHemiIntensity: number
} {
  if (sceneId === 'showroom') {
    const isNight = timeId === 'night' || timeId === 'twilight'
    const sunDir = new THREE.Vector3(0.45, 0.78, 0.42).normalize()
    return {
      sunDir,
      rasterBg: isNight ? 0x0b0e16 : 0x202632,
      rasterSunIntensity: isNight ? 0.65 : 2.8,
      rasterHemiIntensity: isNight ? 0.15 : 0.75,
      env: {
        mode: 'studio',
        sunDirection: sunDir,
        sunColor: new THREE.Color(isNight ? 0x9ec5ff : 0xfff5e8),
        sunIntensityLux: isNight ? 80 : 1200,
        sunAngularDiameterDeg: 6.0,
        skyLightIntensity: isNight ? 0.22 : 0.85,
        ev100: isNight ? 3.2 : 6.2,
        groundAlbedo: [0.08, 0.09, 0.11],
        zenith: isNight ? [0.015, 0.02, 0.04] : [0.09, 0.12, 0.18],
        horizon: isNight ? [0.03, 0.04, 0.07] : [0.16, 0.19, 0.24],
      },
    }
  }

  const volcanic = sceneId === 'volcanic-fire'
  switch (timeId) {
    case 'noon': {
      const sunDir = new THREE.Vector3(0.42, 0.82, 0.39).normalize()
      return {
        sunDir,
        rasterBg: volcanic ? 0x705646 : 0x76a8e8,
        rasterSunIntensity: 3.4,
        rasterHemiIntensity: 0.95,
        env: {
          mode: 'atmosphere',
          sunDirection: sunDir,
          sunColor: new THREE.Color(0xfff9f0),
          sunIntensityLux: 85000,
          sunAngularDiameterDeg: 0.55,
          skyLightIntensity: 1.0,
          ev100: 13.8,
          groundAlbedo: volcanic ? [0.22, 0.11, 0.08] : [0.18, 0.22, 0.16],
          rayleighScale: volcanic ? 0.65 : 1.0,
          mieScale: volcanic ? 2.2 : 1.0,
          fogDensity: volcanic ? 0.0022 : 0.0008,
          fogColor: volcanic ? [0.62, 0.36, 0.24] : [0.58, 0.72, 0.92],
        },
      }
    }
    case 'twilight': {
      const sunDir = new THREE.Vector3(-0.76, 0.11, -0.64).normalize()
      return {
        sunDir,
        rasterBg: volcanic ? 0x261516 : 0x273552,
        rasterSunIntensity: 1.25,
        rasterHemiIntensity: 0.38,
        env: {
          mode: 'atmosphere',
          sunDirection: sunDir,
          sunColor: new THREE.Color(0xff9658),
          sunIntensityLux: 14000,
          sunAngularDiameterDeg: 1.2,
          skyLightIntensity: 0.85,
          ev100: 9.8,
          groundAlbedo: volcanic ? [0.22, 0.09, 0.06] : [0.14, 0.16, 0.2],
          rayleighScale: 1.2,
          mieScale: 2.0,
        },
      }
    }
    case 'night': {
      const sunDir = new THREE.Vector3(-0.55, 0.32, -0.77).normalize()
      return {
        sunDir,
        rasterBg: 0x060a14,
        rasterSunIntensity: 0.32,
        rasterHemiIntensity: 0.16,
        env: {
          mode: 'night',
          sunDirection: sunDir,
          sunColor: new THREE.Color(0x88b4ff),
          sunIntensityLux: 26,
          sunAngularDiameterDeg: 1.4,
          skyLightIntensity: 0.35,
          ev100: 2.6,
          groundAlbedo: volcanic ? [0.18, 0.07, 0.05] : [0.06, 0.08, 0.12],
          zenith: [0.008, 0.015, 0.04],
          horizon: volcanic ? [0.08, 0.03, 0.02] : [0.025, 0.045, 0.09],
        },
      }
    }
    case 'golden':
    default: {
      const sunDir = new THREE.Vector3(-0.74, 0.28, -0.61).normalize()
      return {
        sunDir,
        rasterBg: volcanic ? 0x5c362c : 0x6b92c8,
        rasterSunIntensity: 3.1,
        rasterHemiIntensity: 0.78,
        env: {
          mode: 'atmosphere',
          sunDirection: sunDir,
          sunColor: new THREE.Color(0xffd2a1),
          sunIntensityLux: 52000,
          sunAngularDiameterDeg: 0.9,
          skyLightIntensity: 1.0,
          ev100: 12.6,
          groundAlbedo: volcanic ? [0.24, 0.1, 0.07] : [0.2, 0.22, 0.18],
          rayleighScale: volcanic ? 0.85 : 1.15,
          mieScale: volcanic ? 2.4 : 1.5,
          fogDensity: volcanic ? 0.0025 : 0.0009,
          fogColor: volcanic ? [0.68, 0.36, 0.22] : [0.74, 0.68, 0.64],
        },
      }
    }
  }
}

export async function buildMiraDemoScene(
  sceneId: DemoSceneId,
  vehicleId: DemoVehicleId,
  timeId: DemoTimeId,
  headlightsOn: boolean,
  renderer: THREE.WebGPURenderer,
): Promise<BuiltMiraDemoScene> {
  await initPhysics()
  const world = createWorld(9.81)
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(120, 1, 120)
      .setTranslation(0, -1, 0)
      .setFriction(1)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
  )

  const scene = new THREE.Scene()
  scene.name = `mira-rt-${sceneId}-${vehicleId}`

  const flatTerrain: Terrain = {
    size: 4000,
    heightAt: () => 0,
    normalAt: (_x, _z, out) => out.set(0, 1, 0),
    spawnPoint: () => ({ position: new THREE.Vector3(0, 1, 0), heading: 0 }),
    dispose() {},
  }

  // 1. Build real Mira procedural vehicle and settle it cleanly via Rapier physics.
  const eyeStandIn = new THREE.Object3D()
  const vehicleScene = new THREE.Scene()
  const fakeGame = {
    world,
    scene: vehicleScene,
    input: { state: emptyInput() },
    camera: eyeStandIn,
    renderer,
  } as unknown as Game

  const vehicle = createVehicle(fakeGame, flatTerrain, vehicleId as VehicleKind, new THREE.Vector3(0, 1.8, 0), 0, 0)
  vehicle.isLocal = false
  await waitVehicleLoaded(vehicle)

  const stepPhysics = () => {
    vehicle.fixedUpdate(FIXED_DT)
    world.step()
    vehicle.postPhysics(FIXED_DT)
  }
  for (let i = 0; i < 120; i++) stepPhysics()
  const rest = vehicle.body.translation()
  vehicle.body.setBodyType(RAPIER.RigidBodyType.Fixed, true)
  vehicle.teleport(new THREE.Vector3(0, rest.y, 0), 0)
  stepPhysics()
  vehicle.update(0, 1)

  const vehicleRoot = new THREE.Group()
  vehicleRoot.name = `hero-${vehicleId}`
  vehicle.object.removeFromParent()
  vehicleRoot.add(vehicle.object)
  vehicleRoot.updateMatrixWorld(true)

  // Ground vehicle cleanly onto y = 0 courtyard plane.
  const vBox = new THREE.Box3().setFromObject(vehicleRoot)
  if (Number.isFinite(vBox.min.y)) {
    vehicle.object.position.y -= vBox.min.y
  }
  // Angle vehicle into a classic hero FRONT 3/4 stance facing diagonally toward the foreground camera!
  const baseHeading = Math.PI - 0.56
  vehicleRoot.rotation.y = baseHeading
  scene.add(vehicleRoot)

  // Attach real SpotLight headlights + emissive lenses on the vehicle's nose.
  const headlights: THREE.SpotLight[] = []
  const headlightLenses: THREE.Mesh[] = []
  const localBox = new THREE.Box3().setFromObject(vehicle.object)
  const noseZ = Number.isFinite(localBox.min.z) ? localBox.min.z + 0.08 : -2.0
  const halfW = Number.isFinite(localBox.max.x) ? Math.max(0.55, localBox.max.x * 0.56) : 0.85
  const lampY = Number.isFinite(localBox.max.y) ? localBox.min.y + (localBox.max.y - localBox.min.y) * 0.44 : 0.75

  const lensGeo = new THREE.SphereGeometry(0.11, 14, 10)
  const lensMat = new THREE.MeshStandardMaterial({
    color: 0xfff5dc,
    roughness: 0.12,
    metalness: 0.0,
    emissive: new THREE.Color(0xfff0c8),
    emissiveIntensity: headlightsOn ? 22 : 0,
  })
  lensMat.userData.showroom = 'lamp'

  for (const side of [-1, 1]) {
    const lens = new THREE.Mesh(lensGeo, lensMat)
    lens.position.set(side * halfW, lampY, noseZ)
    lens.castShadow = false
    vehicleRoot.add(lens)
    headlightLenses.push(lens)

    const spot = new THREE.SpotLight(0xfff2d6, headlightsOn ? 28 : 0, 58, 0.58, 0.45, 2)
    spot.position.set(side * halfW, lampY + 0.04, noseZ - 0.15)
    spot.target.position.set(side * halfW * 0.65, 0.15, noseZ - 16)
    spot.castShadow = true
    spot.userData.radius = 0.16
    spot.userData.rtIntensityScale = 36
    vehicleRoot.add(spot)
    vehicleRoot.add(spot.target)
    headlights.push(spot)
  }

  // 2. Build the selected real Mira procedural environment.
  let defaultCamera: CameraPreset = { pos: [5.4, 2.35, 6.2], target: [0.0, 1.05, -0.4] }

  if (sceneId === 'alpine-base') {
    const { mesh: terrainMesh, heightAt } = buildMiraTerrainPatch(KIND_ALPINE, 2, 4242, 140, 84, 15, 34)
    scene.add(terrainMesh)

    // Real Mira Space Base (Spiral Skydeck with Buckminster geodesic glass dome & glowing beacons)
    // Placed cleanly behind the sun-drenched arrival pad so pillars never obstruct the hero vehicle.
    const plan = generateWorldSpaceBase('spiral-skydeck', 2, 7711)
    const built = buildSpaceBaseGeometry(plan, 0)
    const baseGroup = buildSpaceBaseThreeGroup(built)
    baseGroup.scale.setScalar(0.32)
    baseGroup.position.set(-18.0, -0.05, -36.0)
    baseGroup.rotation.y = 0.48
    scene.add(baseGroup)

    // Real Mira procedural Alpine conifers & pines
    scene.add(buildMiraFloraGroup(sceneId, heightAt, 9001))

    // Polished basalt arrival pad ring directly under the hero vehicle to showcase crisp reflections!
    const padGeo = new THREE.CylinderGeometry(7.2, 7.6, 0.12, 48)
    const padMat = new THREE.MeshStandardMaterial({
      color: 0x2a303a,
      roughness: 0.18,
      metalness: 0.25,
    })
    const pad = new THREE.Mesh(padGeo, padMat)
    pad.position.set(0, -0.06, 0)
    pad.receiveShadow = true
    scene.add(pad)

    // Glowing cyan docking ring inlaid around the arrival pad (casts subtle bounced GI on vehicle flanks!)
    const ringGeo = new THREE.TorusGeometry(6.8, 0.08, 12, 64)
    ringGeo.rotateX(Math.PI / 2)
    const ringMat = new THREE.MeshStandardMaterial({
      color: 0x52e5ff,
      roughness: 0.2,
      metalness: 0.0,
      emissive: new THREE.Color(0x3ad8ff),
      emissiveIntensity: 6.5,
    })
    ringMat.userData.showroom = 'glow'
    const ring = new THREE.Mesh(ringGeo, ringMat)
    ring.position.set(0, 0.02, 0)
    scene.add(ring)

    defaultCamera = { pos: [5.6, 2.3, 6.4], target: [-0.8, 1.15, -1.8] }
  } else if (sceneId === 'volcanic-fire') {
    const { mesh: terrainMesh, heightAt } = buildMiraTerrainPatch(KIND_VOLCANIC, 0, 1337, 140, 84, 14, 32)
    scene.add(terrainMesh)

    // Real Mira Mire Spire Atrium Space Base silhouetted against the volcanic ridge
    const plan = generateWorldSpaceBase('mire-spire-atrium', 0, 4421)
    const built = buildSpaceBaseGeometry(plan, 0)
    const baseGroup = buildSpaceBaseThreeGroup(built)
    baseGroup.scale.setScalar(0.36)
    baseGroup.position.set(-14.0, -0.05, -22.0)
    baseGroup.rotation.y = 0.55
    scene.add(baseGroup)

    // Glowing molten lava river right beside the vehicle — casts REAL orange bounced GI onto the vehicle!
    const lavaGeo = new THREE.PlaneGeometry(5.5, 42, 16, 48)
    lavaGeo.rotateX(-Math.PI / 2)
    const lavaMat = new THREE.MeshStandardMaterial({
      color: 0xff5a12,
      roughness: 0.3,
      metalness: 0.0,
      emissive: new THREE.Color(0xff4a08),
      emissiveIntensity: 11.5,
    })
    lavaMat.userData.showroom = 'glow'
    const lava = new THREE.Mesh(lavaGeo, lavaMat)
    lava.position.set(-5.8, 0.03, -2.5)
    lava.rotation.y = 0.18
    scene.add(lava)

    // Subtle raster fill point light for lava so Standard Mira gets an honest comparison too
    const lavaFill = new THREE.PointLight(0xff5e18, 14, 24, 2)
    lavaFill.position.set(-4.8, 1.2, -1.2)
    lavaFill.castShadow = false
    lavaFill.userData.rtIntensityScale = 12
    scene.add(lavaFill)

    // Real Mira procedural volcanic glowing crystals & snags
    scene.add(buildMiraFloraGroup(sceneId, heightAt, 5150))

    // Obsidian basalt plinth under the vehicle
    const padGeo = new THREE.CylinderGeometry(6.8, 7.2, 0.12, 48)
    const padMat = new THREE.MeshStandardMaterial({
      color: 0x1a1820,
      roughness: 0.14,
      metalness: 0.3,
    })
    const pad = new THREE.Mesh(padGeo, padMat)
    pad.position.set(0.8, -0.06, 0)
    pad.receiveShadow = true
    scene.add(pad)

    defaultCamera = { pos: [5.5, 2.25, 5.9], target: [-0.9, 1.0, -1.2] }
  } else {
    // Mira Glass & Chrome Architectural Showroom
    const floorGeo = new THREE.CylinderGeometry(28, 28, 0.2, 64)
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0x1e232c,
      roughness: 0.1,
      metalness: 0.35,
    })
    const floor = new THREE.Mesh(floorGeo, floorMat)
    floor.position.set(0, -0.1, 0)
    floor.receiveShadow = true
    scene.add(floor)

    // Matte curved cyclorama backdrop wall for rich colour-bleed GI
    const wallGeo = new THREE.CylinderGeometry(22, 22, 12, 48, 1, true, Math.PI * 0.65, Math.PI * 0.7)
    const wallMat = new THREE.MeshStandardMaterial({
      color: 0x353c48,
      roughness: 0.85,
      metalness: 0.0,
      side: THREE.DoubleSide,
    })
    const wall = new THREE.Mesh(wallGeo, wallMat)
    wall.position.set(0, 6, 0)
    wall.receiveShadow = true
    scene.add(wall)

    // Physical overhead studio softbox strips (true area emitters!)
    const stripGeo = new THREE.BoxGeometry(10, 0.12, 1.6)
    const warmStripMat = new THREE.MeshStandardMaterial({
      color: 0xfff3e0,
      emissive: new THREE.Color(0xffe8cc),
      emissiveIntensity: 18,
      roughness: 0.2,
    })
    warmStripMat.userData.showroom = 'lamp'
    const coolStripMat = new THREE.MeshStandardMaterial({
      color: 0xd8ecff,
      emissive: new THREE.Color(0xb8dcff),
      emissiveIntensity: 16,
      roughness: 0.2,
    })
    coolStripMat.userData.showroom = 'lamp'

    const s1 = new THREE.Mesh(stripGeo, warmStripMat)
    s1.position.set(-3.2, 6.2, -1.5)
    s1.rotation.z = -0.18
    scene.add(s1)

    const s2 = new THREE.Mesh(stripGeo, coolStripMat)
    s2.position.set(3.4, 5.8, 1.2)
    s2.rotation.z = 0.22
    scene.add(s2)

    // Refractive crystal glass pillars flanking the vehicle to showcase true glass refraction & caustics
    const pillarGeo = new THREE.BoxGeometry(0.9, 3.6, 0.9)
    const pillarMat = new THREE.MeshPhysicalMaterial({
      color: 0xc2eeff,
      roughness: 0.03,
      metalness: 0.0,
      transmission: 0.94,
      ior: 1.52,
      transparent: true,
      opacity: 0.35,
    })
    pillarMat.userData.showroom = 'glass'
    for (const [px, pz] of [[-4.2, -3.2], [4.4, -3.4]] as const) {
      const p = new THREE.Mesh(pillarGeo, pillarMat)
      p.position.set(px, 1.8, pz)
      p.rotation.y = 0.35
      p.castShadow = true
      scene.add(p)
    }

    // Accent emissive strips along the plinth edge
    const accentGeo = new THREE.BoxGeometry(0.14, 2.8, 0.14)
    const accentMat = new THREE.MeshStandardMaterial({
      color: 0xff6a24,
      emissive: new THREE.Color(0xff5a18),
      emissiveIntensity: 12,
    })
    accentMat.userData.showroom = 'glow'
    const a1 = new THREE.Mesh(accentGeo, accentMat)
    a1.position.set(-5.2, 1.4, -2.6)
    scene.add(a1)

    defaultCamera = { pos: [4.8, 1.95, 5.4], target: [0.0, 0.95, -0.2] }
  }

  // 3. Lights for Standard Mira WebGPU (kept matched with ThreeRT physical sun & sky).
  const sunLight = new THREE.DirectionalLight(0xffe0b8, 3.0)
  sunLight.castShadow = true
  sunLight.shadow.mapSize.set(2048, 2048)
  sunLight.shadow.camera.near = 1
  sunLight.shadow.camera.far = 160
  sunLight.shadow.camera.left = -36
  sunLight.shadow.camera.right = 36
  sunLight.shadow.camera.top = 36
  sunLight.shadow.camera.bottom = -36
  sunLight.shadow.bias = -0.0003
  sunLight.shadow.normalBias = 0.045
  scene.add(sunLight)
  scene.add(sunLight.target)

  const hemiLight = new THREE.HemisphereLight(0xbad4ff, 0x2e2a24, 0.8)
  scene.add(hemiLight)

  const applyTimeOfDay = (nextTime: DemoTimeId, lampsOn: boolean): ThreeRtEnvironmentConfig => {
    const cfg = makeTimeConfig(sceneId, nextTime)
    sunLight.position.copy(cfg.sunDir).multiplyScalar(60)
    sunLight.target.position.set(0, 0, 0)
    sunLight.color.copy(cfg.env.sunColor)
    sunLight.intensity = cfg.rasterSunIntensity
    hemiLight.intensity = cfg.rasterHemiIntensity
    scene.background = new THREE.Color(cfg.rasterBg)
    lensMat.emissiveIntensity = lampsOn ? 24 : 0
    for (const sl of headlights) sl.intensity = lampsOn ? (nextTime === 'night' ? 42 : 24) : 0
    return cfg.env
  }

  const initialEnv = applyTimeOfDay(timeId, headlightsOn)

  // Estimate scene triangle count.
  let triangleEstimate = 0
  scene.traverse(o => {
    if ((o as THREE.InstancedMesh).isInstancedMesh) {
      const im = o as THREE.InstancedMesh
      const idx = im.geometry.getIndex()
      const pos = im.geometry.getAttribute('position')
      const tris = idx ? idx.count / 3 : pos ? pos.count / 3 : 0
      triangleEstimate += Math.round(tris * im.count)
    } else if ((o as THREE.Mesh).isMesh) {
      const m = o as THREE.Mesh
      const idx = m.geometry.getIndex()
      const pos = m.geometry.getAttribute('position')
      triangleEstimate += Math.round(idx ? idx.count / 3 : pos ? pos.count / 3 : 0)
    }
  })

  // Dynamic driving state (figure-8 cruise or WASD inside the courtyard).
  let cruisePhase = 0
  let driveX = 0, driveZ = 0, driveYaw = baseHeading, driveSpeed = 0

  const step = (
    dt: number,
    opts: { driveMode: 'parked' | 'cruise' | 'wasd'; keys: ReadonlySet<string>; headlightsOn: boolean },
  ) => {
    const clampedDt = Math.min(dt, 0.05)
    lensMat.emissiveIntensity = opts.headlightsOn ? 24 : 0
    for (const sl of headlights) {
      sl.intensity = opts.headlightsOn ? (initialEnv.mode === 'night' ? 42 : 24) : 0
    }

    if (opts.driveMode === 'cruise') {
      cruisePhase += clampedDt * 0.48
      const r = 4.6
      const nx = Math.sin(cruisePhase) * r
      const nz = Math.sin(cruisePhase * 2) * r * 0.45
      const dx = nx - driveX, dz = nz - driveZ
      if (Math.hypot(dx, dz) > 1e-4) driveYaw = Math.atan2(-dx, -dz)
      driveX = nx; driveZ = nz
      vehicleRoot.position.set(driveX, 0, driveZ)
      vehicleRoot.rotation.y = driveYaw
      vehicle.input.y = 0.65
      vehicle.input.x = Math.cos(cruisePhase * 2) * 0.45
      vehicle.update(clampedDt, 1)
    } else if (opts.driveMode === 'wasd') {
      const fwd = (opts.keys.has('KeyW') || opts.keys.has('ArrowUp') ? 1 : 0) -
        (opts.keys.has('KeyS') || opts.keys.has('ArrowDown') ? 1 : 0)
      const steer = (opts.keys.has('KeyA') || opts.keys.has('ArrowLeft') ? 1 : 0) -
        (opts.keys.has('KeyD') || opts.keys.has('ArrowRight') ? 1 : 0)
      driveSpeed += (fwd * 8.5 - driveSpeed) * Math.min(1, clampedDt * 4.5)
      driveYaw += steer * (driveSpeed >= -0.1 ? 1 : -1) * Math.min(1, Math.abs(driveSpeed) * 0.35 + 0.15) * clampedDt * 1.9
      driveX -= Math.sin(driveYaw) * driveSpeed * clampedDt
      driveZ -= Math.cos(driveYaw) * driveSpeed * clampedDt
      const dist = Math.hypot(driveX, driveZ)
      if (dist > 11.5) { driveX *= 11.5 / dist; driveZ *= 11.5 / dist }
      vehicleRoot.position.set(driveX, 0, driveZ)
      vehicleRoot.rotation.y = driveYaw
      vehicle.input.y = fwd
      vehicle.input.x = -steer
      vehicle.update(clampedDt, 1)
    } else {
      // Parked: stay perfectly still so ThreeRT temporal accumulation converges cleanly!
      if (driveX !== 0 || driveZ !== 0 || Math.abs(driveYaw - baseHeading) > 1e-3) {
        driveX = 0; driveZ = 0; driveYaw = baseHeading; driveSpeed = 0; cruisePhase = 0
        vehicleRoot.position.set(0, 0, 0)
        vehicleRoot.rotation.y = baseHeading
      }
      vehicle.input.y = 0
      vehicle.input.x = 0
      vehicle.update(0, 1)
    }
  }

  return {
    scene,
    vehicleRoot,
    vehicle,
    headlights,
    headlightLenses,
    sunLight,
    hemiLight,
    defaultCamera,
    envConfig: initialEnv,
    triangleEstimate,
    step,
    applyTimeOfDay,
    dispose() {
      vehicle.dispose()
      world.free()
      scene.traverse(o => {
        if ((o as THREE.Mesh).isMesh) {
          const m = o as THREE.Mesh
          m.geometry.dispose()
          if (Array.isArray(m.material)) m.material.forEach(mm => mm.dispose())
          else m.material.dispose()
        }
      })
    },
  }
}
