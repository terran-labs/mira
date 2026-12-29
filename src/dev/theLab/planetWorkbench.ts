import { PLANETS, applyPlanet } from '../../world/planets'
import { currentTerrainSettings } from '../../world/terrain/settings'
import { archetypes, sculptDefaults, type Sculpture } from './volcanoArchetypes'
import { cameras, diagnostics, createScene } from './planetScene'
import type { Study, studyTerrain } from './planetTerrain'
import { createPlanetWorker, requestLabTerrain } from './planetWorkerClient'

const landforms = { ...archetypes, stock: 'Current planet terrain' }
const tuning: [keyof Sculpture, string, number, number, number][] = [
  ['height', 'Height', 0.4, 1.6, 0.02],
  ['angle', 'Breach bearing', -180, 180, 1],
  ['sharpness', 'Ridge sharpness', 0, 1, 0.02],
  ['erosion', 'Gully erosion', 0, 1, 0.02],
  ['vents', 'Satellite vents', 0, 12, 1],
  ['depth', 'Crater depth', 0, 1, 0.02],
]
function numberFrom(q: URLSearchParams, key: string, initial: number, min: number, max: number) {
  const raw = q.get(key),
    value = Number(raw)
  return raw?.trim() && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : initial
}
export async function mountPlanet(panel: HTMLElement, q: URLSearchParams, signal: AbortSignal) {
  panel.innerHTML = `
    <article class="landscape">
      <div class="scene-title"><small id="world-name"></small><h2 id="study-name"></h2></div>
      <div class="view-bar"><label>Camera<select id="camera"></select></label><label>Display<select id="display"></select></label></div>
      <span class="flight-help">Drag to orbit · WASD to fly · Q/E for altitude</span>
    </article>
    <aside class="bench"><h2>Planet workbench</h2>
      <label>Planet<select id="planet"></select></label><label>Landform<select id="volcano"></select></label>
      <div class="seed-row"><label>Seed<input id="seed" type="number" min="1" max="999998" step="1"></label><button id="reroll" type="button">New seed</button></div>
      <label class="dial">Local hour<output for="hour"></output><input type="range" id="hour" min="0" max="23.75" step=".25"></label>
      <div class="dayparts" aria-label="Time presets"></div>
      <fieldset id="sculpt"><legend>Sculpt terrain</legend></fieldset>
      <label class="check"><input type="checkbox" id="roads">Carve roads and switchbacks</label>
      <label class="check"><input type="checkbox" id="flows">Show lakes and flows</label>
    </aside>`
  const find = <T extends HTMLElement>(id: string) => panel.querySelector<T>('#' + id)!
  if (q.get('planet') === 'mire') q.set('planet', 'swamp')
  if (!q.has('volcano') && q.has('style')) q.set('volcano', q.get('style')!)
  const select = <T extends string>(id: string, options: Record<T, string>, fallback: T) => {
    const el = find<HTMLSelectElement>(id)
    for (const [value, text] of Object.entries(options)) el.add(new Option(String(text), value))
    const raw = q.get(id)
    el.value = raw && Object.hasOwn(options, raw) ? raw : fallback
    return el
  }
  const planet = select<string>('planet', Object.fromEntries(PLANETS.map((p) => [p.id, p.label])), 'volcanic')
  const volcano = select('volcano', landforms, 'breached-caldera')
  const camera = select('camera', cameras, 'hero'),
    display = select('display', diagnostics, 'surface')
  const picker = document.createElement('div')
  picker.className = 'planet-picker'
  picker.setAttribute('role', 'group')
  picker.setAttribute('aria-label', 'Choose a planet')
  for (const recipe of PLANETS) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = recipe.label
    button.value = recipe.id
    button.style.setProperty('--planet-ink', '#' + recipe.swatch[0].toString(16).padStart(6, '0'))
    button.setAttribute('aria-pressed', String(planet.value === recipe.id))
    button.onclick = () => {
      planet.value = recipe.id
      planet.dispatchEvent(new Event('change'))
    }
    picker.append(button)
  }
  planet.parentElement!.classList.add('planet-select')
  planet.parentElement!.after(picker)
  const seed = find<HTMLInputElement>('seed'),
    hour = find<HTMLInputElement>('hour'),
    roads = find<HTMLInputElement>('roads'),
    flows = find<HTMLInputElement>('flows')
  seed.value = String(Math.round(numberFrom(q, 'seed', 1, 1, 999998)))
  hour.value = String(numberFrom(q, 'hour', 14, 0, 23.75))
  roads.checked = q.has('roads') ? q.get('roads') === '1' : volcano.value === 'stock'
  flows.checked = q.get('flows') !== '0'
  const landscape = panel.querySelector<HTMLElement>('.landscape')!
  const status = document.querySelector<HTMLElement>('#state')!
  status.textContent = 'Preparing terrain…'
  function save(key: string, value: string) {
    q.set('section', 'planets')
    q.set(key, value)
    history.replaceState(null, '', '?' + q)
  }
  const prepared = await createScene(landscape, q.has('webgl'), (pose) => save('pose', pose), signal)
  if (!prepared || signal.aborted) return
  const scene = prepared
  const worker = createPlanetWorker()
  signal.addEventListener('abort', () => {
    worker.onmessage = worker.onerror = null
    worker.terminate()
  }, { once: true })
  let busy = false,
    queued = false,
    reset = true
  const shape = { ...sculptDefaults }
  const readSeed = () => {
    const n = seed.valueAsNumber
    return Number.isFinite(n) && n >= 1 ? Math.max(1, Math.min(999998, Math.round(n))) : 1
  }
  function regenerate() {
    if (busy) {
      queued = true
      return
    }
    busy = true
    const currentSeed = readSeed()
    const recipe = PLANETS.find((p) => p.id === planet.value)!
    for (const b of picker.querySelectorAll('button'))
      b.setAttribute('aria-pressed', String(b.value === recipe.id))
    applyPlanet(recipe.id, currentSeed, { source: 'preset' })
    find('world-name').textContent = recipe.label + ' · Seed ' + currentSeed
    const kind = volcano.value as Study['kind']
    find('study-name').textContent = landforms[kind]
    find<HTMLFieldSetElement>('sculpt').disabled = kind === 'stock'
    panel.setAttribute('aria-busy', 'true')
    requestLabTerrain(worker, {
      ...shape,
      kind,
      seed: currentSeed,
      roads: roads.checked,
      settings: currentTerrainSettings(),
    } satisfies Study)
  }
  worker.onmessage = ({ data }: { data: ReturnType<typeof studyTerrain> & { error?: string } }) => {
    busy = false
    if (queued) {
      queued = false
      regenerate()
      return
    }
    panel.setAttribute('aria-busy', 'false')
    if (data.error) {
      status.textContent = 'Terrain generation failed. ' + data.error
      console.error(data.error)
      return
    }
    const recipe = PLANETS.find((p) => p.id === planet.value)!
    scene.display(data, recipe, volcano.value as Study['kind'], reset, q.get('pose')?.split(',').map(Number))
    reset = false
    status.textContent = ''
  }
  worker.onerror = (event) => {
    status.textContent = event.message
    busy = false
    panel.setAttribute('aria-busy', 'false')
  }
  for (const [id, name, min, max, step] of tuning) {
    const label = document.createElement('label'),
      output = document.createElement('output'),
      input = document.createElement('input')
    label.className = 'dial'
    label.textContent = name
    input.id = id
    input.type = 'range'
    input.min = String(min)
    input.max = String(max)
    input.step = String(step)
    input.value = String(numberFrom(q, id, shape[id], min, max))
    shape[id] = input.valueAsNumber
    function update() {
      const val = input.valueAsNumber
      if (!Number.isFinite(val)) return false
      shape[id] = val
      output.value = input.value + (id === 'angle' ? '°' : '')
      return true
    }
    update()
    input.oninput = () => {
      if (!update()) return
      save(id, input.value)
      regenerate()
    }
    output.htmlFor = input.id
    label.append(output, input)
    find('sculpt').append(label)
  }
  function setTime() {
    const h = hour.valueAsNumber
    if (!Number.isFinite(h)) return
    const clamped = Math.max(0, Math.min(23.75, h))
    panel.querySelector<HTMLOutputElement>('output[for=hour]')!.value =
      String(Math.floor(clamped)).padStart(2, '0') + ':' + String(Math.round((clamped % 1) * 60)).padStart(2, '0')
    scene.light(clamped)
    save('hour', String(clamped))
  }
  for (const [name, h] of [
    ['Dawn', 6],
    ['Day', 14],
    ['Dusk', 18],
    ['Night', 22],
  ] as const) {
    const b = document.createElement('button')
    b.textContent = name
    b.onclick = () => {
      hour.value = String(h)
      setTime()
    }
    panel.querySelector('.dayparts')!.append(b)
  }
  hour.oninput = setTime
  for (const input of [planet, volcano, seed, roads])
    input.onchange = () => {
      if (input === seed)
        seed.value = String(Math.max(1, Math.min(999998, Math.round(seed.valueAsNumber) || 1)))
      save(input.id, input === roads ? (roads.checked ? '1' : '0') : input.value)
      if (input === planet || input === seed) {
        reset = true
        q.delete('pose')
        save(input.id, input.value)
      }
      regenerate()
    }
  find('reroll').onclick = () => {
    seed.value = String(1 + Math.floor(Math.random() * 999998))
    seed.dispatchEvent(new Event('change'))
  }
  camera.onchange = () => {
    q.delete('pose')
    save('camera', camera.value)
    scene.view(camera.value as keyof typeof cameras)
  }
  display.onchange = () => {
    save('display', display.value)
    scene.diagnostic(display.value as keyof typeof diagnostics)
  }
  flows.onchange = () => {
    save('flows', flows.checked ? '1' : '0')
    scene.setFlows(flows.checked)
  }
  scene.setFlows(flows.checked)
  scene.diagnostic(display.value as keyof typeof diagnostics)
  scene.view(camera.value as keyof typeof cameras, true)
  setTime()
  regenerate()
}
