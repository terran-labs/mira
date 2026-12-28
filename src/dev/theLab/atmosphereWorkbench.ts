/**
 * Solar Lab / The Forge: Atmospheric Studies workbench (#686).
 *
 * Interactive per-planet study of sky scattering, night-side orbital limb glow,
 * biome-accented cloud palettes, and height haze across all Mira worlds,
 * defaulting to Karaith (Obsidian). Restores all live parameters cleanly on exit.
 */
import { params } from '../../../shared/params'
import type { RecipeId } from '../../../shared/recipes'
import { PLANETS } from '../../world/planets'
import type { RGB } from '../../world/sky/skyMath'
import { currentTerrainSettings } from '../../world/terrain/settings'
import {
  ATMOSPHERE_CAMERAS,
  ATMOSPHERE_CAMERA_IDS,
  ATMOSPHERE_HOUR_PRESETS,
  DEFAULT_ATMOSPHERE_PLANET,
  applyAtmospherePreset,
  atmospherePlanetLabels,
  findAtmosphereStyle,
  formatAtmospherePresetCopy,
  normalizeAtmospherePlanet,
  restoreAtmosphereParams,
  snapshotAtmosphereParams,
  studiesForPlanet,
  type AtmosphereCameraId,
  type CloudTintPair,
} from './atmospherePresets'
import { createAtmosphereScene } from './atmosphereScene'
import type { Study, studyTerrain } from './planetTerrain'
import { createPlanetWorker, requestLabTerrain } from './planetWorkerClient'
import { sculptDefaults } from './volcanoArchetypes'

interface SliderSpec {
  id: string
  label: string
  min: number
  max: number
  step: number
  format?: (value: number) => string
}

const SKY_SLIDERS: readonly SliderSpec[] = [
  { id: 'sky.rayleighR', label: 'Scatter red', min: 0, max: 50, step: 0.5, format: (v) => v.toFixed(1) },
  { id: 'sky.rayleighG', label: 'Scatter green', min: 0, max: 50, step: 0.5, format: (v) => v.toFixed(1) },
  { id: 'sky.rayleighB', label: 'Scatter blue', min: 0, max: 50, step: 0.5, format: (v) => v.toFixed(1) },
  { id: 'sky.rayleigh', label: 'Sky strength', min: 0, max: 2.5, step: 0.05, format: (v) => v.toFixed(2) },
  { id: 'sky.turbidity', label: 'Turbidity', min: 0, max: 14, step: 0.1, format: (v) => v.toFixed(1) },
  { id: 'sky.mieCoefficient', label: 'Mie haze', min: 0, max: 0.04, step: 0.0005, format: (v) => v.toFixed(4) },
]

const LIMB_SLIDERS: readonly SliderSpec[] = [
  { id: 'sky.nightGlow', label: 'Night limb glow', min: 0, max: 3, step: 0.05, format: (v) => v.toFixed(2) },
  {
    id: 'sky.nightGlowHue',
    label: 'Night limb hue',
    min: -1,
    max: 360,
    step: 1,
    format: (v) => (v < 0 ? 'Auto' : `${Math.round(v)}°`),
  },
  { id: 'sky.nightGlowPlanetshine', label: 'Planetshine', min: 0, max: 3, step: 0.05, format: (v) => v.toFixed(2) },
  { id: 'sky.orbitGlow', label: 'Orbit air glow', min: 0, max: 2, step: 0.05, format: (v) => v.toFixed(2) },
  { id: 'sky.aurora', label: 'Aurora curtains', min: 0, max: 2, step: 0.05, format: (v) => v.toFixed(2) },
]

const FOG_SLIDERS: readonly SliderSpec[] = [
  { id: 'weather.hazeDensity', label: 'Haze density', min: 0, max: 0.005, step: 0.00005, format: (v) => v.toFixed(5) },
  { id: 'weather.hazeHeight', label: 'Haze height', min: 5, max: 160, step: 1, format: (v) => `${Math.round(v)} m` },
  { id: 'weather.hazeTintAmount', label: 'Haze tint mix', min: 0, max: 1, step: 0.02, format: (v) => v.toFixed(2) },
  { id: 'weather.aerialRayleigh', label: 'Aerial Rayleigh', min: 0, max: 1.5, step: 0.02, format: (v) => v.toFixed(2) },
  { id: 'weather.fogDensity', label: 'Distance fog', min: 0, max: 0.0015, step: 0.00002, format: (v) => v.toFixed(5) },
]

