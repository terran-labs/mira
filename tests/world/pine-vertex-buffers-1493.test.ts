import { expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { attribute, mrt, nodeObject, output, uniform } from 'three/tsl'
import { createWorld, initPhysics } from '../../src/core/physics'
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import { applyCurve } from '../../src/world/curve'
import { CurvedVelocity } from '../../src/fx/post/CurvedVelocity'
import { lodDitherKeep } from '../../src/world/lod/lodFadeNode'
import { lodWholeShape } from '../../src/world/lod/lodInstances'
import { applyPlanet } from '../../src/world/planets'
import { ArchipelagoFerns, buildFernGeometry } from '../../src/world/terrain/ArchipelagoFerns'
import { growPlant as growBadlands } from '../../src/world/terrain/badlandsFlora/plants'
import { createSurface as badlandsSurface } from '../../src/world/terrain/badlandsFlora/surface'
import { desertBatchSize } from '../../src/world/terrain/biomeFlora/biomeFloraForest'
import { MAX_DESERT_PLANTS } from '../../src/world/terrain/biomeFlora/desertLayout'
import { grow as growDesert } from '../../src/world/terrain/biomeFlora/desertSpecies'
import { desertSurface } from '../../src/world/terrain/biomeFlora/biomeFloraMaterial'
import { solidGeometry } from '../../src/world/terrain/BenthicReef'
import { stationaryHistory } from '../../src/world/terrain/chainSlots'
import { ClipmapField, GroundReader } from '../../src/world/terrain/clipmapField'
import { createFireFlora } from '../../src/world/terrain/fireFlora/FireFlora'
import { fireBaseGround } from '../../src/world/terrain/fireFlora/layout'
import * as fire from '../../src/world/terrain/fireFlora/surface'
import { SPECIES } from '../../src/world/terrain/forest'
import { applyGlacialLight, createGlacialFloraMaterial, glacialFoot } from '../../src/world/terrain/glacialFlora/glacialMaterial'
import { grow as growGlacial } from '../../src/world/terrain/glacialFlora/glacialSpecies'
import { Grottos } from '../../src/world/terrain/Grottos'
import { buildGrottoShroom } from '../../src/world/terrain/grottoShapes'
import { groveFernMaterial } from '../../src/world/terrain/groveFerns'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { grow as growMire } from '../../src/world/terrain/mireFlora/flora'
import { createMoss } from '../../src/world/terrain/mireFlora/geckoMoss'
import { lobe } from '../../src/world/terrain/mireFlora/lobes'
import { lobeSurface } from '../../src/world/terrain/mireFlora/lobeSurface'
import * as planting from '../../src/world/terrain/mireFlora/planting'
import { surface as mireSurface } from '../../src/world/terrain/mireFlora/surface'
import { growPlant as growGlass } from '../../src/world/terrain/obsidianFlora/plants'
import { obsidianSurface } from '../../src/world/terrain/obsidianFlora/surface'
import { largeFern } from '../../src/world/terrain/redwoods/largeFern'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings, terrainIslandRadius, terrainPlanetSize } from '../../src/world/terrain/settings'
import { buildShoreStoneGeometry, createShoreBoulderMaterial, SHORE_DETAIL } from '../../src/world/terrain/ShoreBoulders'
import { type BloomSkin, createStarBlooms, freeBloomSkin } from '../../src/world/terrain/starBloom/StarBlooms'
import { SucculentGroves } from '../../src/world/terrain/SucculentGroves'
import { Trees, treeShape } from '../../src/world/terrain/trees'
import { MAX_TROPIC_CANOPY, MAX_TROPIC_LAGOON } from '../../src/world/terrain/tropicFlora/tropicLayout'
import { createTropicLagoonMaterial, createTropicLandMaterial } from '../../src/world/terrain/tropicFlora/tropicMaterial'
import { grow as growTropic } from '../../src/world/terrain/tropicFlora/tropicSpecies'
import { rootInGround, setFootGround, usePlantIrradiance } from '../../src/world/terrain/vegBlend'
import { heightFog, weatherFog } from '../../src/world/weather/fog'
import { standInRenderer } from '../helpers/standInGpu'
import { WEBGPU_MAX_VERTEX_BUFFERS } from '../lib/shaderScope'
import { sharedTerrain } from './sharedTerrain'

const WEBGPU_MAX_VERTEX_ATTRIBUTES = 16

