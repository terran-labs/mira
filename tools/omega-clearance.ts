/**
 * Omega tyre clearance report (issue 925): for the Standard, Behemoth and Leviathan builds, what
 * each tyre size setting touches with the hubs where the build has them, what stance it would
 * need, and whether the Monster stance (src/vehicles/omega/omegaStance.ts) gives it. Measured from
 * the mounted meshes (tests/vehicles2/omegaClearance.ts). It reports; the invariant lives in
 * tests/vehicles2/omega-monster-stance.test.ts.
 *
 *   npx tsx tools/omega-clearance.ts            Markdown to stdout, a build at a time
 *   npx tsx tools/omega-clearance.ts --step 0.1 a coarser size sweep (default 0.1)
 *   npx tsx tools/omega-clearance.ts --only leviathan
 *   npx tsx tools/omega-clearance.ts --brief    each build's fit points only
 *   npx tsx tools/omega-clearance.ts --table > src/vehicles/omega/omegaStanceTable.ts
 *                                               measure and write the table the stance reads
 */
import { omegaTireScale } from '../shared/omegaParams'
import { params } from '../shared/params'
import { initPhysics } from '../src/core/physics'
import { effectiveBumpY } from '../src/vehicles/chassis/WheelSuspension'
import { OMEGA } from '../src/vehicles/omega/omegaBody'
import { OMEGA_BUILDS, wheelZ, type OmegaBuild } from '../src/vehicles/omega/omegaChassis'
import { omegaFit, omegaLockAt, omegaStance, omegaTireLimit } from '../src/vehicles/omega/omegaStance'
import type { Omega } from '../src/vehicles/omega/Omega'
import {
  bodyCloud, drawnWidth, dropSweep, hits, minLower, minOutset, mountedTruck, samplePoints, tyreGap, TYRE_CORE, wheelDiscs, yawReach, yawSweep,
  type Cloud, type WheelCase,
} from '../tests/vehicles2/omegaClearance'

const MARGIN = 0.015
const args = process.argv.slice(2)
const option = (name: string) => args.includes(name) ? args[args.indexOf(name) + 1] : undefined
const step = Number(option('--step')) || 0.1
const only = option('--only')?.toLowerCase() ?? null
const brief = args.includes('--brief')
const RAD = Math.PI / 180

/** Hub steps tried, metres out from the build's own track, and steering locks, degrees (Infinity: the wheel's whole range). */
const STEPS = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7]
const LOCKS = [0, 10, 20, 30, Infinity]

const sizes = (lo: number, hi: number, by: number) => Array.from({ length: Math.round((hi - lo) / by) + 1 }, (_, k) => Number((lo + k * by).toFixed(4)))
const say = (line = '') => console.log(line)
const note = (line: string) => console.error(line)

/** The suspension's own bump stop: Omega's HUB_Y less the build's lift, plus half its travel, before any arch limit. */
const ownBump = (build: OmegaBuild) => OMEGA.groundY + OMEGA.wheelRadius - build.lift + build.travel / 2
/** The bump stop the truck has had for a tyre of `radius`: its own, or lower under the arch (Omega.bumpYFor). */
const archBump = (build: OmegaBuild, front: boolean, radius: number) => effectiveBumpY(ownBump(build), front ? build.archTop[0] : build.archTop[1], radius, 0.002)

/** The parts of a truck posed by hand. */
interface Posable { drop: number[]; lastDrop: number[]; steer: number[]; lastSteer: number[]; placeWheels(alpha: number): void }

function linkCloud(truck: Omega, i: number): Cloud {
  if (!truck.linkage) return new Float32Array()
  const wheel = truck.wheels[i], z0 = wheelZ(wheel)
  return samplePoints(truck.linkage.object, truck.object, 0.01, (x, _y, z) => x * wheel.side > 0 && Math.abs(z - z0) < 0.5)
}

