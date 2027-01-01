/**
 * A buggy entering open water fast, headless, for before and after comparisons of its skip
 * (src/vehicles/skip.ts, issue 78). Evidence, not a test: it reports and never judges.
 *
 *   npx tsx tools/buggy-skip-probe.ts [out.json] [--speed 30,45,70] [--set id=value ...]
 *
 * Each run launches the buggy level at `speed` m/s, a third of the skip angle window down, onto
 * sea waves (tests/vehicles2/waterSkipScenarios.ts), coasting and at full throttle. It reports,
 * over the skipping (the steps above the planing speed, at most 6 s):
 * - per-wheel contacts: how many times each tyre's lowest point struck the wavy surface, and the
 *   order they struck in (a walk is the wheels touching in turn, not all four at once);
 * - the spread of roll, pitch and yaw (standard deviation, degrees) and of the turn rates;
 * - skips (the hull clear of the water by 0.2 m after touching), the distance to below planing
 *   speed, and the least `up` (1 upright, 0 on its side, -1 on its roof) over 12 s.
 */
import { tmpdir } from 'node:os'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import * as THREE from 'three/webgpu'
import { params } from '../shared/params'
import '../src/world/terrain/settings'
import { initPhysics } from '../src/core/physics'
import { setWeatherClock } from '../src/world/weather'
import { skipAngle } from '../src/vehicles/skip'
import { hullBottom } from '../src/vehicles/liquidHull'
import { pitchRoll } from '../tests/vehicles/liquidScenarios'
import { coastFor, skipLaunch, skipsOf } from '../tests/vehicles2/waterSkipScenarios'

const args = process.argv.slice(2)
const out = args[0] && !args[0].startsWith('--') ? args[0] : `${tmpdir()}/syn3h-skip-3008/probe.json`
const speedArg = args.indexOf('--speed')
const speeds = speedArg >= 0 ? args[speedArg + 1].split(',').map(Number) : [30]
const sets = args.flatMap((a, i) => (a === '--set' ? [args[i + 1]] : [])).map((kv) => { const [id, v] = kv.split('='); return [id, Number(v)] as const })
const r2 = (x: number) => +x.toFixed(2)
/** The sea state the skip tests use (water-skip.test.ts, issue 55). */
const CLOCK = Date.parse('2026-11-29T02:48:00Z') / 1000

const sd = (xs: number[]) => { const m = xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length); return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, xs.length)) }
const unwrap = (xs: number[]) => { const o: number[] = []; let off = 0; for (let i = 0; i < xs.length; i++) { if (i) { const d = xs[i] - xs[i - 1]; if (d > 180) off -= 360; else if (d < -180) off += 360 } o.push(xs[i] + off) } return o }
const q = new THREE.Quaternion(), hub = new THREE.Vector3(), down = new THREE.Vector3(), axle = new THREE.Vector3()

async function run(throttle: number, entry: number) {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
  for (const [id, v] of sets) params.set(id, v)
  setWeatherClock(() => CLOCK)
  const r = skipLaunch('buggy', entry, skipAngle.value / 3, { throttle, waves: 'sea' })
  const terrain = (r.v as unknown as { terrain: { liquidHeightAt(x: number, z: number): number } }).terrain
  const wheel = r.v.liquidState.wheel, bottom = hullBottom(wheel)
  const wet = [false, false, false, false], strikes = [0, 0, 0, 0], order: number[] = []
  const roll: number[] = [], pitch: number[] = [], yaw: number[] = [], wx: number[] = [], wy: number[] = [], wz: number[] = []
  let minUp = 1, together = 0, steps = 0
  const t0 = r.clock.t
  for (let i = 0; i < 12 * 60; i++) {
    r.step()
    const b = r.v.body, p = b.translation(), rot = b.rotation(), l = b.linvel()
    q.set(rot.x, rot.y, rot.z, rot.w)
    const a = pitchRoll(r.v)
    minUp = Math.min(minUp, a.up)
    const skimming = Math.hypot(l.x, l.z) > r.planing && r.clock.t - t0 < 6
    if (!skimming) continue
    steps++
    roll.push(a.roll); pitch.push(a.pitch); yaw.push(a.yaw)
    const w = b.angvel(); wx.push(w.x); wy.push(w.y); wz.push(w.z)
    // Each tyre's lowest point: its hub, then a radius toward the ground in the wheel's own plane.
    axle.set(1, 0, 0).applyQuaternion(q)
    down.set(0, -1, 0).addScaledVector(axle, axle.y)
    if (down.lengthSq() < 1e-6) down.set(0, -1, 0).applyQuaternion(q); else down.normalize()
    let struck = 0
    for (let k = 0; k < 4; k++) {
      const front = k < 2
      hub.set(k & 1 ? wheel.x : -wheel.x, bottom + wheel.radius, front ? -wheel.z : wheel.z).applyQuaternion(q).add(p as THREE.Vector3).addScaledVector(down, wheel.radius)
      const s = terrain.liquidHeightAt(hub.x, hub.z)
      const now = Number.isFinite(s) && hub.y < s
      if (now && !wet[k]) { strikes[k]++; struck++; if (order.length < 24) order.push(k) }
      wet[k] = now
    }
    if (struck >= 3) together++
  }
  coastFor(r, 0)
  const s = skipsOf(r.trace)
  const z0 = r.trace[0].z, below = r.trace.findIndex((x, i) => r.trace.slice(i).every((y) => y.speed < r.planing))
  const res = {
    throttle, entry, planing: r2(r.planing), skimSteps: steps,
    wheelStrikes: { FL: strikes[0], FR: strikes[1], RL: strikes[2], RR: strikes[3] },
    strikeOrder: order.map((k) => ['FL', 'FR', 'RL', 'RR'][k]).join(' '),
    stepsWithThreeOrMoreWheelsStrikingTogether: together,
    sdRollDeg: r2(sd(roll)), sdPitchDeg: r2(sd(pitch)), sdYawDeg: r2(sd(unwrap(yaw))),
    sdRollRate: r2(sd(wz)), sdYawRate: r2(sd(wy)), sdPitchRate: r2(sd(wx)),
    skips: s.skips.length, distanceToBelowPlaning: below < 0 ? null : r2(Math.abs(r.trace[below].z - z0)),
    minUp12s: r2(minUp), finite: r.trace.every((x) => x.finite),
  }
  r.dispose()
  return res
}

async function main() {
  await initPhysics()
  const results = []
  for (const speed of speeds) for (const throttle of [0, 1]) results.push(await run(throttle, speed))
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, JSON.stringify(results, null, 2))
  console.log(JSON.stringify(results, null, 2))
}
main()
