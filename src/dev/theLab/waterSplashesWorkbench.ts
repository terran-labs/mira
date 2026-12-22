/**
 * Interactive Water Splashes Workbench (`?forge=water-splashes`, #520).
 *
 * Mounts a live sunlit ocean patch using the real game `createWaterSurface`, `rippleField`,
 * `AlienSkyMesh`, and `Spray` so all three procedural organic splash styles (`water.splashLook`
 * 1, 2, 3) are 100% pixel-identical to live gameplay, with free 360-degree orbit, Auto-Pulse
 * Loop, Cycle Looks 1->2->3, Slow-Mo (0.35x / 1.0x), and manual Omega/Buggy/Breach triggers.
 */
import * as T from 'three/webgpu'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { params } from '../../../shared/params'
import { RECIPE_IDS, type RecipeId } from '../../../shared/recipes'
import { PLANETS } from '../../world/planets'
import { paletteFor } from '../../world/terrain/palettes'
import { WATER_RENDER_ORDER } from '../../world/terrain/volcanics'
import { terrainLook } from '../../world/terrain/settings'
import { AlienSkyMesh } from '../../world/sky/AlienSkyMesh'
import { SkyEnvironmentMap } from '../../world/sky/SkyEnvironmentMap'
import { currentSkyParams } from '../../world/sky/skyParams'
import { betaM, betaR, sunDirection, sunE } from '../../world/sky/skyMath'
import { createWaterSurface } from '../../world/water/surface'
import { rippleField } from '../../world/water/ripples'
import { AcrossSurface, trackedAcrossWater } from '../../world/water/acrossSurface'
import { setWaterClock } from '../../world/water/seaWaves'
import { waitForLabRelease } from './lifetime'
import {
  SPLASH_LOOK_OPTIONS,
  SPLASH_TRIGGER_LABELS,
  WaterSplashController,
  type SplashLookId,
  type SplashTriggerKind,
} from './waterSplashesController'

const WATER_BIOMES: readonly RecipeId[] = ['archipelago', 'alpine', 'swamp', 'ice', 'volcanic']

function parseLook(raw: string | null): SplashLookId {
  if (raw === '2') return 2
  if (raw === '3') return 3
  return 1
}

function parseTrigger(raw: string | null): SplashTriggerKind {
  if (raw === 'buggy-entry' || raw === 'upward-breach') return raw
  return 'omega-entry'
}

