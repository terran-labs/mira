// Offline only. Run with tsx tools/quality-recovery-replay.ts <Pixel log directory>.
// Add --pace for display confidence only. Each arm starts fresh. No GPU, renderer, bot relief or inferred missing frames.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { params } from '../shared/params'
import { GOVERNOR, QualityGovernor, type GovernorOptions } from '../src/core/quality'

params.set('gfx.profile', 1)
const options: GovernorOptions = {
  level: 3, levelPinned: true, devicePixelRatio: 2.63, frameCap: 60,
  resolution: 1, taauAuto: true, terrainAuto: true,
}
function create(overrides: Partial<GovernorOptions> = {}) {
  const g = new QualityGovernor({ ...options, ...overrides })
  g.setPostActive(true)
  return g
}

// One experimental step only. Rotate the nearest internal-scale change past
// post and terrain, so cooling can still restore each independently. Install
// only after a fresh descent without prior probes (backoff keys use indices).
// Keep the same ladder through probation, failures, retries and cool-down.
function offerStep(g: QualityGovernor) {
  const s = g.settings, next = g.ladder[g.rung - 1]
  if (!g.auto || s.taauScale == null || s.terrainRadius == null ||
      (next?.terrainRadius ?? 0) <= s.terrainRadius || g.climbWaitMs() !== null ||
      g.thermal >= GOVERNOR.thermalDropAt || g.thermalHeadroom >= GOVERNOR.thermalHeadroomEaseAt) return false
  let richer = g.rung - 1
  while (richer >= 0 && (g.ladder[richer].taauScale ?? 0) <= s.taauScale) richer--
  if (richer < 0 || g.ladder[richer].pixelRatio !== s.pixelRatio) return false
  const scale = g.ladder[richer].taauScale!
  if (scale > g.ladder[g.startRung()].taauScale!) return false
  // Each intervening state keeps its terrain and effects. Move its transition
  // up one slot. The bottom transition now uses resolution timing.
  for (let i = richer + 1; i < g.rung; i++) {
    g.ladder[i] = { ...g.ladder[i + 1], taauScale: scale }
  }
  g.ladder[g.rung] = { ...s, kind: 'resolution' }
  return true
}

function state(g: QualityGovernor) {
  const s = g.settings
  return [s.taauScale, s.terrainRadius, s.post, s.pixelRatio]
}

type Row = { frame: number; phys: number; thermal: number; headroom: number | null
  scale: number; radius: number; ratio: number; rung: number; after: number; target: number }

// The capture began mid-session. Start at the observed rung with fresh evidence.
// The target was recorded but cap and prior display learning were not.
function replay(rows: Row[], cap: number, candidate: boolean, floor: boolean, syntheticHeat: boolean, confidence = false) {
  const g = create({ frameCap: cap })
  if (confidence) requireFastWindows(g)
  // At the logged terrain drop the warmup is over. setPostActive already
  // supplies a fresh settle period, as would the recorded shed.
  if (floor) g['warmup'] = GOVERNOR.warmupMs
  g.rung = rows[0].rung
  g.calibrating = false
  const s = g.settings
  if (s.taauScale !== rows[0].scale || s.terrainRadius !== rows[0].radius ||
      s.pixelRatio !== rows[0].ratio) throw Error('Capture and ladder disagree')
  let clean = 0, slow = 0, windows = 0, fast = 0, offered = false, climbs = 0
  let initialWait: number | null = null
  let maxCredit = 0, mismatchedTargets = 0, elapsed = 0
  const changes = []
  const paceChanges = []
  let fastP10Windows = 0
  for (const r of rows) {
    elapsed += r.frame
    const thermal = syntheticHeat ? GOVERNOR.thermalHoldAt : r.thermal
    if (thermal !== g.thermal) g.noteThermal(thermal)
    if (r.headroom !== null) g.noteThermalHeadroom(r.headroom)
    if (candidate && !offered) offered = offerStep(g)
    if (r === rows[0]) initialWait = g.climbWaitMs()
    const prev = g.last, display = g.displayMs
    if (g.targetMs !== r.target) mismatchedTargets++
    const change = g.sample(r.frame, true, r.phys)
    if (change) {
      changes.push([Math.round(elapsed), change.reason, g.rung])
      if (change.reason === 'climb') climbs++
    }
    if (g.last && prev !== g.last) {
      const quick = g.paceMs > 0 && g.paceMs < g.targetMs * 0.9
      windows++
      if (quick) fast++
      if (g.last.p10 < g.targetMs * 0.9) fastP10Windows++
      if (display !== g.displayMs) paceChanges.push({ atMs: Math.round(elapsed), p10: g.last.p10, learned: g.displayMs })
      if (g.last.p90 > g.targetMs * GOVERNOR.slowFactor) slow++
      if (g.last.clean <= g.targetMs * (quick ? GOVERNOR.cleanFactorFastDisplay : GOVERNOR.cleanFactor)) clean++
      // A change resets credit before sample returns.
      maxCredit = Math.max(maxCredit, g['cleanMs'])
    }
  }
  return { floor, syntheticHeat, initialWait, cap, candidate, offered, windows, fast, slow, clean, maxRetainedMs: Math.round(maxCredit), elapsedMs: Math.round(elapsed),
    fastP10Windows, paceChanges, mismatchedTargets, changes, climbs, end: state(g) }
}