async function measure(build: OmegaBuild): Promise<void> {
  const started = Date.now()
  const m = await mountedTruck(build, 1)
  try {
    const truck = m.truck
    const discs = wheelDiscs(truck, 6)
    const reach = yawReach(build)
    const top = omegaTireScale.def.max!, low = omegaTireScale.def.min!
    const stockX = OMEGA.track + build.outset
    const clouds = build.wheels.map((_w, i) => bodyCloud(truck, i, OMEGA.wheelRadius * build.tyre * top + 0.4, 0.015))
    const drops = dropSweep(build.travel, 0.04)
    const fit = omegaFit(build)
    /** Wheel `i` with the hubs where the build has always had them. */
    const stock = (i: number, scale: number, margin = MARGIN): WheelCase => {
      const wheel = build.wheels[i]
      return {
        discs, side: wheel.side, x: wheel.side * stockX, y: archBump(build, wheel.front, OMEGA.wheelRadius * build.tyre * scale), z: wheelZ(wheel),
        size: build.tyre * scale, width: drawnWidth(build, scale), yaws: yawSweep(reach[i]), drops, margin,
      }
    }
    say(`## ${build.name} (${m.shape} meshes)`)
    say()
    say(`Hub half-track ${stockX.toFixed(3)} m. Suspension's own bump stop y ${ownBump(build).toFixed(3)}, travel ${build.travel} m. Steering reach per wheel today, degrees: ${reach.map(r => (r / RAD).toFixed(1)).join(', ')}.`)
    say(`Wheel mesh at the standard size: radius ${discs[0].radius.toFixed(3)} m, half width ${(discs[discs.length - 1].half * build.width).toFixed(3)} m at this build's width. Body points sampled per wheel: ${clouds.map(c => c.length / 3).join(', ')}.`)
    let outer = 0
    for (const [i, cloud] of clouds.entries()) for (let k = 0; k < cloud.length; k += 3) {
      if (Math.abs(cloud[k + 2] - wheelZ(build.wheels[i])) < 1.2 && cloud[k + 1] < 0.4) outer = Math.max(outer, Math.abs(cloud[k]))
    }
    say(`Outermost bodywork within 1.2 m of an axle and below y 0.4: |x| ${outer.toFixed(3)} m.`)

    // The largest size the wells hold as they are: every wheel, every steering angle, all travel.
    let fits = NaN
    for (const scale of sizes(low, top, 0.01)) {
      if (!build.wheels.every((_w, i) => hits(clouds[i], stock(i, scale, 0), true).count === 0)) break
      fits = scale
    }
    // The same driving straight: the fit point the Monster stance starts from.
    let straight = NaN
    for (const scale of sizes(low, top, 0.01)) {
      if (!build.wheels.every((_w, i) => hits(clouds[i], { ...stock(i, scale, 0), yaws: [0] }, true).count === 0)) break
      straight = scale
    }
    // The largest size the tandem tyres stay apart, hubs level, at every steering mix.
    let tandem: number | null = null
    const gapAt = (scale: number, hubX: number, lock = Infinity) => {
      let gap = Infinity
      for (const side of [-1, 1]) {
        const pair = build.wheels.map((w, i) => ({ w, i })).filter(e => !e.w.front && e.w.side === side)
        if (pair.length < 2) return Infinity
        for (const t of yawSweep(1, 9)) {
          gap = Math.min(gap, tyreGap(discs, build.tyre * scale, drawnWidth(build, scale),
            { x: side * hubX, y: 0, z: wheelZ(pair[0].w), yaw: Math.min(reach[pair[0].i], lock) * t },
            { x: side * hubX, y: 0, z: wheelZ(pair[1].w), yaw: Math.min(reach[pair[1].i], lock) * t }))
        }
      }
      return gap
    }
    let touch: number | null = null
    if (build.is6x6) for (const scale of sizes(low, top, 0.005)) {
      const gap = gapAt(scale, stockX)
      if (gap >= MARGIN) tandem = scale
      if (gap <= 0) break
      touch = scale
    }
    say(`Largest size that clears the bodywork with the hubs where they are (no margin): at every steering angle ${Number.isFinite(fits) ? fits.toFixed(2) : 'none'}, driving straight ${Number.isFinite(straight) ? straight.toFixed(2) : 'none'}.`)
    if (build.is6x6) {
      say(`Tandem tyres, every steering mix: ${MARGIN * 1000} mm apart up to ${tandem === null ? 'none' : tandem.toFixed(3)}, not touching up to ${touch === null ? 'none' : touch.toFixed(3)}. Gap at 1.00: ${gapAt(1, stockX).toFixed(3)} m. Driving straight the gap is ${gapAt(1, stockX, 0).toFixed(3)} m at 1.00 and closes at ${((wheelZ(build.wheels[build.wheels.length - 1]) - wheelZ(build.wheels[build.wheels.length - 3])) / 2 / (OMEGA.wheelRadius * build.tyre)).toFixed(3)}.`)
      say('Tandem gap by size and lock, metres:')
      say()
      say('| size | straight | 5 deg | 10 deg | own |')
      say('|---|---|---|---|---|')
      for (const scale of sizes(1, 1.1, 0.01)) say(`| ${scale.toFixed(2)} | ${[0, 5 * RAD, 10 * RAD, Infinity].map(lock => gapAt(scale, stockX, lock).toFixed(3)).join(' | ')} |`)
      say()
    }
    say(`Stance figures in the code: fit ${fit?.fit}, max ${fit?.max}.`)
    say()
    note(`${build.name}: fit found at ${((Date.now() - started) / 1000).toFixed(0)} s`)
    if (brief) return

    // One wheel an axle: the left one for the trade tables (the right is checked for hits beside it).
    const axles: { name: string; left: number; right: number }[] = []
    build.wheels.forEach((wheel, i) => {
      if (wheel.side > 0) return
      const right = build.wheels.findIndex(w => w.side > 0 && Math.abs(wheelZ(w) - wheelZ(wheel)) < 1e-6)
      axles.push({ name: ['front', 'rear', 'third'][axles.length], left: i, right })
    })
    const table = sizes(low, top, step).filter(s => s >= 1)
    say('Hubs where they are. "out": further out the hub must stand to clear, at the arch bump stop. "lower": further down the bump stop must come from the suspension\'s own, with the hub not moved (the arch limit already gives "arch lowers").')
    say()
    say('| size | radius m | half width m | axle | body hit L / R | deepest m | arch lowers m | out, all steering | out, straight | lower, all steering | lower, straight |')
    say('|---|---|---|---|---|---|---|---|---|---|---|')
    for (const scale of table) for (const a of axles) {
      const c = stock(a.left, scale), wheel = build.wheels[a.left]
      const left = hits(clouds[a.left], stock(a.left, scale, 0)), right = hits(clouds[a.right], stock(a.right, scale, 0))
      const own = { ...c, y: ownBump(build) }
      say(`| ${scale.toFixed(2)} | ${(OMEGA.wheelRadius * build.tyre * scale).toFixed(3)} | ${(discs[discs.length - 1].half * c.width).toFixed(3)} | ${a.name} | ${left.count} / ${right.count} | ${Math.max(left.depth, right.depth).toFixed(3)} | ${(ownBump(build) - archBump(build, wheel.front, OMEGA.wheelRadius * build.tyre * scale)).toFixed(3)} | ${minOutset(clouds[a.left], c).toFixed(3)} | ${minOutset(clouds[a.left], { ...c, yaws: [0] }).toFixed(3)} | ${minLower(clouds[a.left], own).toFixed(3)} | ${minLower(clouds[a.left], { ...own, yaws: [0] }).toFixed(3)} |`)
    }
    say()
    note(`${build.name}: first table at ${((Date.now() - started) / 1000).toFixed(0)} s`)

    say('Ride height against step and steering lock: metres the bump stop must come down from the suspension\'s own, with the hub moved out by each step and the steering held to each lock. Compare with "arch lowers" above: a figure at or under it needs nothing new.')
    say()
    say('| size | axle | lock | ' + STEPS.map(o => `+${o} m`).join(' | ') + ' |')
    say('|' + Array(3 + STEPS.length).fill('---').join('|') + '|')
    for (const scale of table.filter(s => !Number.isFinite(fits) || s > fits - 1e-9)) for (const a of axles) for (const lock of LOCKS) {
      const own = { ...stock(a.left, scale), y: ownBump(build), yaws: yawSweep(Math.min(reach[a.left], lock * RAD)) }
      const row = STEPS.map(o => minLower(clouds[a.left], { ...own, x: -(stockX + o) }).toFixed(3))
      say(`| ${scale.toFixed(2)} | ${a.name} | ${Number.isFinite(lock) ? lock + ' deg' : 'all'} | ${row.join(' | ')} |`)
    }
    say()
    note(`${build.name}: trade table at ${((Date.now() - started) / 1000).toFixed(0)} s`)

    // The Monster stance as the code has it: what the truck itself now does at each size.
    say('The Monster stance as built (omegaStance.ts): the truck set to each size, measured with no margin.')
    say()
    say('| size asked | size held | step m | lift m | hub half-track m | lock deg | bump y | rest height m | body hit, worst wheel | deepest m | still out m | own links hit | deepest m | tandem gap m |')
    say('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|')
    const posable = truck as unknown as Posable
    for (const scale of [...new Set([...table, fit?.fit ?? 1, omegaTireLimit(build)])].sort((p, q) => p - q)) {
      params.set(omegaTireScale.def.id, scale)
      truck.teleport(truck.object.position.clone().setY(3), 0)
      const stance = { ...omegaStance(build, scale) }
      let worst = 0, deepest = 0, out = 0, linkHits = 0, linkDepth = 0
      for (const [i, wheel] of build.wheels.entries()) {
        const lock = Math.min(reach[i], truck.steerLock * RAD)
        const c: WheelCase = {
          discs, side: wheel.side, x: wheel.side * truck.hubX, y: truck.bumpYFor(wheel), z: wheelZ(wheel),
          size: truck.tyre, width: truck.tyreWidthScale, yaws: yawSweep(lock), drops, margin: 0,
        }
        const found = hits(clouds[i], c)
        worst = Math.max(worst, found.count); deepest = Math.max(deepest, found.depth)
        if (found.count) out = Math.max(out, minOutset(clouds[i], c))
        for (const yaw of yawSweep(lock, 5)) for (const drop of [0, build.travel / 2, build.travel, build.travel * 1.5]) {
          for (let k = 0; k < build.wheels.length; k++) { posable.drop[k] = posable.lastDrop[k] = drop; posable.steer[k] = posable.lastSteer[k] = yaw }
          posable.placeWheels(1)
          const link = hits(linkCloud(truck, i), { ...c, yaws: [yaw], drops: [drop], core: TYRE_CORE })
          linkHits = Math.max(linkHits, link.count); linkDepth = Math.max(linkDepth, link.depth)
        }
      }
      const gap = build.is6x6 ? gapAt(stance.setting, truck.hubX, truck.steerLock * RAD).toFixed(3) : ''
      say(`| ${scale.toFixed(2)} | ${stance.setting.toFixed(2)} | ${stance.step.toFixed(3)} | ${stance.lift.toFixed(3)} | ${truck.hubX.toFixed(3)} | ${Number.isFinite(truck.steerLock) ? truck.steerLock.toFixed(1) : 'own'} | ${truck.bumpYFor(build.wheels[0]).toFixed(3)} | ${truck.restHeight().toFixed(3)} | ${worst} | ${deepest.toFixed(3)} | ${out.toFixed(3)} | ${linkHits} | ${linkDepth.toFixed(3)} | ${gap} |`)
    }
    say()
    note(`${build.name}: done at ${((Date.now() - started) / 1000).toFixed(0)} s`)
  } finally { m.dispose() }
}