/** Count the inputs of the actual velocity pipeline. A matrix can use four locations in one buffer. */
async function checkLayout(name: string, geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[],
  capacity: number, tint: boolean, userData: THREE.Object3D['userData'] = {}) {
  const { renderer } = await standInRenderer()
  const { device } = renderer.backend as unknown as { device: GPUDevice }
  Object.assign(device.limits, { maxUniformBufferBindingSize: 65536 })
  // Three clears its reusable descriptor as soon as the device call returns.
  const create = device.createRenderPipeline.bind(device)
  const layouts: { buffers: number; locations: number[] }[] = []
  device.createRenderPipeline = descriptor => {
    if (descriptor.fragment && Array.from(descriptor.fragment.targets).length === 2) {
      const buffers = Array.from(descriptor.vertex.buffers!)
      const locations = buffers.flatMap(b => b ? Array.from(b.attributes, a => a.shaderLocation) : [])
      layouts.push({ buffers: buffers.length, locations })
    }
    return create(descriptor)
  }
  const target = new THREE.RenderTarget(4, 4, { count: 2 })
  target.textures[0].name = 'output'
  target.textures[1].name = 'velocity'
  renderer.setRenderTarget(target)
  renderer.setMRT(mrt({ output, velocity: nodeObject(new CurvedVelocity()) }))
  const scene = new THREE.Scene()
  // Without direct light, Three can discard normal inputs used by the daytime pass.
  scene.add(new THREE.DirectionalLight())
  scene.fogNode = weatherFog(heightFog(uniform(new THREE.Color(0x88aacc)), uniform(0.0002)))
  const mesh = new THREE.InstancedMesh(geometry, material, capacity)
  mesh.userData = userData
  mesh.count = 2
  if (tint) mesh.setColorAt(0, new THREE.Color())
  mesh.frustumCulled = false
  mesh.receiveShadow = true
  try {
    renderer.render(scene.add(mesh), new THREE.PerspectiveCamera())
    const label = `${name}, ${capacity} allocated, ${mesh.count} drawn`
    expect(layouts, label).not.toHaveLength(0)
    for (const { buffers, locations } of layouts) {
      if (buffers >= WEBGPU_MAX_VERTEX_BUFFERS || Math.max(...locations) >= WEBGPU_MAX_VERTEX_ATTRIBUTES - 1) {
        console.info('At the limit', label, buffers, 'buffers', locations.length, 'locations')
      }
      expect.soft(buffers, label).toBeLessThanOrEqual(WEBGPU_MAX_VERTEX_BUFFERS)
      expect.soft(locations.length, label).toBeLessThanOrEqual(WEBGPU_MAX_VERTEX_ATTRIBUTES)
      expect.soft(Math.max(...locations), label).toBeLessThan(WEBGPU_MAX_VERTEX_ATTRIBUTES)
    }
  } finally {
    device.createRenderPipeline = create
    mesh.dispose()
    target.dispose()
    renderer.dispose()
  }
}

it('fits desktop plants and their motion history within both WebGPU vertex limits', async () => {
  await initPhysics()
  const profile = qualityProfile.value, level = qualityLevel.value
  qualityProfile.value = 2
  qualityLevel.value = 4
  applyPlanet('alpine', 4, { fresh: true })
  const reader = new GroundReader(), look = createTerrainMaterial()
  reader.follow(new ClipmapField())
  setFootGround({ reader, look })
  const world = createWorld(9.81), scene = new THREE.Scene()
  const sampler = new HeightSampler(sharedTerrain(4, currentTerrainSettings()))
  const trees = new Trees(scene, sampler, new THREE.PerspectiveCamera(), world)
  try {
    // Trees supplies the real ground blend, curve, lighting and position history.
    // Every conifer of the same layout shares one material and shader.
    const layouts = new Map<string, THREE.InstancedMesh>()
    const patches = new Map<string, THREE.InstancedMesh>()
    scene.traverse(m => {
      if (!(m instanceof THREE.InstancedMesh)) return
      if (['Bank shrub leaves', 'Sierra needle shoots', 'Alpine close needles'].includes(m.material.name)) patches.set(m.material.name, m)
      if (/^Conifer \d+ base$/.test(m.name)) {
        layouts.set(Object.keys(m.geometry.attributes).sort().join(','), m)
      }
    })
    expect([...layouts.values()].some(m => m.geometry.hasAttribute('pineShoot'))).toBe(true)
    for (const mesh of layouts.values()) {
      for (const capacity of [1000, 1025]) await checkLayout(mesh.name, mesh.geometry, mesh.material, capacity, !!mesh.instanceColor)
    }
    expect(patches.has('Bank shrub leaves')).toBe(true)
    for (const [name, mesh] of patches) await checkLayout(name, mesh.geometry, mesh.material, 1025, !!mesh.instanceColor, mesh.userData)
    const bush = treeShape(SPECIES.bush), crystal = treeShape(SPECIES.crystal)
    try {
      await checkLayout('Bush and cactus', bush, trees['material'], 1025, true)
      await checkLayout('Fire crystal', crystal, trees['glow'], 1025, true)
    } finally {
      bush.dispose()
      crystal.dispose()
    }
    await checkPlants(world, sampler)
    await checkFire()
  } finally {
    trees.dispose()
    world.free()
    setFootGround(null)
    reader.dispose()
    look.dispose()
    qualityProfile.value = profile
    qualityLevel.value = level
    applyPlanet('volcanic', 1)
  }
})