for (const run of ['shadow', 'span']) {
  const log = readFileSync(join(process.argv[2], 'mira-pixel-gpu-' + run + '.log'), 'utf8')
  const rows: Row[] = JSON.parse(log.trim().split('\n').at(-1)!).rows
  console.log(JSON.stringify({ observed: run, rows: rows.length, thermal: [...new Set(rows.map(r => r.thermal))],
    increases: rows.filter(r => r.after > r.scale).length }))
  for (const floor of [false, true]) {
    const start = rows.findIndex(r => r.radius === 32)
    if (start < 0) throw Error('Missing floor segment')
    const input = floor ? rows.slice(start) : rows
    if (process.argv.includes('--pace')) {
      for (const cap of [60, 0]) for (const confidence of [false, true])
        console.log(JSON.stringify({ replay: run, confidence, ...replay(input, cap, false, floor, false, confidence) }))
      continue
    }
    for (const syntheticHeat of floor ? [false, true] : [false])
      for (const cap of [60, 0]) for (const candidate of [false, true])
        console.log(JSON.stringify({ replay: run, count: input.length, ...replay(input, cap, candidate, floor, syntheticHeat) }))
  }
}

// --pace isolates display learning. Only game-derived fast rates need two
// consecutive windows with a fast median. Preserve idle probes, the original
// p10 snap, and any previously confirmed pace even if draws later slow down.
function requireFastWindows(g: QualityGovernor) {
  const learn = g['noteDisplay'].bind(g)
  let streak = 0, fastFrames = 0
  g['noteDisplay'] = (p10, idle) => {
    if (idle) return learn(p10, true)
    // sample() already sorted the window and set last before noteDisplay.
    // The window itself was cleared, so retain just a count of fast inputs.
    const enough = fastFrames > g.last!.frames / 2
    streak = enough ? streak + 1 : 0
    fastFrames = 0
    learn(streak >= 2 ? p10 : Math.max(p10, 1000 / 60), false)
  }
  const sample = g.sample.bind(g)
  g.sample = (ms, visible = true, physics = 0) => {
    if (!visible || !Number.isFinite(ms) || ms <= 0 || ms > 1000) fastFrames = streak = 0
    else if (g['settle'] <= 0 && ms < 0.9 * 1000 / 60) fastFrames++
    else if (g['settle'] > 0) fastFrames = streak = 0
    return sample(ms, visible, physics)
  }
}

