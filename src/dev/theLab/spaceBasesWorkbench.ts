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
import { RECIPE_IDS, type RecipeId } from '../../../shared/recipes'
import { worldGravity } from '../../../shared/params'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, createWorld, groups, initPhysics } from '../../core/physics'
import { Input, emptyInput } from '../../core/Input'
import type { Game } from '../../core/Game'
import { freeRetired, retire, type RetireRenderer } from '../../core/retire'
import { createVehicle } from '../../vehicles'
import type { Vehicle } from '../../vehicles/Vehicle'
import type { Terrain } from '../../world/Terrain'
import { PLANETS } from '../../world/planets'
import { paletteFor } from '../../world/terrain/palettes'
import { AlienSkyMesh } from '../../world/sky/AlienSkyMesh'
import { SkyEnvironmentMap } from '../../world/sky/SkyEnvironmentMap'
import { currentSkyParams } from '../../world/sky/skyParams'
import { betaM, betaR, sunDirection, sunE } from '../../world/sky/skyMath'
import { generateWorldSpaceBase } from '../../world/architecture/archetypes'
import { buildArrivalCourtPlan } from '../../world/architecture/arrivalCourt'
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
  buildGlassBuffer,
  buildMergedSolidBuffer,
  buildSpaceBaseGeometry,
  type SpaceBaseLod,
} from '../../world/architecture/meshBuilder'
import { waitForLabRelease } from './lifetime'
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

/** Build a procedural tiled apron texture so ground motion and scale read clearly while driving. */
function buildApronTexture(): T.CanvasTexture {
  const size = 256
  const c = document.createElement('canvas')
  c.width = size
  c.height = size
  const ctx = c.getContext('2d')
  if (ctx) {
    ctx.fillStyle = '#c9bfae'
    ctx.fillRect(0, 0, size, size)
    ctx.strokeStyle = 'rgba(255, 252, 244, 0.22)'
    ctx.lineWidth = 2
    ctx.strokeRect(1, 1, size - 2, size - 2)
    ctx.strokeStyle = 'rgba(40, 35, 28, 0.12)'
    ctx.lineWidth = 1
    for (let i = 1; i < 4; i++) {
      const p = (size / 4) * i
      ctx.beginPath()
      ctx.moveTo(p, 0)
      ctx.lineTo(p, size)
      ctx.moveTo(0, p)
      ctx.lineTo(size, p)
      ctx.stroke()
    }
  }
  const tex = new T.CanvasTexture(c)
  tex.wrapS = T.RepeatWrapping
  tex.wrapT = T.RepeatWrapping
  tex.repeat.set(72, 72)
  tex.colorSpace = T.SRGBColorSpace
  return tex
}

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
  readonly orbitRadius: number
}

