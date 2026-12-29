/**
 * Interactive Space Bases Preview & Vehicle Driving Workbench (`?forge=space-bases`, #665).
 *
 * Lets the owner inspect all 8 procedural Space Base designs (Connected Arrival Court, 4 Sci-Fi
 * Station archetypes, and 3 Arabian Nights Desert Sanctuaries) across biomes, seeds, LODs, and
 * lighting presets, AND drive any of the 6 fleet vehicles (Buggy, Omega, Cyber, Hovercraft, Jet,
 * Rey) around the live Rapier colliders right inside Solar Lab or launch a private full world.
 */
import * as T from 'three/webgpu'
import { renderGroup, uniform } from 'three/tsl'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import './spaceBasePlanets.css'
import type { RecipeId } from '../../../shared/recipes'
import { worldGravity } from '../../../shared/params'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, createWorld, groups, initPhysics, RAPIER } from '../../core/physics'
import { clipCameraAgainstWorld } from '../../core/ChaseCamera'
import { Input, emptyInput } from '../../core/Input'
import type { Game } from '../../core/Game'
import { freeRetired, retire, type RetireRenderer } from '../../core/retire'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { createVehicle } from '../../vehicles'
import type { Vehicle } from '../../vehicles/Vehicle'
import type { Terrain } from '../../world/Terrain'
import { basePlanets, otherBaseWorlds, featuredBase, nextBasePlanet } from './spaceBasePlanets'
import { paletteFor } from '../../world/terrain/palettes'
import { heightfieldDesc } from '../../world/terrain/collider'
import { createTerrainMaterial } from '../../world/terrain/material'
import { classifySurface, sampleGrid } from '../../world/terrain/surface'
import { createLavaMaterial } from '../../fx/material'
import { createWaterSurface } from '../../world/water/surface'
import { stepSpaceBaseVehicle } from './spaceBasesSimulation'
import { spaceBaseFramePoints, spaceBaseOrbitFrame } from './spaceBasesCamera'
import { gardenDesign, gardenView } from '../../world/architecture/spaceBaseGardens'
import { HeightSampler } from '../../world/terrain/sampler'
import { spaceBaseRecipe, type SpaceBaseSite, type SpaceBaseSiteRequest, type SpaceBaseSiteResponse } from './spaceBasesTerrain'
import { createPlanetWorker, requestLabTerrain } from './planetWorkerClient'
import {
  buildBiosphereButterflyGeometry,
  buildBiosphereMistGeometry,
  createBiosphereButterflyMaterial,
  createBiosphereMistMaterial,
  createGeodesicGlassMaterial,
  createSpaceBaseSolidMaterial,
} from '../../world/architecture/biosphereFx'
import type { SpaceBasePlan } from '../../world/architecture/grammar'
import {
  attachSpaceBaseCollider,
  removeSpaceBaseCollider,
  buildGlassBuffer,
  buildMergedSolidBuffer,
  buildSpaceBaseGeometry,
  type SpaceBaseLod,
} from '../../world/architecture/meshBuilder'
import { disposeLabDocument, waitForLabRelease } from './lifetime'
import { createSpaceBasesLighting } from './spaceBasesLighting'
import { applyStudyEntry, studyLink, studyView, type StudyView } from './spaceBaseStudies/links'
import {
  SPACE_BASE_DESIGNS,
  SPACE_BASE_LIGHTING,
  SPACE_BASE_LIGHTING_IDS,
  SPACE_BASE_VEHICLES,
  designById,
  parseSpaceBasesState,
  spaceBaseSpawnPose,
  spaceBaseWorldPlaytestURL,
  vehicleOptionById,
  hasLeviathan,
  type SpaceBaseDesignId,
  type SpaceBaseLightingId,
  type SpaceBaseMode,
  type SpaceBaseSpawnPose,
  type SpaceBaseVehicleId,
  type SpaceBaseWorkbenchState,
} from './spaceBasesState'

const LOD_LABELS: readonly string[] = ['LOD 0 · Hero', 'LOD 1 · Standard', 'LOD 2 · Mid', 'LOD 3 · Horizon']

/** Wrap window listeners behind an AbortSignal so Input never leaks across Lab tab navigation. */
function createScopedWindowTarget(signal: AbortSignal): Window {
  return {
    addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      window.addEventListener(type, listener, { signal })
    },
  } as unknown as Window
}

interface BuiltBaseHandle {
  readonly plan: SpaceBasePlan
  readonly root: T.Group
  readonly solidMeshes: readonly [T.Mesh, T.Mesh, T.Mesh, T.Mesh]
  readonly glassMeshes: readonly [T.Mesh | null, T.Mesh | null, T.Mesh | null, T.Mesh | null]
  readonly lodTris: readonly [number, number, number, number]
  readonly mistMesh: T.Mesh | null
  readonly butterflyMesh: T.Mesh | null
  readonly collider: RAPIER.Collider
  readonly spawn: SpaceBaseSpawnPose
  readonly bounds: T.Box3
  readonly framePoints: readonly T.Vector3[]
}