type PaceCase = { name: string; idle?: number; hz?: number; burst?: number; afterHz?: number; cap?: boolean; overload?: boolean }
function paceControl(c: PaceCase, confidence: boolean) {
  const g = create({ frameCap: 0 })
  if (confidence) requireFastWindows(g)
  if (c.idle) for (let i = 0; i < c.idle * 2; i++) g.noteInterval(1000 / c.idle)
  // Same slow descent to 65%, post still active, before every control.
  for (let i = 0; i < 600 && g.settings.taauScale !== 0.65; i++) g.sample(40)
  if (g.settings.taauScale !== 0.65) throw Error('Missing starting scale')
  for (let i = 0; i < 200 && g['settle'] > 0; i++) g.sample(40)
  const start = g.rung
  let ms = 0, strict = 0, windows = 0, slow = 0, overloadedMs = 0
  const events = []
  // A loaded panel produces 60 fps until an increase costs 40 ms per
  // draw. In spare-capacity controls the same increase costs nothing.
  while (ms < 60000) {
    const cap = c.cap && ms >= 5000 && ms < 25000 ? 60 : 0
    g.setFrameCap(cap)
    const hz = c.burst === undefined || ms < c.burst ? c.hz ?? 60 : c.afterHz ?? 60
    const overloaded = c.overload && g.rung < start
    const dt = overloaded ? 40 : 1000 / hz
    if (overloaded) overloadedMs += dt
    const prev = g.last
    const change = g.sample(dt)
    ms += dt
    if (change) events.push([Math.round(ms), change.reason, g.rung, g.climbWaitMs()])
    if (g.last && prev !== g.last) {
      windows++
      if (g.paceMs > 0 && g.paceMs < g.targetMs * 0.9) strict++
      if (g.last.p90 > g.targetMs * GOVERNOR.slowFactor) slow++
    }
  }
  return { control: c.name, confidence, strict, windows, slow, overloadedMs, events, learned: g.displayMs, end: state(g) }
}
if (process.argv.includes('--pace')) {
  const cases: PaceCase[] = [
    { name: 'stable60' }, { name: 'stable90', hz: 90 }, { name: 'stable120', hz: 120 },
    { name: 'known90 loaded', idle: 90, overload: true },
    { name: 'known120 loaded', idle: 120, overload: true },
    { name: 'unknown120 loaded', overload: true },
    { name: 'short burst', hz: 120, burst: 200 },
    { name: 'one fast window', hz: 120, burst: 1100 },
    { name: 'brief fast panel then loaded', hz: 120, burst: 1100, overload: true },
    { name: 'VRR 60 to 90', burst: 3200, afterHz: 90 },
    { name: 'VRR 120 to 60', hz: 120, burst: 3200 },
    { name: 'sustained fast then loaded', hz: 120, burst: 3200, overload: true },
    { name: 'known120 cap cycle loaded', idle: 120, cap: true, overload: true },
    { name: 'known120 cap cycle clean', idle: 120, cap: true },
  ]
  for (const c of cases) for (const confidence of [false, true])
    console.log(JSON.stringify(paceControl(c, confidence)))
} else runRecoveryControls()

function runRecoveryControls() {
  type Control = Partial<GovernorOptions> & { name: string; thermal?: number; forecast?: number
    interval?: number; fail?: boolean; hidden?: boolean; idleHz?: number }
  function synthetic(c: Control, candidate: boolean) {
    const { name, thermal = 2, forecast, interval = 1000 / 60, fail, hidden, idleHz, ...overrides } = c
    const g = create(overrides)
    if (idleHz) for (let i = 0; i < idleHz * 2; i++) g.noteInterval(1000 / idleHz)
    for (let i = 0; i < 1200; i++) g.sample(g.frameCap === 30 ? 50 : 40)
    g.noteThermal(thermal)
    if (forecast !== undefined) g.noteThermalHeadroom(forecast)
    const low = state(g)
    let offered = false, ms = 0
    // The controls keep thermal inputs constant until cooling. Never reuse
    // the rotated ladder across a change of pin, profile or thermal guard.
    const events = []
    // Event columns: elapsed ms, reason, internal scale, radius, post, output ratio, next wait ms.
    for (let i = 0; i < 7200; i++) {
      if (candidate && !offered) offered = offerStep(g)
      const dt = fail && g.settings.taauScale! > low[0]! ? 40 : interval
      ms += dt
      const change = g.sample(dt, !hidden)
      if (change) events.push([Math.round(ms), change.reason, ...state(g), g.climbWaitMs()])
    }
    const recovered = state(g)
    g.noteThermal(0)
    g.noteThermalHeadroom(0)
    for (let i = 0; i < 7200; i++) g.sample(interval)
    return { synthetic: name, candidate, offered, low, events, recovered, cool: state(g) }
  }
  // Match the saved thermal experiment's 24 inputs, then vary one guard at a time.
  for (const level of [2, 3, 4] as const) for (const resolution of [1, null])
    for (const terrainAuto of [true, false]) for (const thermal of [0, 2])
      for (const candidate of [false, true]) console.log(JSON.stringify(synthetic({
        name: [level, resolution ?? 'auto', terrainAuto, thermal].join('/'), level, resolution, terrainAuto, thermal,
      }, candidate)))
  const controls: Control[] = [
    { name: 'severe', thermal: 3 }, { name: 'forecast hold', thermal: 0, forecast: 0.9 },
    { name: 'forecast ease', thermal: 0, forecast: 1 }, { name: 'hidden', hidden: true },
    { name: 'scale pinned', taauAuto: false }, { name: 'auto off', auto: false },
    { name: 'fast display', idleHz: 120, frameCap: 0 }, { name: 'fast capped', idleHz: 120 },
    { name: '30 cap', frameCap: 30, interval: 1000 / 30 },
    { name: 'slow', interval: 25 }, { name: 'overload after increase', fail: true },
  ]
  for (const control of controls) for (const candidate of [false, true])
    console.log(JSON.stringify(synthetic(control, candidate)))
}
