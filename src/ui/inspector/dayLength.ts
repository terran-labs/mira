import { formatDecimal, formatInt } from '../formatNumber'
/**
 * The World card's Day and Night sliders (#1002): how long the sun is up and how long it is
 * down, 1 to 30 minutes each. The world stores a whole cycle and night's share of it
 * (`sun.dayLength`, `sun.nightShare`, src/world/sky/dayParams.ts); the sliders are the two halves,
 * and moving one leaves the other half as long as it was. Each has the planet's own length among
 * its stops, and with both there the world follows the planet's automatic day again.
 *
 * The mapping is pure and tested; the rows are plain DOM in the inspector's style.
 */
import { params } from '../../../shared/params'
import { effectiveDayLength, padHour, planetDayLength, realTimeOn } from '../../world/sky/dayCycle'
import { currentPlanet } from '../../world/planets'
import { sunDayLength, sunNightShare } from '../../world/sky/dayParams'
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

/** The sliders' ends, in seconds. */
export const HALF_MIN = 60, HALF_MAX = 1800
/** Tidy places a slider settles on, in seconds. The planet's own length is added to them. */
export const HALF_STOPS: readonly number[] = [60, 90, 120, 180, 240, 300, 360, 480, 600, 720, 900, 1200, 1500, 1800]
const INV_LOG_SPAN = 1 / Math.log(HALF_MAX / HALF_MIN)
const OWN_RE = /^(planet|own|orbit|default|auto)/
const LENGTH_RE = /^(\d+(?:\.\d*)?|\.\d+)\s*(m|min|mins|minutes?|s|sec|secs|seconds?)?$/

export type Half = 'day' | 'night'
/** Seconds of daylight and of night in one cycle. */
export interface DayHalves { day: number; night: number }
/** What the two settings store. */
export interface DaySettings { dayLength: number; nightShare: number }

export function halvesOf(dayLength: number, nightShare: number): DayHalves {
  return { day: dayLength * (1 - nightShare), night: dayLength * nightShare }
}
/** The planet's automatic day and night. */
export function ownHalves(planetDay: number): DayHalves { return halvesOf(planetDay, sunNightShare.def.default) }

/** The settings for a day and a night: the planet's own exactly when both halves are its own. */
export function settingsFor(halves: DayHalves, planetDay: number): DaySettings {
  const own = ownHalves(planetDay), near = (a: number, b: number) => Math.abs(a - b) < 0.5
  if (near(halves.day, own.day) && near(halves.night, own.night)) return { dayLength: planetDay, nightShare: sunNightShare.def.default }
  const dayLength = halves.day + halves.night
  return { dayLength, nightShare: halves.night / dayLength }
}

/** Slider position, 0 to 1, for a length in seconds. Logarithmic, so short lengths have room. */
export function halfToPosition(seconds: number): number {
  const s = Math.min(HALF_MAX, Math.max(HALF_MIN, seconds))
  return Math.log(s / HALF_MIN) * INV_LOG_SPAN
}
/** The stops of one slider, the planet's own length among them. */
function stopsWith(own: number): number[] {
  return [...HALF_STOPS.filter(s => Math.abs(s - own) >= 1), own].sort((a, b) => a - b)
}
/** The length a slider position means: the nearest stop. */
export function positionToHalf(position: number, own: number): number {
  let best = own, gap = Infinity
  for (const s of stopsWith(own)) {
    const d = Math.abs(halfToPosition(s) - position)
    if (d < gap) { best = s; gap = d }
  }
  return best
}
/** The next stop up or down, for the arrow keys. */
export function stepHalf(seconds: number, own: number, direction: 1 | -1): number {
  const stops = stopsWith(own)
  const next = direction > 0 ? stops.find(s => s > seconds + 0.5) : stops.reverse().find(s => s < seconds - 0.5)
  return next ?? stops[stops.length - 1]
}
/** A length as the card shows it: "1.5 min", "12 min". */
export function showHalf(seconds: number): string {
  const minutes = Math.round(seconds / 6) / 10
  return `${minutes < 10 && minutes % 1 !== 0 ? formatDecimal(minutes, 1) : formatInt(Math.round(minutes))} min`
}
/** What a person typed: "5" or "5 min" is minutes, "90 s" seconds, "planet" the planet's own. Null when unreadable. */
export function parseHalf(text: string, own: number): number | null {
  const s = text.trim().toLowerCase().replace(',', '.')
  if (OWN_RE.test(s)) return own
  const m = LENGTH_RE.exec(s)
  if (!m) return null
  return Math.min(HALF_MAX, Math.max(HALF_MIN, Math.round(Number(m[1]) * (m[2]?.[0] === 's' ? 1 : 60))))
}

