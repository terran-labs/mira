import { formatDecimal, formatInt } from '../formatNumber'
/**
 * The World card's day length control. The setting (`sun.dayLength`) stores seconds, 0 for a
 * stopped clock and ORBIT_DEFAULT to follow the planet's orbit (src/world/sky/dayCycle.ts).
 * The slider is logarithmic, so twenty seconds and an hour are both a short drag apart: its
 * first sliver stops the clock, and the rest runs from DAY_SLIDER_MIN to DAY_SLIDER_MAX.
 * Released on the planet's own day, it goes back to following the orbit.
 *
 * The mapping is pure and tested; the row is plain DOM in the inspector's style.
 */
import { params } from '../../../shared/params'
import { ORBIT_DEFAULT, effectiveDayLength, padHour, planetDayLength, realTimeOn } from '../../world/sky/dayCycle'
import { currentPlanet } from '../../world/planets'
import { sunDayLength } from '../../world/sky/dayParams'
import { canEditWorld, hostControls } from '../worldPermissions'

/** Remember the live rate for this world while its shared clock is stopped. */
export function createDayPause() {
  const seedParam = params.get('world.seed')
  const lookParam = params.get('terrain.look')
  let seed = seedParam?.value, look = lookParam?.value
  let room: string | undefined, assigned: string | null | undefined
  let resume: number | undefined

  const sync = () => {
    const net = hostControls()
    const nextRoom = net?.room, nextAssigned = net?.actualRoomName
    if (seed !== seedParam?.value || look !== lookParam?.value || room !== nextRoom ||
      (nextAssigned != null && nextAssigned !== (assigned ?? room))) {
      resume = undefined
    }
    // A reconnect briefly hides the assigned seat. Keep it until the room confirms a seat.
    if (room !== nextRoom || nextAssigned != null) assigned = nextAssigned
    seed = seedParam?.value; look = lookParam?.value; room = nextRoom

    const rate = sunDayLength.value
    // A local write of the legacy -1 setting selects today's planet default. Store the
    // actual duration so resuming a legacy room keeps the pace it had before pausing.
    if (rate !== 0) resume = effectiveDayLength(rate)
    return rate === 0
  }

  return {
    sync,
    set(paused: boolean): void {
      if (sync() === paused || !canEditWorld()) return
      params.set(sunDayLength.def.id, paused ? 0 : resume ?? planetDayLength(currentPlanet().id), 'local')
    },
  }
}

export const DAY_SLIDER_MIN = 20, DAY_SLIDER_MAX = 10800
/** The share of the track before the log scale starts: "stopped". */
const STOP_BAND = 0.05
/** Tidy places the slider settles on, in seconds. The planet's own day is added to them. */
export const DAY_STOPS: readonly number[] = [20, 30, 45, 60, 90, 120, 150, 180, 240, 300, 360, 420, 480, 540, 600, 720, 900, 1200, 1500, 1800, 2700, 3600, 5400, 7200, 10800]

const INV_DAY_MIN = 1 / DAY_SLIDER_MIN
const INV_LOG_SPAN = 1 / Math.log(DAY_SLIDER_MAX / DAY_SLIDER_MIN)
const ORBIT_RE = /^(orbit|default|auto)/
const STOP_RE = /^(stop|off|frozen|freeze|paused?)/
const DAY_NUM_RE = /^(\d+(?:\.\d*)?|\.\d+)\s*(h|hr|hours?|m|min|mins|minutes?|s|sec|secs|seconds?)?$/

/** Slider position, 0 to 1, for a day length in seconds (0 or less: stopped). */
export function dayToPosition(seconds: number): number {
  if (!(seconds > 0)) return 0
  const clamped = seconds > DAY_SLIDER_MIN ? seconds : DAY_SLIDER_MIN
  const at = Math.log(clamped * INV_DAY_MIN) * INV_LOG_SPAN
  const pos = STOP_BAND + (1 - STOP_BAND) * at
  return pos < 1 ? pos : 1
}
const DAY_STOP_POSITIONS: readonly number[] = DAY_STOPS.map(dayToPosition)

/**
 * The setting a slider position means: the nearest tidy stop, 0 in the first sliver, and
 * ORBIT_DEFAULT when the nearest stop is the planet's own day.
 */
