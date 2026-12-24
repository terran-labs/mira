import { CARD_CLOSE } from '../ui/cardClose'
import { params } from '../../shared/params'
import {
  getWordmarkStudy, setWordmarkStudy, subscribeWordmarkStudy, WORDMARK_STUDY_DEPTH,
  WORDMARK_STUDY_PRESETS, type WordmarkStudyOptions,
} from '../ui/brand/wordmarkStudy'
import './miraLogoStudyPanel.css'
import { mountMiraMotionStudyPanel } from './miraMotionStudyPanel'

type Point = { x: number; y: number }
type Size = { width: number; height: number }

export function clampLogoPanelPosition(point: Point, area: Size, panel: Size): Point {
  return {
    x: Math.max(0, Math.min(point.x, area.width - panel.width)),
    y: Math.max(0, Math.min(point.y, area.height - panel.height)),
  }
}

/** The selected-world framing controls (#747): registry parameters, so they persist and share like any other. */
const FRAMING_CONTROLS = [
  { id: 'lobby.select.pitch', label: 'View tilt (rad)' },
  { id: 'lobby.select.zoom', label: 'Distance' },
  { id: 'lobby.select.yawMax', label: 'Turn to clear (rad)' },
  { id: 'lobby.logo.planeFadeTop', label: 'Name solid above (°)' },
  // Stored as the sine of the tilt (its registry unit, kept for saved settings); shown and edited in degrees.
  { id: 'lobby.logo.planeFade', label: 'Name gone below plane (°)', degrees: true },
] as const
const toDegrees = (sine: number) => Math.asin(Math.max(-1, Math.min(1, sine))) * 180 / Math.PI
const toSine = (degrees: number) => Math.sin(degrees * Math.PI / 180)
/** Starting points for the owner's flat hand-framed Tropic view (#747, 16 December 2026). */
const FRAMING_PRESETS: Record<string, Record<string, number>> = {
  // Each preset sets both dissolve edges, so none inherits the last one's lower edge.
  'Owner target': { 'lobby.select.framing': 1, 'lobby.select.pitch': 0.14, 'lobby.select.zoom': 1, 'lobby.select.yawMax': 0.35, 'lobby.logo.planeFadeTop': 7, 'lobby.logo.planeFade': 0.12 },
  Gentle: { 'lobby.select.framing': 1, 'lobby.select.pitch': 0.22, 'lobby.select.zoom': 1, 'lobby.select.yawMax': 0.25, 'lobby.logo.planeFadeTop': 6, 'lobby.logo.planeFade': 0.12 },
  // Before ended the dissolve 1.4 degrees above the plane; the nearest the control reaches is its least span under it.
  Before: { 'lobby.select.framing': 0, 'lobby.logo.planeFadeTop': 19, 'lobby.logo.planeFade': 0.01 },
}

/** True while every selected-world control holds its shipped default (Reset has nothing of these to restore). */
const framingAtDefaults = () => ['lobby.select.framing', ...FRAMING_CONTROLS.map(c => c.id)]
  .every(id => { const p = params.get(id); return !p || p.value === p.def.default })

const MOVE_KEYS: Partial<Record<string, Point>> = {
  ArrowLeft: { x: -16, y: 0 },
  ArrowRight: { x: 16, y: 0 },
  ArrowUp: { x: 0, y: -16 },
  ArrowDown: { x: 0, y: 16 },
}

