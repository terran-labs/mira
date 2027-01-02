/**
 * Handling report: measured handling per vehicle, from the same headless scenarios the vehicle
 * tests use. It reports and never judges: the owner tunes these numbers by feel, so none of them
 * blocks a release. Paste the Markdown into release notes to make a surprising change visible.
 *
 *   npx tsx tools/handling-report.ts          Markdown to stdout
 *   npx tsx tools/handling-report.ts --only buggy --beta   buggy with beta defaults
 *   npx tsx tools/handling-report.ts --json   JSON to stdout
 *   npx tsx tools/handling-report.ts --tyres  only the buggy tyre size table
 *   npx tsx tools/handling-report.ts --only 'water skipping'   one entry of `vehicles` alone
 *
 * Each vehicle is measured once per handling preset (shared/presets.ts), the default first, so
 * the tables have a column per preset. Every figure uses that preset over the parameter defaults
 * unless its label says otherwise. To add a vehicle (the hovercraft), write its scenarios next to
 * its tests and add an entry to `vehicles` below. The tank is hidden from the game and left out.
 *
 * 400 m/s is Rapier's own limit (0.21; a bare body set to 450 m/s reads 400.00 after a step), not
 * any vehicle's: a top speed of exactly 400.0 means the vehicle reached the physics cap.
 */
import { realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as THREE from 'three/webgpu'
import { applyChannelDefaults, params } from '../shared/params'
import { planetById } from '../src/world/planetRecipes'
import type { HandlingPreset } from '../shared/presets'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../src/core/physics'
import { BUGGY_PRESETS } from '../src/vehicles/buggyParams'
import { JET_PRESETS, jetNeutralThrottle } from '../src/vehicles/Jet'
import * as buggy from '../tests/vehicles/miraScenarios'
import { onGround } from '../tests/vehicles/groundScenarios'
import * as jet from '../tests/vehicles2/jetScenarios'
import * as liquid from '../tests/vehicles/liquidScenarios'
import * as zorb from '../tests/vehicles2/zorbSkipScenarios'
import * as skip from '../tests/vehicles2/waterSkipScenarios'
import { skipAngle } from '../src/vehicles/skip'
import { BUGGY_TOP_PER_SPEED } from '../src/vehicles/lava'
import { buggySpeed } from '../src/vehicles/buggyParams'
import { harness } from '../tests/vehicles2/harness'
import { MiraBuggy } from '../src/vehicles/MiraBuggy'
import '../src/bots/params'
import { ride } from '../tests/bots/camera-ride'
import { HOVER_PRESETS, Hovercraft } from '../src/vehicles/Hovercraft'
import { Cyber } from '../src/vehicles/cyber/Cyber'
import { CYBER_CONFIG, cyberThrusterBurn, cyberThrusterAccel } from '../src/vehicles/cyber/params'
import { Omega } from '../src/vehicles/omega/Omega'
import { OMEGA_BUILDS } from '../src/vehicles/omega/omegaChassis'
import { makeBed } from '../tests/vehicles/harness'
import {
  CYBER_DRIFT_BUILDS,
  DRIFT_CRUISE_SPEED,
  DRIFT_HOLD_SEC,
  HOVER_DRIFT_TAP_SEC,
  OMEGA_DRIFT_BUILDS,
  buggyDriftBuild,
  hovercraftDriftBuild,
  runDrift,
  type DriftResult,
} from '../tests/vehicles2/driftScenarios'
import { SPIN_BUILDS, brakeSpin } from '../tests/vehicles2/brakeSpinScenarios'

/** One measured figure. `null` means the event never happened in the scenario's window. */
export interface Figure { label: string; unit: string; value: number | null }
interface Summary { topSpeed: number | null; toTop: number | null; brakeDistance: number | null; turnRadius: number | null }
interface VehicleReport { summary: Summary; detail: Figure[] }

const finite = (x: number) => (Number.isFinite(x) ? x : null)
const fig = (label: string, unit: string, value: number): Figure => ({ label, unit, value: finite(value) })

/** Four e-brake drift figures reported per vehicle and build (#1145). */
export function driftFigures(prefix: string, r: DriftResult): Figure[] {
  return [
    fig(`${prefix}: turned while held`, 'deg', r.relYaw),
    fig(`${prefix}: greatest slip`, 'deg', r.maxSlip),
    fig(`${prefix}: slip after release`, 'deg', r.endSlip),
    fig(`${prefix}: speed after release`, 'm/s', r.endSpeed),
  ]
}

export async function buggyDriftFigures(): Promise<Figure[]> {
  const r = await at(() => runDrift(buggyDriftBuild, DRIFT_CRUISE_SPEED, DRIFT_HOLD_SEC))
  return driftFigures(`E-brake drift at ${DRIFT_CRUISE_SPEED} m/s (${DRIFT_HOLD_SEC} s hold)`, r)
}

export async function hovercraftDriftFigures(): Promise<Figure[]> {
  const out: Figure[] = []
  for (const [holdSec, kind] of [[HOVER_DRIFT_TAP_SEC, 'tap'], [DRIFT_HOLD_SEC, 'hold']] as const) {
    const r = await at(() => runDrift(hovercraftDriftBuild, DRIFT_CRUISE_SPEED, holdSec))
    out.push(...driftFigures(`E-brake drift at ${DRIFT_CRUISE_SPEED} m/s (${holdSec} s ${kind})`, r))
  }
  return out
}

export async function cyberDriftFigures(): Promise<Figure[]> {
  const out: Figure[] = []
  for (const b of CYBER_DRIFT_BUILDS) {
    const r = await at(() => runDrift(b.build, DRIFT_CRUISE_SPEED, DRIFT_HOLD_SEC))
    out.push(...driftFigures(`${b.name}, e-brake drift at ${DRIFT_CRUISE_SPEED} m/s (${DRIFT_HOLD_SEC} s hold)`, r))
  }
  return out
}

export async function omegaDriftFigures(): Promise<Figure[]> {
  const out: Figure[] = []
  for (const b of OMEGA_DRIFT_BUILDS) {
    const r = await at(() => runDrift(b.build, DRIFT_CRUISE_SPEED, DRIFT_HOLD_SEC))
    out.push(...driftFigures(`${b.name}, e-brake drift at ${DRIFT_CRUISE_SPEED} m/s (${DRIFT_HOLD_SEC} s hold)`, r))
  }
  return out
}

/** Brake and steer spins, and straight stops, by vehicle and surface (#2059). */
async function brakeSpinFigures(): Promise<Figure[]> {
  const out: Figure[] = []
  for (const b of SPIN_BUILDS) {
    for (const [surface, name] of [['seaIce', 'frozen sea'], ['ice', 'Glacial snow'], ['dry', 'dry ground']] as const) {
      for (const [throttle, how] of [[0, 'brake and steer'], [1, 'brake, steer and throttle']] as const) {
        const r = await at(() => brakeSpin(b, { surface, speed: 20, steer: 1, throttle }))
        out.push(fig(`${b.name}, ${name}, ${how}: turned`, 'deg', r.turned), fig(`${b.name}, ${name}, ${how}: first full turn`, 's', r.fullTurn), fig(`${b.name}, ${name}, ${how}: slid`, 'm', r.distance))
      }
      const stop = await at(() => brakeSpin(b, { surface, speed: 20, steer: 0 }))
      out.push(fig(`${b.name}, ${name}, straight stop: turned`, 'deg', stop.turned), fig(`${b.name}, ${name}, straight stop: distance`, 'm', stop.distance))
    }
  }
  return out
}

/** The speed a trace settles at, and the seconds to reach 95% of it (null if it never settles). */
const settle = (trace: number[], dt: number) => {
  const top = trace[trace.length - 1]
  const steady = Math.abs(top - trace[Math.floor(trace.length * 0.9)]) < Math.max(top * 0.01, 0.05)
  const i = trace.findIndex((s) => s >= top * 0.95)
  return { top, toTop: steady && i >= 0 ? (i + 1) * dt : Infinity }
}

/** The preset being measured; its values are applied over the defaults before every scenario. */
let preset: HandlingPreset | undefined
/** Run a scenario with every parameter at its default plus the preset, after `setup` changes some. */
const atWorld = <T>(scenario: () => T | Promise<T>, setup?: () => void) => at(scenario, setup)
async function at<T>(scenario: () => T | Promise<T>, setup?: () => void): Promise<T> {
  buggy.resetParams()
  for (const [id, value] of Object.entries(preset?.values ?? {})) params.set(id, value)
  setup?.()
  try { return await scenario() } finally { buggy.resetParams() }
}

// ---- Mira buggy -----------------------------------------------------------------------

/** Full throttle from rest on the flat for 90 s (it settles after about a minute). */
const buggyTopSpeed = async () => {
  const { bed, b } = await buggy.spawn()
  bed.run(1)
  b.input.y = 1
  const trace: number[] = []
  bed.run(90, () => trace.push(buggy.speed(b)))
  const i = trace.findIndex((s) => s >= 100 / 3.6)
  return { ...settle(trace, FIXED_DT), to100: i >= 0 ? (i + 1) * FIXED_DT : Infinity }
}

/** Up to `v0` m/s under throttle, then brakes: metres and seconds to under 0.5 m/s. */
const buggyBrake = async (v0 = 25) => {
  const { bed, b } = await buggy.spawn()
  bed.run(1)
  b.input.y = 1
  for (let t = 0; buggy.speed(b) < v0 && t < 30; t += 0.02) bed.run(0.02)
  const start = buggy.speed(b), p0 = buggy.pos(b)
  b.input.y = 0
  b.input.brakes = true
  let t = 0
  while (buggy.speed(b) > 0.5 && t < 10) { bed.run(0.02); t += 0.02 }
  return { distance: buggy.pos(b).distanceTo(p0), seconds: t, g: start / t / buggy.G }
}

/** Full lock at `v` m/s with light throttle for 2 s: radius, lateral g and sideslip. */
const buggyTurn = async (v = 15) => {
  const { bed, b } = await buggy.spawn()
  bed.run(1)
  b.input.y = 1
  for (let t = 0; buggy.speed(b) < v && t < 30; t += 0.02) bed.run(0.02)
  b.input.y = 0.3
  b.input.x = 1
  bed.run(2)
  const l = b.body.linvel(), yaw = Math.abs(b.body.angvel().y), f = buggy.axis(b, 0, 0, -1)
  const sp = buggy.speed(b)
  const slip = Math.acos(Math.min(1, (f.x * l.x + f.z * l.z) / (Math.hypot(f.x, f.z) * Math.hypot(l.x, l.z)))) * 180 / Math.PI
  return { radius: sp / yaw, lateralG: (sp * yaw) / buggy.G, slip }
}

/** Speed lost in 2 s off throttle from 25 m/s, in g. */
const buggyCoast = async () => {
  const { bed, b } = await buggy.spawn()
  bed.run(1)
  b.input.y = 1
  while (buggy.speed(b) < 25) bed.run(0.02)
  b.input.y = 0
  const v0 = buggy.speed(b)
  bed.run(2)
  return (v0 - buggy.speed(b)) / 2 / buggy.G
}

/** Regen on the reverse key from 20 m/s: deceleration over one second, in g. */
const buggyRegen = async () => {
  const { bed, b } = await buggy.spawn()
  bed.run(1)
  b.input.y = 1
  while (buggy.speed(b) < 20) bed.run(0.02)
  b.input.y = -1
  bed.run(0.5)
  const v0 = -b.body.linvel().z
  bed.run(1)
  return (v0 + b.body.linvel().z) / buggy.G
}

/** Wings open at 35 m/s level: metres of height lost in 3 s. */
const buggyGlideSink = async () => {
  const { bed, b } = await buggy.flying()
  const y0 = buggy.pos(b).y
  bed.run(3)
  return { sink: y0 - buggy.pos(b).y, speed: buggy.speed(b) }
}

async function miraBuggy(): Promise<VehicleReport> {
  const top = await at(buggyTopSpeed)
  const brake = await at(() => buggyBrake())
  const turn = await at(() => buggyTurn())
  const detail: Figure[] = [
    fig('Braking from 25 m/s, time', 's', brake.seconds),
    fig('Braking from 25 m/s, average', 'g', brake.g),
    fig('Full lock at 15 m/s, lateral', 'g', turn.lateralG),
    fig('Full lock at 15 m/s, sideslip', 'deg', turn.slip),
    fig('Coast off throttle from 25 m/s', 'g', await at(buggyCoast)),
    fig(`Regen on reverse key (setting ${params.get('buggy.regen')!.def.default} g)`, 'g', await at(buggyRegen)),
  ]
  // Turn-in at speed: full lock held for two seconds from a steady cruise.
  const locks = new Map<number, Awaited<ReturnType<typeof buggy.fullLock>>>()
  for (const v of [25, 35, 45, 60]) locks.set(v, await at(() => buggy.fullLock(v)))
  for (const v of locks.keys()) detail.push(fig(`Full lock at ${v} m/s: course change in 1 s`, 'deg', locks.get(v)!.after1))
  for (const v of locks.keys()) detail.push(fig(`Full lock at ${v} m/s: turn radius after 2 s`, 'm', locks.get(v)!.radius))
  for (const v of locks.keys()) detail.push(fig(`Full lock at ${v} m/s: lateral after 2 s`, 'g', locks.get(v)!.lateralG))
  for (const v of [45, 60]) detail.push(fig(`Full lock at ${v} m/s for 2 s: largest slide angle`, 'deg', locks.get(v)!.worstSlip), fig(`Full lock at ${v} m/s for 2 s: least upright (1 level)`, '', locks.get(v)!.upright))
  // Fishtail: a one second steering step, then let go (26 November 2026).
  for (const v of [30, 60, 90]) for (const [lock, name] of [[0.25, 'quarter'], [1, 'full']] as const) {
    const r = await at(() => buggy.steerStep(v, lock))
    detail.push(fig(`${name} lock for 1 s at ${v} m/s: largest slide angle`, 'deg', r.worstSlip), fig(`${name} lock for 1 s at ${v} m/s: settled after letting go`, 's', r.settled))
  }
  // The same on real ground: the flattest straight strip of the generated island for seeds 1 to 3
  // (tests/vehicles/groundScenarios.ts); seed 0 is a flat slab through the same code, the control.
  for (const seed of [0, 1, 2, 3]) for (const v of [30, 60]) for (const [kick, lock] of [[false, 1], [false, 0.5], [true, 1]] as const) {
    const r = await at(() => onGround(seed, v, kick, lock))
    const what = `${seed ? `Island ${seed} (strip within ${r.roughness.toFixed(1)} m)` : 'Flat control'}, ${kick ? `40 deg slide at ${v} m/s, counter-steer` : `${lock === 1 ? 'full' : 'half'} lock for 1 s at ${v} m/s`}`
    detail.push(fig(`${what}: largest slide angle`, 'deg', r.worstSlip), fig(`${what}: settled`, 's', r.settled), fig(`${what}: least upright (1 level)`, '', r.upright))
  }
  // Shift as a rear handbrake (buggy.handbrakeGrip, 30 November 2026): half steering with throttle.
  for (const v of [20, 30]) for (const [shift, name] of [[true, 'Shift held'], [false, 'no Shift']] as const) {
    const r = await at(() => buggy.handbrakeTurn(v, 0.5, 1, shift))
    detail.push(fig(`Half lock, full throttle, ${name}, 1.5 s at ${v} m/s: course change`, 'deg', r.course), fig(`Half lock, full throttle, ${name}, 1.5 s at ${v} m/s: largest slide angle`, 'deg', r.worstSlip), fig(`Half lock, full throttle, ${name}, 1.5 s at ${v} m/s: speed kept`, '', r.kept))
  }
  // E-brake drift at 28 m/s (tests/vehicles2/driftScenarios.ts, #1145).
  detail.push(...(await buggyDriftFigures()))
  const flick = await at(() => buggy.flick(45))
  detail.push(fig('Flick left-right at 45 m/s: largest slide angle', 'deg', flick.worstSlip), fig('Flick left-right at 45 m/s: slide angle 2 s after letting go', 'deg', flick.endSlip))
  detail.push(fig('In the air yawed 30 deg at 30 m/s: nose turned toward travel in 1 s', 'deg', await at(() => buggy.airStraighten())))
  for (const deg of [30, 40]) detail.push(fig(`Climbed in 4 s from rest, ${deg} degree slope`, 'm', (await at(() => buggy.climb(deg))).climbed))
  detail.push(
    fig('Hop off a 0.4 m bump at 42 m/s', 'm', (await at(() => buggy.bump())).hop),
    fig('Upright 6 s after the 0.4 m bump (1 level, below 0 on its roof)', '', (await at(() => buggy.bump())).upright),
    fig('Hop off a 0.4 m bump at 42 m/s, planted suspension', 'm', (await at(() => buggy.bump(), buggy.planted)).hop),
    fig('Roll off a one sided 0.4 m bump at 42 m/s', 'deg', (await at(() => buggy.bump(true))).roll),
    fig('Body strikes landing a 4 m drop at 30 m/s', '', (await at(buggy.drop)).strikes),
    fig('Body strikes landing a 4 m drop at 30 m/s, planted suspension', '', (await at(buggy.drop, buggy.planted)).strikes),
  )
  for (const v of [10, 30, 60]) {
    const r = await at(() => buggy.roofLanding(v))
    detail.push(fig(`Lands on its roof at ${v} m/s: time on its roof`, 's', r.onRoof), fig(`Lands on its roof at ${v} m/s: slid on its roof`, 'm', r.roofSlide), fig(`Lands on its roof at ${v} m/s: upright for good from`, 's', r.upright))
  }
  const broadside = await at(buggy.sideways)
  detail.push(
    fig('Broadside at 20 m/s: distance in 6 s', 'm', broadside.distance),
    fig('Broadside at 20 m/s: time to face travel', 's', broadside.faced),
    fig('Broadside at 20 m/s: time to stop', 's', broadside.stopped),
  )
  for (const [v, a] of [[30, 30], [30, 40], [45, 40], [60, 5], [60, 30], [90, 30], [45, 90]]) detail.push(fig(`Slide ${a} deg at ${v} m/s, counter-steer: recovered`, 's', (await at(() => buggy.kick(v, a, true))).recovered))
  for (const [v, a] of [[30, 40], [45, 90], [60, 70]]) detail.push(fig(`Slide ${a} deg at ${v} m/s, let go: recovered`, 's', (await at(() => buggy.kick(v, a, false))).recovered))
  // Compare tyre grip on the same flat bed. The moving slab and its tilt are measured in the game.
  for (const [surface, name] of [['ice', 'Glacial snow'], ['iceSlab', 'level floating slab'], ['seaIce', 'frozen sea']] as const) {
    buggy.ground.surface = surface
    try {
      const brake = await at(() => buggyBrake()), turn = await at(() => buggyTurn())
      detail.push(
        fig(`On ${name}: braking from 25 m/s`, 'm', brake.distance),
        fig(`On ${name}: full lock at 15 m/s, lateral`, 'g', turn.lateralG),
        fig(`On ${name}: full lock at 15 m/s, sideslip`, 'deg', turn.slip),
        fig(`On ${name}: course change in 1 s at full lock, 25 m/s`, 'deg', (await at(() => buggy.courseChange(25))).after1),
      )
    } finally { buggy.ground.surface = undefined }
  }
  // A bot drives the real buggy for 180 s on generated islands with the chase camera following
  // (tests/bots/camera-ride.ts): RMS vertical acceleration of the lens.
  for (const kind of [0, 1, 2]) for (const seed of ['a', 'b', 'c', 'd']) detail.push(fig(`Chase camera bounce, bot drive on world ${kind}, seed ${seed}`, 'm/s²', await at(() => ride(seed, 180, kind).bounce)))
  const glide = await at(buggyGlideSink)
  detail.push(fig('Wings open at 35 m/s: height lost in 3 s', 'm', glide.sink), fig('Wings open at 35 m/s: speed after 3 s', 'm/s', glide.speed))
  for (const [model, name] of [[0, 'Classic'], [1, 'Catch'], [2, 'Glide']] as const) {
    for (const s of [0.3, 0.8, 2.5]) detail.push(fig(`Wings open sideways at 30 m/s, ${name}: motion off nose at ${s} s`, 'deg', (await at(() => buggy.deploy(model, s))).off))
    detail.push(fig(`Wings open sideways at 30 m/s, ${name}: speed at 2.5 s`, 'm/s', (await at(() => buggy.deploy(model, 2.5))).speed))
  }
  for (const [model, name] of [[0, 'Classic'], [2, 'Glide']] as const) {
    const up = await at(() => buggy.pitchedGlide(model, 0.5)), down = await at(() => buggy.pitchedGlide(model, -0.5))
    detail.push(fig(`${name}: speed after 0.5 s, dive minus climb at 29 deg`, 'm/s', down.speed - up.speed))
  }
  return {
    summary: { topSpeed: finite(top.top), toTop: finite(top.toTop), brakeDistance: finite(brake.distance), turnRadius: finite(turn.radius) },
    detail,
  }
}

/**
 * The buggy at tyre sizes 1, 2 and 3 (buggy.tyreSize), default preset. Turn radius at 15 m/s is
 * from rest with light throttle, as the summary's; at 45 m/s it is full lock from a cruise.
 * "Least upright at full lock" is the roll-over tendency: 1 level, 0 on its side, below 0 over.
 */
const TYRE_SIZES = [1, 2, 3]
async function buggyTyreSizes(): Promise<Record<string, Figure[]>> {
  const out: Record<string, Figure[]> = {}
  for (const k of TYRE_SIZES) {
    const size = () => params.set('buggy.tyreSize', k)
    const top = await at(buggyTopSpeed, size)
    const turn = await at(() => buggyTurn(15), size)
    const lock15 = await at(() => buggy.fullLock(15), size)
    const lock45 = await at(() => buggy.fullLock(45), size)
    const lock30 = await at(() => buggy.fullLock(30), size)
    const bump = await at(() => buggy.bump(), size)
    out[k] = [
      fig('Top speed', 'm/s', top.top),
      fig('Turn radius at 15 m/s, full lock', 'm', turn.radius),
      fig('Turn radius at 45 m/s, full lock after 2 s', 'm', lock45.radius),
      fig('Hop off a 0.4 m bump at 42 m/s', 'm', bump.hop),
      fig('Upright 6 s after the 0.4 m bump', '', bump.upright),
      fig('Least upright at full lock, 15 m/s', '', lock15.upright),
      fig('Least upright at full lock, 30 m/s', '', lock30.upright),
      fig('Least upright at full lock, 45 m/s', '', lock45.upright),
    ]
  }
  return out
}

// ---- Jet -------------------------------------------------------------------------------

const moon = () => {
  const settings = planetById('moon')!.values
  params.set('world.atmosphere', settings['world.atmosphere'])
  params.set('world.gravity', settings['world.gravity'])
}

/** `world` sets the planet (air, gravity) before each scenario; left out, an Earthlike world. */
async function jetReport(world?: () => void): Promise<VehicleReport> {
  const at = <T>(scenario: () => T | Promise<T>, setup?: () => void) => atWorld(scenario, () => { world?.(); setup?.() })
  const top = settle(await at(() => jet.flightSpeedTrace()), FIXED_DT)
  const vector = Number(preset?.values['jet.vectorResponse'] ?? params.get('jet.vectorResponse')!.def.default)
  const neutral = Number(preset?.values['jet.neutralThrottle'] ?? jetNeutralThrottle.def.default)
  const cruise = await at(() => jet.steadyFlightSpeed(neutral))
  const full = await at(() => jet.steadyFlightSpeed(1))
  const hover = await at(jet.hoverClimb)
  const detail: Figure[] = [
    fig('Hover, full lift: climb after 1 s', 'm/s', hover.up),
    fig('Hover, full descend: sink after 1 s', 'm/s', -hover.down),
    fig(`Flight speed after ${(100 * FIXED_DT).toFixed(2)} s from rest, full thrust`, 'm/s', await at(() => jet.flightSpeedAfter(100))),
    fig('Cruise speed (neutral throttle, 500 m)', 'm/s', cruise),
    fig('Full-throttle speed (500 m)', 'm/s', full),
    fig('Turn radius at cruise (70 deg bank)', 'm', await at(() => jet.bankedTurnRadius(cruise, neutral))),
    fig('Turn radius at full throttle (70 deg bank)', 'm', await at(() => jet.bankedTurnRadius(full, 1))),
    fig('Loop radius at cruise (full pitch-up)', 'm', await at(() => jet.loopRadius(cruise, 1, neutral))),
    fig('Loop radius at full throttle (full pitch-up)', 'm', await at(() => jet.loopRadius(full, 1, 1))),
    // Held full pull-back from level flight (tools/jet-loop-probe.ts has the full table).
    fig('Loop at cruise, neutral throttle: time to 360 deg', 's', (await at(() => jet.holdPullBack(cruise, neutral, 20))).loopTime ?? Infinity),
    fig('Loop at cruise, full throttle: time to 360 deg', 's', (await at(() => jet.holdPullBack(cruise, 1, 20))).loopTime ?? Infinity),
    fig('From 15 m/s, full throttle and pull-back: nose past vertical', 's', (await at(() => jet.holdPullBack(15, 1, 20))).pastVertical ?? Infinity),
    fig('From 15 m/s, full throttle and pull-back: most nose ahead of path', 'deg', (await at(() => jet.holdPullBack(15, 1, 20))).maxAlpha),
  ]
  for (const brakes of [false, true]) {
    detail.push(fig(`Hover turn with A/D, brakes ${brakes ? 'on' : 'off'}`, 'deg/s',
      await at(() => jet.brakeTurn('x', brakes, 1 / FIXED_DT).rate)))
  }
  detail.push(fig('Vectoring at 12 m/s: pitch rate', 'deg/s', await at(() => jet.vectorRate('y', vector))))
  detail.push(fig('Vectoring at 12 m/s: yaw rate', 'deg/s', await at(() => jet.vectorRate('w', vector))))
  return {
    summary: {
      topSpeed: finite(top.top), toTop: finite(top.toTop),
      brakeDistance: finite(await at(() => jet.flightBrakeDistance(60))),
      turnRadius: finite(await at(() => jet.loopRadius(60))),
    },
    detail,
  }
}

// ---- Liquids ---------------------------------------------------------------------------

/** Run a liquid scenario at defaults, freeing its world afterwards. */
const wet = async <T>(make: () => liquid.Run, read: (r: liquid.Run) => T): Promise<T> =>
  at(() => { const r = make(); try { return read(r) } finally { liquid.dispose(r) } })
const pool = (l: liquid.Liquid, depth = 1.5): liquid.Basin => ({ liquid: l, length: 30, depth, slope: 10 })

/** Lava and water for one vehicle kind. The buggy gets the full set; others the crossings. */
async function liquids(kind: liquid.Kind): Promise<Figure[]> {
  const out: Figure[] = []
  for (const l of ['lava', 'water'] as const) {
    out.push(fig(`${l}: cross a 30 m pool, full throttle from 10 m/s`, 's', (await wet(() => liquid.entry(kind, pool(l), 10), liquid.exitTime)) ?? Infinity))
    for (const [name, d] of [['wheel', 0.7], ['body', 1.3]] as const) {
      out.push(fig(`${l}: drive out from ${name}-deep (${d} m), 20 m to shore`, 's', (await wet(() => liquid.fromRest(kind, { liquid: l, length: 40, depth: d, slope: 15 }), liquid.exitTime)) ?? Infinity))
    }
  }
  if (kind !== 'buggy') return out
  const wallow = await wet(() => liquid.fromRest('buggy', { liquid: 'lava', length: 400, depth: 3, slope: 15 }, 12), (r) => {
    const t0 = r.trace[0].t
    const speed = r.trace.filter((s) => s.t > t0 + 4).reduce((a, s, _, all) => a + s.speed / all.length, 0)
    return { speed, pitch: liquid.rhythm(r.trace, 'pitch', t0 + 4, t0 + 12), roll: liquid.rhythm(r.trace, 'roll', t0 + 4, t0 + 12) }
  })
  out.push(
    fig('lava, deep, full throttle: speed', 'm/s', wallow.speed),
    fig('lava, deep, full throttle: pitch swing (porpoise), peak to peak', 'deg', wallow.pitch.amplitude),
    fig('lava, deep, full throttle: pitch rhythm', 's', wallow.pitch.period ?? Infinity),
    fig('lava, deep, full throttle: roll swing (waddle), peak to peak', 'deg', wallow.roll.amplitude),
    fig('lava, deep, full throttle: roll rhythm', 's', wallow.roll.period ?? Infinity),
  )
  for (const l of ['lava', 'water'] as const) {
    const r = await at(() => { const x = liquid.turn('buggy', l, 1, 1); liquid.dispose(x.run); return x })
    out.push(
      fig(`${l}, deep, full throttle and lock: yaw rate`, 'deg/s', r.yawRate),
      fig(`${l}, deep, full throttle and lock: turn radius`, 'm', r.radius),
      fig(`${l}, deep, full throttle and lock from rest: time to turn 180`, 's', r.to180 ?? Infinity),
    )
    const o = await at(() => { const x = liquid.turnOut(l); liquid.dispose(x.run); return x })
    out.push(fig(`${l}: facing away from a shore 10 m behind, time to turn round and get out`, 's', o.out ?? Infinity))
  }
  for (const [v0, brakes] of [[10, false], [20, false], [40, false], [0, false], [20, true]] as const) {
    const c = await at(() => { const x = liquid.coast('water', v0, 12, brakes); liquid.dispose(x.run); return x })
    const what = v0 ? `entering at ${v0} m/s${brakes ? ', brakes' : ''}` : 'paddling, then released'
    out.push(
      fig(`water, no throttle ${what}: time to rest`, 's', c.rest ?? Infinity),
      fig(`water, no throttle ${what}: distance to rest`, 'm', c.distance),
      fig(`water, no throttle ${what}: time until under the surface`, 's', c.under ?? Infinity),
    )
  }
  out.push(fig('water: speed 20 m past the shore after entering at 40 m/s', 'm/s', await wet(() => liquid.entry('buggy', { liquid: 'water', length: 400, depth: 3, slope: 10 }, 40, 8), (r) => r.trace.find((s) => s.z < -20)?.speed ?? NaN)))
  for (const [l, w] of [['water', 'sea'], ['water', 'inland'], ['lava', 'sea']] as const) {
    const bob = await wet(() => liquid.afloat('buggy', l, w, 20), (r) => {
      const t0 = r.trace[0].t
      return { heave: liquid.rhythm(r.trace, 'y', t0, t0 + 20), pitch: liquid.rhythm(r.trace, 'pitch', t0, t0 + 20), roll: liquid.rhythm(r.trace, 'roll', t0, t0 + 20) }
    })
    const where = w === 'sea' ? (l === 'lava' ? 'lava' : 'sea') : 'lake'
    out.push(
      fig(`afloat at rest on ${where} waves: bob, peak to peak`, 'm', bob.heave.amplitude),
      fig(`afloat at rest on ${where} waves: pitch, peak to peak`, 'deg', bob.pitch.amplitude),
      fig(`afloat at rest on ${where} waves: roll, peak to peak`, 'deg', bob.roll.amplitude),
    )
  }
  for (const l of ['water', 'lava'] as const) {
    const a = await at(() => { const r = liquid.wingAscent(l, 3); liquid.dispose(r.run); return r })
    out.push(
      fig(`${l}: wings opened at the bottom of a 3 m pool: time to surface`, 's', a.surfaced === null ? Infinity : a.surfaced - a.run.trace[0].t),
      fig(`${l}: wings, rise: peak pitch rate`, 'deg/s', a.peakPitchRate),
      fig(`${l}: wings, rise: peak roll rate`, 'deg/s', a.peakRollRate),
      fig(`${l}: wings, highest point of the body above the surface`, 'm', a.breach),
      fig(`${l}: wings, settled afloat at the surface after 20 s (1 yes)`, '', a.settled ? 1 : 0),
    )
    const tumble = await at(() => { const r = liquid.wingAscent(l, 3, -45, 0, 5); liquid.dispose(r.run); return r })
    out.push(
      fig(`${l}: wings, nose-first plunge at 5 m/s: time to surface`, 's', tumble.surfaced === null ? Infinity : tumble.surfaced - tumble.run.trace[0].t),
      fig(`${l}: wings, nose-first plunge: peak pitch rate`, 'deg/s', tumble.peakPitchRate),
    )
  }
  return out
}

// ---- Zorb on liquids ---------------------------------------------------------------------

/** A zorbed buggy launched across open liquid with no input (tests/vehicles2/zorbSkipScenarios.ts). */
async function zorbLiquids(): Promise<Figure[]> {
  const out: Figure[] = []
  const launch = (l: liquid.Liquid, speed: number, angle: number, seconds: number, setup?: (r: zorb.ZorbRun) => void) => at(() => {
    const r = zorb.zorbLaunch({ liquid: l, depth: 30 }, speed, angle)
    try { setup?.(r); zorb.coast(r, seconds); return { s: zorb.summary(r), trace: r.trace } } finally { r.dispose() }
  })
  for (const l of ['water', 'lava'] as const) {
    for (const [speed, angle] of [[5, 5], [10, 8], [20, 8], [30, 8], [20, 35]] as const) {
      const { s } = await launch(l, speed, angle, 12)
      const what = `${l}, ${speed} m/s at ${angle}°`
      out.push(
        fig(`${what}: skips`, '', s.skips),
        fig(`${what}: speed lost in the first second`, 'm/s', s.lossFirstSecond),
        fig(`${what}: distance to half speed`, 'm', s.halfSpeedDistance ?? Infinity),
        fig(`${what}: deepest the ball's base went`, 'm', s.deepest),
      )
    }
    const { trace } = await launch(l, 0, 0, 20, (r) => { r.v.zorbView = new THREE.Quaternion(); r.v.input.y = 1 })
    out.push(fig(`${l}: top speed in 20 s rolling forward from rest (uncapped)`, 'm/s', Math.max(...trace.map((t) => t.speed))))
  }
  out.push(fig('flat land: top speed in 20 s rolling forward from rest (uncapped)', 'm/s', await at(() => {
    const h = harness()
    const v = new MiraBuggy(h.game, h.terrain, new THREE.Vector3(0, 2, 0))
    try {
      v.isLocal = false; v.input.zorb = true
      h.step(v, 600)
      v.zorbView = new THREE.Quaternion(); v.input.y = 1
      let top = 0
      for (let i = 0; i < 20 / FIXED_DT; i++) { h.step(v); const l = v.body.linvel(); top = Math.max(top, Math.hypot(l.x, l.z)) }
      return top
    } finally { v.dispose(); h.world.free() }
  })))
  return out
}

// ---- Skipping on water -------------------------------------------------------------------

/**
 * Every vehicle launched across open water (tests/vehicles2/waterSkipScenarios.ts, src/vehicles/
 * skip.ts), at multiples of its own derived planing speed, a third of the skip angle window down:
 * coasting, and for the buggy at full throttle too. Then each at rest in sea waves for a minute.
 */
async function waterSkipping(): Promise<Figure[]> {
  const out: Figure[] = []
  const angle = skipAngle.value / 3
  for (const kind of skip.SKIP_KINDS) {
    for (const throttle of kind === 'buggy' ? [0, 1] : [0]) {
      for (const k of [1.5, 2, 3, 4]) {
        const r = await at(() => {
          const run = skip.skipLaunch(kind, kind === 'tank' ? 30 * k / 4 : (p) => p * k, angle, { throttle })
          try {
            const bound = skip.planingEndsWithin(run.planing * k, run.planing)
            skip.coastFor(run, Math.min(240, bound + 10))
            const t0 = run.trace[0].t, z0 = run.trace[0].z
            const from = run.trace.findIndex((s, i) => run.trace.slice(i).every((x) => x.speed < run.planing))
            const s = skip.skipsOf(run.trace)
            return { planing: run.planing, entry: run.trace[0].speed, skips: s.skips.length, out: s.skips.map((x) => x.speed), below: from < 0 ? null : run.trace[from].t - t0, distance: from < 0 ? null : Math.abs(run.trace[from].z - z0) }
          } finally { run.dispose() }
        })
        const what = `${kind}${throttle ? ', full throttle' : ', coasting'}, ${r.entry.toFixed(1)} m/s (${kind === 'tank' ? 'fixed' : `${k}x planing ${r.planing.toFixed(1)}`}) at ${angle.toFixed(0)}°`
        out.push(
          fig(`${what}: skips`, '', r.skips),
          fig(`${what}: speed leaving the first skip`, 'm/s', r.out.length ? r.out[0] : NaN),
          fig(`${what}: speed leaving the last skip`, 'm/s', r.out.length ? r.out[r.out.length - 1] : NaN),
          fig(`${what}: time until below its planing speed for good`, 's', r.below ?? Infinity),
          fig(`${what}: distance until below its planing speed for good`, 'm', r.distance ?? Infinity),
        )
      }
    }
    const rest = await at(() => {
      const run = skip.skipLaunch(kind, 0, 0, { waves: 'sea', clearance: 0 })
      try {
        skip.coastFor(run, 60)
        const settled = run.trace.filter((s) => s.t > 5)
        return { range: Math.max(...settled.map((s) => s.y)) - Math.min(...settled.map((s) => s.y)), speed: Math.max(...run.trace.filter((s) => s.gap > -1).map((s) => s.speed), 0), lift: Math.max(...run.trace.map((s) => s.skipping)) }
      } finally { run.dispose() }
    })
    out.push(
      fig(`${kind}: at rest in sea waves for 60 s, height range${kind === 'buggy' || kind === 'tank' ? ' (stopped, it sinks, as before)' : ''}`, 'm', rest.range),
      fig(`${kind}: at rest in sea waves, fastest while on the water`, 'm/s', rest.speed),
      fig(`${kind}: at rest in sea waves, most planing lift / weight`, '', rest.lift),
    )
  }
  return out
}

/**
 * The buggy on water (src/vehicles/skip.ts, liquidHull.ts, lava.ts): how far a skip runs, the
 * skim near top speed, steering skimming and wallowing, and the paddle wheels' ride and bob.
 */
async function buggyOnWater(): Promise<Figure[]> {
  const out: Figure[] = []
  const angle = skipAngle.value / 3, top = BUGGY_TOP_PER_SPEED * buggySpeed.value
  const course = (l: { x: number; z: number }) => Math.atan2(l.x, -l.z)
  const wrap = (d: number) => { while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d }
  for (const u of [30, 50, top]) {
    const r = await at(() => {
      const run = skip.skipLaunch('buggy', u, angle)
      try {
        skip.coastFor(run, 90)
        const tr = run.trace, first = tr.find((x) => x.gap <= 0) ?? tr[0]
        const below = tr.findIndex((x, i) => tr.slice(i).every((y) => y.speed < run.planing))
        return { skips: skip.skipCount(tr), distance: below < 0 ? Infinity : Math.abs(tr[below].z - first.z) }
      } finally { run.dispose() }
    })
    out.push(fig(`Coasting in at ${u.toFixed(0)} m/s: skips`, '', r.skips), fig(`Coasting in at ${u.toFixed(0)} m/s: distance until below its planing speed for good`, 'm', r.distance))
  }
  const skim = await at(() => {
    const run = skip.skipLaunch('buggy', top, angle, { throttle: 1 })
    try { skip.coastFor(run, 20); return run.trace[run.trace.length - 1].speed } finally { run.dispose() }
  })
  out.push(fig(`Flat out in at top speed (${top.toFixed(0)} m/s): speed after 20 s (skims on above water.buggy.skimAbove of top; the 2.4 km basin ends soon after)`, 'm/s', skim))
  // Full lock right for 3 s: skimming from 50 m/s (4 s after the first touch, past the first hops) and wallowing.
  for (const [what, u, settle] of [['skimming in from 50 m/s, flat out', 50, 4], ['wallowing, flat out', 0, 20]] as const) {
    const r = await at(() => {
      const run = skip.skipLaunch('buggy', u || ((p: number) => p * 1.5), angle, { throttle: 1 })
      try {
        skip.coastFor(run, settle)
        const l0 = run.v.body.linvel(), c0 = course(l0)
        run.v.input.x = 1
        let worst = 0, dist = 0
        for (let i = 0; i < Math.round(3 / FIXED_DT); i++) {
          run.step()
          const l = run.v.body.linvel(), nose = liquid.pitchRoll(run.v).yaw * Math.PI / 180
          worst = Math.max(worst, Math.abs(wrap(nose - course(l))) * 180 / Math.PI)
          dist += Math.hypot(l.x, l.z) * FIXED_DT
        }
        const turned = Math.abs(wrap(course(run.v.body.linvel()) - c0))
        return { radius: turned > 1e-4 ? dist / turned : Infinity, worst }
      } finally { run.dispose() }
    })
    out.push(fig(`Full lock ${what}: path radius over 3 s`, 'm', r.radius), fig(`Full lock ${what}: worst nose-to-path angle`, '°', r.worst))
  }
  const ride = await at(() => {
    const run = skip.skipLaunch('buggy', (p) => p * 1.5, angle, { throttle: 1 })
    try {
      skip.coastFor(run, 20)
      const n0 = run.trace.length
      skip.coastFor(run, 10)
      const ys = run.trace.slice(n0).map((x) => x.y).sort((a, b) => a - b)
      const mean = ys.reduce((a, b) => a + b, 0) / ys.length
      return { hub: mean + 0.1, bob: ys[Math.floor(ys.length * 0.95)] - ys[Math.floor(ys.length * 0.05)] }
    } finally { run.dispose() }
  })
  out.push(fig('Wallowing flat out: wheel centres above the surface', 'm', ride.hub), fig('Wallowing flat out: bob, peak to peak', 'm', ride.bob))
  return out
}

// ---- Report ----------------------------------------------------------------------------

/** Each vehicle, its presets (the default first), and how its summary columns were measured. */
// ---- Hovercraft ----------------------------------------------------------------------

/**
 * Full throttle from rest on the flat for 150 s: the speed it settles at, and the body's mass.
 * Its air drag is set so full thrust balances it at hover.topSpeed (Hovercraft.ts); the
 * instrument scale reads that setting (instrumentScales.ts).
 */
const hoverTopSpeed = async () => {
  const bed = await makeBed()
  const h = bed.add(new Hovercraft(bed.game, bed.terrain, new THREE.Vector3(0, 3, 0), 0))
  h.isLocal = false
  bed.run(2)
  h.input.y = 1
  const trace: number[] = []
  bed.run(150, () => { const v = h.body.linvel(); trace.push(Math.hypot(v.x, v.z)) })
  return { ...settle(trace, FIXED_DT), mass: h.body.mass() }
}
/**
 * Full throttle from rest 20 m before the foot of an endless straight ramp of `deg` degrees, for
 * 40 s. The ramp is both the terrain's height (the pads look at it) and a collider (the hull
 * meets it). Returns the horizontal speed over the last 5 s, with its sign uphill (negative when
 * it slides back), the height gained, and whether it ever slid back 5 m from its highest point.
 */
const hoverClimb = async (deg: number) => {
  const bed = await makeBed(), a = deg * THREE.MathUtils.DEG2RAD, t = Math.tan(a), L = 4000
  bed.terrain.heightAt = (_x, z) => (z < 0 ? -z * t : 0)
  const n = new THREE.Vector3(0, Math.cos(a), Math.sin(a)), d = new THREE.Vector3(0, Math.sin(a), -Math.cos(a))
  const centre = d.multiplyScalar(L / 2).addScaledVector(n, -1)
  bed.game.world.createCollider(RAPIER.ColliderDesc.cuboid(200, 1, L / 2).setTranslation(centre.x, centre.y, centre.z)
    .setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), a)).setFriction(1).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  const h = bed.add(new Hovercraft(bed.game, bed.terrain, new THREE.Vector3(0, 3, 20), 0))
  h.isLocal = false
  bed.run(2)
  const y0 = h.body.translation().y
  h.input.y = 1
  const zs: number[] = []
  bed.run(40, () => zs.push(h.body.translation().z))
  const back = Math.round(5 / FIXED_DT)
  // Sliding back to the flat and charging again looks like climbing in the last 5 s; it is not.
  let best = Infinity, slid = false
  for (const z of zs) { best = Math.min(best, z); if (z > best + 5) slid = true }
  return { speed: (zs[zs.length - 1 - back] - zs[zs.length - 1]) / 5, gained: h.body.translation().y - y0, slid }
}
/** The steepest ramp, to half a degree, that full throttle climbs without sliding back and is still climbing at 0.5 m/s after 40 s. */
const hoverMaxGrade = async () => {
  let lo = 0, hi = 70
  while (hi - lo > .5) { const mid = (lo + hi) / 2, c = await at(() => hoverClimb(mid)); if (c.speed >= .5 && !c.slid) lo = mid; else hi = mid }
  return lo
}
/** Nose-up pitch of a body in degrees (forward is -Z). */
const pitchOf = (v: { body: { rotation(): THREE.QuaternionLike } }) => Math.asin(THREE.MathUtils.clamp(new THREE.Vector3(0, 0, -1).applyQuaternion(new THREE.Quaternion().copy(v.body.rotation())).y, -1, 1)) * THREE.MathUtils.RAD2DEG
/** Right-side-up roll of a body in degrees. */
const rollOf = (v: { body: { rotation(): THREE.QuaternionLike } }) => Math.asin(THREE.MathUtils.clamp(new THREE.Vector3(1, 0, 0).applyQuaternion(new THREE.Quaternion().copy(v.body.rotation())).y, -1, 1)) * THREE.MathUtils.RAD2DEG
const upOf = (v: { body: { rotation(): THREE.QuaternionLike } }) => new THREE.Vector3(0, 1, 0).applyQuaternion(new THREE.Quaternion().copy(v.body.rotation())).y
const flatSpeed = (v: { body: { linvel(): THREE.Vector3Like } }) => { const l = v.body.linvel(); return Math.hypot(l.x, l.z) }

