import {
  getMotionStudy, lobbyWhimsySpinPeriod, MOTION_STUDY_RATE, resetMotionStudy, setMotionStudyAxis, subscribeMotionStudy,
  type MotionStudyAxis, type MotionStudyMode,
} from '../ui/galaxy/motionStudy'
import { lobbyOrbitPlanets } from '../world/planetRecipes'

const AXES = ['spin', 'orbit'] as const
const MODES = ['world-clock', 'whimsy'] as const
const AXIS_LABEL = { spin: 'Spin', orbit: 'Orbit' } as const

function axisControls(axis: MotionStudyAxis): string {
  const rateId = `mira-study-${axis}-rate`
  return `<fieldset class="mira-motion-axis" data-axis="${axis}">
    <legend>${AXIS_LABEL[axis]}</legend>
    <div class="mira-study-segments">
      <button class="liquid-glass" type="button" data-mode="world-clock" aria-pressed="false">World clock</button>
      <button class="liquid-glass" type="button" data-mode="whimsy" aria-pressed="false">Whimsy</button>
    </div>
    <p class="mira-motion-note"></p>
    <div class="mira-logo-study-depth mira-motion-rate">
      <label for="${rateId}">${AXIS_LABEL[axis]} whimsy rate</label>
      <output aria-hidden="true"></output>
      <input id="${rateId}" type="range" min="${MOTION_STUDY_RATE.min}" max="${MOTION_STUDY_RATE.max}" step="${MOTION_STUDY_RATE.step}">
    </div>
  </fieldset>`
}

function motionNote(axis: MotionStudyAxis, mode: MotionStudyMode | undefined, recipe: string): string {
  const moon = recipe === 'moon'
  const period = axis === 'spin' ? lobbyWhimsySpinPeriod(recipe) : undefined
  if (mode === undefined) return period === undefined ? 'Lobby default' : `Default Whimsy, ${period} seconds per turn`
  if (mode === 'world-clock') {
    if (axis === 'spin') return 'Mira solar hour'
    return moon ? 'Mira’s sky path and lunar month' : 'Mira’s sky path on the lobby guide'
  }
  if (axis === 'spin') return `At 1×, one turn in ${period ?? 'about 90'} seconds`
  return moon ? 'Multiplier on the lobby’s lunar month' : 'Multiplier on the current lobby lane speed'
}

export function mountMiraMotionStudyPanel(host: HTMLElement, signal: AbortSignal): HTMLSelectElement {
  host.innerHTML = `
    <label class="mira-motion-body-label">Planet <select aria-label="Planet for motion studies"></select></label>
    ${AXES.map(axisControls).join('')}
    <button class="liquid-glass" type="button" data-motion-apply>Apply to all planets</button>
    <div class="mira-motion-resets">
      <button class="liquid-glass" type="button" data-motion-reset>Reset planet</button>
      <button class="liquid-glass" type="button" data-motion-reset-all>Reset all</button>
    </div>`
  const select = host.querySelector<HTMLSelectElement>('select')!
  const planets = lobbyOrbitPlanets()
  const ids = planets.map(planet => planet.id)
  for (const planet of planets) {
    const option = document.createElement('option')
    option.value = planet.id
    option.textContent = planet.label
    select.append(option)
  }
  const rows = AXES.map(axis => {
    const field = host.querySelector<HTMLElement>(`[data-axis="${axis}"]`)!
    const rate = field.querySelector<HTMLInputElement>('input')!
    const readout = field.querySelector<HTMLOutputElement>('output')!
    const note = field.querySelector<HTMLElement>('.mira-motion-note')!
    const modes = MODES.map(mode => ({
      mode, button: field.querySelector<HTMLButtonElement>(`[data-mode="${mode}"]`)!,
    }))
    for (const { mode, button } of modes) button.addEventListener('click', () => {
      setMotionStudyAxis(select.value, axis, { mode })
    }, { signal })
    rate.addEventListener('input', () => {
      if (!rate.disabled && Number.isFinite(rate.valueAsNumber)) setMotionStudyAxis(select.value, axis, { rate: rate.valueAsNumber })
    }, { signal })
    return { axis, rate, readout, note, modes }
  })
  const applyAll = host.querySelector<HTMLButtonElement>('[data-motion-apply]')!
  const resetPlanet = host.querySelector<HTMLButtonElement>('[data-motion-reset]')!
  const resetAll = host.querySelector<HTMLButtonElement>('[data-motion-reset-all]')!
  function sync() {
    let active = false
    for (const { axis, rate, readout, note, modes } of rows) {
      const setting = getMotionStudy(select.value, axis)
      const value = setting?.rate ?? 1
      rate.value = String(value)
      rate.disabled = setting?.mode !== 'whimsy'
      rate.setAttribute('aria-valuetext', `${value.toFixed(2)} times`)
      readout.value = `${value.toFixed(2)}×`
      note.textContent = motionNote(axis, setting?.mode, select.value)
      for (const { mode, button } of modes) button.setAttribute('aria-pressed', String(mode === setting?.mode))
      active ||= setting !== null
    }
    applyAll.disabled = resetPlanet.disabled = !active
    resetAll.disabled = !ids.some(id => AXES.some(axis => getMotionStudy(id, axis) !== null))
  }
  select.addEventListener('change', sync, { signal })
  applyAll.addEventListener('click', () => {
    const choices = AXES.map(axis => ({ axis, setting: getMotionStudy(select.value, axis) }))
    for (const { axis, setting } of choices) {
      if (setting) setMotionStudyAxis(ids, axis, setting)
      else resetMotionStudy(ids, axis)
    }
  }, { signal })
  resetPlanet.addEventListener('click', () => {
    resetMotionStudy(select.value)
    select.focus({ preventScroll: true })
  }, { signal })
  resetAll.addEventListener('click', () => {
    resetMotionStudy(ids)
    select.focus({ preventScroll: true })
  }, { signal })
  signal.addEventListener('abort', subscribeMotionStudy(sync), { once: true })
  sync()
  return select
}