export async function mountWaterSplashes(
  panel: HTMLElement,
  q: URLSearchParams,
  signal: AbortSignal,
): Promise<void> {
  const initialLook = parseLook(q.get('look'))
  const initialTrigger = parseTrigger(q.get('trigger'))
  const initialPulse = q.get('pulse') !== '0'
  const initialCycle = q.get('cycle') === '1'
  const initialSlow = q.get('slow') === '1'
  const rawBiome = q.get('biome') === 'mire' ? 'swamp' : q.get('biome')
  const initialBiome: RecipeId = WATER_BIOMES.includes(rawBiome as RecipeId) ? (rawBiome as RecipeId) : 'archipelago'

  panel.innerHTML = `
    <article class="landscape">
      <div class="scene-title">
        <small id="splash-eyebrow">Water Splashes · #520</small>
        <h2 id="splash-look-title"></h2>
        <p id="splash-look-desc" class="splash-desc"></p>
      </div>
      <div class="view-bar">
        <button type="button" id="splash-fire-now">Splash Now</button>
        <button type="button" id="splash-slow-btn" aria-pressed="${initialSlow}">Slow-Mo (0.35×)</button>
        <button type="button" id="splash-reset-cam">Reset View</button>
      </div>
      <span class="flight-help">Drag to orbit · Scroll to zoom · Space to splash</span>
    </article>
    <aside class="bench">
      <h2>Water Splashes</h2>
      <fieldset>
        <legend>Procedural Splash Look</legend>
        <div class="splash-looks" role="group" aria-label="Splash look style"></div>
      </fieldset>
      <fieldset>
        <legend>Trigger Preset</legend>
        <div class="splash-triggers" role="group" aria-label="Splash triggers"></div>
      </fieldset>
      <fieldset>
        <legend>Playback &amp; Water</legend>
        <label class="check"><input type="checkbox" id="splash-pulse" ${initialPulse ? 'checked' : ''}>Auto-Pulse Loop (2.5 s)</label>
        <label class="check"><input type="checkbox" id="splash-cycle" ${initialCycle ? 'checked' : ''}>Cycle Looks 1 → 2 → 3</label>
        <label>Ocean tint<select id="splash-biome"></select></label>
      </fieldset>
      <a class="splash-all-effects" data-specimen href="?section=effects${q.get('portal') === '1' ? '&portal=1' : ''}">← All Effects exhibits</a>
    </aside>`

  const find = <T extends HTMLElement>(id: string) => panel.querySelector<T>('#' + id)!
  const landscape = panel.querySelector<HTMLElement>('.landscape')!
  const status = document.querySelector<HTMLElement>('#state')!
  status.textContent = 'Preparing sunlit ocean…'

  const looksBox = panel.querySelector<HTMLElement>('.splash-looks')!
  const triggersBox = panel.querySelector<HTMLElement>('.splash-triggers')!
  const pulseInput = find<HTMLInputElement>('splash-pulse')
  const cycleInput = find<HTMLInputElement>('splash-cycle')
  const slowBtn = find<HTMLButtonElement>('splash-slow-btn')
  const fireBtn = find<HTMLButtonElement>('splash-fire-now')
  const resetCamBtn = find<HTMLButtonElement>('splash-reset-cam')
  const biomeSelect = find<HTMLSelectElement>('splash-biome')

  for (const id of WATER_BIOMES) {
    const label = PLANETS.find(p => p.id === id)?.label ?? id
    biomeSelect.add(new Option(label, id))
  }
  biomeSelect.value = initialBiome

  function saveQuery(key: string, value: string): void {
    q.set('section', 'effects')
    q.set('item', 'water-splashes')
    q.set(key, value)
    history.replaceState(null, '', '?' + q)
  }

  // Build real WebGPU/WebGL renderer matching planetScene.ts conventions.
  const renderer = new T.WebGPURenderer({ antialias: true, forceWebGL: q.has('webgl') })
  const canvas = renderer.domElement
  canvas.tabIndex = 0
  canvas.setAttribute('aria-label', 'Interactive 3D water splashes preview. Drag to orbit, scroll to zoom, press Space to trigger a splash.')
  landscape.prepend(canvas)
  const disposeEarly = () => waitForLabRelease(signal, renderer.dispose())
  signal.addEventListener('abort', disposeEarly, { once: true })
  await renderer.init()
  if (signal.aborted) return
  signal.removeEventListener('abort', disposeEarly)
  canvas.dataset.backend = renderer.backend.constructor.name
  renderer.toneMapping = T.ACESFilmicToneMapping
  renderer.toneMappingExposure = 0.48

  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera(40, 1, 0.25, 16000)
  const orbit = new OrbitControls(camera, canvas)
  orbit.enableDamping = true
  orbit.dampingFactor = 0.08
  orbit.maxPolarAngle = Math.PI * 0.48
  orbit.minPolarAngle = 0.12
  orbit.minDistance = 4.5
  orbit.maxDistance = 60

  const resetCamera = () => {
    camera.position.set(13.5, 5.4, 15.5)
    orbit.target.set(0, 1.8, -0.5)
    orbit.update()
  }
  resetCamera()

  // Sunlit sky + PMREM sky reflections matching live daytime Archipelago/Alpine water lighting.
  const sky = new AlienSkyMesh()
  sky.scale.setScalar(10000)
  const key = new T.DirectionalLight(0xfff4e0, 2.2)
  const fill = new T.HemisphereLight(0x8bc9ff, 0x2a5468, 0.95)
  const sunDir = new T.Vector3(...sunDirection(14.5, 32, 20))
  key.position.copy(sunDir).multiplyScalar(120)
  const skyParams = currentSkyParams()
  sky.betaR.value.fromArray(betaR(skyParams))
  sky.betaM.value.fromArray(betaM(skyParams))
  sky.mieDirectionalG.value = skyParams.mieDirectionalG
  sky.sunDirection.value.copy(sunDir)
  sky.sunE.value = sunE(sunDir.y)
  sky.twilightColor.value.set(0, 0, 0)
  sky.nightColor.value.set(0, 0, 0)
  sky.starBrightness.value = 0
  sky.starFieldGain.value = 0
  scene.fog = new T.FogExp2(0x9bc8e4, 0.00022)
  scene.add(sky, key, fill)
  const reflections = new SkyEnvironmentMap(scene, renderer, sky)
  reflections.update(0, 2)

  // Real game water surface + real GPU ripple field (pixel-identical to live ocean water).
  const prevTerrainLook = terrainLook.value
  let simClock = 0
  setWaterClock(() => simClock)
  rippleField.attach(renderer)
  rippleField.configure(0)

  const water = createWaterSurface('still')
  water.setEnvironment(scene.environment)
  const oceanGeom = new T.CircleGeometry(2400, 96).rotateX(-Math.PI / 2)
  // Supply deep seabed `groundHeight` attribute so water renders full turquoise-to-deep clarity.
  const vCount = oceanGeom.getAttribute('position').count
  oceanGeom.setAttribute('groundHeight', new T.BufferAttribute(new Float32Array(vCount).fill(-18), 1))
  const oceanMesh = new T.Mesh(oceanGeom, water.material as T.Material)
  oceanMesh.name = 'forge-ocean-water'
  oceanMesh.renderOrder = WATER_RENDER_ORDER
  scene.add(oceanMesh)

  const applyBiomeWater = (biomeId: RecipeId) => {
    const lookIdx = Math.max(0, RECIPE_IDS.indexOf(biomeId))
    params.set(terrainLook.def.id, lookIdx)
    const pal = paletteFor(lookIdx)
    water.setColours(pal.seaShallow, pal.seaDeep)
    water.setSun(sunDir, new T.Color(0xfff4e0).multiplyScalar(1.8))
  }
  applyBiomeWater(initialBiome)

  // Controller wiring the real game `Spray` system + Auto-Pulse + Slow-Mo + Look Switcher.
  const lookButtons = new Map<SplashLookId, HTMLButtonElement>()
  const triggerButtons = new Map<SplashTriggerKind, HTMLButtonElement>()

  const syncLookUI = (look: SplashLookId) => {
    const opt = SPLASH_LOOK_OPTIONS.find(o => o.id === look) ?? SPLASH_LOOK_OPTIONS[0]
    find('splash-look-title').textContent = opt.shortLabel
    find('splash-look-desc').textContent = opt.description
    for (const [id, btn] of lookButtons) btn.setAttribute('aria-pressed', String(id === look))
  }

  const syncTriggerUI = (kind: SplashTriggerKind) => {
    for (const [id, btn] of triggerButtons) btn.setAttribute('aria-pressed', String(id === kind))
  }

  const controller = new WaterSplashController(scene, rippleField, {
    initialLook,
    initialTrigger,
    autoPulse: initialPulse,
    cycleLooks: initialCycle,
    slowMo: initialSlow,
    onLookChange: (look) => {
      syncLookUI(look)
      saveQuery('look', String(look))
    },
  })

  for (const opt of SPLASH_LOOK_OPTIONS) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.textContent = opt.shortLabel
    btn.dataset.look = String(opt.id)
    btn.addEventListener('click', () => {
      controller.setLook(opt.id)
      controller.trigger(controller.activeTrigger)
    }, { signal })
    lookButtons.set(opt.id, btn)
    looksBox.append(btn)
  }

  for (const kind of Object.keys(SPLASH_TRIGGER_LABELS) as SplashTriggerKind[]) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.textContent = SPLASH_TRIGGER_LABELS[kind]
    btn.dataset.trigger = kind
    btn.addEventListener('click', () => {
      controller.trigger(kind)
      syncTriggerUI(kind)
      saveQuery('trigger', kind)
    }, { signal })
    triggerButtons.set(kind, btn)
    triggersBox.append(btn)
  }

  syncLookUI(controller.look)
  syncTriggerUI(controller.activeTrigger)

  fireBtn.addEventListener('click', () => controller.trigger(controller.activeTrigger), { signal })
  resetCamBtn.addEventListener('click', resetCamera, { signal })
  pulseInput.addEventListener('change', () => {
    controller.autoPulse = pulseInput.checked
    saveQuery('pulse', pulseInput.checked ? '1' : '0')
  }, { signal })
  cycleInput.addEventListener('change', () => {
    controller.cycleLooks = cycleInput.checked
    saveQuery('cycle', cycleInput.checked ? '1' : '0')
  }, { signal })
  slowBtn.addEventListener('click', () => {
    controller.slowMo = !controller.slowMo
    slowBtn.setAttribute('aria-pressed', String(controller.slowMo))
    slowBtn.textContent = controller.slowMo ? 'Slow-Mo: 0.35×' : 'Slow-Mo (0.35×)'
    saveQuery('slow', controller.slowMo ? '1' : '0')
  }, { signal })
  biomeSelect.addEventListener('change', () => {
    const nextBiome = biomeSelect.value as RecipeId
    applyBiomeWater(nextBiome)
    saveQuery('biome', nextBiome)
  }, { signal })
  window.addEventListener('keydown', (event) => {
    if (event.code === 'Space' && !event.repeat && document.activeElement?.tagName !== 'SELECT') {
      event.preventDefault()
      controller.trigger(controller.activeTrigger)
    } else if (event.key === '1' || event.key === '2' || event.key === '3') {
      controller.setLook(Number(event.key) as SplashLookId)
      controller.trigger(controller.activeTrigger)
    }
  }, { signal })

  // Responsive resize observer
  const size = () => {
    const w = Math.max(1, Math.round(landscape.clientWidth))
    const h = Math.max(1, Math.round(landscape.clientHeight))
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1))
    renderer.setSize(w, h, false)
  }
  const resize = new ResizeObserver(size)
  resize.observe(landscape)
  size()

  // Across-water transparency sort for spray & foam against WATER_RENDER_ORDER
  const across = new AcrossSurface()

  // Kick off an immediate welcome splash so the scene is alive on frame 1!
  controller.trigger(initialTrigger)
  status.textContent = ''

  let raf = 0
  let last = performance.now()
  const tick = (now: number) => {
    if (signal.aborted) return
    raf = requestAnimationFrame(tick)
    const delta = (now - last) / 1000
    const rawDt = Number.isFinite(delta) ? Math.min(0.05, Math.max(0, delta)) : 0
    last = now
    const simDt = controller.step(rawDt)
    simClock += simDt
    orbit.update()
    water.update(0)
    rippleField.update(simDt, camera.position.x, camera.position.z)
    across.begin(camera.position.y < 0, () => 0, 0)
    for (const [obj, mode] of trackedAcrossWater()) {
      if (mode === 'above') across.place(obj, 1, 0)
    }
    renderer.render(scene, camera)
  }
  raf = requestAnimationFrame(tick)

  signal.addEventListener('abort', () => {
    cancelAnimationFrame(raf)
    resize.disconnect()
    orbit.dispose()
    controller.dispose()
    rippleField.dispose()
    oceanGeom.dispose()
    water.material.dispose()
    reflections.dispose()
    sky.geometry.dispose()
    if (Array.isArray(sky.material)) sky.material.forEach(m => m.dispose())
    else sky.material.dispose()
    key.dispose()
    fill.dispose()
    params.set(terrainLook.def.id, prevTerrainLook)
    waitForLabRelease(signal, renderer.dispose())
  }, { once: true })
}