/**
 * Pitch under the controls on the flat: the most nose-down (negative) in the first 3 s of full
 * throttle from rest, the seconds to 100 km/h, then the most nose-up in the first 3 s of full
 * brakes from 30 m/s (or its top speed, if lower).
 */
const hoverPitch = async () => {
  const bed = await makeBed()
  const h = bed.add(new Hovercraft(bed.game, bed.terrain, new THREE.Vector3(0, 3, 0), 0))
  h.isLocal = false
  bed.run(3)
  const rest = pitchOf(h)
  h.input.y = 1
  let throttle = 0, t = 0, to100 = Infinity
  bed.run(3, () => { t += FIXED_DT; throttle = Math.min(throttle, pitchOf(h) - rest); if (to100 === Infinity && flatSpeed(h) >= 100 / 3.6) to100 = t })
  for (let i = 0; i < 3000 && flatSpeed(h) < 30; i++) { bed.run(FIXED_DT); t += FIXED_DT; if (to100 === Infinity && flatSpeed(h) >= 100 / 3.6) to100 = t }
  h.input.y = 0; h.input.brakes = true
  let brake = 0
  bed.run(3, () => { brake = Math.max(brake, pitchOf(h) - rest) })
  return { throttle, brake, to100 }
}
/**
 * Full throttle straight across rolling ground (bumps up to 0.6 m high, 5 to 11 m apart) for
 * 20 s: the spread (standard deviation) of pitch and roll over the last 15 s, in degrees.
 */