export function mountMiraLogoStudyPanel(parent: HTMLElement, signal: AbortSignal): ((event: KeyboardEvent) => boolean) | undefined {
  if (!import.meta.env.DEV || signal.aborted) return
  const area = document.createElement('div')
  area.className = 'mira-logo-study-area'
  area.innerHTML = `
    <div class="mira-logo-study">
      <button class="mira-logo-study-launch liquid-glass" type="button" aria-expanded="false" aria-controls="mira-logo-study-panel"
        title="Drag or use the arrow keys to move">Lobby studies</button>
      <section class="mira-logo-study-panel modal-card" id="mira-logo-study-panel" aria-labelledby="mira-logo-study-title" hidden>
        <header class="mira-study-header" data-scroll-header-rule>
          <div class="mira-study-heading">
            <h2 id="mira-logo-study-title">Lobby studies</h2>
            <button class="mira-logo-study-move liquid-glass" type="button" aria-label="Move panel with arrow keys">Move</button>
            <button class="card-close" type="button" aria-label="Close lobby studies">${CARD_CLOSE}</button>
          </div>
          <div class="mira-study-segments" role="tablist" aria-label="Lobby studies">
            <button class="liquid-glass" type="button" role="tab" id="mira-study-logo-tab" aria-controls="mira-study-logo" aria-selected="true">Logo</button>
            <button class="liquid-glass" type="button" role="tab" id="mira-study-motion-tab" aria-controls="mira-study-motion" aria-selected="false" tabindex="-1">Motion</button>
          </div>
        </header>
        <div class="mira-study-scroll" data-scroll-header-body>
          <div class="mira-study-controls" role="tabpanel" id="mira-study-logo" aria-labelledby="mira-study-logo-tab">
            <div class="mira-logo-study-presets" role="group" aria-label="Logo treatment">
              <button class="liquid-glass" type="button" data-preset="hologram" aria-pressed="false">Hologram</button>
              <button class="liquid-glass" type="button" data-preset="far" aria-pressed="false">Distant</button>
            </div>
            <div class="mira-logo-study-depth">
              <label for="mira-study-logo-distance">Distance</label>
              <output aria-hidden="true"></output>
              <input id="mira-study-logo-distance" type="range" min="${WORDMARK_STUDY_DEPTH.min}" max="${WORDMARK_STUDY_DEPTH.max}" step="${WORDMARK_STUDY_DEPTH.step}">
            </div>
            <label class="mira-logo-study-option"><span>Face camera vertically</span><input type="checkbox" name="facing"></label>
            <label class="mira-logo-study-option"><span>Holographic dissolve</span><input type="checkbox" name="dissolve"></label>
            <button class="mira-logo-study-reset liquid-glass" type="button">Reset to standard</button>
            <h3 class="mira-study-subhead">Selected world</h3>
            <div class="mira-logo-study-presets" role="group" aria-label="Selected world framing">
              ${Object.keys(FRAMING_PRESETS).map(name => `<button class="liquid-glass" type="button" data-framing="${name}" aria-pressed="false">${name}</button>`).join('')}
            </div>
            ${FRAMING_CONTROLS.map(c => `<div class="mira-logo-study-depth" data-param="${c.id}">
              <label for="mira-study-${c.id}">${c.label}</label>
              <output aria-hidden="true"></output>
              <input id="mira-study-${c.id}" type="range">
            </div>`).join('')}
          </div>
          <div class="mira-study-controls" role="tabpanel" id="mira-study-motion" aria-labelledby="mira-study-motion-tab" hidden></div>
        </div>
      </section>
    </div>`
  const widget = area.querySelector<HTMLElement>('.mira-logo-study')!
  const launcher = area.querySelector<HTMLButtonElement>('.mira-logo-study-launch')!
  const panel = area.querySelector<HTMLElement>('.mira-logo-study-panel')!
  const move = area.querySelector<HTMLButtonElement>('.mira-logo-study-move')!
  const dismiss = area.querySelector<HTMLButtonElement>('.card-close')!
  const reset = area.querySelector<HTMLButtonElement>('.mira-logo-study-reset')!
  const presets = [...area.querySelectorAll<HTMLButtonElement>('[data-preset]')]
  const distance = area.querySelector<HTMLInputElement>('input[type="range"]')!
  const output = area.querySelector<HTMLOutputElement>('output')!
  const facing = area.querySelector<HTMLInputElement>('[name="facing"]')!
  const dissolve = area.querySelector<HTMLInputElement>('[name="dissolve"]')!
  const scrollBody = area.querySelector<HTMLElement>('.mira-study-scroll')!
  const logo = area.querySelector<HTMLElement>('#mira-study-logo')!
  const motion = area.querySelector<HTMLElement>('#mira-study-motion')!
  const logoTab = area.querySelector<HTMLButtonElement>('#mira-study-logo-tab')!
  const motionTab = area.querySelector<HTMLButtonElement>('#mira-study-motion-tab')!
  let motionSelect: HTMLSelectElement | undefined
  parent.append(area)

  let position: Point = { x: 0, y: 0 }
  function place(point: Point) {
    if (area.clientWidth <= 0 || area.clientHeight <= 0) return
    position = clampLogoPanelPosition(point, { width: area.clientWidth, height: area.clientHeight },
      { width: widget.offsetWidth, height: widget.offsetHeight })
    widget.style.left = `${position.x}px`
    widget.style.top = `${position.y}px`
  }

  function open(shown: boolean) {
    panel.hidden = !shown
    launcher.hidden = shown
    launcher.setAttribute('aria-expanded', String(shown))
    place(position)
    const target = shown ? (motion.hidden ? presets[0] : motionSelect!) : launcher
    target.focus({ preventScroll: true })
  }

  function selectTab(tab: HTMLButtonElement) {
    const showLogo = tab === logoTab
    if (!showLogo) motionSelect ??= mountMiraMotionStudyPanel(motion, signal)
    if (logo.hidden === showLogo) scrollBody.scrollTop = 0
    logo.hidden = !showLogo
    motion.hidden = showLogo
    for (const button of [logoTab, motionTab]) {
      button.setAttribute('aria-selected', String(button === tab))
      button.tabIndex = button === tab ? 0 : -1
    }
    place(position)
  }

  const current = () => getWordmarkStudy() ?? WORDMARK_STUDY_PRESETS.hologram
  function sync() {
    const selected = getWordmarkStudy(), options = current()
    distance.value = String(options.depth)
    distance.setAttribute('aria-valuetext', `${options.depth.toFixed(2)} times`)
    output.value = `${options.depth.toFixed(2)}×`
    facing.checked = options.verticalFacing
    dissolve.checked = options.dissolve
    for (const button of presets) {
      const preset = WORDMARK_STUDY_PRESETS[button.dataset.preset as keyof typeof WORDMARK_STUDY_PRESETS]
      button.setAttribute('aria-pressed', String(!!selected && selected.depth === preset.depth
        && selected.verticalFacing === preset.verticalFacing && selected.dissolve === preset.dissolve))
    }
    reset.disabled = selected === null && framingAtDefaults()
  }

  let launcherDragged = false
  for (const handle of [launcher, move]) {
    let drag: { pointer: number; x: number; y: number; origin: Point } | undefined
    handle.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0) return
      if (handle === launcher) launcherDragged = false
      drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY, origin: position }
      handle.setPointerCapture(event.pointerId)
    }, { signal })
    handle.addEventListener('pointermove', event => {
      if (!drag || event.pointerId !== drag.pointer) return
      const x = event.clientX - drag.x, y = event.clientY - drag.y
      if (handle === launcher && !launcherDragged) {
        if (Math.hypot(x, y) < 4) return
        launcherDragged = true
      }
      place({ x: drag.origin.x + x, y: drag.origin.y + y })
    }, { signal })
    handle.addEventListener('lostpointercapture', () => { drag = undefined }, { signal })
    handle.addEventListener('keydown', event => {
      const delta = MOVE_KEYS[event.key]
      if (!delta) return
      event.preventDefault()
      place({ x: position.x + delta.x, y: position.y + delta.y })
    }, { signal })
  }

  launcher.addEventListener('click', event => { if (!launcherDragged || event.detail === 0) open(true) }, { signal })
  dismiss.addEventListener('click', () => open(false), { signal })
  for (const tab of [logoTab, motionTab]) {
    tab.addEventListener('click', () => selectTab(tab), { signal })
    tab.addEventListener('keydown', event => {
      let next: HTMLButtonElement
      switch (event.key) {
        case 'Home': next = logoTab; break
        case 'End': next = motionTab; break
        case 'ArrowLeft':
        case 'ArrowRight': next = tab === logoTab ? motionTab : logoTab; break
        default: return
      }
      event.preventDefault()
      selectTab(next)
      next.focus({ preventScroll: true })
    }, { signal })
  }
  reset.addEventListener('click', () => {
    setWordmarkStudy(null)
    // Standard framing too: every selected-world control back to its shipped default.
    for (const id of ['lobby.select.framing', ...FRAMING_CONTROLS.map(c => c.id)]) { const p = params.get(id); if (p) params.set(id, p.def.default) }
    syncFraming()
    presets[0].focus({ preventScroll: true })
  }, { signal })
  for (const button of presets) button.addEventListener('click', () => {
    setWordmarkStudy({ ...WORDMARK_STUDY_PRESETS[button.dataset.preset as keyof typeof WORDMARK_STUDY_PRESETS] })
  }, { signal })
  const edit = (change: Partial<WordmarkStudyOptions>) => setWordmarkStudy({ ...current(), ...change })
  distance.addEventListener('input', () => {
    if (Number.isFinite(distance.valueAsNumber)) edit({ depth: distance.valueAsNumber })
  }, { signal })
  facing.addEventListener('change', () => edit({ verticalFacing: facing.checked }), { signal })
  dissolve.addEventListener('change', () => edit({ dissolve: dissolve.checked }), { signal })

  const framingButtons = [...area.querySelectorAll<HTMLButtonElement>('[data-framing]')].filter(button => button.dataset?.framing)
  const framingRows = [...area.querySelectorAll<HTMLElement>('[data-param]')].filter(row => row.dataset?.param)
  const degreeRows = new Set(framingRows.filter(row => FRAMING_CONTROLS.some(c => c.id === row.dataset.param && 'degrees' in c)))
  const syncFraming = () => {
    for (const row of framingRows) {
      const p = params.get(row.dataset.param!)
      if (!p) continue
      const input = row.querySelector('input')!, out = row.querySelector('output')!
      if (degreeRows.has(row)) {
        input.min = toDegrees(Number(p.def.min)).toFixed(1); input.max = toDegrees(Number(p.def.max)).toFixed(1); input.step = '0.1'
        input.value = toDegrees(Number(p.value)).toFixed(1); out.value = `${toDegrees(Number(p.value)).toFixed(1)}°`
      } else {
        input.min = String(p.def.min); input.max = String(p.def.max); input.step = String(p.def.step)
        input.value = String(p.value); out.value = String(p.value)
      }
    }
    for (const button of framingButtons) {
      const preset = FRAMING_PRESETS[button.dataset.framing!]
      button.setAttribute('aria-pressed', String(Object.entries(preset).every(([id, v]) => params.get(id)?.value === v)))
    }
    reset.disabled = getWordmarkStudy() === null && framingAtDefaults()
  }
  for (const row of framingRows) {
    row.querySelector('input')!.addEventListener('input', event => {
      const value = (event.target as HTMLInputElement).valueAsNumber
      if (!Number.isFinite(value)) return
      params.set(row.dataset.param!, degreeRows.has(row) ? toSine(value) : value); syncFraming()
    }, { signal })
  }
  for (const button of framingButtons) button.addEventListener('click', () => {
    for (const [id, v] of Object.entries(FRAMING_PRESETS[button.dataset.framing!])) params.set(id, v)
    syncFraming()
  }, { signal })
  syncFraming()

  widget.addEventListener('keydown', event => event.stopPropagation(), { signal })
  for (const event of ['click', 'dblclick', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'wheel']) {
    widget.addEventListener(event, event => event.stopPropagation(), { signal })
  }
  const observer = new ResizeObserver(() => place(position))
  observer.observe(area)
  observer.observe(widget)
  const unsubscribe = subscribeWordmarkStudy(sync)
  signal.addEventListener('abort', () => { observer.disconnect(); unsubscribe(); area.remove() }, { once: true })
  sync()
  return event => {
    if (signal.aborted || panel.hidden || !area.getClientRects().length) return false
    event.preventDefault()
    event.stopImmediatePropagation()
    open(false)
    return true
  }
}