/** Air kept between the six-wheeler's tandem tyres at its largest size, metres. */
const TANDEM_AIR = 0.005
/** The table's grid: hub steps, metres, and the spacing of tyre sizes past the fit point. */
const TABLE_STEPS = sizes(0, 0.7, 0.05)
const TABLE_SIZE_STEP = 0.05

/**
 * One build's entry for omegaStanceTable.ts: its fit point, its limit, and the lift each size
 * needs at each step, at the lock the stance gives that size (omegaLockAt).
 */
async function tableFor(build: OmegaBuild): Promise<string> {
  const m = await mountedTruck(build, 1)
  try {
    const truck = m.truck
    if (m.shape !== 'shipped') throw new Error(`${build.name}: measured on the stand-in body, not the shipped meshes`)
    const discs = wheelDiscs(truck, 6)
    const reach = yawReach(build)
    const top = omegaTireScale.def.max!, low = omegaTireScale.def.min!
    const stockX = OMEGA.track + build.outset
    const clouds = build.wheels.map((_w, i) => bodyCloud(truck, i, OMEGA.wheelRadius * build.tyre * top + 0.4, 0.015))
    const drops = dropSweep(build.travel, 0.04)
    const at = (i: number, scale: number, margin: number, yaws: number[], step = 0, y?: number): WheelCase => {
      const wheel = build.wheels[i]
      return {
        discs, side: wheel.side, x: wheel.side * (stockX + step), y: y ?? archBump(build, wheel.front, OMEGA.wheelRadius * build.tyre * scale), z: wheelZ(wheel),
        size: build.tyre * scale, width: drawnWidth(build, scale), yaws, drops, margin,
      }
    }
    // The limit: the slider's own, or for the six-wheeler the last size its tandem tyres keep their air at every steering mix.
    let max = top
    if (build.is6x6) {
      max = low
      for (const scale of sizes(low, top, 0.005)) {
        let gap = Infinity
        for (const side of [-1, 1]) {
          const pair = build.wheels.map((w, i) => ({ w, i })).filter(e => !e.w.front && e.w.side === side)
          for (const t of yawSweep(1, 9)) gap = Math.min(gap, tyreGap(discs, build.tyre * scale, drawnWidth(build, scale),
            { x: side * stockX, y: 0, z: wheelZ(pair[0].w), yaw: reach[pair[0].i] * t }, { x: side * stockX, y: 0, z: wheelZ(pair[1].w), yaw: reach[pair[1].i] * t }))
        }
        if (gap < TANDEM_AIR) break
        max = scale
      }
    }
    // The fit point: the largest size clean driving straight through all travel, as shipped.
    let fit = low
    for (const scale of sizes(low, max, 0.01)) {
      if (!build.wheels.every((_w, i) => hits(clouds[i], at(i, scale, 0, [0]), true).count === 0)) break
      fit = scale
    }
    note(`${build.name}: fit ${fit}, max ${max}`)
    if (fit >= max - 1e-9) return `  ${build.name}: { fit: ${max}, max: ${max}, sizes: [], steps: [], lift: [] },`
    const grid = [fit]
    for (let s = Math.ceil((fit + 0.02) / TABLE_SIZE_STEP) * TABLE_SIZE_STEP; s < max - 0.02; s += TABLE_SIZE_STEP) grid.push(Number(s.toFixed(4)))
    grid.push(max)
    const lefts = build.wheels.map((w, i) => ({ w, i })).filter(e => e.w.side < 0)
    const rows = grid.map(scale => {
      // At the fit point itself the row is the one a tyre a hair larger needs: the lock just past it.
      const lock = omegaLockAt(build, Math.max(scale, fit + 1e-6), fit, max) * RAD
      const row = TABLE_STEPS.map(step => {
        let need = 0
        for (const { w, i } of lefts) {
          const lower = minLower(clouds[i], at(i, scale, MARGIN, yawSweep(Math.min(reach[i], lock)), step, ownBump(build)))
          need = Math.max(need, lower - (ownBump(build) - archBump(build, w.front, OMEGA.wheelRadius * build.tyre * scale)))
        }
        return Math.max(0, need)
      })
      note(`${build.name}: size ${scale} measured`)
      return row
    })
    // More step never needs more lift, and a bigger tyre never needs less: hold the table to that, erring toward room.
    for (const row of rows) for (let k = row.length - 2; k >= 0; k--) row[k] = Math.max(row[k], row[k + 1])
    for (let j = 1; j < rows.length; j++) for (let k = 0; k < rows[j].length; k++) rows[j][k] = Math.max(rows[j][k], rows[j - 1][k])
    const list = (values: number[]) => `[${values.map(v => Number(v.toFixed(3))).join(', ')}]`
    return [
      `  ${build.name}: {`,
      `    fit: ${fit}, max: ${max}, sizes: ${list(grid)}, steps: ${list(TABLE_STEPS)},`,
      '    lift: [',
      ...rows.map(row => `      ${list(row)},`),
      '    ],',
      '  },',
    ].join('\n')
  } finally { m.dispose() }
}