const hoverRough = async (launch = 0) => {
  const bed = await makeBed()
  bed.terrain.heightAt = (x, z) => .6 + .35 * Math.sin(x / 1.7) * Math.sin(z / 2.3) + .25 * Math.sin(z / 1.9 + x / 3.1)
  const h = bed.add(new Hovercraft(bed.game, bed.terrain, new THREE.Vector3(0, 4, 0), 0))
  h.isLocal = false
  bed.run(2)
  h.input.y = 1
  // Launched along its nose at `launch` m/s, so the spread is measured at that speed.
  if (launch) h.body.setLinvel({ x: 0, y: 0, z: -launch }, true)
  const p: number[] = [], r: number[] = [], s: number[] = []
  let t = 0, high = 0, least = 1
  bed.run(20, () => {
    t += FIXED_DT
    if (t > 5) {
      p.push(pitchOf(h)); r.push(rollOf(h)); s.push(flatSpeed(h))
      const at = h.body.translation(); high = Math.max(high, at.y - bed.terrain.heightAt(at.x, at.z)); least = Math.min(least, upOf(h))
    }
  })
  const sd = (a: number[]) => { const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length) }
  return { pitch: sd(p), roll: sd(r), speed: s.reduce((x, y) => x + y, 0) / s.length, high, least, finite: [p, r].every(a => a.every(Number.isFinite)) }
}
/**
 * Round a 40 m radius circle on the flat for 40 s, steering for a point 12 m ahead on it, at full
 * throttle unless it has run more than 1.5 m wide (then off throttle, and brakes past 4 m above 8 m/s): the
 * mean speed over the last 20 s and how far off the line it ran on average, in metres.
 */