const CLOUD_SLIDERS: readonly SliderSpec[] = [
  { id: 'weather.cloudCoverage', label: 'Cloud coverage', min: 0, max: 1, step: 0.01, format: (v) => `${Math.round(v * 100)}%` },
]

function numberFrom(q: URLSearchParams, key: string, initial: number, min: number, max: number): number {
  const raw = q.get(key)
  const value = Number(raw)
  return raw?.trim() && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : initial
}

function rgbToHex(rgb: RGB): string {
  const toByte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)))
  return (
    '#' +
    toByte(rgb[0]).toString(16).padStart(2, '0') +
    toByte(rgb[1]).toString(16).padStart(2, '0') +
    toByte(rgb[2]).toString(16).padStart(2, '0')
  )
}

function hexToRgb(hex: string): RGB {
  const clean = hex.replace('#', '')
  if (clean.length !== 6) return [1, 1, 1]
  const n = parseInt(clean, 16)
  if (!Number.isFinite(n)) return [1, 1, 1]
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0'
    document.body.append(area)
    area.select()
    let ok = false
    try {
      ok = document.execCommand('copy')
    } catch {
      ok = false
    }
    area.remove()
    return ok
  }
}

export async function mountAtmosphere(panel: HTMLElement, q: URLSearchParams, signal: AbortSignal): Promise<void> {
  // Capture every registry parameter before touching anything so exit/dispose restores cleanly.
  const initialSnapshot = snapshotAtmosphereParams()
  signal.addEventListener('abort', () => restoreAtmosphereParams(initialSnapshot), { once: true })

  panel.innerHTML = `
    <article class="landscape atmo-stage">
      <div class="scene-title">
        <small id="atmo-world-name"></small>
        <h2 id="atmo-style-name"></h2>
        <p id="atmo-style-note" class="atmo-scene-note"></p>
      </div>
      <div class="view-bar atmo-view-bar" role="group" aria-label="Camera vantages"></div>
      <span class="flight-help">Drag to orbit · WASD to fly · Q/E for altitude</span>
    </article>
    <aside class="bench atmo-bench">
      <div class="atmo-head">
        <h2>Atmospheric Studies</h2>
        <div class="atmo-actions">
          <button type="button" id="atmo-copy" class="atmo-copy-btn">Copy Preset</button>
          <button type="button" id="atmo-reset" title="Restore planet baseline">Baseline</button>
        </div>
      </div>
      <p id="atmo-copy-status" class="atmo-status" role="status"></p>
      <label class="planet-select">Planet<select id="atmo-planet"></select></label>
      <div class="planet-picker" id="atmo-planet-picker" role="group" aria-label="Choose a planet"></div>
      <section class="atmo-section" aria-label="Art styles">
        <div class="atmo-section-label">Art Styles</div>
        <div class="atmo-presets" id="atmo-presets" role="group" aria-label="Atmospheric art style presets"></div>
      </section>
      <section class="atmo-section" aria-label="Solar hour">
        <label class="dial">Solar hour<output for="atmo-hour" id="atmo-hour-out"></output><input type="range" id="atmo-hour" min="0" max="23.75" step="0.05"></label>
        <div class="dayparts" id="atmo-dayparts" aria-label="Solar hour presets"></div>
      </section>
      <details class="atmo-fold" open>
        <summary>Sky and Night Limb</summary>
        <div class="atmo-sliders" id="atmo-sky-dials"></div>
        <div class="atmo-sliders" id="atmo-limb-dials"></div>
      </details>
      <details class="atmo-fold" open>
        <summary>Clouds and Fog</summary>
        <div class="atmo-sliders" id="atmo-cloud-dials"></div>
        <div class="atmo-color-row">
          <label class="atmo-color-chip"><span>Cloud lit</span><input type="color" id="atmo-cloud-lit"></label>
          <label class="atmo-color-chip"><span>Cloud shadow</span><input type="color" id="atmo-cloud-shade"></label>
          <label class="atmo-color-chip"><span>Haze tint</span><input type="color" id="atmo-haze-tint"></label>
        </div>
        <div class="atmo-sliders" id="atmo-fog-dials"></div>
      </details>
      <div class="seed-row">
        <label>Seed<input id="atmo-seed" type="number" min="1" max="999998" step="1"></label>
        <button id="atmo-reroll" type="button">New seed</button>
      </div>
    </aside>`

  const find = <T extends HTMLElement>(id: string) => panel.querySelector<T>('#' + id)!

  const initialPlanet: RecipeId = normalizeAtmospherePlanet(q.get('planet')) ?? DEFAULT_ATMOSPHERE_PLANET
  let activePlanet: RecipeId = initialPlanet
  let activeStyle = findAtmosphereStyle(activePlanet, q.get('style'))
  const rawCam = q.get('camera')
  let activeCamera: AtmosphereCameraId =
    rawCam && (ATMOSPHERE_CAMERA_IDS as readonly string[]).includes(rawCam)
      ? (rawCam as AtmosphereCameraId)
      : (activeStyle.suggestedCamera ?? (activePlanet === 'obsidian' || activePlanet === 'volcanic' ? 'orbit' : 'flight'))
  let activeCloudTint: CloudTintPair = {
    lit: [...activeStyle.cloudTint.lit],
    shade: [...activeStyle.cloudTint.shade],
  }

  const planetSelect = find<HTMLSelectElement>('atmo-planet')
  const planetPicker = find<HTMLElement>('atmo-planet-picker')
  for (const recipe of PLANETS) {
    const labels = atmospherePlanetLabels(recipe)
    planetSelect.add(new Option(labels.option, recipe.id))
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.textContent = labels.pill
    btn.value = recipe.id
    btn.title = labels.option
    btn.style.setProperty('--planet-ink', '#' + recipe.swatch[0].toString(16).padStart(6, '0'))
    btn.setAttribute('aria-pressed', String(recipe.id === activePlanet))
    btn.onclick = () => {
      planetSelect.value = recipe.id
      planetSelect.dispatchEvent(new Event('change'))
    }
    planetPicker.append(btn)
  }
  planetSelect.value = activePlanet

  const seedInput = find<HTMLInputElement>('atmo-seed')
  const defaultSeed = activePlanet === 'obsidian' ? 685348 : 7
  seedInput.value = String(Math.round(numberFrom(q, 'seed', defaultSeed, 1, 999998)))

  const hourInput = find<HTMLInputElement>('atmo-hour')
  const hourOut = find<HTMLOutputElement>('atmo-hour-out')
  const initialHour = numberFrom(q, 'hour', activeStyle.suggestedHour, 0, 23.75)
  hourInput.value = String(initialHour)

  const cloudLitInput = find<HTMLInputElement>('atmo-cloud-lit')
  const cloudShadeInput = find<HTMLInputElement>('atmo-cloud-shade')
  const hazeTintInput = find<HTMLInputElement>('atmo-haze-tint')
  const copyBtn = find<HTMLButtonElement>('atmo-copy')
  const resetBtn = find<HTMLButtonElement>('atmo-reset')
  const copyStatus = find<HTMLElement>('atmo-copy-status')
  const presetsWrap = find<HTMLElement>('atmo-presets')
  const viewBar = panel.querySelector<HTMLElement>('.atmo-view-bar')!
  const daypartsWrap = find<HTMLElement>('atmo-dayparts')
  const landscape = panel.querySelector<HTMLElement>('.landscape')!
  const globalStatus = document.querySelector<HTMLElement>('#state')!
  globalStatus.textContent = 'Preparing atmosphere study…'

  const sliderControls = new Map<string, { input: HTMLInputElement; output: HTMLOutputElement; spec: SliderSpec }>()
  function mountSliders(container: HTMLElement, specs: readonly SliderSpec[], onChange: () => void) {
    for (const spec of specs) {
      const label = document.createElement('label')
      label.className = 'dial'
      const output = document.createElement('output')
      const input = document.createElement('input')
      input.type = 'range'
      input.id = 'dial-' + spec.id.replace(/\./g, '-')
      input.min = String(spec.min)
      input.max = String(spec.max)
      input.step = String(spec.step)
      output.htmlFor = input.id
      label.append(document.createTextNode(spec.label), output, input)
      input.oninput = () => {
        const val = input.valueAsNumber
        if (!Number.isFinite(val)) return
        params.set(spec.id, val, 'local')
        output.value = spec.format ? spec.format(val) : String(val)
        onChange()
      }
      container.append(label)
      sliderControls.set(spec.id, { input, output, spec })
    }
  }

  function syncSlidersFromParams() {
    for (const [id, { input, output, spec }] of sliderControls) {
      const raw = params.get(id)?.value
      const val = typeof raw === 'number' && Number.isFinite(raw) ? raw : spec.min
      const clamped = Math.max(spec.min, Math.min(spec.max, val))
      input.value = String(clamped)
      output.value = spec.format ? spec.format(clamped) : String(clamped)
    }
    cloudLitInput.value = rgbToHex(activeCloudTint.lit)
    cloudShadeInput.value = rgbToHex(activeCloudTint.shade)
    const hr = Number(params.get('weather.hazeTintR')?.value ?? 0.7)
    const hg = Number(params.get('weather.hazeTintG')?.value ?? 0.7)
    const hb = Number(params.get('weather.hazeTintB')?.value ?? 0.7)
    hazeTintInput.value = rgbToHex([hr, hg, hb])
  }

  function formatHourLabel(h: number): string {
    const total = Math.round(h * 60)
    const whole = Math.floor(total / 60) % 24
    const mins = total % 60
    return `${String(whole).padStart(2, '0')}:${String(mins).padStart(2, '0')}`
  }

  function saveQuery(key: string, value: string) {
    q.set('section', 'atmosphere')
    q.set(key, value)
    history.replaceState(null, '', '?' + q)
  }

  // Camera vantage buttons
  const cameraButtons = new Map<AtmosphereCameraId, HTMLButtonElement>()
  for (const cam of ATMOSPHERE_CAMERAS) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.textContent = cam.label
    btn.title = cam.hint
    btn.setAttribute('aria-pressed', String(cam.id === activeCamera))
    viewBar.append(btn)
    cameraButtons.set(cam.id, btn)
  }

  // Solar hour buttons
  const hourButtons: { button: HTMLButtonElement; hour: number }[] = []
  for (const dp of ATMOSPHERE_HOUR_PRESETS) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.textContent = dp.label
    daypartsWrap.append(btn)
    hourButtons.push({ button: btn, hour: dp.hour })
  }

  function syncHourButtonStates(h: number) {
    for (const { button, hour: targetH } of hourButtons) {
      button.setAttribute('aria-pressed', String(Math.abs(h - targetH) < 0.35))
    }
  }

  // Initialize live WebGPU/WebGL atmosphere scene
  const prepared = await createAtmosphereScene(landscape, q.has('webgl'), (pose) => saveQuery('pose', pose), signal)
  if (!prepared || signal.aborted) return
  const scene = prepared

  const refreshScene = () => scene.refreshLighting()
  mountSliders(find('atmo-sky-dials'), SKY_SLIDERS, refreshScene)
  mountSliders(find('atmo-limb-dials'), LIMB_SLIDERS, refreshScene)
  mountSliders(find('atmo-cloud-dials'), CLOUD_SLIDERS, refreshScene)
  mountSliders(find('atmo-fog-dials'), FOG_SLIDERS, refreshScene)

  cloudLitInput.oninput = () => {
    activeCloudTint.lit = hexToRgb(cloudLitInput.value)
    scene.setCloudTint(activeCloudTint)
  }
  cloudShadeInput.oninput = () => {
    activeCloudTint.shade = hexToRgb(cloudShadeInput.value)
    scene.setCloudTint(activeCloudTint)
  }
  hazeTintInput.oninput = () => {
    const [r, g, b] = hexToRgb(hazeTintInput.value)
    params.applySnapshot({ 'weather.hazeTintR': r, 'weather.hazeTintG': g, 'weather.hazeTintB': b }, 'local')
    refreshScene()
  }

  function updateHour(nextHour: number, persist = true) {
    if (!Number.isFinite(nextHour)) return
    const clamped = Math.max(0, Math.min(23.75, nextHour))
    hourInput.value = String(clamped)
    hourOut.value = formatHourLabel(clamped)
    syncHourButtonStates(clamped)
    scene.setHour(clamped)
    if (persist) saveQuery('hour', String(Number(clamped.toFixed(2))))
  }

  hourInput.oninput = () => updateHour(hourInput.valueAsNumber)
  for (const { button, hour: targetH } of hourButtons) {
    button.onclick = () => updateHour(targetH)
  }

  function selectCamera(id: AtmosphereCameraId, snap = false, persist = true) {
    activeCamera = id
    for (const [cid, btn] of cameraButtons) btn.setAttribute('aria-pressed', String(cid === id))
    q.delete('pose')
    scene.view(id, snap)
    if (persist) saveQuery('camera', id)
  }
  for (const [cid, btn] of cameraButtons) {
    btn.onclick = () => selectCamera(cid, false, true)
  }

  function updateTitleBanner() {
    const recipe = PLANETS.find((p) => p.id === activePlanet) ?? PLANETS[0]
    const label = atmospherePlanetLabels(recipe).banner
    find('atmo-world-name').textContent = `${label} · Seed ${seedInput.value}`
    find('atmo-style-name').textContent = activeStyle.name
    find('atmo-style-note').textContent = activeStyle.rationale
  }

  const readSeed = () => {
    const n = seedInput.valueAsNumber
    return Number.isFinite(n) && n >= 1 ? Math.max(1, Math.min(999998, Math.round(n))) : defaultSeed
  }

  function applyStyleSelection(styleId: string, useSuggestedHour: boolean) {
    const style = applyAtmospherePreset(activePlanet, styleId, readSeed())
    activeStyle = style
    activeCloudTint = { lit: [...style.cloudTint.lit], shade: [...style.cloudTint.shade] }
    scene.setCloudTint(activeCloudTint)
    if (useSuggestedHour) updateHour(style.suggestedHour, true)
    else scene.refreshLighting()
    syncSlidersFromParams()
    for (const card of presetsWrap.querySelectorAll<HTMLButtonElement>('button[data-style]')) {
      card.setAttribute('aria-pressed', String(card.dataset.style === style.id))
    }
    updateTitleBanner()
    saveQuery('style', style.id)
  }

  function renderPresetCards() {
    presetsWrap.innerHTML = ''
    for (const style of studiesForPlanet(activePlanet)) {
      const card = document.createElement('button')
      card.type = 'button'
      card.className = 'atmo-preset-card'
      card.dataset.style = style.id
      card.setAttribute('aria-pressed', String(style.id === activeStyle.id))
      card.innerHTML = `
        <span class="atmo-preset-top">
          <strong>${style.name}</strong>
          <span class="atmo-swatches" aria-hidden="true">
            <i style="background:${style.swatch[0]}"></i>
            <i style="background:${style.swatch[1]}"></i>
            <i style="background:${style.swatch[2]}"></i>
          </span>
        </span>
        <span class="atmo-preset-note">${style.rationale}</span>`
      card.onclick = () => applyStyleSelection(style.id, false)
      presetsWrap.append(card)
    }
  }

  // Terrain worker (reusing the Forge's stock terrain generator so each planet looks genuine)
  const worker = createPlanetWorker()
  signal.addEventListener(
    'abort',
    () => {
      worker.onmessage = worker.onerror = null
      worker.terminate()
    },
    { once: true },
  )

  let busy = false
  let queued = false
  let resetCamera = true

  function regenerateTerrain() {
    if (busy) {
      queued = true
      return
    }
    busy = true
    const recipe = PLANETS.find((p) => p.id === activePlanet) ?? PLANETS[0]
    for (const b of planetPicker.querySelectorAll('button')) {
      b.setAttribute('aria-pressed', String(b.value === recipe.id))
    }
    const currentSeed = readSeed()
    activeStyle = applyAtmospherePreset(activePlanet, activeStyle.id, currentSeed)
    activeCloudTint = { lit: [...activeStyle.cloudTint.lit], shade: [...activeStyle.cloudTint.shade] }
    scene.setCloudTint(activeCloudTint)
    syncSlidersFromParams()
    renderPresetCards()
    updateTitleBanner()
    panel.setAttribute('aria-busy', 'true')
    requestLabTerrain(worker, {
      ...sculptDefaults,
      kind: 'stock',
      seed: currentSeed,
      roads: true,
      settings: currentTerrainSettings(),
    } satisfies Study)
  }

  worker.onmessage = ({ data }: { data: ReturnType<typeof studyTerrain> & { error?: string } }) => {
    busy = false
    if (queued) {
      queued = false
      regenerateTerrain()
      return
    }
    panel.setAttribute('aria-busy', 'false')
    if (data.error) {
      globalStatus.textContent = 'Terrain generation failed. ' + data.error
      console.error(data.error)
      return
    }
    const recipe = PLANETS.find((p) => p.id === activePlanet) ?? PLANETS[0]
    const pose = resetCamera ? q.get('pose')?.split(',').map(Number) : undefined
    scene.display(data, recipe, false)
    if (resetCamera) scene.view(activeCamera, true, pose)
    resetCamera = false
    globalStatus.textContent = ''
  }

  worker.onerror = (event) => {
    globalStatus.textContent = event.message
    busy = false
    panel.setAttribute('aria-busy', 'false')
  }

  planetSelect.onchange = () => {
    const next = normalizeAtmospherePlanet(planetSelect.value) ?? DEFAULT_ATMOSPHERE_PLANET
    activePlanet = next
    activeStyle = findAtmosphereStyle(activePlanet, null)
    const nextCam = activeStyle.suggestedCamera ?? (activePlanet === 'obsidian' || activePlanet === 'volcanic' ? 'orbit' : 'flight')
    activeCamera = nextCam
    for (const [cid, btn] of cameraButtons) btn.setAttribute('aria-pressed', String(cid === nextCam))
    resetCamera = true
    q.delete('pose')
    saveQuery('planet', activePlanet)
    saveQuery('style', activeStyle.id)
    saveQuery('camera', activeCamera)
    updateHour(activeStyle.suggestedHour, true)
    regenerateTerrain()
  }

  seedInput.onchange = () => {
    seedInput.value = String(Math.max(1, Math.min(999998, Math.round(seedInput.valueAsNumber) || 1)))
    resetCamera = true
    q.delete('pose')
    saveQuery('seed', seedInput.value)
    regenerateTerrain()
  }

  find<HTMLButtonElement>('atmo-reroll').onclick = () => {
    seedInput.value = String(1 + Math.floor(Math.random() * 999998))
    seedInput.dispatchEvent(new Event('change'))
  }

  resetBtn.onclick = () => applyStyleSelection('baseline', false)

  let statusTimer = 0
  signal.addEventListener('abort', () => clearTimeout(statusTimer), { once: true })
  copyBtn.onclick = async () => {
    const recipe = PLANETS.find((p) => p.id === activePlanet) ?? PLANETS[0]
    const text = formatAtmospherePresetCopy({
      planetId: activePlanet,
      planetLabel: atmospherePlanetLabels(recipe).option,
      styleName: activeStyle.name,
      camera: activeCamera,
      hour: Number.isFinite(hourInput.valueAsNumber) ? hourInput.valueAsNumber : activeStyle.suggestedHour,
      seed: readSeed(),
      cloudTint: activeCloudTint,
    })
    const ok = await copyText(text)
    copyStatus.textContent = ok ? 'Copied preset values to clipboard.' : 'Clipboard blocked; copy from console.'
    if (!ok) console.info(text)
    clearTimeout(statusTimer)
    statusTimer = window.setTimeout(() => {
      copyStatus.textContent = ''
    }, 2600)
  }

  // Initial sync & build
  updateHour(initialHour, false)
  regenerateTerrain()
}