/** omegaStanceTable.ts, whole, to stdout. */
async function writeTable(): Promise<void> {
  const entries: string[] = []
  for (const build of OMEGA_BUILDS) if (build.gear !== 'tracks') entries.push(await tableFor(build))
  say(`/**
 * The room the Omega's tyres need, measured from the shipped bodies and wheels (issue 925).
 * WRITTEN BY \`npx tsx tools/omega-clearance.ts --table > src/vehicles/omega/omegaStanceTable.ts\`:
 * do not edit by hand. Read by omegaStance.ts and held to the meshes by
 * tests/vehicles2/omega-monster-stance.test.ts.
 */
export interface OmegaStanceTable {
  /** The largest tyre size setting the build's wheel wells hold driving straight through all its travel: up to it the truck is as shipped. */
  readonly fit: number
  /** The largest setting the build takes. The six-wheeler's is where its tandem tyres would come within ${TANDEM_AIR * 1000} mm of touching. */
  readonly max: number
  /** Tyre size settings measured, rising from the fit point. */
  readonly sizes: readonly number[]
  /** Hub steps measured, metres out from the build's own track, rising from 0. */
  readonly steps: readonly number[]
  /**
   * \`lift[size][step]\`: how far the bump stops must come down below where the arch limit already
   * puts them, metres, for every tyre to clear the bodywork with ${MARGIN * 1000} mm of air at every steering
   * angle up to that size's lock (omegaLockAt) and through all travel, with the hubs out by that step.
   */
  readonly lift: readonly (readonly number[])[]
}

export const OMEGA_STANCE_TABLE: Readonly<Record<string, OmegaStanceTable>> = {
${entries.join('\n')}
}`)
}

async function main() {
  await initPhysics()
  if (args.includes('--table')) return writeTable()
  say('# Omega tyre clearance')
  say()
  say(`Clearance kept in the "out" and "lower" figures: ${MARGIN * 1000} mm. Sizes are the Tyre size setting (omega.tireScale).`)
  say()
  for (const build of OMEGA_BUILDS) {
    if (build.gear === 'tracks' || (only && build.name.toLowerCase() !== only)) continue
    await measure(build)
  }
}

main().then(() => process.exit(0), err => { console.error(err); process.exit(1) })