const hoverCorner = async (R = 40) => {
  const bed = await makeBed()
  const h = bed.add(new Hovercraft(bed.game, bed.terrain, new THREE.Vector3(0, 3, 0), 0))
  h.isLocal = false
  bed.run(2)
  // The circle's centre is to the right of the start; the craft goes round clockwise seen from above.
  const cx = R, cz = 0
  const speeds: number[] = [], errors: number[] = []
  let t = 0
  const q = new THREE.Quaternion(), f = new THREE.Vector3()
  bed.run(40, () => {
    t += FIXED_DT
    const p = h.body.translation(), dx = p.x - cx, dz = p.z - cz, r = Math.hypot(dx, dz)
    const a = Math.atan2(dz, dx) - 12 / R
    const tx = cx + R * Math.cos(a), tz = cz + R * Math.sin(a)
    q.copy(h.body.rotation()); f.set(0, 0, -1).applyQuaternion(q)
    const ux = tx - p.x, uz = tz - p.z, err = Math.atan2(f.x * uz - f.z * ux, f.x * ux + f.z * uz)
    h.input.x = THREE.MathUtils.clamp(err / .35, -1, 1)
    h.input.y = r - R > 1.5 ? 0 : 1
    h.input.brakes = r - R > 4 && flatSpeed(h) > 8
    if (t > 20) { speeds.push(flatSpeed(h)); errors.push(Math.abs(r - R)) }
  })
  const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length
  return { speed: mean(speeds), off: mean(errors) }
}
/**
 * Off a 30 m cliff: full throttle from 150 m back on a plateau (a collider and the terrain's
 * height), throttle off at the edge. Speed at the edge, the most nose-down pitch and the least
 * upright it reached in the 4 s after the edge, its peak pitch rate, and, 10 s after the edge,
 * how upright it rests (1 level) and its height above the ground below.
 */