export function positionToSetting(position: number, orbitDay: number): number {
  if (!(position >= STOP_BAND / 2)) return 0
  let best = DAY_STOPS[0], gap = Infinity
  for (let i = 0; i < DAY_STOPS.length; i++) {
    const d = Math.abs(DAY_STOP_POSITIONS[i] - position)
    if (d < gap) { best = DAY_STOPS[i]; gap = d }
  }
  const orbitGap = Math.abs(dayToPosition(orbitDay) - position)
  if (orbitGap <= gap) return ORBIT_DEFAULT
  return best === orbitDay ? ORBIT_DEFAULT : best
}
/** The next stop up or down from a setting, for the arrow keys. */
export function stepSetting(setting: number, orbitDay: number, direction: 1 | -1): number {
  const now = setting < 0 ? orbitDay : setting
  let next: number
  if (direction > 0) {
    next = Infinity
    if (0 > now + 1e-9) next = 0
    for (let i = 0; i < DAY_STOPS.length; i++) {
      const s = DAY_STOPS[i]
      if (s > now + 1e-9) { if (s < next) next = s; break }
    }
    if (orbitDay > now + 1e-9 && orbitDay < next) next = orbitDay
    if (next === Infinity) next = orbitDay > DAY_STOPS[DAY_STOPS.length - 1] ? orbitDay : DAY_STOPS[DAY_STOPS.length - 1]
  } else {
    next = -Infinity
    if (0 < now - 1e-9) next = 0
    for (let i = DAY_STOPS.length - 1; i >= 0; i--) {
      const s = DAY_STOPS[i]
      if (s < now - 1e-9) { if (s > next) next = s; break }
    }
    if (orbitDay < now - 1e-9 && orbitDay > next) next = orbitDay
    if (next === -Infinity) next = 0
  }
  return next === orbitDay ? ORBIT_DEFAULT : next
}
/** A day length as the card shows it: "5.0 min", "12 min", "45 s", "Off" (a stopped clock). */
export function showDay(seconds: number): string {
  if (!(seconds > 0)) return 'Off'
  if (seconds < 60) return `${formatInt(Math.round(seconds))} s`
  const minutes = seconds / 60
  return minutes < 10 ? `${formatDecimal(minutes, 1)} min` : `${formatInt(minutes)} min`
}
/** What a person typed: "5" or "5 min" is minutes, "90 s" seconds, "1h" an hour, "stop" or 0 stops it, "orbit" the default. */
export function parseDay(text: string): number | null {
  const s = text.trim().toLowerCase().replace(',', '.')
  if (ORBIT_RE.test(s)) return ORBIT_DEFAULT
  if (STOP_RE.test(s)) return 0
  const m = DAY_NUM_RE.exec(s)
  if (!m) return null
  const n = Number(m[1]), unit = m[2]?.[0] ?? 'm'
  const seconds = unit === 'h' ? n * 3600 : unit === 's' ? n : n * 60
  return seconds === 0 ? 0 : Math.round(Math.min(DAY_SLIDER_MAX, Math.max(1, seconds)))
}

/** Fill an inspector row; returns the sync to call when the setting or the planet changes. */
export function fillDayLengthRow(row: HTMLElement, id: string): () => void {
  row.classList.add('wi-day')
  const label = document.createElement('span'); label.className = 'wi-label'; label.textContent = 'Day length'
  const input = document.createElement('input'); input.type = 'range'; input.min = '0'; input.max = '1'; input.step = 'any'
  input.setAttribute('aria-label', 'Day length')
  const number = document.createElement('button'); number.type = 'button'; number.className = 'wi-num'
  const note = document.createElement('small'); note.className = 'wi-day-note'
  // Going back to the orbit is the row's shared reset control (resetControl.ts), not a button here.
  const text = document.createElement('span')
  note.append(text)
  row.append(label, input, number, note)

  const setting = () => Number(params.get(id)?.value ?? ORBIT_DEFAULT)
  const orbitDay = () => planetDayLength(currentPlanet().id)
  const write = (value: number) => params.set(id, value === ORBIT_DEFAULT ? orbitDay() : value, 'local')
  const sync = () => {
    const value = setting(), day = effectiveDayLength(value), orbit = orbitDay(), planet = currentPlanet().label
    const dayLabel = showDay(day)
    if (document.activeElement !== input) input.value = String(dayToPosition(day))
    input.setAttribute('aria-valuetext', dayLabel)
    if (!number.hidden) { number.textContent = dayLabel; number.setAttribute('aria-label', `Day length: ${dayLabel}, edit`) }
    const following = value === orbit && !realTimeOn()
    row.classList.toggle('is-orbit', following)
    text.textContent = realTimeOn() ? 'Used in planet time' : value < 0 ? `Original room clock · ${planet}` : following ? `Planet default for ${planet}` : `Set by host · planet default ${showDay(orbit)}`
  }
  input.addEventListener('input', () => write(positionToSetting(Number(input.value), orbitDay())))
  input.addEventListener('change', () => { input.blur(); sync() })
  input.addEventListener('keydown', event => {
    if (input.disabled || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
    event.preventDefault(); event.stopPropagation()
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? DAY_SLIDER_MAX : stepSetting(setting(), orbitDay(), event.key === 'ArrowRight' || event.key === 'ArrowUp' ? 1 : -1)
    write(next); input.value = String(dayToPosition(effectiveDayLength(next))); sync()
  })
  // The number is a button: press it to type a length ("4.5", "90 s", "stop", "orbit").
  number.addEventListener('click', () => {
    if (number.disabled) return
    const field = document.createElement('input'); field.type = 'text'; field.className = 'wi-num-edit'; field.autocomplete = 'off'; field.spellcheck = false
    field.setAttribute('aria-label', 'Day length in minutes'); field.value = String(+(effectiveDayLength(setting()) / 60).toFixed(2))
    let done = false
    const finish = (commit: boolean) => {
      if (done) return; done = true
      const value = commit ? parseDay(field.value) : null
      if (value !== null) write(value)
      field.remove(); number.hidden = false; sync(); number.focus({ preventScroll: true })
    }
    field.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); finish(true) } else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(false) } })
    field.addEventListener('blur', () => finish(true))
    number.hidden = true; number.after(field); field.focus({ preventScroll: true }); field.select()
  })
  sync()
  return sync
}

/** The line under the clock choice: whose clock Real time follows, and what it says. */
export function clockNote(): string {
  if (!realTimeOn()) return 'A quick day at the length below'
  const minutes = Math.floor(padHour() * 60), two = (n: number) => String(n).padStart(2, '0')
  return `The first player’s clock: ${two(Math.floor(minutes / 60))}:${two(minutes % 60)} at the landing`
}
