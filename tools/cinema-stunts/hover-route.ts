/**
 * Submerged hovercraft run through a kelp shelf, solved as a planned route plus a baked take.
 *
 *  1. Plan: from the channel start, search smooth S-curve centrelines (heading wobbling as a sine
 *     with a slow drift) that stay in free water: at least `--minDepth` deep and at least
 *     `--kelpClear` plus the hull's half-width from every kelp stalk, for the whole length.
 *  2. Fly: a closed-loop pilot in the headless stage runs the surface approach at `--surfaceSpeed`,
 *     presses Space so the craft dives (eased to `--depth` over `--sink` seconds, reached at the
 *     channel start), then holds `--speed` and the depth along the route.
 *  3. Bake: the pilot's controls become eased axis keys every `--keyStep` seconds, plus the Space
 *     key, and that take is run open-loop and checked: depth, bed and kelp clearance, speed, and
 *     where it is at the film's end.
 *
 *   npx tsx tools/cinema-stunts/hover-route.ts --world alpine --seed 7 --from -237.9,325.5 --bearing 105 \
 *        --film 14 --out take.json
 */
import { writeFileSync } from 'node:fs'
import { loadWorld, dirOf, headingOf, type World } from '../cinema-scout/world'
import { scenery } from '../cinema-scout/scenery'
import { parseArgs, worldParams } from '../cinema-scout/scout'
import { makeStage, type AxisKey, type KeyEvent, type RunSpec, type Sample } from './sim'

const D2R = Math.PI / 180
const wrapA = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))

export interface RouteOptions {
  from: { x: number; z: number }
  bearingDeg: number
  length: number
  minDepth: number
  kelpClear: number
  hullHalf: number
  /** Route shapes searched: heading swing amplitudes (deg) and wavelengths (m). Longer waves, broader curves. */
  amps?: number[]
  waves?: number[]
}

/** A centreline as points 1 m apart, with the heading at each. */
export interface Route { pts: { x: number; z: number; h: number }[]; minKelp: number; minDepth: number; params: Record<string, number> }

function free(w: World, o: RouteOptions, x: number, z: number) {
  const sc = scenery(w)
  const d = w.depth(x, z)
  if (d < o.minDepth) return { ok: false, kelp: 0, d }
  const near = sc.kelp.near(x, z, o.kelpClear + o.hullHalf + 6)
  let k = Infinity
  for (const p of near) k = Math.min(k, Math.hypot(p.x - x, p.z - z))
  return { ok: k >= o.kelpClear + o.hullHalf, kelp: k, d }
}

export function planRoute(w: World, o: RouteOptions): Route | null {
  let best: Route | null = null, bestScore = -Infinity
  for (const off of [0, -10, 10, -20, 20, -30, 30, -40, 40]) for (const amp of (o.amps ?? [10, 15, 20, 25, 30])) for (const wave of (o.waves ?? [25, 35, 45, 60])) for (const drift of [-2.4, -1.6, -1.2, -0.8, -0.4, 0, 0.4, 0.8, 1.2, 1.6, 2.4]) for (const phase of [0, 0.5]) {
    const h0 = (o.bearingDeg + off) * D2R
    const pts: Route['pts'] = []
    let x = o.from.x, z = o.from.z, minK = Infinity, minD = Infinity, ok = true
    for (let s = 0; s <= o.length && ok; s += 1) {
      const h = h0 + amp * D2R * Math.sin(2 * Math.PI * (s / wave + phase)) * Math.min(1, s / 10) + drift * D2R * s
      const f = free(w, o, x, z)
      if (!f.ok) { ok = false; break }
      minK = Math.min(minK, f.kelp); minD = Math.min(minD, f.d)
      pts.push({ x, z, h })
      const u = dirOf(h); x += u.x; z += u.z
    }
    if (!ok) continue
    // Prefer visible S-curves near kelp (but clear of it), without hugging the bed.
    const score = amp * 0.5 + Math.min(minK, 12) * 0.8 - Math.max(0, minK - 9) * 1.2 + Math.min(minD, 5)
    const scored = score - Math.abs(off) * 0.08
    if (scored > bestScore) { bestScore = scored; best = { pts, minKelp: minK, minDepth: minD, params: { bearingOffset: off, amp, wave, drift, phase } } }
  }
  return best
}

