// Authoring entry only. Render one frame from stock game geometry, with no
// animation loop, room, player input or wall clock driving the composition.
import { params } from '../../shared/params'
import { liquidWaves } from '../../src/world/water/liquidWaves'
import * as T from 'three/webgpu'
import { planetById } from '../../src/world/planetRecipes'
import { settingsForRecipe } from '../../src/world/planetMap'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createTerrainMeshes } from '../../src/world/terrain/mesh'
import { paletteFor } from '../../src/world/terrain/palettes'
import { createWaterSurface } from '../../src/world/water/surface'
import { buildBedTexture } from '../../src/world/water/bed'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { SkyEnvironmentMap } from '../../src/world/sky/SkyEnvironmentMap'
import { betaM, betaR, sunDirection, sunE } from '../../src/world/sky/skyMath'
import { currentSkyParams } from '../../src/world/sky/skyParams'
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'
import { HoverBody } from '../../src/vehicles/hover/HoverBody'
import { LOWWING_SPEC } from '../../src/vehicles/hover/lowwing'

const shore = { x: -88, z: 21 }

export async function capture() {
  const renderer = new T.WebGPURenderer({ antialias: true, forceWebGL: true })
  renderer.setSize(1280, 720)
  renderer.shadowMap.enabled = true
  await renderer.init()
  renderer.toneMapping = T.ACESFilmicToneMapping
  renderer.toneMappingExposure = 0.33
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera(43, 16 / 9, 0.1, 12000)
  const recipe = planetById('archipelago')!
  for (const [id, value] of Object.entries(recipe.values)) params.set(id, value)
  const data = generateTerrain(11, settingsForRecipe(recipe))
  const heights = new HeightSampler(data)
  const ground = createTerrainMaterial()
  ground.setLook(data.settings.look, false, false, data.settings.snowLine * data.layout.volcano.height)
  ground.setSea(0)
  ground.setSummit(data.layout.volcano.height)
  ground.setRoads(data.roads, data.size, data.layout.spawns)
  const islands = createTerrainMeshes(data, ground.material)
  scene.add(islands.group)

  const dir = new T.Vector3(...sunDirection(14.5, 32, 20))
  const sun = new T.DirectionalLight(0xffedcf, 2.4)
  sun.target.position.set(shore.x, 0, shore.z)
  sun.position.copy(sun.target.position).addScaledVector(dir, 25)
  sun.castShadow = true
  sun.shadow.mapSize.set(1024, 1024)
  sun.shadow.camera.far = 45
  sun.shadow.normalBias = 0.015
  scene.add(sun.target)
  scene.add(sun, new T.HemisphereLight(0xd7edff, 0x846b47, 1.1))
  ground.setSun(dir, 1)
  scene.fog = new T.FogExp2(0xaaceda, 0.00055)
  const sky = new AlienSkyMesh()
  sky.scale.setScalar(9000)
  const air = currentSkyParams()
  sky.betaR.value.fromArray(betaR(air))
  sky.betaM.value.fromArray(betaM(air))
  sky.mieDirectionalG.value = air.mieDirectionalG
  sky.sunDirection.value.copy(dir)
  sky.sunE.value = sunE(dir.y)
  sky.starBrightness.value = sky.starFieldGain.value = 0
  scene.add(sky)
  new SkyEnvironmentMap(scene, renderer, sky).update(0, 2)

  const sea = createWaterSurface('sea')
  sea.setWaveSource(() => liquidWaves({ kind: 'sea', liquid: 'water', frozen: false }))
  const palette = paletteFor(data.settings.look)
  sea.setColours(palette.seaShallow, palette.seaDeep)
  sea.setBed(buildBedTexture(data, 0))
  sea.setSun(dir, sun.color)
  sea.setEnvironment(scene.environment)
  const ocean = new T.PlaneGeometry(2048, 2048, 256, 256).rotateX(-Math.PI / 2)
  const vertices = ocean.attributes.position
  const bed = new Float32Array(vertices.count)
  // Concentrate vertices at the vehicles so the near wave crests remain smooth.
  const stretch = (v: number) => Math.sign(v) * (0.08 * Math.abs(v) + 0.92 * v * v / 1024)
  for (let i = 0; i < vertices.count; i++) {
    const x = shore.x + stretch(vertices.getX(i))
    const z = shore.z + stretch(vertices.getZ(i))
    vertices.setXYZ(i, x, 0, z)
    bed[i] = heights.heightAt(x, z)
  }
  ocean.setAttribute('groundHeight', new T.BufferAttribute(bed, 1))
  const water = new T.Mesh(ocean, sea.material)
  water.renderOrder = -2
  scene.add(water)
  sea.update(0)

  const buggy = new MiraBuggySkin()
  await buggy.ready
  buggy.setColors(0xe56524, 0xffffff)
  const { x, z } = shore
  buggy.object.position.set(x, heights.heightAt(x, z) + 0.94, z)
  buggy.object.rotation.y = -1.25
  for (const [i, [wx, wz]] of [[-1.1, -1.3], [1.1, -1.3], [-1.1, 1.3], [1.1, 1.3]].entries()) {
    const contact = buggy.object.localToWorld(new T.Vector3(wx, 0, wz))
    const hubY = heights.heightAt(contact.x, contact.z) + 0.5 - buggy.object.position.y
    buggy.setWheel(i, new T.Vector3(wx, hubY, wz), 0, 0, true)
  }
  scene.add(buggy.object)
  const hover = new HoverBody(LOWWING_SPEC, 0)
  hover.setColors(0x106a92, 0x90ffff)
  hover.object.position.set(x - 1, 0.8, z + 12)
  hover.object.rotation.y = -1.05
  scene.add(hover.object)
  camera.position.set(x + 4.7, 3.2, z - 6.1)
  camera.lookAt(x, 1.6, z + 2)
  islands.updateLod(camera.position)
  ground.updateRoadCamera(camera.position.x, camera.position.z)
  sky.position.copy(camera.position)
  renderer.render(scene, camera)
  return renderer.domElement.toDataURL('image/png').split(',')[1]
}