const hoverCliff = async () => {
  const bed = await makeBed(), edge = -40, drop = 30
  bed.terrain.heightAt = (_x, z) => (z > edge ? drop : 0)
  bed.game.world.createCollider(RAPIER.ColliderDesc.cuboid(200, drop / 2, 200).setTranslation(0, drop / 2, edge + 200).setFriction(1).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  const h = bed.add(new Hovercraft(bed.game, bed.terrain, new THREE.Vector3(0, drop + 3, edge + 150), 0))
  h.isLocal = false
  bed.run(2)
  h.input.y = 1
  for (let i = 0; i < 3000 && h.body.translation().z > edge; i++) bed.run(FIXED_DT)
  const speed = flatSpeed(h)
  h.input.y = 0
  let pitch = 0, least = 1, rate = 0, t = 0, finite = true
  bed.run(10, () => {
    t += FIXED_DT
    const w = h.body.angvel(), p = h.body.translation()
    finite &&= [p.x, p.y, p.z, w.x, w.y, w.z].every(Number.isFinite)
    if (t <= 4) { pitch = Math.min(pitch, pitchOf(h)); least = Math.min(least, upOf(h)); rate = Math.max(rate, Math.hypot(w.x, w.z)) }
  })
  const p = h.body.translation()
  return { speed, pitch, least, rate, up: upOf(h), height: p.y - bed.terrain.heightAt(p.x, p.z), finite }
}
/**
 * Precision reverse from rest on the flat (S held, brakes off) for 10 s: top reverse speed
 * settled, and peak nose-up pitch change relative to rest.
 */
const hoverReverse = async () => {
  const bed = await makeBed()
  const h = bed.add(new Hovercraft(bed.game, bed.terrain, new THREE.Vector3(0, 3, 0), 0))
  h.isLocal = false
  bed.run(3)
  const rest = pitchOf(h)
  h.input.y = -1
  let pitch = 0
  const trace: number[] = []
  bed.run(10, () => {
    pitch = Math.max(pitch, pitchOf(h) - rest)
    trace.push(Math.max(0, h.body.linvel().z))
  })
  return { speed: settle(trace, FIXED_DT).top, pitch }
}
/**
 * Off a 42 m cliff with a tumble impulse onto an 18 deg banked slope: least upright during the
 * fall (below 0 inverted), alignment (up · slopeNormal) on touchdown, and alignment after settling.
 */
const hoverSlopedCliff = async () => {
  const bed = await makeBed(), edge = 0, drop = 42, angle = 18 * THREE.MathUtils.DEG2RAD, slope = Math.tan(angle)
  bed.terrain.heightAt = (x, z) => (z > edge ? drop : x * slope)
  bed.terrain.normalAt = (x, z, out) => {
    const e = .25, c = bed.terrain.heightAt(x, z)
    return out.set(c - bed.terrain.heightAt(x + e, z), e, c - bed.terrain.heightAt(x, z + e)).normalize()
  }
  bed.game.world.createCollider(RAPIER.ColliderDesc.cuboid(200, drop / 2, 200).setTranslation(0, drop / 2, edge + 200).setFriction(1).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  bed.game.world.createCollider(RAPIER.ColliderDesc.cuboid(300, 1, 300)
    .setTranslation(Math.sin(angle), -Math.cos(angle), edge - 250)
    .setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), angle))
    .setFriction(1).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  const h = bed.add(new Hovercraft(bed.game, bed.terrain, new THREE.Vector3(0, drop + 2.5, edge + 25), 0))
  h.isLocal = false
  bed.run(1.5)
  h.input.y = 1
  for (let i = 0; i < 300 && h.body.translation().z > edge; i++) bed.run(FIXED_DT)
  h.input.y = 0
  h.body.setLinvel({ x: 0, y: 0, z: -22 }, true)
  h.body.setAngvel({ x: 5.5, y: 0, z: 2.5 }, true)
  const slopeNormal = new THREE.Vector3(-Math.sin(angle), Math.cos(angle), 0)
  const up = new THREE.Vector3(), q = new THREE.Quaternion()
  let least = 1, touchdownAlign = NaN
  bed.run(8, () => {
    up.set(0, 1, 0).applyQuaternion(q.copy(h.body.rotation()))
    least = Math.min(least, up.y)
    if (h.wheelsGrounded > 0 && Number.isNaN(touchdownAlign)) touchdownAlign = up.dot(slopeNormal)
  })
  up.set(0, 1, 0).applyQuaternion(q.copy(h.body.rotation()))
  return { least, touchdownAlign, settledAlign: up.dot(slopeNormal) }
}
async function hovercraftReport(): Promise<VehicleReport> {
  const top = await at(hoverTopSpeed)
  // The owner on v26.11.3009 (issue 98): slower to accelerate than the buggy, a somewhat higher top speed.
  const car = await atWorld(buggyTopSpeed)
  const detail = [fig('Body mass', 'kg', top.mass)]
  const pitch = await at(hoverPitch)
  detail.push(fig('0 to 100 km/h, full throttle on the flat', 's', pitch.to100))
  detail.push(fig('Buggy (its defaults) for comparison: top speed on the flat', 'm/s', car.top))
  detail.push(fig('Buggy (its defaults) for comparison: 0 to 100 km/h', 's', car.to100))
  detail.push(fig('Buggy (its defaults) for comparison: to 95% of top', 's', car.toTop))
  detail.push(fig('Top speed over the buggy\'s', 'ratio', (top.top ?? NaN) / car.top))
  detail.push(fig('Pitch, full throttle from rest: most nose-down in 3 s', 'deg', pitch.throttle))
  detail.push(fig('Pitch, full brakes from 30 m/s: most nose-up in 3 s', 'deg', pitch.brake))
  const rev = await at(hoverReverse)
  detail.push(fig('Precision reverse on the flat: top reverse speed', 'm/s', rev.speed))
  detail.push(fig('Precision reverse on the flat: peak nose-up pitch', 'deg', rev.pitch))
  const rough = await at(() => hoverRough())
  detail.push(fig('Rolling ground at full throttle: pitch spread (sd)', 'deg', rough.pitch))
  detail.push(fig('Rolling ground at full throttle: roll spread (sd)', 'deg', rough.roll))
  const fast = await at(() => hoverRough(top.top * .95))
  detail.push(fig('Rolling ground launched at 95% of top speed: mean speed held', 'm/s', fast.speed))
  detail.push(fig('Rolling ground at 95% of top: pitch spread (sd)', 'deg', fast.pitch))
  detail.push(fig('Rolling ground at 95% of top: roll spread (sd)', 'deg', fast.roll))
  detail.push(fig('Rolling ground at 95% of top: highest the hull rose above the ground', 'm', fast.high))
  detail.push(fig('Rolling ground at 95% of top: least upright (1 level)', '', fast.least))
  const corner = await at(() => hoverCorner(40))
  detail.push(fig('40 m radius circle: mean speed held', 'm/s', corner.speed))
  detail.push(fig('40 m radius circle: mean distance off the line', 'm', corner.off))
  for (const deg of [10, 20, 30]) {
    const c = await at(() => hoverClimb(deg))
    detail.push(fig(`Full throttle up a ${deg} degree ramp: speed after 40 s (horizontal, uphill)`, 'm/s', c.speed))
    detail.push(fig(`Full throttle up a ${deg} degree ramp: height gained in 40 s`, 'm', c.gained))
  }
  detail.push(fig('Steepest ramp climbed without sliding back, still at 0.5 m/s after 40 s', 'deg', await hoverMaxGrade()))
  const cliff = await at(hoverCliff)
  detail.push(fig('Off a 30 m cliff: speed at the edge', 'm/s', cliff.speed))
  detail.push(fig('Off a 30 m cliff: most nose-down pitch in 4 s', 'deg', cliff.pitch))
  detail.push(fig('Off a 30 m cliff: least upright in 4 s (1 level, below 0 inverted)', '', cliff.least))
  detail.push(fig('Off a 30 m cliff: peak pitch and roll rate', 'rad/s', cliff.rate))
  detail.push(fig('Off a 30 m cliff: upright 10 s after the edge', '', cliff.up))
  detail.push(fig('Off a 30 m cliff: height above the ground 10 s after the edge', 'm', cliff.height))
  const sloped = await at(hoverSlopedCliff)
  detail.push(fig('Off a 42 m cliff with tumble onto 18 deg slope: least upright in fall', '', sloped.least))
  detail.push(fig('Off a 42 m cliff with tumble onto 18 deg slope: alignment on touchdown (up · normal)', '', sloped.touchdownAlign))
  detail.push(fig('Off a 42 m cliff with tumble onto 18 deg slope: alignment after 8 s (up · normal)', '', sloped.settledAlign))
  detail.push(...(await hovercraftDriftFigures()))
  return { summary: { ...NO_SUMMARY, topSpeed: finite(top.top), toTop: finite(top.toTop) }, detail }
}