export interface PilotOptions {
  route: Route
  surfaceSpeed: number
  speed: number
  depth: number
  sink: number
  /** Seconds of surface run before Space. */
  approach: number
  duration: number
  /** Optional depth profile after the dive: [film s, depth m] keys, eased (smoothstep) between them. */
  profile?: [number, number][]
  lead?: number
  /** Least depth kept over the bed (body bottom to ground), and least depth below the surface. */
  bedMargin?: number
  minDepth?: number
  /** Depth controller stiffness (1 as for a level run). */
  gain?: number
  /** Low-pass time constant (s) and rate cap (per s) on every control after the dive starts. */
  smooth?: { tau: number; rate: number }
}

/** Depth target from eased keys at film time t. */
export function profileAt(keys: [number, number][], t: number): number {
  if (t <= keys[0][0]) return keys[0][1]
  for (let i = 1; i < keys.length; i++) {
    const [t0, d0] = keys[i - 1], [t1, d1] = keys[i]
    if (t <= t1) { const u = (t - t0) / (t1 - t0), e = u * u * (3 - 2 * u); return d0 + (d1 - d0) * e }
  }
  return keys[keys.length - 1][1]
}

/** Fly the route closed-loop; returns the recorded controls per step and the Space time. */
function fly(stage: Awaited<ReturnType<typeof makeStage>>, w: World, start: RunSpec['start'], p: PilotOptions) {
  const pts = p.route.pts
  const rec: { t: number; x: number; y: number; z: number }[] = []
  const spaceAt = p.approach
  let idx = 0, integ = 0
  const sm = { x: 0, y: 0, z: 0 }
  const spec: RunSpec = { kind: 'hovercraft', start, axes: [], input: [{ at: spaceAt, code: 'Space', down: true }, { at: spaceAt + 0.1, code: 'Space', down: false }], duration: p.duration, settle: 0.5 }
  const samples = stage.run(spec, undefined, (t, v, st) => {
    const b = v.body.translation(), lv = v.body.linvel(), r = v.body.rotation()
    const fwdX = -2 * (r.x * r.z + r.w * r.y), fwdZ = -(1 - 2 * (r.x * r.x + r.y * r.y))
    const heading = headingOf(fwdX, fwdZ)
    const sp = Math.hypot(lv.x, lv.z)
    // Path target: before the dive, the straight line into the route's start; after, pure pursuit.
    let target: { x: number; z: number }
    if (t < spaceAt + p.sink) {
      const u = dirOf(pts[0].h)
      const along = (b.x - pts[0].x) * u.x + (b.z - pts[0].z) * u.z
      target = { x: pts[0].x + u.x * (along + 12), z: pts[0].z + u.z * (along + 12) }
    } else {
      let bi = idx, bd = Infinity
      for (let k = idx; k < Math.min(pts.length, idx + 40); k++) { const d = Math.hypot(pts[k].x - b.x, pts[k].z - b.z); if (d < bd) { bd = d; bi = k } }
      idx = bi
      const la = pts[Math.min(pts.length - 1, bi + 8)]
      target = la
    }
    const want = headingOf(target.x - b.x, target.z - b.z)
    const err = wrapA(want - heading)
    st.x = Math.max(-1, Math.min(1, -err * 2.2))
    // Speed: surface speed until the dive starts, then the route speed.
    const vWant = t < spaceAt ? p.surfaceSpeed : p.speed
    st.y = Math.max(0, Math.min(0.74, (t < spaceAt ? 0.5 : 0.27) + (vWant - sp) * 0.12))
    // Depth: eased to the target over the sink time after Space, held after.
    if (t >= spaceAt) {
      const u = Math.min(1, (t - spaceAt) / p.sink), e = u * u * (3 - 2 * u)
      let target = p.depth * e
      if (p.profile && u >= 1) {
        // The undulation: eased keys in film time, kept off the bed and below the surface.
        const water = w.liquid(b.x, b.z) - w.ground(b.x, b.z)
        target = Math.max(p.minDepth ?? 1.4, Math.min(profileAt(p.profile, t - (p.lead ?? 0)), water - (p.bedMargin ?? 1.6)))
      }
      const depth = w.liquid(b.x, b.z) - b.y
      // Positive trim rises. Proportional on the depth error, damping against vertical speed, and an
      // integral for the hull's buoyancy at level trim; a nose-down push while the dive eases in.
      const errD = depth - target
      // Feed-forward: the target's own vertical rate (deepening wants nose down).
      const rate = p.profile && u >= 1 ? (profileAt(p.profile, t - (p.lead ?? 0) + 0.05) - profileAt(p.profile, t - (p.lead ?? 0) - 0.05)) / 0.1 : 0
      const G = p.gain ?? 1
      integ = Math.max(-0.5, Math.min(0.5, integ + errD * 0.12 * (1 / 50)))
      st.z = Math.max(-0.72, Math.min(0.72, errD * 0.35 * G - (lv.y + rate) * 0.45 * G - rate * 0.25 * G + integ - (u < 1 ? 0.2 * (1 - u) : 0)))
    } else st.z = 0
    if (p.smooth && t >= spaceAt) {
      // Purposeful inputs: each command low-passed (time constant tau) and its rate of change capped,
      // so nothing alternates on a beat; the vehicle only ever feels the smoothed controls.
      const dt = 1 / 50, a = Math.min(1, dt / p.smooth.tau), cap = p.smooth.rate * dt
      for (const k of ['x', 'y', 'z'] as const) {
        const want = sm[k] + (st[k] - sm[k]) * a
        sm[k] += Math.max(-cap, Math.min(cap, want - sm[k]))
        st[k] = sm[k]
      }
    } else { sm.x = st.x; sm.y = st.y; sm.z = st.z }
    rec.push({ t, x: st.x, y: st.y, z: st.z })
  })
  return { samples, rec, spaceAt }
}