const planetDay = () => planetDayLength(currentPlanet().id)
/** The day and night set for this world. With the clock stopped there is no cycle, so the planet's. */
export function currentHalves(): DayHalves {
  const length = effectiveDayLength(sunDayLength.value)
  return halvesOf(length > 0 ? length : planetDay(), sunNightShare.value)
}
/** Give one half a new length and keep the other. */
export function setHalf(half: Half, seconds: number): void {
  const next = settingsFor({ ...currentHalves(), [half]: seconds }, planetDay())
  params.set(sunNightShare.def.id, next.nightShare, 'local')
  params.set(sunDayLength.def.id, next.dayLength, 'local')
}
/** One slider's reset: this half back to the planet's own, the other left alone. */
export function halfReset(half: Half): { changed(): boolean; own(): number; apply(): void } {
  const own = () => ownHalves(planetDay())[half]
  return { own, changed: () => Math.abs(currentHalves()[half] - own()) >= 0.5, apply: () => setHalf(half, own()) }
}

/** Fill an inspector row with one slider; returns the sync to call when a setting or the planet changes. */
export function fillHalfRow(row: HTMLElement, half: Half): () => void {
  row.classList.add('wi-day')
  const name = half === 'day' ? 'Day' : 'Night'
  const label = document.createElement('span'); label.className = 'wi-label'; label.textContent = name
  const input = document.createElement('input'); input.type = 'range'; input.min = '0'; input.max = '1'; input.step = 'any'
  input.setAttribute('aria-label', `${name} length`)
  const number = document.createElement('button'); number.type = 'button'; number.className = 'wi-num'
  const note = document.createElement('small'); note.className = 'wi-day-note'
  // Going back to the planet's own is the row's shared reset control (resetControl.ts), not a button here.
  const text = document.createElement('span')
  note.append(text)
  row.append(label, input, number, note)

  const own = () => ownHalves(planetDay())[half]
  const sync = () => {
    const seconds = currentHalves()[half], shown = showHalf(seconds), following = Math.abs(seconds - own()) < 0.5
    if (document.activeElement !== input) input.value = String(halfToPosition(seconds))
    input.setAttribute('aria-valuetext', shown)
    if (!number.hidden) { number.textContent = shown; number.setAttribute('aria-label', `${name} length: ${shown}, edit`) }
    row.classList.toggle('is-orbit', following)
    text.textContent = realTimeOn() ? 'Used in planet time' : following ? `${currentPlanet().label}’s own` : `${currentPlanet().label}’s own is ${showHalf(own())}`
  }
  input.addEventListener('input', () => setHalf(half, positionToHalf(Number(input.value), own())))
  input.addEventListener('change', () => { input.blur(); sync() })
  input.addEventListener('keydown', event => {
    if (input.disabled || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
    event.preventDefault(); event.stopPropagation()
    const next = event.key === 'Home' ? HALF_MIN : event.key === 'End' ? HALF_MAX : stepHalf(currentHalves()[half], own(), event.key === 'ArrowRight' || event.key === 'ArrowUp' ? 1 : -1)
    setHalf(half, next); input.value = String(halfToPosition(next)); sync()
  })
  // The number is a button: press it to type a length ("4.5", "90 s", "planet").
  number.addEventListener('click', () => {
    if (number.disabled) return
    const field = document.createElement('input'); field.type = 'text'; field.className = 'wi-num-edit'; field.autocomplete = 'off'; field.spellcheck = false
    field.setAttribute('aria-label', `${name} length in minutes`); field.value = String(+(currentHalves()[half] / 60).toFixed(1))
    const before = field.value
    let done = false
    const finish = (commit: boolean) => {
      if (done) return; done = true
      const value = commit && field.value !== before ? parseHalf(field.value, own()) : null
      if (value !== null) setHalf(half, value)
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
  if (!realTimeOn()) return 'A quick day at the planet’s pace'
  const h = padHour(), hour = Math.floor(h), minute = Math.floor((h - hour) * 60)
  return `The first player’s clock: ${hour < 10 ? '0' : ''}${hour}:${minute < 10 ? '0' : ''}${minute} at the landing`
}