const TRUCK_DEFAULT_PRESET: readonly HandlingPreset[] = [{ name: 'default', description: '', values: {} }]

function wheeledTruckReport(spawnTruck: (bed: Awaited<ReturnType<typeof makeBed>>) => Cyber | Omega, extra: () => Promise<Figure[]>): () => Promise<VehicleReport> {
  const spawn = async () => {
    const bed = await makeBed()
    bed.game.world.step()
    const v = bed.add(spawnTruck(bed))
    v.isLocal = false
    bed.run(1)
    return { bed, v }
  }
  return async () => {
    const top = await at(async () => {
      const { bed, v } = await spawn()
      try {
        v.input.y = 1
        const trace: number[] = []
        bed.run(90, () => {
          const lv = v.body.linvel()
          trace.push(Math.hypot(lv.x, lv.z))
        })
        const i27 = trace.findIndex(s => s >= 27)
        return { ...settle(trace, FIXED_DT), to27: i27 >= 0 ? (i27 + 1) * FIXED_DT : Infinity }
      } finally { v.dispose(); bed.game.world.free() }
    })
    const brake = await at(async () => {
      const { bed, v } = await spawn()
      try {
        v.input.y = 1
        for (let t = 0; t < 30; t += 0.02) {
          bed.run(0.02)
          const lv = v.body.linvel()
          if (Math.hypot(lv.x, lv.z) >= 25) break
        }
        const p0 = v.body.translation()
        const x0 = p0.x, z0 = p0.z
        v.input.y = 0; v.input.brakes = true
        let t = 0
        while (t < 10) {
          bed.run(0.02); t += 0.02
          const lv = v.body.linvel()
          if (Math.hypot(lv.x, lv.z) <= 0.5) break
        }
        const p1 = v.body.translation()
        return { distance: Math.hypot(p1.x - x0, p1.z - z0), seconds: t }
      } finally { v.dispose(); bed.game.world.free() }
    })
    const turn = await at(async () => {
      const { bed, v } = await spawn()
      try {
        v.input.y = 1
        for (let t = 0; t < 30; t += 0.02) {
          bed.run(0.02)
          const lv = v.body.linvel()
          if (Math.hypot(lv.x, lv.z) >= 15) break
        }
        v.input.x = 1
        // Hold 15 m/s during the steady 2 s full-lock turn so radius is measured at 15 m/s.
        bed.run(2, () => {
          const lv = v.body.linvel(), sp = Math.hypot(lv.x, lv.z)
          v.input.y = Math.max(0, Math.min(1, (15 - sp) * 0.25))
        })
        const lv = v.body.linvel(), sp = Math.hypot(lv.x, lv.z), yaw = Math.abs(v.body.angvel().y)
        return { radius: yaw > 1e-4 ? sp / yaw : Infinity }
      } finally { v.dispose(); bed.game.world.free() }
    })
    const detail: Figure[] = [
      fig('Top speed on flat', 'm/s', top.top),
      fig('Time to 95% of top speed', 's', top.toTop),
      fig('0 to 27 m/s (0-60 mph)', 's', top.to27),
      fig('Braking distance from 25 m/s', 'm', brake.distance),
      fig('Braking time from 25 m/s', 's', brake.seconds),
      fig('Turn radius at 15 m/s', 'm', turn.radius),
      ...(await extra()),
    ]
    return { summary: { topSpeed: finite(top.top), toTop: finite(top.toTop), brakeDistance: finite(brake.distance), turnRadius: finite(turn.radius) }, detail }
  }
}

const cyberReport = wheeledTruckReport(
  bed => new Cyber(bed.game, bed.terrain, new THREE.Vector3(0, 1.5, 0), 0, undefined, CYBER_CONFIG.standard),
  async () => {
    const launch = await at(async () => {
      const bed = await makeBed()
      bed.game.world.step()
      const v = bed.add(new Cyber(bed.game, bed.terrain, new THREE.Vector3(0, 1.5, 0), 0, undefined, CYBER_CONFIG.standard))
      try {
        v.isLocal = false; bed.run(2)
        const y0 = v.body.translation().y
        v.input.special = true
        let peak = y0
        // Allow the truck to coast to apogee after the longer burn. Without drag,
        // burn time times thrust acceleration divided by gravity bounds time to peak.
        const window = cyberThrusterBurn.value * cyberThrusterAccel.value / -bed.game.world.gravity.y
        bed.run(window + 1, () => { peak = Math.max(peak, v.body.translation().y) })
        return peak - y0
      } finally { v.dispose(); bed.game.world.free() }
    })
    const leviTop = await at(async () => {
      const bed = await makeBed()
      bed.game.world.step()
      const v = bed.add(new Cyber(bed.game, bed.terrain, new THREE.Vector3(0, 1.8, 0), 0, undefined, CYBER_CONFIG.leviathan))
      try {
        v.isLocal = false; bed.run(1)
        v.input.y = 1
        const trace: number[] = []
        bed.run(90, () => { const lv = v.body.linvel(); trace.push(Math.hypot(lv.x, lv.z)) })
        return settle(trace, FIXED_DT).top
      } finally { v.dispose(); bed.game.world.free() }
    })
    return [
      fig('Cold-gas thruster peak launch height (single Space burn)', 'm', launch),
      fig('Leviathan 6x6 top speed on flat', 'm/s', leviTop),
      ...(await cyberDriftFigures()),
    ]
  },
)

const omegaReport = wheeledTruckReport(
  bed => new Omega(bed.game, bed.terrain, new THREE.Vector3(0, 1.6, 0), 0, OMEGA_BUILDS[0].id),
  async () => {
    const topLockUp = await at(async () => {
      const bed = await makeBed()
      bed.game.world.step()
      const v = bed.add(new Omega(bed.game, bed.terrain, new THREE.Vector3(0, 1.6, 0), 0, OMEGA_BUILDS[0].id))
      try {
        v.isLocal = false; bed.run(1.2)
        v.input.y = 1
        bed.run(12)
        v.input.x = 1
        let leastUp = 1
        bed.run(3, () => {
          const r = v.body.rotation()
          leastUp = Math.min(leastUp, 1 - 2 * (r.x * r.x + r.z * r.z))
        })
        return leastUp
      } finally { v.dispose(); bed.game.world.free() }
    })
    const crab = await at(async () => {
      const bed = await makeBed()
      bed.game.world.step()
      const v = bed.add(new Omega(bed.game, bed.terrain, new THREE.Vector3(0, 1.6, 0), 0, OMEGA_BUILDS[0].id))
      try {
        v.isLocal = false; bed.run(1.2)
        v.input.y = 1; v.input.w = 1
        bed.run(3)
        const p = v.body.translation()
        return Math.atan2(Math.abs(p.x), Math.max(0.1, -p.z)) * 180 / Math.PI
      } finally { v.dispose(); bed.game.world.free() }
    })
    const sixTop = await at(async () => {
      const bed = await makeBed()
      bed.game.world.step()
      const v = bed.add(new Omega(bed.game, bed.terrain, new THREE.Vector3(0, 1.6, 0), 0, OMEGA_BUILDS[3].id))
      try {
        v.isLocal = false; bed.run(1.2)
        v.input.y = 1
        const trace: number[] = []
        bed.run(90, () => { const lv = v.body.linvel(); trace.push(Math.hypot(lv.x, lv.z)) })
        return settle(trace, FIXED_DT).top
      } finally { v.dispose(); bed.game.world.free() }
    })
    return [
      fig('Least upright at full lock at top speed (1 level)', '', topLockUp),
      fig('Crab steer diagonal angle (W + E, 3 s)', 'deg', crab),
      fig('Omega 6x6 top speed on flat', 'm/s', sixTop),
      ...(await omegaDriftFigures()),
    ]
  },
)