/** Controls recorded per step become eased keys every `step` seconds (means over each interval). */
export function bake(rec: { t: number; x: number; y: number; z: number }[], step: number): AxisKey[] {
  const keys: AxisKey[] = []
  const end = rec[rec.length - 1]?.t ?? 0
  for (let t0 = 0; t0 <= end + 1e-9; t0 += step) {
    const win = rec.filter(r => r.t >= t0 - step / 2 && r.t < t0 + step / 2)
    if (!win.length) continue
    const m = (k: 'x' | 'y' | 'z') => Math.round(win.reduce((a, r) => a + r[k], 0) / win.length * 1000) / 1000
    keys.push({ at: Math.round(t0 * 100) / 100, x: m('x'), y: m('y'), z: m('z'), ease: 'linear' })
  }
  return keys
}

/** Check a submerged run: depth band, bed and kelp clearance, speeds, and where it ends. */
export function check(w: World, s: Sample[], o: { spaceAt: number; sink: number; depth: number; kelpClear: number; hullHalf: number; lead: number; films: number[] }) {
  const sc = scenery(w)
  let minBed = Infinity, minKelp = Infinity, minFrond = Infinity, minUnder = Infinity, maxDepthErr = 0, minUp = 1
  const under = s.filter(x => x.t >= o.spaceAt + o.sink)
  for (const x of under) {
    minBed = Math.min(minBed, x.y - w.ground(x.x, x.z))
    for (const k of sc.kelp.near(x.x, x.z, 12)) minKelp = Math.min(minKelp, Math.hypot(k.x - x.x, k.z - x.z) - o.hullHalf)
    for (const k of sc.kelp.near(x.x, x.z, 12)) minFrond = Math.min(minFrond, Math.hypot(k.x - x.x, k.z - x.z) - o.hullHalf - k.girth)
    minUnder = Math.min(minUnder, w.liquid(x.x, x.z) - x.y)
    maxDepthErr = Math.max(maxDepthErr, Math.abs((w.liquid(x.x, x.z) - x.y) - o.depth))
    minUp = Math.min(minUp, x.upY)
  }
  const speeds = under.map(x => Math.hypot(x.vx, x.vz))
  const at = (film: number) => { const t = film + o.lead; return s.reduce((b, x) => (Math.abs(x.t - t) < Math.abs(b.t - t) ? x : b), s[0]) }
  const first = at(0)
  return {
    surfaceSpeedFrame0: +Math.hypot(first.vx, first.vz).toFixed(1),
    minFrondClearance: +minFrond.toFixed(2), minDepthBelowSurfaceAfterDive: +minUnder.toFixed(2),
    depthByFilmSecond: s.filter(x => x.t >= o.lead && Math.abs(((x.t - o.lead) * 2) - Math.round((x.t - o.lead) * 2)) < 0.011).map(x => [+(x.t - o.lead).toFixed(1), +(w.liquid(x.x, x.z) - x.y).toFixed(2), +(x.y - w.ground(x.x, x.z)).toFixed(2)]),
    minBedClearance: +minBed.toFixed(2), minKelpClearance: +minKelp.toFixed(2), maxDepthError: +maxDepthErr.toFixed(2),
    speedRange: [+Math.min(...speeds).toFixed(1), +Math.max(...speeds).toFixed(1)], minUp: +minUp.toFixed(2),
    ends: o.films.map(f => { const e = at(f); return { film: f, x: +e.x.toFixed(1), z: +e.z.toFixed(1), depthBelowSurface: +(w.liquid(e.x, e.z) - e.y).toFixed(2), waterDepth: +w.depth(e.x, e.z).toFixed(1) } }),
  }
}