export async function mountSpaceBases(
  panel: HTMLElement,
  q: URLSearchParams,
  signal: AbortSignal,
  portal = false,
): Promise<void> {
  const state: SpaceBaseWorkbenchState = parseSpaceBasesState(q)

  panel.innerHTML = `
    <article class="landscape sb-stage">
      <div class="scene-title">
        <small id="sb-eyebrow">Space Bases · Solar Lab</small>
        <h2 id="sb-title"></h2>
        <p id="sb-summary" class="splash-desc"></p>
        <div class="sb-hud-pills">
          <span class="sb-hud-pill" id="sb-stats"></span>
          <span class="sb-hud-pill" id="sb-speed" hidden></span>
        </div>
      </div>
      <div class="view-bar sb-view-bar">
        <button type="button" id="sb-mode-preview" aria-pressed="${state.mode === 'preview'}">Orbit Preview</button>
        <button type="button" id="sb-mode-drive" aria-pressed="${state.mode === 'drive'}">Drive Vehicle</button>
        <button type="button" id="sb-reset-btn">Reset View</button>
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
    <aside class="bench sb-bench">
      <h2>Space Bases</h2>
      <fieldset>
        <legend>Base Design</legend>
        <label>Archetype<select id="sb-design"></select></label>
        <div class="sb-design-pills" id="sb-design-pills" role="group" aria-label="Space Base designs"></div>
      </fieldset>
      <fieldset>
        <legend>Test Vehicle (Real Physics)</legend>
        <div class="sb-vehicle-grid" id="sb-vehicles" role="group" aria-label="Drive vehicles"></div>
        <div class="sb-config-row" id="sb-config-row" hidden>
          <button type="button" id="sb-config-standard" aria-pressed="true">Standard</button>
          <button type="button" id="sb-config-leviathan" aria-pressed="false">Leviathan</button>
        </div>
      </fieldset>
      <fieldset>
        <legend>World &amp; Detail</legend>
        <label>Biome palette<select id="sb-biome"></select></label>
        <div class="seed-row">
          <label>Seed<input type="number" id="sb-seed" min="1" max="999998" step="1" value="${state.seed}"></label>
          <button type="button" id="sb-rand-seed">Random</button>
        </div>
        <label>Mesh LOD<select id="sb-lod"></select></label>
        <div class="dayparts" id="sb-lighting" role="group" aria-label="Lighting preset"></div>
      </fieldset>
      <fieldset>
        <legend>Full Planet Test</legend>
        <a class="sb-world-cta" id="sb-world-cta" target="_top">Drive in Full World</a>
        <p class="audio-hint">Opens a private room with Space Bases opted in while keeping public worlds clear.</p>
      </fieldset>
    </aside>`

  const find = <T extends HTMLElement>(id: string) => panel.querySelector<T>('#' + id)!
  const landscape = panel.querySelector<HTMLElement>('.landscape')!
  const status = document.querySelector<HTMLElement>('#state')!
  status.textContent = 'Preparing Space Base workbench…'

  const designSelect = find<HTMLSelectElement>('sb-design')
  const designPills = find<HTMLElement>('sb-design-pills')
  const vehicleBox = find<HTMLElement>('sb-vehicles')
  const configRow = find<HTMLElement>('sb-config-row')
  const configStandardBtn = find<HTMLButtonElement>('sb-config-standard')
  const configLeviathanBtn = find<HTMLButtonElement>('sb-config-leviathan')
  const biomeSelect = find<HTMLSelectElement>('sb-biome')
  const seedInput = find<HTMLInputElement>('sb-seed')
  const randSeedBtn = find<HTMLButtonElement>('sb-rand-seed')
  const lodSelect = find<HTMLSelectElement>('sb-lod')
  const lightingBox = find<HTMLElement>('sb-lighting')
  const modePreviewBtn = find<HTMLButtonElement>('sb-mode-preview')
  const modeDriveBtn = find<HTMLButtonElement>('sb-mode-drive')
  const resetBtn = find<HTMLButtonElement>('sb-reset-btn')
  const flipBtn = find<HTMLButtonElement>('sb-flip-btn')
  const touchControls = find<HTMLElement>('sb-touch-controls')
  const worldCta = find<HTMLAnchorElement>('sb-world-cta')
  const helpEl = find<HTMLElement>('sb-help')
  const statsEl = find<HTMLElement>('sb-stats')
  const speedEl = find<HTMLElement>('sb-speed')

  const designButtons = new Map<SpaceBaseDesignId, HTMLButtonElement>()
  for (const d of SPACE_BASE_DESIGNS) {
    designSelect.add(new Option(`${d.label} (${d.group})`, d.id))
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.textContent = d.label
    btn.dataset.archetype = d.id
    designButtons.set(d.id, btn)
    designPills.append(btn)
  }
  designSelect.value = state.archetype

  const vehicleButtons = new Map<SpaceBaseVehicleId, HTMLButtonElement>()
  for (const v of SPACE_BASE_VEHICLES) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.textContent = v.label
    btn.dataset.vehicle = v.id
    vehicleButtons.set(v.id, btn)
    vehicleBox.append(btn)
  }

  for (const id of RECIPE_IDS) {
    const label = PLANETS.find(p => p.id === id)?.label ?? id
    biomeSelect.add(new Option(label, id))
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

  function syncUrlAndWorldLink(): void {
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
    history.replaceState(null, '', '?' + q)
    const dest = spaceBaseWorldPlaytestURL(state, new URL(location.href))
    worldCta.href = dest.href
    const vehLabel = vehicleOptionById(state.vehicle).label
    const planetLabel = PLANETS.find(p => p.id === state.biome)?.label ?? state.biome
    worldCta.textContent = `Drive ${vehLabel} on ${planetLabel}`
  }

  worldCta.addEventListener('click', (event) => {
    const dest = spaceBaseWorldPlaytestURL(state, new URL(location.href))
    worldCta.href = dest.href
    if (portal) {
      event.preventDefault()
      parent.postMessage({ type: 'mira-lab-playtest', href: dest.href }, location.origin)
    }
  }, { signal })

  // Initialize Rapier physics + WebGPU/WebGL renderer cleanly.
  await initPhysics()
  if (signal.aborted) return

  const renderer = new T.WebGPURenderer({ antialias: true, forceWebGL: q.has('webgl') })
  const canvas = renderer.domElement
  canvas.tabIndex = 0
  canvas.setAttribute(
    'aria-label',
    'Interactive Space Base preview and vehicle test pad. Drag to orbit in preview mode or use WASD/arrows in drive mode.',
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
  const camera = new T.PerspectiveCamera(48, 1, 0.3, 14000)
  const orbit = new OrbitControls(camera, canvas)
  orbit.enableDamping = true
  orbit.dampingFactor = 0.08
  orbit.maxPolarAngle = Math.PI * 0.49
  orbit.minPolarAngle = 0.08
  orbit.minDistance = 8
  orbit.maxDistance = 260

  const world = createWorld(worldGravity.value)
  // Flat 720 m x 720 m Rapier ground slab with top surface at y = 0.
  const groundCollider = world.createCollider(
    RAPIER.ColliderDesc.cuboid(360, 2, 360)
      .setTranslation(0, -2, 0)
      .setFriction(0.9)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
  )

  // Sunlit sky + reflection probe + ground apron.
  const sky = new AlienSkyMesh()
  sky.scale.setScalar(9000)
  const key = new T.DirectionalLight(0xfff4e0, 2.35)
  const fill = new T.HemisphereLight(0x8bc9ff, 0x4b4238, 0.95)
  const fog = new T.FogExp2(0x9bc8e4, 0.00028)
  scene.fog = fog
  scene.add(sky, key, fill)
  const reflections = new SkyEnvironmentMap(scene, renderer, sky)

  const apronTex = buildApronTexture()
  const apronMat = new T.MeshStandardMaterial({
    map: apronTex,
    color: 0xd4c8b4,
    roughness: 0.92,
    metalness: 0.02,
  })
  const apronGeom = new T.PlaneGeometry(720, 720)
  apronGeom.rotateX(-Math.PI / 2)
  const apronMesh = new T.Mesh(apronGeom, apronMat)
  apronMesh.name = 'sb-ground-apron'
  apronMesh.receiveShadow = true
  scene.add(apronMesh)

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

  let currentLookIndex = Math.max(0, RECIPE_IDS.indexOf(state.biome))
  let currentBase: BuiltBaseHandle | null = null
  let activeVehicle: Vehicle | null = null

  const flatTerrain: Terrain = {
    size: 720,
    heightAt: () => 0,
    renderHeightAt: () => 0,
    normalAt: (_x, _z, out) => out.set(0, 1, 0),
    spawnPoint: () => {
      const s = currentBase?.spawn ?? { x: 0, y: 0, z: 36, heading: 0 }
      return {
        position: new T.Vector3(s.x, s.y + vehicleOptionById(state.vehicle).spawnHeight, s.z),
        heading: s.heading,
      }
    },
    liquidHeightAt: () => -Infinity,
    liquidLevelAt: () => -Infinity,
    liquidKindAt: () => null,
    surfaceAt: () => 'rock',
    lookIndex: () => currentLookIndex,
    dispose: () => {},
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
    const sunDir = new T.Vector3(...sunDirection(preset.hour, 32, 20))
    key.color.setHex(preset.keyColor)
    key.intensity = preset.keyIntensity
    key.position.copy(sunDir).multiplyScalar(140)
    fill.color.setHex(preset.hemiSky)
    fill.groundColor.setHex(preset.hemiGround)
    fill.intensity = preset.hemiIntensity
    renderer.toneMappingExposure = preset.exposure
    fog.color.setHex(preset.fogColor)
    fog.density = preset.fogDensity

    const sp = currentSkyParams()
    sky.betaR.value.fromArray(betaR(sp))
    sky.betaM.value.fromArray(betaM(sp))
    sky.mieDirectionalG.value = sp.mieDirectionalG
    sky.sunDirection.value.copy(sunDir)
    sky.sunE.value = sunE(sunDir.y)
    sky.twilightColor.value.set(id === 'dusk' ? 0.35 : 0, id === 'dusk' ? 0.16 : 0, id === 'dusk' ? 0.08 : 0)
    sky.nightColor.value.set(id === 'night' ? 0.025 : 0, id === 'night' ? 0.04 : 0, id === 'night' ? 0.085 : 0)
    sky.starBrightness.value = id === 'night' ? 1 : 0
    sky.starFieldGain.value = id === 'night' ? 1 : 0
    glowGain.value = 1.45 - preset.daylight * 0.83
    scene.userData.headlightLevel = id === 'night' ? 1 : id === 'dusk' ? 0.65 : 0
    reflections.update(0, 2)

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
    if (currentBase.collider.isValid()) world.removeCollider(currentBase.collider, true)
    currentBase = null
  }

  function disposeActiveVehicle(): void {
    if (!activeVehicle) return
    const obj = activeVehicle.object
    activeVehicle.dispose()
    retire(obj)
    activeVehicle = null
  }

  function frameOrbitCamera(): void {
    const r = currentBase?.orbitRadius ?? 42
    const dist = Math.max(46, r * 1.65)
    camera.position.set(dist * 0.72, dist * 0.42, dist * 0.72)
    orbit.target.set(0, Math.max(5, r * 0.16), 0)
    orbit.update()
  }

  const chasePos = new T.Vector3()
  const chaseLook = new T.Vector3()
  const vehPos = new T.Vector3()
  const vehFwd = new T.Vector3()
  const vehQuat = new T.Quaternion()
  const chaseGoal = new T.Vector3()
  const lookGoal = new T.Vector3()

  function snapChaseCamera(): void {
    if (!activeVehicle) return
    const t = activeVehicle.body.translation()
    const r = activeVehicle.body.rotation()
    vehPos.set(t.x, t.y, t.z)
    vehQuat.set(r.x, r.y, r.z, r.w)
    vehFwd.set(0, 0, -1).applyQuaternion(vehQuat)
    vehFwd.y = 0
    if (vehFwd.lengthSq() < 1e-4) vehFwd.set(0, 0, -1)
    else vehFwd.normalize()
    const back = (state.vehicle === 'omega' || state.vehicle === 'cyber' ? 13 : state.vehicle === 'rey' ? 6.8 : 10) + (state.config === 3 ? 3 : 0)
    const up = state.vehicle === 'omega' || state.vehicle === 'cyber' ? 5.4 : state.vehicle === 'rey' ? 3.0 : 4.4
    chasePos.copy(vehPos).addScaledVector(vehFwd, -back).add(new T.Vector3(0, up, 0))
    chaseLook.copy(vehPos).addScaledVector(vehFwd, 6).add(new T.Vector3(0, 0.9, 0))
    camera.position.copy(chasePos)
    camera.lookAt(chaseLook)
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
    const pose = currentBase?.spawn ?? { x: 0, y: 0, z: 36, heading: 0 }
    const opt = vehicleOptionById(kind)
    const startPos = new T.Vector3(pose.x, pose.y + opt.spawnHeight + (effectiveConfig !== 0 ? 0.35 : 0), pose.z)
    activeVehicle = createVehicle(labGame, flatTerrain, kind, startPos, pose.heading, effectiveConfig, true)
    scene.add(activeVehicle.object)
    // Settle visual transform immediately.
    activeVehicle.update(0, 1)
    for (const [vid, btn] of vehicleButtons) btn.setAttribute('aria-pressed', String(vid === kind))
    if (state.mode === 'drive') snapChaseCamera()
  }

  function rebuildBase(): void {
    disposeCurrentBase()
    currentLookIndex = Math.max(0, RECIPE_IDS.indexOf(state.biome))
    const groundPal = paletteFor(currentLookIndex)
    const plan: SpaceBasePlan =
      state.archetype === 'arrival-court'
        ? buildArrivalCourtPlan(currentLookIndex, state.seed, () => 0)
        : generateWorldSpaceBase(state.archetype, currentLookIndex, state.seed)

    glassTint.value.set(plan.palette.glass)
    apronMat.color.set(plan.palette.ground || groundPal.groundLight)

    // Arrival Court builds its own wheel-track aprons inside buildArrivalCourtPlan (match SpaceBaseSystem.ts).
    const labGroundY = state.archetype === 'arrival-court' ? undefined : () => 0
    const built1 = buildSpaceBaseGeometry(plan, 1, true, labGroundY)
    const built0 = buildSpaceBaseGeometry(plan, 0, false, labGroundY)
    const built2 = buildSpaceBaseGeometry(plan, 2, false, labGroundY)
    const built3 = buildSpaceBaseGeometry(plan, 3, false, labGroundY)
    const builtByLod = [built0, built1, built2, built3] as const

    const root = new T.Group()
    root.name = `lab-space-base-${state.archetype}`
    const solidList: T.Mesh[] = []
    const glassList: (T.Mesh | null)[] = []

    for (let lod = 0; lod < 4; lod++) {
      const b = builtByLod[lod]
      const sm = new T.Mesh(buildMergedSolidBuffer(b), solidMaterial)
      sm.name = `${root.name}-solid-lod${lod}`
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
    const butterflyGeom = buildBiosphereButterflyGeometry(built1.biosphereDomes)
    if (butterflyGeom) {
      butterflyMesh = new T.Mesh(butterflyGeom, butterflyMaterial)
      butterflyMesh.name = `${root.name}-butterflies`
      butterflyMesh.frustumCulled = false
      butterflyMesh.renderOrder = 2
      root.add(butterflyMesh)
    }

    scene.add(root)
    const collider = attachSpaceBaseCollider(world, built1, { x: 0, y: 0, z: 0 }, 0)
    const spawn = spaceBaseSpawnPose(plan, state.archetype)
    const maxSpan = Math.max(
      Math.abs(built1.bounds.max[0] - built1.bounds.min[0]),
      Math.abs(built1.bounds.max[2] - built1.bounds.min[2]),
      plan.footprintRadius * 2,
    )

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
      orbitRadius: maxSpan * 0.5,
    }

    const meta = designById(state.archetype)
    find('sb-eyebrow').textContent = `Space Bases · ${meta.group}`
    find('sb-title').textContent = meta.label
    find('sb-summary').textContent = meta.summary
    for (const [did, btn] of designButtons) btn.setAttribute('aria-pressed', String(did === state.archetype))
    designSelect.value = state.archetype

    applyBaseLod(state.lod)
    spawnVehicle(state.vehicle)
    if (state.mode === 'preview') frameOrbitCamera()
  }

  function setMode(mode: SpaceBaseMode): void {
    state.mode = mode
    const driving = mode === 'drive'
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
    flipBtn.hidden = !driving
    touchControls.hidden = !driving
    speedEl.hidden = !driving
    helpEl.textContent = driving
      ? 'WASD / Arrows drive · R/F throttle · Shift brake · Space mode · U flip · Backspace reset'
      : 'Drag to orbit · Scroll to zoom · Switch to Drive Vehicle to test ramps'
    if (driving) {
      snapChaseCamera()
      canvas.focus({ preventScroll: true })
    } else {
      frameOrbitCamera()
    }
    syncUrlAndWorldLink()
  }

  // Wire UI controls.
  const selectDesign = (id: SpaceBaseDesignId) => {
    state.archetype = id
    rebuildBase()
    syncUrlAndWorldLink()
  }
  designSelect.addEventListener('change', () => selectDesign(designSelect.value as SpaceBaseDesignId), { signal })
  for (const [id, btn] of designButtons) {
    btn.addEventListener('click', () => selectDesign(id), { signal })
  }

  for (const [vid, btn] of vehicleButtons) {
    btn.addEventListener('click', () => {
      state.vehicle = vid
      spawnVehicle(vid)
      syncUrlAndWorldLink()
    }, { signal })
  }
  configStandardBtn.addEventListener('click', () => {
    state.config = 0
    spawnVehicle(state.vehicle)
    syncUrlAndWorldLink()
  }, { signal })
  configLeviathanBtn.addEventListener('click', () => {
    state.config = 3
    spawnVehicle(state.vehicle)
    syncUrlAndWorldLink()
  }, { signal })

  biomeSelect.addEventListener('change', () => {
    state.biome = biomeSelect.value as RecipeId
    rebuildBase()
    syncUrlAndWorldLink()
  }, { signal })

  seedInput.addEventListener('change', () => {
    const next = Math.max(1, Math.min(999998, Math.round(seedInput.valueAsNumber || 42)))
    seedInput.value = String(next)
    state.seed = next
    rebuildBase()
    syncUrlAndWorldLink()
  }, { signal })

  randSeedBtn.addEventListener('click', () => {
    const next = 1 + Math.floor(Math.random() * 99999)
    seedInput.value = String(next)
    state.seed = next
    rebuildBase()
    syncUrlAndWorldLink()
  }, { signal })

  lodSelect.addEventListener('change', () => {
    state.lod = Number(lodSelect.value) as SpaceBaseLod
    applyBaseLod(state.lod)
    syncUrlAndWorldLink()
  }, { signal })

  for (const [lid, btn] of lightingButtons) {
    btn.addEventListener('click', () => {
      state.lighting = lid
      applyLighting(lid)
      syncUrlAndWorldLink()
    }, { signal })
  }

  modePreviewBtn.addEventListener('click', () => setMode('preview'), { signal })
  modeDriveBtn.addEventListener('click', () => setMode('drive'), { signal })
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
      heldTouch.add(action)
      btn.setAttribute('aria-pressed', 'true')
      syncTouchExternal()
    }, { signal })
    btn.addEventListener('pointerup', release, { signal })
    btn.addEventListener('pointercancel', release, { signal })
    btn.addEventListener('pointerleave', release, { signal })
  }

  // Initial build.
  applyLighting(state.lighting)
  rebuildBase()
  setMode(state.mode)
  status.textContent = ''

  // Responsive canvas sizing.
  const resize = () => {
    const width = Math.max(1, Math.round(landscape.clientWidth))
    const height = Math.max(1, Math.round(landscape.clientHeight))
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    renderer.setSize(width, height, false)
    camera.aspect = width / height
    camera.updateProjectionMatrix()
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
    const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000))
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
        activeVehicle.fixedUpdate(FIXED_DT)
        world.step()
        accum -= FIXED_DT
        steps++
      }
      // Keep vehicle inside the 340 m test apron if someone flies off the edge.
      const tr = activeVehicle.body.translation()
      if (tr.y < -15 || Math.hypot(tr.x, tr.z) > 340) {
        spawnVehicle(state.vehicle)
      } else {
        activeVehicle.update(dt, accum / FIXED_DT)
      }
    }

    if (state.mode === 'drive' && activeVehicle) {
      const tr = activeVehicle.body.translation()
      const rot = activeVehicle.body.rotation()
      const lv = activeVehicle.body.linvel()
      vehPos.set(tr.x, tr.y, tr.z)
      vehQuat.set(rot.x, rot.y, rot.z, rot.w)
      vehFwd.set(0, 0, -1).applyQuaternion(vehQuat)
      vehFwd.y = 0
      if (vehFwd.lengthSq() < 1e-4) vehFwd.set(0, 0, -1)
      else vehFwd.normalize()

      const back = (state.vehicle === 'omega' || state.vehicle === 'cyber' ? 13 : state.vehicle === 'rey' ? 6.8 : 10) + (state.config === 3 ? 3 : 0)
      const up = state.vehicle === 'omega' || state.vehicle === 'cyber' ? 5.4 : state.vehicle === 'rey' ? 3.0 : 4.4
      chaseGoal.copy(vehPos).addScaledVector(vehFwd, -back)
      chaseGoal.y = Math.max(1.8, vehPos.y + up)
      lookGoal.copy(vehPos).addScaledVector(vehFwd, 6)
      lookGoal.y = vehPos.y + 0.9

      const blend = 1 - Math.exp(-7.5 * dt)
      chasePos.lerp(chaseGoal, blend)
      chaseLook.lerp(lookGoal, blend)
      camera.position.copy(chasePos)
      camera.lookAt(chaseLook)

      hudTick += dt
      if (hudTick >= 0.12) {
        hudTick = 0
        const kmh = Math.round(Math.hypot(lv.x, lv.y, lv.z) * 3.6)
        speedEl.textContent = `${vehicleOptionById(state.vehicle).label} · ${kmh} km/h`
      }
    } else {
      orbit.update()
    }

    void renderer.render(scene, camera)
    freeRetired(renderer as unknown as RetireRenderer)
  }
  raf = requestAnimationFrame(stepFrame)

  // Scripted review hook, as `window.vehicleLab` is for the vehicle lab: fixed camera poses for
  // matched frames, one placement of the vehicle at a route's start, and its pose for a drive's
  // trace (#542). Driving itself stays on the keyboard. Inert until a script calls it.
  const reviewHook = {
    ready: true,
    plan: () => currentBase?.plan ?? null,
    look(p: readonly [number, number, number], t: readonly [number, number, number]): void {
      camera.position.set(p[0], p[1], p[2])
      orbit.target.set(t[0], t[1], t[2])
      orbit.update()
    },
    place(x: number, y: number, z: number, yaw: number): void {
      if (!activeVehicle) return
      const at = new T.Vector3(x, y, z)
      // Each vehicle has its own forward at heading 0; turn it so it faces along yaw (atan2(dx, dz)).
      activeVehicle.teleport(at, 0)
      const q = activeVehicle.body.rotation()
      const f = new T.Vector3(0, 0, -1).applyQuaternion(new T.Quaternion(q.x, q.y, q.z, q.w))
      activeVehicle.teleport(at, yaw - Math.atan2(f.x, f.z))
      snapChaseCamera()
    },
    pose() {
      if (!activeVehicle) return null
      const tr = activeVehicle.body.translation(), lv = activeVehicle.body.linvel(), q = activeVehicle.body.rotation()
      const f = new T.Vector3(0, 0, -1).applyQuaternion(new T.Quaternion(q.x, q.y, q.z, q.w))
      return { x: tr.x, y: tr.y, z: tr.z, vx: lv.x, vy: lv.y, vz: lv.z, fx: f.x, fz: f.z, up: new T.Vector3(0, 1, 0).applyQuaternion(new T.Quaternion(q.x, q.y, q.z, q.w)).y }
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
    cancelAnimationFrame(raf)
    ro.disconnect()
    input.releaseAll()
    orbit.dispose()
    disposeActiveVehicle()
    disposeCurrentBase()
    if (groundCollider.isValid()) world.removeCollider(groundCollider, true)
    world.free()
    scene.remove(apronMesh, sky, key, fill)
    retire(apronMesh)
    apronGeom.dispose()
    apronMat.dispose()
    apronTex.dispose()
    solidMaterial.dispose()
    glassMaterial.dispose()
    mistMaterial.dispose()
    butterflyMaterial.dispose()
    sky.geometry.dispose()
    if (Array.isArray(sky.material)) sky.material.forEach(m => m.dispose())
    else sky.material.dispose()
    reflections.dispose()
    waitForLabRelease(signal, renderer.dispose())
  }, { once: true })
}