export async function mountSpaceBases(
  panel: HTMLElement,
  q: URLSearchParams,
  signal: AbortSignal,
  portal = false,
): Promise<void> {
  applyStudyEntry(q, document.referrer, location.origin)
  const studying = q.get('study') === 'design'
  if (studying) {
    if (!q.has('archetype')) q.set('archetype', 'geodesic-overpass')
    q.set('mode', 'preview')
  }
  let selectedView = studyView(q.get('pose')) ?? (studying ? 'turn' : undefined)
  let visitGarden = !selectedView && q.get('garden') === '1'
  const studyPose = selectedView ? (await import('./spaceBaseStudies/poses')).studyPose : undefined
  const mountStudies = studying ? (await import('./spaceBaseStudies')).mountStudies : undefined
  if (signal.aborted) return
  const state: SpaceBaseWorkbenchState = parseSpaceBasesState(q)

  panel.innerHTML = `
    <article class="landscape sb-stage">
      <div class="scene-title">
        <small id="sb-eyebrow">Space Bases · Solar Lab</small>
        <h2 id="sb-title"></h2>
        <p id="sb-summary" class="splash-desc"></p>
        <p id="sb-site-status" role="status" hidden></p>
        <div class="sb-hud-pills">
          <span class="sb-hud-pill" id="sb-stats"></span>
          <span class="sb-hud-pill" id="sb-speed" hidden></span>
        </div>
      </div>
      <div class="view-bar sb-view-bar">
        <button type="button" id="sb-mode-preview" aria-pressed="${state.mode === 'preview'}">Orbit Preview</button>
        <button type="button" id="sb-mode-drive" aria-pressed="${state.mode === 'drive'}">Drive Vehicle</button>
        <button type="button" id="sb-reset-btn">Reset View</button>
        <button type="button" id="sb-detail-btn" aria-pressed="false">Core Detail</button>
        <button type="button" id="sb-flip-btn" hidden>Flip Upright</button>
      </div>
      <div class="sb-touch-controls" id="sb-touch-controls" hidden aria-label="Touch driving controls">
        <div class="sb-touch-cluster">
          <button type="button" class="sb-touch-btn" data-touch="left" aria-label="Steer left">◀</button>
          <button type="button" class="sb-touch-btn" data-touch="right" aria-label="Steer right">▶</button>
        </div>
        <div class="sb-touch-cluster">
          <button type="button" class="sb-touch-btn" data-touch="reverse" aria-label="Reverse">Rev</button>
          <button type="button" class="sb-touch-btn" data-touch="brake" aria-label="Brake">Brake</button>
          <button type="button" class="sb-touch-btn" data-touch="special" aria-label="Special ability">Mode</button>
          <button type="button" class="sb-touch-btn sb-touch-primary" data-touch="forward" aria-label="Drive forward">Gas</button>
        </div>
      </div>
      <span class="flight-help" id="sb-help"></span>
    </article>
    <aside class="bench sb-bench" aria-label="Space Base controls">
      <fieldset>
        <legend>Planet</legend>
        <div class="sb-planet-row">
          <select id="sb-biome" aria-label="Planet"></select>
          <button type="button" id="sb-next-planet">Next →</button>
        </div>
        <label class="check"><input type="checkbox" id="sb-keep-design">Keep this design</label>
        <button type="button" id="sb-featured"></button>
        <button type="button" id="sb-garden" hidden aria-pressed="false"></button>
      </fieldset>
      <a class="follow-up" id="sb-studies-link" data-specimen href="${studyLink(q, 'design', selectedView)}">Explore Design Studies →</a>
      <fieldset>
        <legend>Base Design</legend>
        <div class="sb-design-pills" id="sb-design-pills" role="group" aria-label="Space Base designs"></div>
      </fieldset>
      <fieldset>
        <legend>Test Vehicle</legend>
        <div class="sb-vehicle-grid" id="sb-vehicles" role="group" aria-label="Drive vehicles"></div>
        <div class="sb-config-row" id="sb-config-row" hidden>
          <button type="button" id="sb-config-standard" aria-pressed="true">Standard</button>
          <button type="button" id="sb-config-leviathan" aria-pressed="false">Leviathan</button>
        </div>
      </fieldset>
      <fieldset>
        <legend>Terrain &amp; Detail</legend>
        <div class="seed-row">
          <label>Seed<input type="number" id="sb-seed" min="1" max="999998" step="1" value="${state.seed}"></label>
          <button type="button" id="sb-rand-seed">Random</button>
        </div>
        <label>Mesh LOD<select id="sb-lod"></select></label>
        <div class="dayparts" id="sb-lighting" role="group" aria-label="Lighting preset"></div>
      </fieldset>
      <fieldset>
        <legend>Full planet</legend>
        <button type="button" id="sb-world" aria-describedby="sb-world-note"></button>
        <small id="sb-world-note">Start at Arrival Court in a private world. Mira chooses the other bases. Use Drive Vehicle here to try this exact design.</small>
      </fieldset>
    </aside>`

  const find = <T extends HTMLElement>(id: string) => panel.querySelector<T>('#' + id)!
  const landscape = panel.querySelector<HTMLElement>('.landscape')!
  const status = document.querySelector<HTMLElement>('#state')!
  status.textContent = 'Preparing Space Base workbench…'
  const studiesLink = find<HTMLAnchorElement>('sb-studies-link')
  const study = mountStudies?.(panel, landscape, selectedView ?? 'turn', signal, {
    select(view: StudyView) {
      selectedView = view
      frameOrbitCamera()
      syncUrl()
    },
    reset: () => frameOrbitCamera(),
  })
  study?.updateLinks(q)

  const designPills = find<HTMLElement>('sb-design-pills')
  const vehicleBox = find<HTMLElement>('sb-vehicles')
  const configRow = find<HTMLElement>('sb-config-row')
  const configStandardBtn = find<HTMLButtonElement>('sb-config-standard')
  const configLeviathanBtn = find<HTMLButtonElement>('sb-config-leviathan')
  const biomeSelect = find<HTMLSelectElement>('sb-biome')
  const nextPlanet = find<HTMLButtonElement>('sb-next-planet')
  const keepDesign = find<HTMLInputElement>('sb-keep-design')
  const featuredBtn = find<HTMLButtonElement>('sb-featured')
  const gardenBtn = find<HTMLButtonElement>('sb-garden')
  const worldBtn = find<HTMLButtonElement>('sb-world')
  const seedInput = find<HTMLInputElement>('sb-seed')
  const randSeedBtn = find<HTMLButtonElement>('sb-rand-seed')
  const lodSelect = find<HTMLSelectElement>('sb-lod')
  const lightingBox = find<HTMLElement>('sb-lighting')
  const modePreviewBtn = find<HTMLButtonElement>('sb-mode-preview')
  const modeDriveBtn = find<HTMLButtonElement>('sb-mode-drive')
  const resetBtn = find<HTMLButtonElement>('sb-reset-btn')
  const flipBtn = find<HTMLButtonElement>('sb-flip-btn')
  const touchControls = find<HTMLElement>('sb-touch-controls')
  const detailBtn = find<HTMLButtonElement>('sb-detail-btn')
  const siteStatus = find<HTMLElement>('sb-site-status')
  const helpEl = find<HTMLElement>('sb-help')
  const statsEl = find<HTMLElement>('sb-stats')
  const speedEl = find<HTMLElement>('sb-speed')

  const designButtons = new Map<SpaceBaseDesignId, HTMLButtonElement>()
  for (const d of SPACE_BASE_DESIGNS) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.append(d.label)
    btn.dataset.archetype = d.id
    designButtons.set(d.id, btn)
    designPills.append(btn)
  }

  const vehicleButtons = new Map<SpaceBaseVehicleId, HTMLButtonElement>()
  for (const v of SPACE_BASE_VEHICLES) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.textContent = v.label
    btn.dataset.vehicle = v.id
    vehicleButtons.set(v.id, btn)
    vehicleBox.append(btn)
  }

  for (const [label, worlds] of [['Mira planets', basePlanets], ['Other environments', otherBaseWorlds]] as const) {
    const group = document.createElement('optgroup')
    group.label = label
    for (const world of worlds) group.append(new Option(world.label, world.biome))
    biomeSelect.append(group)
  }
  biomeSelect.value = state.biome

  for (let i = 0; i < LOD_LABELS.length; i++) lodSelect.add(new Option(LOD_LABELS[i], String(i)))
  lodSelect.value = String(state.lod)

  const lightingButtons = new Map<SpaceBaseLightingId, HTMLButtonElement>()
  for (const id of SPACE_BASE_LIGHTING_IDS) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.textContent = SPACE_BASE_LIGHTING[id].label
    btn.dataset.lighting = id
    lightingButtons.set(id, btn)
    lightingBox.append(btn)
  }

  function syncUrl(): void {
    q.set('section', 'space bases')
    q.set('archetype', state.archetype)
    q.set('biome', state.biome)
    q.set('seed', String(state.seed))
    q.set('vehicle', state.vehicle)
    if (state.config) q.set('config', String(state.config))
    else q.delete('config')
    q.set('mode', state.mode)
    q.set('lod', String(state.lod))
    q.set('lighting', state.lighting)
    if (visitGarden && state.mode === 'preview') q.set('garden', '1')
    else q.delete('garden')
    if (selectedView) q.set('pose', selectedView)
    else q.delete('pose')
    studiesLink.href = studyLink(q, 'design', selectedView)
    study?.updateLinks(q)
    history.replaceState(null, '', '?' + q)
  }

  // Initialize Rapier physics + WebGPU/WebGL renderer cleanly.
  await initPhysics()
  if (signal.aborted) return

  const renderer = new T.WebGPURenderer({ antialias: true, forceWebGL: q.has('webgl') })
  const canvas = renderer.domElement
  canvas.tabIndex = 0
  canvas.setAttribute(
    'aria-label',
    'Interactive Space Base preview and driving site. Drag to orbit in preview mode or use WASD/arrows in drive mode.',
  )
  landscape.prepend(canvas)
  const disposeEarly = () => waitForLabRelease(signal, renderer.dispose())
  signal.addEventListener('abort', disposeEarly, { once: true })
  await renderer.init()
  if (signal.aborted) return
  signal.removeEventListener('abort', disposeEarly)
  canvas.dataset.backend = renderer.backend.constructor.name
  renderer.toneMapping = T.ACESFilmicToneMapping

  const scene = new T.Scene()
  const closeNear = 0.3
  const camera = new T.PerspectiveCamera(48, 1, closeNear, 14000)
  const orbit = new OrbitControls(camera, canvas)
  orbit.enableDamping = true
  orbit.dampingFactor = 0.08
  orbit.maxPolarAngle = Math.PI * 0.49
  orbit.minPolarAngle = 0.08
  orbit.minDistance = 8
  orbit.maxDistance = 260

  const world = createWorld(worldGravity.def.default)
  let biome = spaceBaseRecipe(state.biome)
  let site: SpaceBaseSite
  let siteRequest = 0
  let pendingSite: SpaceBaseSiteRequest | undefined
  let surveying = false
  const siteWorker = createPlanetWorker()
  let groundCollider: RAPIER.Collider | undefined
  let iceCollider: RAPIER.Collider | undefined

  const ground = createTerrainMaterial()
  const terrainProgramKey = ground.material.customProgramCacheKey.bind(ground.material)
  // setLook swaps the node graph in place. Three also needs a new program key
  // to drop the preceding planet's graph when the terrain geometry has the same layout.
  ground.material.customProgramCacheKey = () =>
    `${terrainProgramKey()}:${T.NodeMaterial.prototype.customProgramCacheKey.call(ground.material)}`
  const groundMesh = new T.Mesh(new T.BufferGeometry(), ground.material)
  groundMesh.receiveShadow = true
  const water = createWaterSurface('still')
  const lighting = createSpaceBasesLighting(scene, renderer, ground, water, landscape.clientWidth <= 640, q.get('shadows') !== '0')
  const lava = createLavaMaterial({ far: true })
  const ice = new T.MeshStandardMaterial({ color: 0xaacde2, roughness: 0.34 })
  const seaMesh = new T.Mesh(new T.CircleGeometry(2300, 96).rotateX(-Math.PI / 2), water.material as T.Material)
  scene.add(groundMesh, seaMesh)

  // Shared procedural Space Base materials (matching SpaceBaseSystem.ts).
  const baseClock = uniform(0).setGroup(renderGroup)
  const glowGain = uniform(0.85).setGroup(renderGroup)
  const glassTint = uniform(new T.Color(0x72d8ff)).setGroup(renderGroup)
  const solidMaterial = createSpaceBaseSolidMaterial(baseClock, glowGain)
  const glassMaterial = createGeodesicGlassMaterial(glassTint, baseClock)
  const mistMaterial = createBiosphereMistMaterial(baseClock)
  const butterflyMaterial = createBiosphereButterflyMaterial(baseClock)

  // Scoped Input (keyboard + gamepad + touch external axes) with guaranteed cleanup on abort.
  const input = new Input(createScopedWindowTarget(signal))
  input.suspended = state.mode !== 'drive'


  let currentBase: BuiltBaseHandle | null = null
  let activeVehicle: Vehicle | null = null

  const heightAt = (x: number, z: number) => {
    const y = site.sampler.heightAt(site.x + x, site.z + z)
    return biome.ice ? Math.max(y, biome.sea) : y
  }
  const liquidLevelAt = (x: number, z: number) =>
    !biome.ice && heightAt(x, z) < biome.sea ? biome.sea : -Infinity
  const surfaceNormal = new T.Vector3()
  const previewTerrain: Terrain = {
    get size() { return site.data.size },
    heightAt,
    renderHeightAt: heightAt,
    normalAt: (x, z, out) => biome.ice && heightAt(x, z) === biome.sea
      ? out.set(0, 1, 0)
      : site.sampler.normalAt(site.x + x, site.z + z, out),
    spawnPoint: () => {
      const s = currentBase!.spawn
      return {
        position: new T.Vector3(s.x, s.y + vehicleOptionById(state.vehicle).spawnHeight, s.z),
        heading: s.heading,
      }
    },
    liquidHeightAt: liquidLevelAt,
    liquidLevelAt,
    liquidKindAt: (x, z) => Number.isFinite(liquidLevelAt(x, z)) ? (biome.lava ? 'lava' : 'water') : null,
    surfaceAt: (x, z) => {
      const { data } = site
      const height = heightAt(x, z)
      return classifySurface({
        look: data.settings.look, slope: 1 - previewTerrain.normalAt(x, z, surfaceNormal).y,
        height, sea: biome.sea, lavaSea: biome.lava,
        snowHeight: data.settings.snowLine * data.layout.volcano.height,
        volcanic: sampleGrid(data, data.volcanic, site.x + x, site.z + z),
        roadDist: Infinity, madeRoad: false,
        waterDepth: biome.ice ? 0 : Math.max(0, biome.sea - height),
      })
    },
    lookIndex: () => site.data.settings.look,
    dispose: () => {},
  }

  function rebuildGround(): void {
    const { data, x, z } = site
    const { size, resolution, settings } = data
    const geometry = new T.PlaneGeometry(size, size, resolution - 1, resolution - 1).rotateX(-Math.PI / 2)
    const positions = geometry.getAttribute('position')
    for (let i = 0; i < positions.count; i++) positions.setY(i, data.heights[i])
    geometry.setAttribute('volcanic', new T.BufferAttribute(data.volcanic, 1))
    geometry.setAttribute('road', new T.BufferAttribute(data.roadDist, 1))
    geometry.computeVertexNormals()
    const previousGround = groundMesh.geometry
    groundMesh.geometry = geometry
    deferTextureDispose(previousGround)
    groundMesh.position.set(-x, 0, -z)

    if (groundCollider) world.removeCollider(groundCollider, true)
    if (iceCollider) world.removeCollider(iceCollider, true)
    groundCollider = world.createCollider(heightfieldDesc(data, 0).setTranslation(-x, 0, -z))
    iceCollider = biome.ice ? world.createCollider(RAPIER.ColliderDesc.cuboid(size / 2, 1, size / 2)
      .setTranslation(-x, biome.sea - 1, -z)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))) : undefined
    world.gravity = { x: 0, y: -Number(biome.recipe.values['world.gravity'] ?? worldGravity.def.default), z: 0 }

    const pal = paletteFor(settings.look)
    water.setColours(pal.seaShallow, pal.seaDeep)
    seaMesh.material = biome.ice ? ice : biome.lava ? lava.material : water.material
    seaMesh.position.y = biome.sea
    seaMesh.visible = data.heights.some(height => height < biome.sea)
    ground.setSea(biome.sea)
    ground.setLook(settings.look, biome.lava, biome.lava, settings.snowLine * data.layout.volcano.height)
    ground.setSummit(data.layout.volcano.height)
    ground.setRoads([], size)
    water.update(biome.sea)
    applyLighting(state.lighting)
  }

  const labGame = {
    world,
    scene,
    camera,
    renderer,
    input,
    frames: 0,
    time: 0,
    isApplyingQuality: false,
    quality: { level: 3 },
    remove: () => {},
  } as unknown as Game

  function applyLighting(id: SpaceBaseLightingId): void {
    const preset = SPACE_BASE_LIGHTING[id]
    lighting.apply(id, biome.recipe.values, site.data.settings.look)
    glowGain.value = 1.45 - preset.daylight * 0.83

    for (const [lid, btn] of lightingButtons) btn.setAttribute('aria-pressed', String(lid === id))
  }

  function applyBaseLod(lod: SpaceBaseLod): void {
    if (!currentBase) return
    for (let l = 0; l < 4; l++) {
      const active = l === lod
      currentBase.solidMeshes[l].visible = active
      const gm = currentBase.glassMeshes[l]
      if (gm) gm.visible = active
    }
    if (currentBase.mistMesh) currentBase.mistMesh.visible = lod <= 2
    if (currentBase.butterflyMesh) currentBase.butterflyMesh.visible = lod <= 1
    lighting.invalidateShadows()
    const tris = currentBase.lodTris[lod]
    statsEl.textContent = `${LOD_LABELS[lod]} · ${tris.toLocaleString()} tris`
  }

  function disposeCurrentBase(): void {
    if (!currentBase) return
    for (const sm of currentBase.solidMeshes) sm.geometry.dispose()
    for (const gm of currentBase.glassMeshes) gm?.geometry.dispose()
    currentBase.mistMesh?.geometry.dispose()
    currentBase.butterflyMesh?.geometry.dispose()
    scene.remove(currentBase.root)
    retire(currentBase.root)
    removeSpaceBaseCollider(world, currentBase.collider)
    currentBase = null
  }

  function disposeActiveVehicle(): void {
    if (!activeVehicle) return
    const obj = activeVehicle.object
    activeVehicle.dispose()
    retire(obj)
    activeVehicle = null
  }

  let coreDetail = false

  function updateOrbitNearPlane(): void {
    // Distant orbit shots need more depth precision to resolve the thin paving above terrain.
    // Quantizing the near distance avoids rebuilding the projection matrix during every zoom step.
    const scaled = orbit.getDistance() / 64
    const near = T.MathUtils.clamp(2 ** Math.floor(Math.log2(scaled)), closeNear, 12)
    if (camera.near === near) return
    camera.near = near
    camera.updateProjectionMatrix()
  }

  function frameOrbitCamera(): void {
    if (!currentBase) return
    const pose = visitGarden ? gardenView(currentBase.plan, state.biome, camera.aspect)
      : selectedView && studyPose?.(currentBase.plan, selectedView)
    gardenBtn.setAttribute('aria-pressed', String(visitGarden))
    gardenBtn.textContent = visitGarden ? 'Show entire base' : gardenBtn.dataset.title ?? ''
    statsEl.hidden = visitGarden && camera.aspect < 1
    find('sb-eyebrow').textContent = visitGarden
      ? `${biome.recipe.label} · ${gardenBtn.dataset.garden}`
      : `${biome.recipe.label} · Seed ${state.seed}`
    camera.fov = selectedView && pose && camera.aspect < 1.3 ? 56 : 48
    camera.updateProjectionMatrix()
    const points = currentBase.framePoints
    const radius = site.core.footprintRadius
    const core = coreDetail ? points.filter(point => Math.hypot(point.x, point.z) <= radius) : points
    const visible = core.length ? core : points
    const fallback = [currentBase.bounds.min, currentBase.bounds.max]
    const frame = spaceBaseOrbitFrame(visible.length ? visible : fallback, camera.fov, camera.aspect, heightAt)
    orbit.target.copy(frame.target)
    camera.position.copy(frame.eye)
    orbit.maxDistance = Math.max(350, frame.distance * 1.8)
    orbit.maxPolarAngle = Math.PI * 0.49
    if (pose) {
      // Finish any previous orbit gesture before applying the repeatable pin.
      orbit.enableDamping = false
      orbit.update()
      orbit.enableDamping = true
      const model = currentBase.root.matrix
      camera.position.fromArray(pose.eye).applyMatrix4(model)
      orbit.target.fromArray(pose.target).applyMatrix4(model)
      camera.position.y = Math.max(camera.position.y, heightAt(camera.position.x, camera.position.z) + 0.8)
      orbit.maxPolarAngle = Math.PI * 0.62
    }
    orbit.update()
    updateOrbitNearPlane()
  }

  const chasePos = new T.Vector3()
  const chaseLook = new T.Vector3()
  const vehPos = new T.Vector3()
  const vehFwd = new T.Vector3()
  const vehQuat = new T.Quaternion()
  const chaseGoal = new T.Vector3()
  const lookGoal = new T.Vector3()
  const chasePivot = new T.Vector3()
  const chaseEye = new T.Vector3()
  const chaseAlternate = new T.Vector3()
  const chaseLens = new T.Vector3()
  const chaseAim = new T.Vector3()
  function placeChaseCamera(blend: number): void {
    chasePivot.copy(vehPos)
    chasePivot.y += 1.2
    const body = activeVehicle?.body
    const desired = chasePos.distanceTo(chasePivot)
    const clipped = clipCameraAgainstWorld(world, chasePivot, chasePos, 0.36, chaseEye, body)
    if (clipped && chaseEye.distanceToSquared(chasePivot) < desired ** 2 * 0.52) {
      // A shorter, steeper arm clears low roadside rails without pushing through a roof.
      chaseAlternate.lerpVectors(chasePivot, chasePos, 0.66)
      chaseAlternate.y += 3.2
      clipCameraAgainstWorld(world, chasePivot, chaseAlternate, 0.36, chaseLens, body)
      if (chaseLens.distanceToSquared(chasePivot) > chaseEye.distanceToSquared(chasePivot)) chaseEye.copy(chaseLens)
    }
    chaseLens.copy(camera.position).lerp(chaseEye, blend)
    clipCameraAgainstWorld(world, chasePivot, chaseLens, 0.33, camera.position, body)
    const arm = desired ? camera.position.distanceTo(chasePivot) / desired : 1
    chaseAim.copy(chasePivot).lerp(chaseLook, T.MathUtils.smoothstep(arm, 0.25, 0.95) * 0.45)
    camera.lookAt(chaseAim)
  }

  function snapChaseCamera(): void {
    if (!activeVehicle) return
    vehPos.copy(activeVehicle.object.position)
    vehQuat.copy(activeVehicle.object.quaternion)
    vehFwd.set(0, 0, -1).applyQuaternion(vehQuat)
    vehFwd.y = 0
    if (vehFwd.lengthSq() < 1e-4) vehFwd.set(0, 0, -1)
    else vehFwd.normalize()
    const back = (state.vehicle === 'omega' || state.vehicle === 'cyber' ? 13 : state.vehicle === 'rey' ? 6.8 : 10) + (state.config === 3 ? 3 : 0)
    const up = state.vehicle === 'omega' || state.vehicle === 'cyber' ? 5.4 : state.vehicle === 'rey' ? 3.0 : 4.4
    chasePos.copy(vehPos).addScaledVector(vehFwd, -back).add(new T.Vector3(0, up, 0))
    chaseLook.copy(vehPos).addScaledVector(vehFwd, 6).add(new T.Vector3(0, 0.9, 0))
    placeChaseCamera(1)
  }

  // Touch & pointer state for phone/tablet driving without a physical keyboard.
  const heldTouch = new Set<string>()
  const touchButtons = Array.from(touchControls.querySelectorAll<HTMLButtonElement>('[data-touch]'))
  const syncTouchExternal = () => {
    const left = heldTouch.has('left') ? -1 : 0
    const right = heldTouch.has('right') ? 1 : 0
    const fwd = heldTouch.has('forward') ? 1 : 0
    const rev = heldTouch.has('reverse') ? -1 : 0
    const x = left + right
    const throttle = fwd + rev
    input.external.x = x !== 0 ? x : undefined
    if (state.vehicle === 'jet') {
      input.external.z = throttle !== 0 ? throttle : undefined
      input.external.y = undefined
    } else {
      input.external.y = throttle !== 0 ? throttle : undefined
      input.external.z = undefined
    }
    input.external.brakes = heldTouch.has('brake') || undefined
  }
  const clearTouchControls = () => {
    heldTouch.clear()
    for (const btn of touchButtons) btn.setAttribute('aria-pressed', 'false')
    syncTouchExternal()
  }

  function spawnVehicle(kind: SpaceBaseVehicleId): void {
    disposeActiveVehicle()
    input.releaseAll()
    input.hoverStrafeEnabled = kind === 'hovercraft'
    syncTouchExternal()
    const offersLeviathan = hasLeviathan(kind)
    configRow.hidden = !offersLeviathan
    if (!offersLeviathan) state.config = 0
    const effectiveConfig = state.config
    configStandardBtn.setAttribute('aria-pressed', String(effectiveConfig === 0))
    configLeviathanBtn.setAttribute('aria-pressed', String(effectiveConfig !== 0))
    for (const [vid, btn] of vehicleButtons) btn.setAttribute('aria-pressed', String(vid === kind))
    if (!currentBase) return
    const pose = currentBase.spawn
    const opt = vehicleOptionById(kind)
    const startPos = new T.Vector3(pose.x, pose.y + opt.spawnHeight + (effectiveConfig !== 0 ? 0.35 : 0), pose.z)
    activeVehicle = createVehicle(labGame, previewTerrain, kind, startPos, pose.heading, effectiveConfig, true)
    scene.add(activeVehicle.object)
    // Settle visual transform immediately.
    activeVehicle.update(0, 1)
    const studyStart = state.mode === 'drive' && selectedView && studyPose?.(currentBase.plan, selectedView)
    if (studyStart) {
      const start = new T.Vector3(...studyStart.start).applyMatrix4(currentBase.root.matrix)
      start.y = Math.max(start.y, heightAt(start.x, start.z)) + opt.spawnHeight + (effectiveConfig !== 0 ? 0.35 : 0)
      placeVehicleFacing(start, studyStart.heading)
    }
    lighting.invalidateShadows()
    if (state.mode === 'drive') snapChaseCamera()
  }

  function setSiteControls(ready: boolean): void {
    canvas.hidden = !ready
    statsEl.hidden = !ready
    speedEl.hidden = !ready || state.mode !== 'drive'
    touchControls.hidden = !ready || state.mode !== 'drive'
    flipBtn.hidden = !ready || state.mode !== 'drive'
    modeDriveBtn.disabled = !ready
    modePreviewBtn.disabled = !ready
    detailBtn.disabled = !ready
    gardenBtn.disabled = !ready
    resetBtn.disabled = !ready
  }

  function surveyPendingSite(): void {
    if (!pendingSite || surveying) return
    surveying = true
    requestLabTerrain(siteWorker, pendingSite)
    pendingSite = undefined
  }

  function requestSite(): void {
    disposeActiveVehicle()
    disposeCurrentBase()
    clearTouchControls()
    input.releaseAll()
    input.suspended = true
    orbit.enabled = false
    biome = spaceBaseRecipe(state.biome)
    const meta = designById(state.archetype)
    const destination = featuredBase(state.biome)
    biomeSelect.value = state.biome
    nextPlanet.setAttribute('aria-label', `Next planet, ${nextBasePlanet(state.biome).label}`)
    worldBtn.textContent = `Explore ${destination.label} in Mira →`
    featuredBtn.disabled = state.archetype === destination.archetype && state.seed === destination.seed
    featuredBtn.textContent = `${featuredBtn.disabled ? 'Featured base' : 'Load featured base'} · Seed ${destination.seed}`
    featuredBtn.title = designById(destination.archetype).label
    find('sb-eyebrow').textContent = `${biome.recipe.label} · Seed ${state.seed}`
    find('sb-title').textContent = meta.label
    find('sb-summary').textContent = ''
    for (const [did, btn] of designButtons) btn.setAttribute('aria-pressed', String(did === state.archetype))
    siteStatus.hidden = false
    siteStatus.textContent = 'Surveying terrain…'
    setSiteControls(false)
    pendingSite = {
      id: ++siteRequest, biome: state.biome, seed: state.seed, design: state.archetype,
    }
    surveyPendingSite()
    syncUrl()
  }

  function rebuildBase(next: SpaceBaseSite): void {
    siteStatus.hidden = true
    find('sb-summary').textContent = designById(state.archetype).summary
    site = next
    rebuildGround()
    const { yaw } = site
    const { plan, detail, name } = gardenDesign(state.biome, site.plan)
    gardenBtn.hidden = !name || studying
    gardenBtn.dataset.garden = name ?? ''
    gardenBtn.dataset.title = name ? `View ${name}` : ''
    gardenBtn.textContent = gardenBtn.dataset.title
    if (!name) visitGarden = false
    const cos = Math.cos(yaw), sin = Math.sin(yaw)
    glassTint.value.set(plan.palette.glass)

    const labGroundY = (x: number, z: number) => heightAt(x * cos + z * sin, -x * sin + z * cos) - site.y
    const built1 = buildSpaceBaseGeometry(plan, 1, true, labGroundY, detail)
    const built0 = buildSpaceBaseGeometry(plan, 0, false, labGroundY, detail)
    const built2 = buildSpaceBaseGeometry(plan, 2, false, labGroundY, detail)
    const built3 = buildSpaceBaseGeometry(plan, 3, false, labGroundY, detail)
    const builtByLod = [built0, built1, built2, built3] as const

    const root = new T.Group()
    root.name = `lab-space-base-${state.archetype}`
    const solidList: T.Mesh[] = []
    const glassList: (T.Mesh | null)[] = []

    for (let lod = 0; lod < 4; lod++) {
      const b = builtByLod[lod]
      const sm = new T.Mesh(buildMergedSolidBuffer(b), solidMaterial)
      sm.name = `${root.name}-solid-lod${lod}`
      sm.castShadow = true
      sm.receiveShadow = true
      root.add(sm)
      solidList.push(sm)

      const gg = buildGlassBuffer(b)
      let gm: T.Mesh | null = null
      if (gg) {
        gm = new T.Mesh(gg, glassMaterial)
        gm.name = `${root.name}-glass-lod${lod}`
        gm.renderOrder = 3
        root.add(gm)
      }
      glassList.push(gm)
    }

    let mistMesh: T.Mesh | null = null
    const mistGeom = buildBiosphereMistGeometry(built1.biosphereDomes)
    if (mistGeom) {
      mistMesh = new T.Mesh(mistGeom, mistMaterial)
      mistMesh.name = `${root.name}-mist`
      mistMesh.renderOrder = 1
      root.add(mistMesh)
    }

    let butterflyMesh: T.Mesh | null = null
    const butterflyGeom = buildBiosphereButterflyGeometry(built1.biosphereDomes, plan.palette)
    if (butterflyGeom) {
      butterflyMesh = new T.Mesh(butterflyGeom, butterflyMaterial)
      butterflyMesh.name = `${root.name}-butterflies`
      butterflyMesh.frustumCulled = false
      butterflyMesh.renderOrder = 2
      root.add(butterflyMesh)
    }

    root.position.y = site.y
    root.rotation.y = yaw
    root.updateMatrix()
    scene.add(root)
    const collider = attachSpaceBaseCollider(world, built1, root.position, yaw)
    const pose = spaceBaseSpawnPose(site.core, state.archetype)
    const x = pose.x * cos + pose.z * sin, z = -pose.x * sin + pose.z * cos
    const spawn = { x, z, heading: pose.heading + yaw, y: Math.max(site.y + pose.y, heightAt(x, z)) }
    const bounds = new T.Box3(
      new T.Vector3(...built1.bounds.min),
      new T.Vector3(...built1.bounds.max),
    ).applyMatrix4(root.matrix)
    lighting.fitSite(bounds)

    currentBase = {
      plan,
      root,
      solidMeshes: solidList as unknown as readonly [T.Mesh, T.Mesh, T.Mesh, T.Mesh],
      glassMeshes: glassList as unknown as readonly [T.Mesh | null, T.Mesh | null, T.Mesh | null, T.Mesh | null],
      lodTris: [built0.triangleCount, built1.triangleCount, built2.triangleCount, built3.triangleCount],
      mistMesh,
      butterflyMesh,
      collider,
      spawn,
      bounds,
      framePoints: spaceBaseFramePoints(built1, root.matrix, heightAt),
    }

    applyBaseLod(state.lod)
    setSiteControls(true)
    study?.setScene(designById(state.archetype).label, state.seed)
    spawnVehicle(state.vehicle)
    setMode(state.mode)
    status.textContent = ''
  }

  function setMode(mode: SpaceBaseMode, startStudyDrive = false): void {
    state.mode = mode
    const driving = mode === 'drive'
    camera.fov = driving ? 57 : 48
    camera.near = closeNear
    camera.updateProjectionMatrix()
    input.suspended = !driving
    if (!driving) {
      clearTouchControls()
      input.releaseAll()
      if (activeVehicle) Object.assign(activeVehicle.input, emptyInput())
    }
    orbit.enabled = !driving
    modePreviewBtn.setAttribute('aria-pressed', String(!driving))
    modeDriveBtn.setAttribute('aria-pressed', String(driving))
    resetBtn.textContent = driving ? 'Reset Vehicle' : 'Reset View'
    detailBtn.hidden = driving
    if (driving) {
      statsEl.hidden = false
      find('sb-eyebrow').textContent = `${biome.recipe.label} · Seed ${state.seed}`
    }
    gardenBtn.disabled = driving
    flipBtn.hidden = !driving
    touchControls.hidden = !driving
    speedEl.hidden = !driving
    helpEl.textContent = driving
      ? 'WASD / Arrows drive · R/F throttle · Shift brake · Space mode · U flip · Backspace reset'
      : 'Drag to orbit · Pinch or scroll to zoom'
    if (driving) {
      if (startStudyDrive) spawnVehicle(state.vehicle)
      else snapChaseCamera()
      canvas.focus({ preventScroll: true })
    } else {
      frameOrbitCamera()
    }
    syncUrl()
  }

  // Wire UI controls.
  const chooseSite = (planet: RecipeId, id: SpaceBaseDesignId, seed = state.seed) => {
    if (state.archetype === id && state.biome === planet && state.seed === seed) return
    if (state.archetype !== id || state.biome !== planet) {
      coreDetail = false
      selectedView = undefined
      detailBtn.setAttribute('aria-pressed', 'false')
    }
    state.archetype = id
    state.biome = planet
    state.seed = seed
    seedInput.value = String(seed)
    requestSite()
  }
  for (const [id, btn] of designButtons) {
    btn.addEventListener('click', () => chooseSite(state.biome, id), { signal })
  }

  for (const [vid, btn] of vehicleButtons) {
    btn.addEventListener('click', () => {
      state.vehicle = vid
      spawnVehicle(vid)
      syncUrl()
    }, { signal })
  }
  configStandardBtn.addEventListener('click', () => {
    state.config = 0
    spawnVehicle(state.vehicle)
    syncUrl()
  }, { signal })
  configLeviathanBtn.addEventListener('click', () => {
    state.config = 3
    spawnVehicle(state.vehicle)
    syncUrl()
  }, { signal })

  const choosePlanet = (planet: RecipeId) =>
    chooseSite(planet, keepDesign.checked ? state.archetype : featuredBase(planet).archetype)
  biomeSelect.addEventListener('change', () => choosePlanet(biomeSelect.value as RecipeId), { signal })
  nextPlanet.addEventListener('click', () => choosePlanet(nextBasePlanet(state.biome).biome), { signal })
  featuredBtn.addEventListener('click', () => {
    const { biome, archetype, seed } = featuredBase(state.biome)
    chooseSite(biome, archetype, seed)
  }, { signal })
  worldBtn.addEventListener('click', async () => {
    const url = spaceBaseWorldPlaytestURL(state, new URL(location.href))
    if (portal) {
      parent.postMessage({ type: 'mira-lab-playtest', href: url.href }, location.origin)
      return
    }
    // Release this scene before the full planet requests its own GPU context.
    document.body.inert = true
    await disposeLabDocument(document)
    location.assign(url.href)
  }, { signal })

  seedInput.addEventListener('change', () => {
    const next = Math.max(1, Math.min(999998, Math.round(seedInput.valueAsNumber || 42)))
    seedInput.value = String(next)
    state.seed = next
    requestSite()
  }, { signal })

  randSeedBtn.addEventListener('click', () => {
    const next = 1 + Math.floor(Math.random() * 99999)
    seedInput.value = String(next)
    state.seed = next
    requestSite()
  }, { signal })

  lodSelect.addEventListener('change', () => {
    state.lod = Number(lodSelect.value) as SpaceBaseLod
    applyBaseLod(state.lod)
    syncUrl()
  }, { signal })

  for (const [lid, btn] of lightingButtons) {
    btn.addEventListener('click', () => {
      state.lighting = lid
      if (currentBase) applyLighting(lid)
      syncUrl()
    }, { signal })
  }

  modePreviewBtn.addEventListener('click', () => setMode('preview'), { signal })
  modeDriveBtn.addEventListener('click', () => {
    if (state.mode !== 'drive') setMode('drive', Boolean(selectedView))
  }, { signal })
  gardenBtn.addEventListener('click', () => {
    selectedView = undefined
    visitGarden = !visitGarden
    coreDetail = false
    detailBtn.setAttribute('aria-pressed', 'false')
    frameOrbitCamera()
    syncUrl()
  }, { signal })
  detailBtn.addEventListener('click', () => {
    visitGarden = false
    if (!studying) selectedView = undefined
    syncUrl()
    coreDetail = !coreDetail
    detailBtn.setAttribute('aria-pressed', String(coreDetail))
    frameOrbitCamera()
  }, { signal })
  resetBtn.addEventListener('click', () => {
    if (state.mode === 'drive') spawnVehicle(state.vehicle)
    else frameOrbitCamera()
  }, { signal })
  flipBtn.addEventListener('click', () => {
    if (state.mode === 'drive') input.requestFlip()
  }, { signal })

  // Keyboard shortcut: pressing Backspace in drive mode resets the vehicle cleanly onto the apron
  // (keeps R/F free for Jet throttle).
  window.addEventListener('keydown', (e) => {
    if (state.mode !== 'drive' || e.repeat) return
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return
    if (e.code === 'Backspace' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault()
      spawnVehicle(state.vehicle)
    }
  }, { signal })

  // Wire touch & pointer buttons for phone/tablet driving without a physical keyboard.
  for (const btn of touchButtons) {
    const action = btn.dataset.touch!
    const release = () => {
      if (action === 'special') return
      heldTouch.delete(action)
      btn.setAttribute('aria-pressed', 'false')
      syncTouchExternal()
    }
    btn.addEventListener('pointerdown', (event) => {
      event.preventDefault()
      if (action === 'special') {
        input.pressSpecial()
        return
      }
      btn.setPointerCapture(event.pointerId)
      heldTouch.add(action)
      btn.setAttribute('aria-pressed', 'true')
      syncTouchExternal()
    }, { signal })
    btn.addEventListener('pointerup', release, { signal })
    btn.addEventListener('pointercancel', release, { signal })
    btn.addEventListener('lostpointercapture', release, { signal })
  }

  // Responsive canvas sizing.
  let firstResize = true
  const resize = () => {
    const width = Math.max(1, Math.round(landscape.clientWidth))
    const height = Math.max(1, Math.round(landscape.clientHeight))
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    renderer.setSize(width, height, false)
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    if (firstResize && state.mode === 'preview') frameOrbitCamera()
    firstResize = false
  }
  resize()
  const ro = new ResizeObserver(resize)
  ro.observe(landscape)

  // Animation & fixed-step Rapier physics loop.
  let raf = 0
  let lastNow = performance.now()
  let accum = 0
  let hudTick = 0

  const stepFrame = (now: number) => {
    if (signal.aborted) return
    raf = requestAnimationFrame(stepFrame)
    const rawDt = (now - lastNow) / 1000
    const dt = Number.isFinite(rawDt) ? Math.min(0.05, Math.max(0.001, rawDt)) : 0.001
    lastNow = now
    labGame.time += dt
    labGame.frames++
    baseClock.value = labGame.time

    if (activeVehicle) {
      if (state.mode === 'drive') {
        const polled = input.poll()
        Object.assign(activeVehicle.input, polled)
      }
      accum = Math.min(accum + dt, FIXED_DT * 4)
      let steps = 0
      while (accum >= FIXED_DT && steps < 4) {
        stepSpaceBaseVehicle(world, activeVehicle)
        accum -= FIXED_DT
        steps++
      }
      activeVehicle.update(dt, accum / FIXED_DT)
    }

    if (state.mode === 'drive' && activeVehicle) {
      const lv = activeVehicle.body.linvel()
      vehPos.copy(activeVehicle.object.position)
      vehQuat.copy(activeVehicle.object.quaternion)
      vehFwd.set(0, 0, -1).applyQuaternion(vehQuat)
      vehFwd.y = 0
      if (vehFwd.lengthSq() < 1e-4) vehFwd.set(0, 0, -1)
      else vehFwd.normalize()

      const back = (state.vehicle === 'omega' || state.vehicle === 'cyber' ? 13 : state.vehicle === 'rey' ? 6.8 : 10) + (state.config === 3 ? 3 : 0)
      const up = state.vehicle === 'omega' || state.vehicle === 'cyber' ? 5.4 : state.vehicle === 'rey' ? 3.0 : 4.4
      chaseGoal.copy(vehPos).addScaledVector(vehFwd, -back)
      chaseGoal.y = vehPos.y + up
      lookGoal.copy(vehPos).addScaledVector(vehFwd, 6)
      lookGoal.y = vehPos.y + 0.9

      const blend = 1 - Math.exp(-7.5 * dt)
      chasePos.lerp(chaseGoal, blend)
      chaseLook.lerp(lookGoal, blend)
      placeChaseCamera(blend)

      hudTick += dt
      if (hudTick >= 0.12) {
        hudTick = 0
        const kmh = Math.round(Math.hypot(lv.x, lv.y, lv.z) * 3.6)
        const config = state.config === 3 ? ' Leviathan' : ''
        speedEl.textContent = `${vehicleOptionById(state.vehicle).label}${config} · ${kmh} km/h`
      }
    } else {
      orbit.update()
      updateOrbitNearPlane()
    }

    if (currentBase) {
      if (activeVehicle) lighting.updateVehicleShadow(activeVehicle.object, now)
      void renderer.render(scene, camera)
    }
    freeRetired(renderer as unknown as RetireRenderer)
  }
  raf = requestAnimationFrame(stepFrame)

  function siteUnavailable(message: string): void {
    siteStatus.hidden = false
    siteStatus.textContent = message
    status.textContent = ''
  }
  siteWorker.addEventListener('message', ({ data }: MessageEvent<SpaceBaseSiteResponse>) => {
    surveying = false
    if (signal.aborted) return
    if (data.id !== siteRequest) {
      surveyPendingSite()
      return
    }
    if ('error' in data) {
      console.error('Space Base terrain build failed', data.error)
      siteUnavailable('The terrain could not load. Choose another seed to try again.')
    } else if (data.site) {
      rebuildBase({ ...data.site, sampler: new HeightSampler(data.site.data) })
    } else {
      siteUnavailable(featuredBtn.disabled
        ? 'No safe site fits this district. Try another seed or planet.'
        : `No safe site fits this district. Choose Load featured base for ${biome.recipe.label}.`)
    }
  }, { signal })
  siteWorker.addEventListener('error', (event) => {
    surveying = false
    pendingSite = undefined
    console.error('Space Base terrain worker failed', event.message)
    siteUnavailable('The terrain could not load. Reopen Space Bases to try again.')
  }, { signal })
  requestSite()

  function placeVehicleFacing(at: T.Vector3, yaw: number): void {
    if (!activeVehicle) return
    activeVehicle.teleport(at, 0)
    const orientation = activeVehicle.body.rotation()
    const forward = new T.Vector3(0, 0, -1).applyQuaternion(
      new T.Quaternion(orientation.x, orientation.y, orientation.z, orientation.w),
    )
    activeVehicle.teleport(at, yaw + site.yaw - Math.atan2(forward.x, forward.z))
  }

  // Scripted review hook, as `window.vehicleLab` is for the vehicle lab: fixed camera poses for
  // matched frames, one placement of the vehicle at a route's start, and its pose for a drive's
  // trace (#542). Driving itself stays on the keyboard. Inert until a script calls it.
  const reviewHook = {
    get ready() { return Boolean(currentBase) },
    plan: () => currentBase?.plan ?? null,
    cameraPose() {
      if (!currentBase || state.mode !== 'preview') return null
      const local = currentBase.root.matrix.clone().invert()
      return {
        eye: camera.position.clone().applyMatrix4(local).toArray(),
        target: orbit.target.clone().applyMatrix4(local).toArray(),
        fov: camera.fov,
      }
    },
    look(p: readonly [number, number, number], t: readonly [number, number, number]): void {
      if (!currentBase) return
      const model = currentBase.root.matrix
      camera.position.set(...p).applyMatrix4(model)
      orbit.target.set(...t).applyMatrix4(model)
      orbit.update()
      if (state.mode === 'preview') updateOrbitNearPlane()
    },
    place(x: number, y: number, z: number, yaw: number): void {
      if (!activeVehicle || !currentBase) return
      const at = new T.Vector3(x, y, z).applyMatrix4(currentBase.root.matrix)
      // Each vehicle has its own forward at heading 0; turn it so it faces along yaw (atan2(dx, dz)).
      placeVehicleFacing(at, yaw)
      snapChaseCamera()
    },
    pose() {
      if (!activeVehicle) return null
      const tr = activeVehicle.body.translation(), lv = activeVehicle.body.linvel(), q = activeVehicle.body.rotation()
      const rotation = new T.Quaternion(q.x, q.y, q.z, q.w)
      const axis = new T.Vector3(0, 1, 0)
      const p = new T.Vector3(tr.x, tr.y - site.y, tr.z).applyAxisAngle(axis, -site.yaw)
      const v = new T.Vector3(lv.x, lv.y, lv.z).applyAxisAngle(axis, -site.yaw)
      const f = new T.Vector3(0, 0, -1).applyQuaternion(rotation).applyAxisAngle(axis, -site.yaw)
      return { x: p.x, y: p.y, z: p.z, vx: v.x, vy: v.y, vz: v.z, fx: f.x, fz: f.z, up: axis.applyQuaternion(rotation).y }
    },
    frames: (n: number) => new Promise<void>(resolve => {
      let left = n
      const tick = () => { if (--left <= 0 || signal.aborted) resolve(); else requestAnimationFrame(tick) }
      requestAnimationFrame(tick)
    }),
  }
  ;(window as unknown as { spaceBasesLab?: typeof reviewHook }).spaceBasesLab = reviewHook

  signal.addEventListener('abort', () => {
    delete (window as unknown as { spaceBasesLab?: typeof reviewHook }).spaceBasesLab
    siteWorker.terminate()
    cancelAnimationFrame(raf)
    ro.disconnect()
    input.releaseAll()
    orbit.dispose()
    disposeActiveVehicle()
    disposeCurrentBase()
    world.free()
    scene.remove(groundMesh, seaMesh)
    groundMesh.geometry.dispose()
    seaMesh.geometry.dispose()
    ground.dispose()
    water.material.dispose()
    lava.material.dispose()
    ice.dispose()
    solidMaterial.dispose()
    glassMaterial.dispose()
    mistMaterial.dispose()
    butterflyMaterial.dispose()
    lighting.dispose()
    waitForLabRelease(signal, renderer.dispose())
  }, { once: true })
}