async function main() {
  const { opt } = parseArgs(process.argv.slice(2))
  const kind = String(opt.world ?? 'alpine'), seed = Number(opt.seed ?? 7)
  const params = worldParams(opt.param as string[] | undefined)
  const w = loadWorld({ kind, seed, params })
  const [fx, fz] = String(opt.from ?? '-237.9,325.5').split(',').map(Number)
  const bearingDeg = Number(opt.bearing ?? 105)
  const surfaceSpeed = Number(opt.surfaceSpeed ?? 11), speed = Number(opt.speed ?? 7), depth = Number(opt.depth ?? 2.5), sink = Number(opt.sink ?? 2)
  const film = Number(opt.film ?? 14), lead = Number(opt.lead ?? 5), surfaceFilm = Number(opt.surfaceFilm ?? 1.5)
  const kelpClear = Number(opt.kelpClear ?? 4.6), hullHalf = Number(opt.hullHalf ?? 1.3), keyStep = Number(opt.keyStep ?? 0.1)
  // Timeline: `lead` s of run-up before frame 0, `surfaceFilm` s on screen at the surface, then Space;
  // the dive (sink s) ends at the route's start, and the route lasts the rest of the film.
  const approach = lead + surfaceFilm
  const routeFilm = Number(opt.routeFilm ?? film)
  const routeLen = Math.ceil(speed * (routeFilm - surfaceFilm - sink) + 15)
  const route = planRoute(w, { from: { x: fx, z: fz }, bearingDeg, length: routeLen,
    amps: opt.amps ? String(opt.amps).split(',').map(Number) : undefined, waves: opt.waves ? String(opt.waves).split(',').map(Number) : undefined, minDepth: Number(opt.minDepth ?? depth + 1.1), kelpClear, hullHalf })
  if (!route) { console.log(JSON.stringify({ error: `no free route of ${routeLen} m from (${fx}, ${fz}) at bearing ${bearingDeg}` })); process.exitCode = 1; return }
  console.error(`route ${route.pts.length} m, ${JSON.stringify(route.params)}, kelp clearance ${route.minKelp.toFixed(1)} m (centre), min depth ${route.minDepth.toFixed(1)} m`)
  // Start on the surface so that Space comes `sink` s before the route start: work back along the line.
  const u = dirOf(route.pts[0].h)
  const back = surfaceSpeed * (sink * 0.9) + surfaceSpeed * (approach - 2.2) * 0.85 + 6
  const start = { x: fx - u.x * back, z: fz - u.z * back, heading: route.pts[0].h, clearance: 1.2 }
  const stage = await makeStage(w, fx, fz, 400)
  const duration = Math.round((lead + film + 0.5) * 100) / 100
  // Fly, then move the start along the line by how far past (or short of) the route start the dive
  // reached depth, and fly again, until it reaches depth within 1.5 m of the route start.
  const profile = opt.profile ? JSON.parse(String(opt.profile)) as [number, number][] : undefined
  const pilotExtra = { profile, lead, bedMargin: Number(opt.bedMargin ?? 1.6), minDepth: Number(opt.minUnder ?? 1.4), gain: Number(opt.gain ?? 1),
    smooth: opt.tau ? { tau: Number(opt.tau), rate: Number(opt.rate ?? 0.8) } : undefined }
  let flown = fly(stage, w, start, { route, surfaceSpeed, speed, depth, sink, approach, duration, ...pilotExtra })
  for (let i = 0; i < 4; i++) {
    const s = flown.samples.reduce((b, x) => (Math.abs(x.t - (approach + sink)) < Math.abs(b.t - (approach + sink)) ? x : b), flown.samples[0])
    const along = (s.x - fx) * u.x + (s.z - fz) * u.z
    if (Math.abs(along) < 1.5) break
    start.x -= u.x * along; start.z -= u.z * along
    flown = fly(stage, w, start, { route, surfaceSpeed, speed, depth, sink, approach, duration, ...pilotExtra })
  }
  const axes = bake(flown.rec, keyStep)
  const input: KeyEvent[] = [{ at: approach, code: 'Space', down: true }, { at: Math.round((approach + 0.1) * 100) / 100, code: 'Space', down: false }]
  const spec: RunSpec = { kind: 'hovercraft', start, axes, input, duration, settle: 0.5 }
  const replay = stage.run(spec)
  const opts = { spaceAt: approach, sink, depth, kelpClear, hullHalf, lead, films: [8.5, film] }
  const closed = check(w, flown.samples, opts), open = check(w, replay, opts)
  // Where the dive reaches depth, against the route's start.
  const at = (t: number) => replay.reduce((b, x) => (Math.abs(x.t - t) < Math.abs(b.t - t) ? x : b), replay[0])
  const sunk = at(approach + sink)
  const out = {
    fragment: {
      world: { planet: kind, seed, params }, duration: Math.round((film + 0.0) * 100) / 100, preroll: lead + 0.5, lead,
      start: { x: +start.x.toFixed(2), z: +start.z.toFixed(2), heading: +start.heading.toFixed(4), clearance: 1.2 },
      playerChoice: { vehicleKind: 'hovercraft' }, axes, input,
    },
    report: {
      timeline: `timeline t = film t + ${lead}; Space at timeline ${approach} s (film ${surfaceFilm} s); at depth by film ${(surfaceFilm + sink).toFixed(1)} s`,
      sunkAt: { film: +(approach + sink - lead).toFixed(2), x: +sunk.x.toFixed(1), z: +sunk.z.toFixed(1), routeStart: [fx, fz], offBy: +Math.hypot(sunk.x - fx, sunk.z - fz).toFixed(1) },
      route: { length: route.pts.length, params: route.params, kelpClearanceCentre: +route.minKelp.toFixed(1), minWaterDepth: +route.minDepth.toFixed(1),
        points: route.pts.filter((_, i) => i % 10 === 0).map(p => [+p.x.toFixed(1), +p.z.toFixed(1)]) },
      closedLoop: closed, bakedOpenLoop: open,
      limits: 'Headless sea at rest (the game has waves, which move the surface run and the dive a little); no kelp drag.',
    },
  }
  console.log(JSON.stringify(out.report, null, 1))
  if (opt.out) writeFileSync(String(opt.out), JSON.stringify(out, null, 2))
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.error(e); process.exit(1) })