// At 1,025 matrices Three can no longer fit the batch into a 64 KiB uniform buffer.
// Include the fading edges, since a solid mesh can have one fewer input.
async function checkPlants(world: ReturnType<typeof createWorld>, sampler: HeightSampler) {
  const scene = new THREE.Scene(), map = new THREE.DataTexture(new Uint8Array([0, 0, 128, 255]), 1, 1)
  const stream = (width: number) => new THREE.InstancedBufferAttribute(new Float32Array(1025 * width), width)
  async function edge(name: string, shape: THREE.BufferGeometry, material: THREE.Material, tint = false, capacity = 1025) {
    const geometry = lodWholeShape(shape, capacity)
    try {
      await checkLayout(name, geometry, material, capacity, tint)
    } finally {
      geometry.dispose()
      shape.dispose()
      material.dispose()
    }
  }

  const mushrooms = new Grottos(scene, world, sampler, undefined, () => 0, () => false, true, undefined, true)
  const moss = createMoss(scene, [{ kind: 'reef', x: 0, y: 0, z: 0, ground: () => 0 }], () => 0.5, false, uniform(1))
  const fern = largeFern(7, 'far'), leaves = groveFernMaterial()
  const cap = solidGeometry(buildGrottoShroom(0, 0, 1), true)
  try {
    await checkLayout('Grove fern', fern, leaves, 4096, true)
    await checkOtherBiomes(scene, sampler, map)
    // Above 1,024 slots Desert would need nine buffers. Allow every grove to plant
    // a single species and include the room the forest reserves for edits.
    await edge('Desert flora', growDesert('Sunvault', 1, 802), desertSurface(map, false).mat, true, desertBatchSize(MAX_DESERT_PLANTS))
    await edge('Tropic lagoon', growTropic(2, 1), createTropicLagoonMaterial(map, false), true, MAX_TROPIC_LAGOON)
    // With planting deferred, select the woodland finish that normally comes from the world.
    mushrooms['setFinish'](false)
    // The largest formation is a ring of nine to thirteen, divided into batches by variant.
    await checkLayout('Grotto mushrooms', cap, mushrooms['material'], 13, true)
    mushrooms['setFinish'](true)
    // Frozen ground binds both colour and slope in place of instance tint.
    const frozen = solidGeometry(buildGrottoShroom(0, 0, 1, 0, true), true)
    try {
      await checkLayout('Glacial mushrooms', frozen, mushrooms['material'], 13, false, {
        iceGround: new THREE.InstancedBufferAttribute(new Float32Array(13 * 3), 3),
        iceNormal: new THREE.InstancedBufferAttribute(new Float32Array(13 * 3), 3),
      })
    } finally {
      frozen.dispose()
    }
    for (const kind of [0, 1] as const) {
      await edge(kind ? 'Cathedral Fig' : 'Sunscroll Tree Fern', growTropic(kind, 1), createTropicLandMaterial(map, false), true, MAX_TROPIC_CANOPY)
    }
    const cobble = buildShoreStoneGeometry(SHORE_DETAIL.cobbleCoarse, 1).setAttribute('aStoneSite', stream(4))
    const granite = createShoreBoulderMaterial()
    granite.maskNode = lodDitherKeep(attribute<'float'>('lodFade', 'float'))
    await edge('Cobble edge', cobble, granite)
    const land = mireSurface(map, true)
    const floating = mireSurface(map, true, land)
    const cups = lobeSurface(map, land, true)
    await edge('Mire foliage', growMire('spire', 1, 802), land.material)
    await edge('Mire lotus', growMire('lotus', 1, 802), floating.material)
    // Full: these already use all 8 vertex buffers WebGPU allows. Put a new input into a buffer they have, or none is drawn.
    await edge('Mire rain cups', lobe('ripple', 1).setAttribute('veinCentre', stream(1)), cups)
    const pad = moss.pads[0]
    await checkLayout(pad.name, pad.geometry, pad.material, pad.instanceMatrix.count, false)
    await checkBlooms(scene, sampler)
  } finally {
    fern.dispose()
    leaves.dispose()
    cap.dispose()
    mushrooms.dispose()
    moss.dispose()
    map.dispose()
  }
}

