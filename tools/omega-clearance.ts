/**
 * Omega tyre clearance report (issue 925): for the Standard, Behemoth and Leviathan builds, what
 * each tyre size setting touches today and what stance it would need, measured from the mounted
 * meshes (tests/vehicles2/omegaClearance.ts). It reports; the invariant lives in
 * tests/vehicles2/omega-monster-stance.test.ts.
 *
 *   npx tsx tools/omega-clearance.ts            Markdown to stdout
 *   npx tsx tools/omega-clearance.ts --json     JSON to stdout
 *   npx tsx tools/omega-clearance.ts --step 0.1 a coarser size sweep (default 0.05)
 */
import * as THREE from 'three/webgpu'
import { omegaTireScale } from '../shared/omegaParams'
import { initPhysics } from '../src/core/physics'
import { OMEGA } from '../src/vehicles/omega/omegaBody'
import { OMEGA_BUILDS, wheelZ, type OmegaBuild } from '../src/vehicles/omega/omegaChassis'
import type { Omega } from '../src/vehicles/omega/Omega'
import {
  bodyCloud, drawnWidth, dropSweep, hits, minLower, minOutset, mountedTruck, samplePoints, tyreGap, wheelDiscs, yawReach, yawSweep,
  type Cloud, type Disc, type WheelCase,
} from '../tests/vehicles2/omegaClearance'

const MARGIN = 0.015
const args = process.argv.slice(2)
const json = args.includes('--json')
const step = Number(args[args.indexOf('--step') + 1]) || 0.05
const only = args.includes('--only') ? args[args.indexOf('--only') + 1].toLowerCase() : null

/** The parts of a truck the test drives by hand: its wheel poses and the redraw. */
interface Posable { drop: number[]; lastDrop: number[]; steer: number[]; lastSteer: number[]; placeWheels(alpha: number): void }

const round = (v: number, d = 3) => Number.isFinite(v) ? Number(v.toFixed(d)) : null
const sizes = (lo: number, hi: number, by: number) => Array.from({ length: Math.round((hi - lo) / by) + 1 }, (_, k) => Number((lo + k * by).toFixed(4)))

/** The suspension's own bump stop: Omega's HUB_Y less the build's lift, plus half its travel, before any arch limit. */
const ownBump = (build: OmegaBuild) => OMEGA.groundY + OMEGA.wheelRadius - build.lift + build.travel / 2

interface AxleRow {
  axle: string
  /** Today: points of bodywork inside the tyre, and the deepest, metres. */
  todayHits: number; todayDepth: number
  /** Today's bump stop for this size (the arch limit already lowers it), body frame y. */
  todayBumpY: number
  /** Further out the hub must stand for the tyre to clear, at today's bump stop: over the whole steering range, and with the wheels straight. */
  outset: number; outsetStraight: number
  /** Lower the bump stop must come (the body rides this much higher) with the hub where it is today: whole steering range, and straight. */
  lower: number; lowerStraight: number
  /** For hubs moved out by each of FRONTIER, and steering held to each of LOCKS degrees (the last: the whole range), the lowering still needed. */
  frontier: number[][]
  /** Today: points of this wheel's own arms and spring inside its tyre, and the deepest. */
  linkHits: number; linkDepth: number
}
const FRONTIER = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7]
/** Steering locks tried, degrees; Infinity is the wheel's whole range today. */
const LOCKS = [0, 10, 20, 30, Infinity]

interface SizeRow { scale: number; radius: number; width: number; axles: AxleRow[]; tandemGap: number | null }
interface BuildReport { build: string; shape: string; hubX: number; ownBumpY: number; yawDeg: number[]; discs: Disc[]; fit: number; tandemMax: number | null; rows: SizeRow[] }

/** One wheel an axle: the left one, and the right one too, the worse of the two reported. */
function axleGroups(build: OmegaBuild): { name: string; wheels: number[] }[] {
  const names = ['front', 'rear', 'third']
  const groups: { name: string; wheels: number[] }[] = []
  build.wheels.forEach((wheel, i) => {
    const z = wheelZ(wheel)
    let group = groups.find(g => Math.abs(wheelZ(build.wheels[g.wheels[0]]) - z) < 1e-6)
    if (!group) groups.push(group = { name: names[groups.length], wheels: [] })
    group.wheels.push(i)
  })
  return groups
}