const vehicles: Record<string, { run: () => Promise<VehicleReport>; presets: readonly HandlingPreset[]; how: string }> = {
  buggy: {
    run: miraBuggy, presets: BUGGY_PRESETS,
    how: 'Top speed: full throttle on the flat. Braking: from 25 m/s. Turn radius: full lock at 15 m/s. E-brake drift: full lock, brakes and throttle from 28 m/s for 0.8 s, then 1.5 s release (tests/vehicles2/driftScenarios.ts).',
  },
  'buggy liquids': {
    run: async () => ({ summary: NO_SUMMARY, detail: await liquids('buggy') }), presets: [BUGGY_PRESETS[0]],
    how: 'Lava and water (tests/vehicles/liquidScenarios.ts), default preset only. Lava and water have their own settings, not the handling presets.',
  },
  hovercraft: {
    run: hovercraftReport, presets: HOVER_PRESETS,
    how: 'Top speed: full throttle from rest on the flat. Pitch: full throttle from rest, then full brakes from 30 m/s. Rolling ground: bumps up to 0.6 m. Circle: steering for a point 12 m ahead on a 40 m radius. Climbing: full throttle from rest up a straight ramp for 40 s. Cliff: off a 30 m drop, throttle off at the edge. E-brake drift: full lock, brakes and throttle from 28 m/s (0.4 s tap and 0.8 s hold), then 1.5 s release (tests/vehicles2/driftScenarios.ts). Braking distance and turn radius are not measured yet.',
  },
  'hovercraft liquids': {
    run: async () => ({ summary: NO_SUMMARY, detail: await liquids('hovercraft') }), presets: [{ name: 'default', description: '', values: {} }],
    how: 'It rides above lava and water on its cushion.',
  },
  'zorb liquids': {
    run: async () => ({ summary: NO_SUMMARY, detail: await zorbLiquids() }), presets: [{ name: 'default', description: '', values: {} }],
    how: 'A zorbed buggy launched across open water or lava, coasting (tests/vehicles2/zorbSkipScenarios.ts). Skips are the times its base rose 0.15 m clear of the surface. Tune with the shared water.skip.* settings and water.zorb.planing.',
  },
  'buggy on water': {
    run: async () => ({ summary: NO_SUMMARY, detail: await buggyOnWater() }), presets: [BUGGY_PRESETS[0]],
    how: 'The buggy launched just clear of open water a third of the skip angle window down (tests/vehicles2/waterSkipScenarios.ts), default preset. Skips are the times its tyres rose 0.2 m clear. Tune with water.buggy.skipFriction, skipKeep, skimAbove, skipGrip, wallowGrip, keelFront, keelSpeed, paddleLift, paddleSpin and paddleBob.',
  },
  'water skipping': {
    run: async () => ({ summary: NO_SUMMARY, detail: await waterSkipping() }), presets: [{ name: 'default', description: '', values: {} }],
    how: 'Each vehicle launched across open water at multiples of its derived planing speed (weight over footprint, src/vehicles/skip.ts), a third of the skip angle window down, coasting (and the buggy at full throttle); then at rest in sea waves for a minute (tests/vehicles2/waterSkipScenarios.ts). Skips are the times its lowest point rose 0.2 m clear of the water. Tune with water.skip.* and water.<kind>.planing.',
  },
  jet: {
    run: () => jetReport(), presets: JET_PRESETS,
    how: 'Liquids: none, it hovers over lava and water. Top speed: full flight thrust, level. Braking: brakes from 60 m/s in level flight to 1 m/s (60 s cap). Turn radius: full pitch-up at 60 m/s.',
  },
  'jet on the Moon': {
    run: () => jetReport(moon), presets: JET_PRESETS,
    how: 'The same flight with the gravity and atmospheric density of Alpine’s moon.',
  },
  cyber: {
    run: cyberReport, presets: TRUCK_DEFAULT_PRESET,
    how: 'Cyber Standard 4x4 (plus cold-gas launch height on Space, Leviathan 6x6 top speed, and 28 m/s e-brake drift across Standard, Behemoth, Tracks and Leviathan 6x6 via tests/vehicles2/driftScenarios.ts). Top speed: full throttle on the flat. Braking: from 25 m/s. Turn radius: full lock at 15 m/s.',
  },
  'brake and steer spins': {
    run: async () => ({ summary: NO_SUMMARY, detail: await brakeSpinFigures() }), presets: [{ name: 'default', description: '', values: {} }],
    how: 'Each vehicle slides forward at 20 m/s on level ground, then holds the brake with full steering or none until it is under 3.5 m/s or 12 s have passed (tests/vehicles2/brakeSpinScenarios.ts). Tune with the vehicle.spin settings.',
  },
  omega: {
    run: omegaReport, presets: TRUCK_DEFAULT_PRESET,
    how: 'Omega Standard 4x4 (plus Q/E crab-steer diagonal angle, 6x6 top speed, and 28 m/s e-brake drift across Standard, Behemoth, Tracks and Leviathan 6x6 via tests/vehicles2/driftScenarios.ts). Top speed: full throttle on the flat. Braking: from 25 m/s. Turn radius: full lock at 15 m/s.',
  },
}

const NO_SUMMARY: Summary = { topSpeed: null, toTop: null, brakeDistance: null, turnRadius: null }
const num = (x: number | null, digits = 1) => (x === null ? 'never' : x.toFixed(digits))

async function main() {
  if (process.argv.includes('--beta')) applyChannelDefaults('beta')
  await initPhysics()
  /** Per vehicle, per preset name. */
  const results: Record<string, Record<string, VehicleReport>> = {}
  const tyresOnly = process.argv.includes('--tyres')
  /** --only <name>: just that entry of `vehicles` (for example --only 'water skipping'). */
  const onlyAt = process.argv.indexOf('--only'), only = onlyAt >= 0 ? process.argv[onlyAt + 1] : null
  for (const [name, v] of Object.entries(vehicles)) {
    if (tyresOnly) break
    if (only && name !== only) continue
    results[name] = {}
    for (const p of v.presets) { preset = p; results[name][p.name] = await v.run() }
    preset = undefined
  }
  const tyres = only ? {} : await buggyTyreSizes()

  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ ...results, buggyTyreSizes: tyres }, null, 2))
  } else {
    const out = [
      '# Handling report',
      '',
      // Measured on 26 November 2026: a bare Rapier body with no game code, set to 450 m/s, reads
      // 400.00 after one step. The cap is in Rapier 0.21's solver; its JS bindings expose no setting.
      'Speeds cannot exceed 400 m/s: Rapier 0.21 holds every rigid body there (measured on a bare body; no setting is exposed). A top speed of exactly 400.0 is that cap, not the vehicle.',
      '',
      '| Vehicle | Preset | Top speed (m/s) | To 95% of top (s) | Braking distance (m) | Turn radius (m) |',
      '| --- | --- | ---: | ---: | ---: | ---: |',
    ]
    for (const [name, byPreset] of Object.entries(results)) for (const [p, r] of Object.entries(byPreset)) {
      out.push(`| ${name} | ${p} | ${num(r.summary.topSpeed)} | ${num(r.summary.toTop)} | ${num(r.summary.brakeDistance)} | ${num(r.summary.turnRadius)} |`)
    }
    for (const [name, byPreset] of Object.entries(results)) {
      const names = Object.keys(byPreset), first = byPreset[names[0]]
      out.push('', `## ${name}`, '', vehicles[name].how, '', `| Figure | Unit | ${names.join(' | ')} |`, `| --- | --- | ${names.map(() => '---:').join(' | ')} |`)
      first.detail.forEach((f, i) => out.push(`| ${f.label} | ${f.unit} | ${names.map((p) => num(byPreset[p].detail[i].value, 2)).join(' | ')} |`))
    }
    const sizes = Object.keys(tyres), rows = tyres[sizes[0]] ?? []
    if (sizes.length) out.push('', '## buggy, tyre size', '', 'Default preset at each tyre size (buggy.tyreSize). Least upright: 1 level, 0 on its side, below 0 rolled over.', '',
      `| Figure | Unit | ${sizes.map((k) => `Size ${k}`).join(' | ')} |`, `| --- | --- | ${sizes.map(() => '---:').join(' | ')} |`)
    if (sizes.length) rows.forEach((f, i) => out.push(`| ${f.label} | ${f.unit} | ${sizes.map((k) => num(tyres[k][i].value, 2)).join(' | ')} |`))
    console.log(out.join('\n'))
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  await main()
}