// The materials in these biomes have no fade input, except on the edge of a fern stand.
async function checkOtherBiomes(scene: THREE.Scene, sampler: HeightSampler, map: THREE.Texture) {
  const camera = new THREE.PerspectiveCamera()
  const cascade = new ArchipelagoFerns(scene, sampler, camera)
  const succulent = new SucculentGroves(scene, undefined, sampler, camera, () => 0, () => false)
  const fern = buildFernGeometry('far'), rim = lodWholeShape(fern, 14)
  const fronds = cascade['fernMaterial'](false, true)
  const glass = growGlass('moss', 2), obsidian = obsidianSurface(4096)
  const tree = growBadlands('cottonwood', 1), dry = badlandsSurface(map)
  const ice = growGlacial('bristlecone', 2, 802), skin = createGlacialFloraMaterial(map)
  try {
    applyGlacialLight(skin)
    usePlantIrradiance(skin.material)
    rootInGround(skin.material, glacialFoot())
    Object.assign(skin.material, { stationaryPositionHistory: stationaryHistory() })
    applyCurve(skin.material, 'instance')
    await checkLayout('Glacial flora', ice, skin.material, 1025, true)
    await checkLayout('Badlands flora', tree, dry.material, 1025, true)
    await checkLayout('Obsidian flora', glass, obsidian.material, 512, true)
    await checkLayout('Cascade fern edge', rim, fronds, 14, true)
    await checkLayout('Mire succulents', succulent['rosetteGeos'].lod0, succulent.material, 1025, false)
  } finally {
    for (const resource of [fern, rim, fronds, glass, obsidian.material, tree, dry.material, ice, skin.material, cascade, succulent]) resource.dispose()
  }
}

// One planted flower is enough to get the game's full allocation, including its edge mesh.
async function checkBlooms(scene: THREE.Scene, sampler: HeightSampler) {
  const sites = vi.spyOn(planting, 'mireBlooms').mockReturnValue([{ x: 0, y: 0, z: 0, scale: 1, yaw: 0, phase: 0, response: 0 }])
  const kept: { skin?: BloomSkin } = {}
  let blooms: ReturnType<typeof createStarBlooms> | undefined
  try {
    blooms = createStarBlooms(scene, sampler, () => 0, [], undefined, undefined, undefined, kept)
    const { outer, edge } = kept.skin!
    const { mesh } = outer[0]
    await checkLayout(mesh.name, mesh.geometry, edge.material, mesh.instanceMatrix.count, false)
  } finally {
    sites.mockRestore()
    blooms?.dispose()
    freeBloomSkin(kept.skin)
  }
}

// Let Fire allocate its own batches, including the extra room for editing the world.
async function checkFire() {
  applyPlanet('volcanic', 11685, { fresh: true, resetWorld: true })
  const settings = { ...currentTerrainSettings(), planetSize: terrainPlanetSize.def.max!, islandRadius: terrainIslandRadius.def.max! }
  const scene = new THREE.Scene(), sampler = new HeightSampler(sharedTerrain(11685, settings))
  const { liquid, banks } = fireBaseGround(sampler)
  const { renderer } = await standInRenderer()
  const atlas = vi.spyOn(fire, 'atlas').mockReturnValue(new THREE.DataTexture(new Uint8Array(4), 1, 1))
  // The atlas bake needs a browser. Only the instanced geometry is under test.
  renderer.render = () => {}
  let plants: ReturnType<typeof createFireFlora> | undefined
  try {
    plants = createFireFlora(scene, renderer, sampler, liquid, banks, new THREE.Vector3(0, 1, 0))
    const batches = scene.children.filter((m): m is THREE.InstancedMesh => m instanceof THREE.InstancedMesh)
    const rosettes = batches.filter(m => m.name.startsWith('Fire rosette '))
    expect(rosettes).toHaveLength(3)
    // The public world is too small to exercise the matrix buffers. Keep testing the
    // larger layout even if a later planting pass thins out this particular seed.
    for (const mesh of rosettes) {
      await checkLayout(mesh.name, mesh.geometry, mesh.material, Math.max(1025, mesh.instanceMatrix.count), false)
    }
    const spring = batches.find(m => m.name === 'Fire fern mid')!
    await checkLayout(spring.name, spring.geometry, spring.material, 1025, false, spring.userData)
  } finally {
    plants?.dispose()
    atlas.mockRestore()
    renderer.dispose()
  }
}