function linkCloud(truck: Omega, i: number): Cloud {
  if (!truck.linkage) return new Float32Array()
  const wheel = truck.wheels[i], z0 = wheelZ(wheel)
  return samplePoints(truck.linkage.object, truck.object, 0.01, (x, _y, z) => x * wheel.side > 0 && Math.abs(z - z0) < 0.5)
}

async function measure(build: OmegaBuild): Promise<BuildReport> {
  const first = await mountedTruck(build, 1)
  const discs = wheelDiscs(first.truck)
  const reach = yawReach(build)
  const top = omegaTireScale.def.max!
  const biggest = OMEGA.wheelRadius * build.tyre * top
  const clouds = build.wheels.map((_w, i) => bodyCloud(first.truck, i, biggest + 0.4))
  const hubX = first.truck.hubX
  const shape = first.shape
  first.dispose()
  const groups = axleGroups(build)
  const drops = dropSweep(build.travel)
  const rows: SizeRow[] = []
  let fit = NaN, tandemMax: number | null = null
  const fine = sizes(omegaTireScale.def.min!, top, 0.01)
  const coarse = new Set(sizes(omegaTireScale.def.min!, top, step))
  let stillFits = true, tandemApart = true
  for (const scale of fine) {
    const inTable = coarse.has(scale)
    if (!inTable && !stillFits && !(build.is6x6 && tandemApart)) continue
    const m = await mountedTruck(build, scale)
    try {
      const truck = m.truck, size = build.tyre * scale, width = drawnWidth(build, scale)
      const cases = build.wheels.map((wheel, i): WheelCase => ({
        discs, side: wheel.side, x: wheel.side * hubX, y: truck.bumpYFor(wheel), z: wheelZ(wheel), size, width,
        yaws: yawSweep(reach[i]), drops, margin: MARGIN,
      }))
      const today = cases.map((c, i) => hits(clouds[i], c))
      const clear = today.every(t => t.count === 0)
      if (stillFits && clear) fit = scale
      if (!clear) stillFits = false
      // The tandem pair: both rear tyres of one side, at every steering mix, hubs level.
      let tandemGap: number | null = null
      if (build.is6x6) {
        tandemGap = Infinity
        for (const side of [-1, 1]) {
          const pair = build.wheels.map((w, i) => ({ w, i })).filter(e => !e.w.front && e.w.side === side)
          for (const t of yawSweep(1, 9)) {
            const a = pair[0], b = pair[1]
            tandemGap = Math.min(tandemGap, tyreGap(discs, size, width,
              { x: side * hubX, y: 0, z: wheelZ(a.w), yaw: reach[a.i] * t }, { x: side * hubX, y: 0, z: wheelZ(b.w), yaw: reach[b.i] * t }))
          }
        }
        if (tandemApart && tandemGap >= MARGIN) tandemMax = scale
        else tandemApart = false
      }
      if (!inTable) continue
      const axles: AxleRow[] = []
      for (const group of groups) {
        const row: AxleRow = { axle: group.name, todayHits: 0, todayDepth: 0, todayBumpY: 0, outset: 0, outsetStraight: 0, lower: 0, lowerStraight: 0, frontier: FRONTIER.map(() => LOCKS.map(() => 0)), linkHits: 0, linkDepth: 0 }
        for (const i of group.wheels) {
          const c = cases[i], cloud = clouds[i]
          row.todayHits = Math.max(row.todayHits, today[i].count); row.todayDepth = Math.max(row.todayDepth, today[i].depth)
          row.todayBumpY = c.y
          row.outset = Math.max(row.outset, minOutset(cloud, c))
          row.outsetStraight = Math.max(row.outsetStraight, minOutset(cloud, { ...c, yaws: [0] }))
          // Lowering is counted from the suspension's own stop, so today's arch limit shows as part of it.
          const own = { ...c, y: ownBump(build) }
          row.lower = Math.max(row.lower, minLower(cloud, own))
          row.lowerStraight = Math.max(row.lowerStraight, minLower(cloud, { ...own, yaws: [0] }))
          FRONTIER.forEach((o, k) => LOCKS.forEach((lock, j) => {
            const yaws = yawSweep(Math.min(reach[i], lock * Math.PI / 180))
            row.frontier[k][j] = Math.max(row.frontier[k][j], minLower(cloud, { ...own, x: c.side * (hubX + o), yaws }))
          }))
          // The wheel's own arms and spring, as the truck draws them at each pose.
          const posable = truck as unknown as Posable
          for (const yaw of yawSweep(reach[i], 5)) for (const drop of [0, build.travel / 2, build.travel, build.travel * 1.5]) {
            for (let k = 0; k < build.wheels.length; k++) { posable.drop[k] = posable.lastDrop[k] = drop; posable.steer[k] = posable.lastSteer[k] = yaw }
            posable.placeWheels(1)
            const link = hits(linkCloud(truck, i), { ...c, yaws: [yaw], drops: [drop], margin: 0 })
            row.linkHits = Math.max(row.linkHits, link.count); row.linkDepth = Math.max(row.linkDepth, link.depth)
          }
        }
        axles.push(row)
      }
      rows.push({ scale, radius: OMEGA.wheelRadius * size, width: 2 * discs[discs.length - 1].half * width, axles, tandemGap })
    } finally { m.dispose() }
  }
  return { build: build.name, shape, hubX, ownBumpY: ownBump(build), yawDeg: reach.map(r => r * 180 / Math.PI), discs, fit, tandemMax, rows }
}

function markdown(reports: BuildReport[]): string {
  const out: string[] = ['# Omega tyre clearance', '', `Clearance kept: ${MARGIN * 1000} mm. Sizes are the Tyre size setting (omega.tireScale).`, '']
  for (const r of reports) {
    out.push(`## ${r.build} (${r.shape} meshes)`, '')
    out.push(`Hub half-track today ${r.hubX.toFixed(3)} m. Suspension's own bump stop y ${r.ownBumpY.toFixed(3)}. Steering reach per wheel, degrees: ${r.yawDeg.map(d => d.toFixed(1)).join(', ')}.`)
    out.push(`Wheel mesh at the standard size: radius ${r.discs[0].radius.toFixed(3)} m, half width ${r.discs[r.discs.length - 1].half.toFixed(3)} m.`)
    out.push(`Largest size that clears the bodywork today: ${Number.isFinite(r.fit) ? r.fit.toFixed(2) : 'none'}.` + (r.tandemMax !== null ? ` Largest size the tandem tyres stay ${MARGIN * 1000} mm apart: ${r.tandemMax.toFixed(2)}.` : ''), '')
    out.push('| size | radius m | width m | axle | body points hit today | deepest m | today bump y | out, all steering m | out, straight m | lower, all steering m | lower, straight m | own links hit | deepest m | tandem gap m |')
    out.push('|' + Array(15).fill('---').join('|') + '|')
    for (const row of r.rows) for (const a of row.axles) {
      out.push(`| ${row.scale.toFixed(2)} | ${row.radius.toFixed(3)} | ${row.width.toFixed(3)} | ${a.axle} | ${a.todayHits} | ${a.todayDepth.toFixed(3)} | ${a.todayBumpY.toFixed(3)} | ${a.outset.toFixed(3)} | ${a.outsetStraight.toFixed(3)} | ${a.lower.toFixed(3)} | ${a.lowerStraight.toFixed(3)} | ${a.linkHits} | ${a.linkDepth.toFixed(3)} | ${row.tandemGap === null ? '' : row.tandemGap.toFixed(3)} |`)
    }
    out.push('')
    out.push('Ride height still needed (metres the bump stop comes down from the suspension\'s own) with the hub moved out by each step, steering held to each lock:', '')
    out.push('| size | axle | lock | ' + FRONTIER.map(o => `+${o} m`).join(' | ') + ' |')
    out.push('|' + Array(3 + FRONTIER.length).fill('---').join('|') + '|')
    for (const row of r.rows) for (const a of row.axles) LOCKS.forEach((lock, j) => {
      out.push(`| ${row.scale.toFixed(2)} | ${a.axle} | ${Number.isFinite(lock) ? lock + ' deg' : 'all'} | ${a.frontier.map(v => v[j].toFixed(3)).join(' | ')} |`)
    })
    out.push('')
  }
  return out.join('\n')
}

async function main() {
  await initPhysics()
  // The showroom is not attached headless; three still wants a colour space default.
  void THREE
  const reports: BuildReport[] = []
  for (const build of OMEGA_BUILDS) {
    if (build.gear === 'tracks' || (only && build.name.toLowerCase() !== only)) continue
    const started = Date.now()
    reports.push(await measure(build))
    console.error(`${build.name}: ${((Date.now() - started) / 1000).toFixed(1)} s`)
  }
  if (json) console.log(JSON.stringify(reports, (_k, v) => typeof v === 'number' ? round(v, 4) : v, 1))
  else console.log(markdown(reports))
}

main().then(() => process.exit(0), err => { console.error(err); process.exit(1) })
