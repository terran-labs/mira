/**
 * Mountain goat captures (#820): a band on its own hillside, at desktop and phone size. A capture,
 * not a check.
 *
 *   tools/heavy.sh node tools/goat-shots.mjs /tmp/out [--sizes=desktop,phone] [--takes=road,portrait,...]
 *     [--seed=894493] [--band=0] [--level=4] [--hour=10,17.7]
 *
 * A take is filmed of `--band`, or of the band named after it: `ledge@2`, or `ledge@shelf` for the first that lives on a shelf a
 * buggy can reach. With more than one hour every take is filmed at each, or at those named after its band: `creep@shelf@10`.
 *
 * Takes: `valley` (the band from the nearest ground well below it that can see all four), `zoom` (the
 * same through a long lens), `ledge` (all four on their perch, with the drop beside them), `road` (the band from the nearest road that can see it), `hillside` (its slope from 60 m, where most of the trails show), `portrait` (nanny and kid),
 * `billy` (side on), `leap` (one in mid bound, side on), `start` (the first view of `?meet=goat`, in a page of its own), `detail` (the nanny at each of her three levels, from one camera), `bound` (a
 * clip of the band crossing its hill), `aside` (a clip of a buggy driving past), `creep` (a clip of
 * a buggy at walking pace along a granite shelf, through the band that lives on it) and `weave` (the
 * same shelf at twice the pace, weaving, then steered at whichever goat is nearest, to see one touched), `park` (stills of
 * a buggy that drives up to a goat, stops beside it and stays) and `belly` (a kid from low down, on the steepest ground it stops on). Every take is
 * found in the band's own plan, and the room's clock starts just before it, so nothing is staged but
 * the buggy. The page's clock advances 1/60 s per drawn frame, so a clip moves as in 60 fps play
 * whatever the headless rate; clips are written as every second frame, for 30 fps.
 * report.json holds each take's camera, the goats' state, and the buggy's speed in every clip frame.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const [out = '/tmp/mira820-goats', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const SIZES = flag('sizes', 'desktop,phone').split(',')
const TAKES = flag('takes', 'road,portrait,billy,detail,bound,aside,creep,weave,touch').split(',')
const SEED = Number(flag('seed', 894493)), BAND = Number(flag('band', 0))
const LEVEL = Number(flag('level', 4)), HOURS = flag('hour', '10').split(',').map(Number)
const VIEW = { desktop: { width: 1280, height: 720 }, phone: { width: 390, height: 844 } }
/** The game calls a page a phone by its user agent, not by its size (src/core/device.ts). */
const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
setTimeout(() => { console.log('goat-shots: deadline reached, giving up'); process.exit(2) }, 25 * 60 * 1000).unref()
await mkdir(out, { recursive: true })

const { createServer } = await import('vite')
const server = await createServer({ server: { port: 0, host: '127.0.0.1', strictPort: false, allowedHosts: ['beta.localhost'] }, logLevel: 'warn' })
await server.listen()
const base = `http://beta.localhost:${server.httpServer.address().port}/`

/** Before the page's scripts: a 60 fps virtual clock and a hook after each drawn frame. */
const initHook = () => {
  let virtual = performance.now(), lastReal = -1
  performance.now = () => virtual
  const raf = window.requestAnimationFrame.bind(window)
  window.__frames = 0
  // Time stops of itself at this frame, however long the script takes to notice.
  window.__until = Infinity
  window.requestAnimationFrame = cb => raf(t => {
    // While a screenshot is taken (`__hold`), time stands still, so saved frames are consecutive.
    if (t !== lastReal) { lastReal = t; if (!window.__hold && window.__frames < window.__until) { virtual += 1000 / 60; window.__frames++ } }
    cb(virtual)
    window.__afterFrame?.()
  })
}

const install = async ([band, seconds]) => {
  const s = window.mira, game = s.game, V = game.camera.position.constructor
  const { creaturePose, creatureStanding, newCreaturePose } = await import('/src/world/creatures/pose.ts')
  const { setDayClock } = await import('/src/world/sky/dayCycle.ts')
  const bands = s.terrain.fauna.goats.bands(), plan = bands.plan, home = bands.homes[band], group = plan.groups[band]
  const land = (x, z) => s.terrain.heightAt(x, z), size = s.terrain.data.size
  const poses = group.members.map(() => newCreaturePose(4)), seat = { x: 0, z: 0, hx: 1, hz: 0 }
  const at = t => { poses.forEach((p, m) => creaturePose(plan, band, m, t, land, p)); return poses }
  const standing = t => group.members.map((_, m) => creatureStanding(plan, band, m, t, seat))
  /** Least height of the line from `a` to `b` above the ground, ends left out. */
  const sight = (a, b) => {
    let least = Infinity
    for (let i = 1; i < 24; i++) { const f = i / 25; least = Math.min(least, a.y + (b.y - a.y) * f - land(a.x + (b.x - a.x) * f, a.z + (b.z - a.z) * f)) }
    return least
  }
  /** A camera `dist` off `target`, `up` over its own ground, that sees it and the places in `also`; nearest in angle to `prefer`. */
  const camera = (target, dist, up, prefer, also = []) => {
    for (let k = 0; k < 24; k++) {
      const a = prefer + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * Math.PI / 12
      const x = target.x + Math.cos(a) * dist, z = target.z + Math.sin(a) * dist, eye = new V(x, land(x, z) + up, z)
      if (Math.abs(eye.y - target.y) < dist * .75 && sight(eye, target) > .25 && also.every(p => sight(eye, p) > .1)) return eye
    }
    const x = target.x + Math.cos(prefer) * dist, z = target.z + Math.sin(prefer) * dist
    return new V(x, Math.max(land(x, z), target.y) + up, z)
  }
  const look = (eye, target, fov) => { window.__afterFrame = () => s.camera.setCinematicPose(eye, target, fov); s.camera.setCinematicPose(eye, target, fov) }
  /** As `look`, turning with the goats, and with the buggy while it is among them; or only with the goat nearest the buggy. */
  const follow = (eye, target, fov, one = false) => {
    const aim = target.clone(), to = target.clone(), up = target.y - land(target.x, target.z)
    let seen = window.__frames
    look(eye, target, fov)
    window.__afterFrame = () => {
      if (window.__frames !== seen) {
        seen = window.__frames
        const { goats, buggy } = window.goatNow()
        to.set(0, 0, 0)
        for (const { at } of goats) { to.x += at[0] / 4; to.z += at[2] / 4 }
        const dx = buggy.at[0] - to.x, dz = buggy.at[2] - to.z, share = .4 * Math.max(0, Math.min(1, (12 - Math.hypot(dx, dz)) / 6))
        to.x += dx * share; to.z += dz * share; to.y = land(to.x, to.z) + up
        if (one) {
          const near = goats.map(({ at }) => ({ at, off: Math.hypot(at[0] - buggy.at[0], at[2] - buggy.at[2]) })).sort((a, b) => a.off - b.off)[0]
          to.set(near.at[0], near.at[1] + .5, near.at[2])
        }
        // Until the band's bodies are here they stand wherever they were last.
        if (Math.hypot(to.x - target.x, to.z - target.z) > 15) to.copy(target)
        aim.lerp(to, one ? .06 : .03)
      }
      s.camera.setCinematicPose(eye, aim, fov)
    }
  }
  const t0 = 1_800_000_000
  /** Walking pace, and a careless driver's, m/s. */
  const CREEP = 1.6, CARELESS = 3
  let start = window.__room ?? t0, from = window.__frames
  setDayClock(() => window.__room = start + (window.__frames - from) / 60)
  /** Start the room's clock so that `t` comes after `lead` seconds of running. */
  let cued = t0
  // Always whole rounds later: the goats do the same there, and their clock, which only eases across a gap of under twenty seconds, jumps.
  const cue = (t, lead) => { cued = t; start = t - lead + (window.__rounds = (window.__rounds ?? 0) + 1) * group.cycle; from = window.__frames }
  /** The page may have run on while a veil lifted: put the take `lead` seconds ahead again. */
  window.goatRecue = lead => cue(cued, lead)
  const middle = list => list.reduce((v, p) => v.add(new V(p.x, p.y, p.z)), new V()).divideScalar(list.length)
  const round = v => +v.toFixed(2)
  const spot = v => [v.x, v.y, v.z].map(round)
  /** First time from `t` that `test` holds. */
  const when = (test, t = t0) => { for (let k = 0; k < group.cycle * 2; k += .5) if (test(t + k)) return t + k; return t }

  window.goatTake = (name, lead, phone) => {
    const wide = phone ? 1.5 : 1
    if (name === 'road') {
      const t = when(k => standing(k).every(v => v > 8)), all = middle(at(t)); all.y += .5
      const { roadDist, resolution, cell } = s.terrain.data
      let eye, best = Infinity
      for (let dz = -90; dz <= 90; dz += 3) for (let dx = -90; dx <= 90; dx += 3) {
        const d = Math.hypot(dx, dz), x = all.x + dx, z = all.z + dz
        const i = Math.round(((x + size * 1.5) % size) / cell), j = Math.round(((z + size * 1.5) % size) / cell)
        if (d < 14 || d >= best || !(roadDist[j * resolution + i] < 3)) continue
        const e = new V(x, land(x, z) + 1.9, z)
        if (sight(e, all) > .2) { best = d; eye = e }
      }
      const found = Boolean(eye)
      eye ??= camera(all, 24, 1.9, Math.atan2(home.z - all.z, home.x - all.x))
      cue(t + 2, lead); look(eye, all, phone ? 62 : 44)
      return { t, fromRoad: found, dist: round(eye.distanceTo(all)), eye: spot(eye), at: spot(all) }
    }
    if (name === 'hillside') {
      const t = when(k => standing(k).every(v => v > 8)), all = middle(at(t)); all.y += .5
      // Every third metre of the trails about the band, and the place about 60 m off that sees most of them.
      const trail = s.terrain.goatTrails.map.lines.flatMap(({ pts }) => Array.from({ length: Math.ceil(pts.length / 6) }, (_, i) => {
        const x = all.x + ((pts[6 * i] - all.x + size * 1.5) % size) - size / 2, z = all.z + ((pts[6 * i + 1] - all.z + size * 1.5) % size) - size / 2
        return new V(x, land(x, z) + .3, z)
      })).filter(p => Math.hypot(p.x - all.x, p.z - all.z) < 45)
      let eye, best = -1
      for (let k = 0; k < 36; k++) for (const up of [3, 10, 20]) {
        const a = k * Math.PI / 18, x = all.x + Math.cos(a) * 60, z = all.z + Math.sin(a) * 60, e = new V(x, land(x, z) + up, z)
        if (sight(e, all) < .2) continue
        const seen = trail.filter(p => sight(e, p) > .05).length
        if (seen > best) { best = seen; eye = e }
      }
      if (!eye) throw Error('no place 60 m off sees them')
      cue(t + 2, lead); look(eye, all, phone ? 62 : 50)
      return { t, trail: trail.length, seen: best, dist: round(eye.distanceTo(all)), eye: spot(eye), at: spot(all) }
    }
    if (name === 'valley' || name === 'zoom') {
      const t = when(k => standing(k).every(v => v > 8)), all = middle(at(t)); all.y += .5
      const each = poses.map(p => new V(p.x, p.y + .5, p.z))
      let eye, best = Infinity
      for (let d = 40; d <= 200; d += 8) for (let k = 0; k < 48; k++) {
        const a = k * Math.PI / 24, x = all.x + Math.cos(a) * d, z = all.z + Math.sin(a) * d, e = new V(x, land(x, z) + 1.9, z), off = e.distanceTo(all)
        if (all.y - e.y < 35 || off >= best) continue
        if (each.every(p => sight(e, p) > .05)) { best = off; eye = e }
      }
      if (!eye) throw Error('nowhere below them sees all four')
      const fov = name === 'zoom' ? (phone ? 24 : 12) * 60 / best : phone ? 62 : 44
      cue(t + 2, lead); look(eye, all, fov)
      return { t, dist: round(best), below: round(all.y - eye.y), fov: round(fov), eye: spot(eye), at: spot(all) }
    }
    if (name === 'ledge') {
      const t = when(k => standing(k).every(v => v > 8)), all = middle(at(t)); all.y += .4
      const each = poses.map(p => new V(p.x, p.y + .5, p.z)), reach = Math.max(...each.map(p => p.distanceTo(all)))
      let eye, best = -Infinity
      for (let k = 0; k < 48; k++) for (const dist of [reach + 4, reach + 7]) for (const up of [1.2, 2.5, 4]) {
        const a = k * Math.PI / 24, x = all.x + Math.cos(a) * dist * wide, z = all.z + Math.sin(a) * dist * wide, e = new V(x, land(x, z) + up, z)
        if (Math.abs(e.y - all.y) > .6 * dist) continue
        const seen = each.filter(p => sight(e, p) > .05).length
        // The further the land falls away behind them, the better it shows where they live.
        const fall = all.y - land(all.x - Math.cos(a) * 45, all.z - Math.sin(a) * 45)
        const score = seen * 100 + Math.min(40, fall) - 4 * Math.abs(e.y - all.y - 1)
        if (score > best) { best = score; eye = e }
      }
      if (!eye) throw Error('no place to stand near them')
      cue(t + 2, lead); look(eye, all, phone ? 58 : 46)
      return { t, dist: round(eye.distanceTo(all)), seen: Math.floor(best / 100), eye: spot(eye), at: spot(all) }
    }
    if (name === 'portrait') {
      let t = t0, best = Infinity
      for (let k = 0; k < group.cycle; k += 1) {
        const w = standing(t0 + k)
        if (w[0] < 6 || w[1] < 6) continue
        const [n, c] = at(t0 + k), d = Math.hypot(n.x - c.x, n.z - c.z) + 2 * Math.max(n.graze, c.graze)
        if (d < best) { best = d; t = t0 + k }
      }
      const [n, c] = at(t), both = middle([n, c]); both.y += .5
      const eye = camera(both, (2.6 + Math.hypot(n.x - c.x, n.z - c.z) * .7) * wide, 1, Math.atan2(n.hz, n.hx) + .7)
      cue(t + 1, lead); look(eye, both, 40)
      return { t, dist: round(eye.distanceTo(both)), eye: spot(eye), at: spot(both) }
    }
    if (name === 'billy' || name === 'detail') {
      const m = name === 'billy' ? 3 : 0
      const t = when(k => { const w = standing(k)[m], p = at(k)[m]; return w > 9 && p.graze < .05 && Math.abs(p.pitch) < .45 })
      const p = at(t)[m], body = new V(p.x, p.y + .62, p.z)
      const eye = camera(body, 3.1 * wide, .9, Math.atan2(p.hz, p.hx) + 1.45)
      cue(t + 1, lead); look(eye, body, 40)
      return { t, dist: round(eye.distanceTo(body)), eye: spot(eye), at: spot(body), slope: round(p.pitch) }
    }
    if (name === 'leap') {
      // The fastest moment one of them is at the top of its bound, where the ground hides nothing of it.
      let best = -1, take
      for (let k = 0; k < group.cycle; k += .04) for (const [m, p] of at(t0 + k).entries()) {
        const air = p.gait?.bound, f = air ? ((p.stride - air.at) % 1 + 1) % 1 / air.span : 9
        if (Math.abs(f - .5) > .08 || p.speed / group.members[m].spec.scale <= best) continue
        const body = new V(p.x, p.y + .5, p.z), eye = [1, -1].map(side => camera(body, 4.2 * wide, .9, Math.atan2(p.hz, p.hx) + side * 1.35)).sort((a, b) => sight(b, body) - sight(a, body))[0]
        if (sight(eye, body) < .3) continue
        best = p.speed / group.members[m].spec.scale; take = { t: t0 + k, goat: m, speed: round(p.speed), up: round(p.y - land(p.x, p.z)), eye, body }
      }
      if (!take) throw Error('no goat of this band bounds in sight')
      cue(take.t, lead); look(take.eye, take.body, 40)
      return { ...take, dist: round(take.eye.distanceTo(take.body)), eye: spot(take.eye), at: spot(take.body) }
    }
    if (name === 'belly') {
      let t = t0, best = -1
      for (let k = 0; k < group.cycle; k += 1) {
        if (standing(t0 + k)[1] < 7) continue
        const p = at(t0 + k)[1], lean = Math.abs(p.pitch) + Math.abs(p.roll)
        if (lean > best) { best = lean; t = t0 + k }
      }
      const p = at(t)[1], low = new V(p.x, p.y + .3, p.z), side = Math.atan2(p.hz, p.hx) + Math.PI / 2
      // From whichever side the ground does not hide it.
      const eye = [0, Math.PI].map(turn => camera(low, 1.7 * wide, .3, side + turn)).sort((a, b) => sight(b, low) - sight(a, low))[0]
      cue(t + 1, lead); look(eye, low, 34)
      return { t, lean: round(best), pitch: round(p.pitch), roll: round(p.roll), dist: round(eye.distanceTo(low)), eye: spot(eye), at: spot(low) }
    }
    if (name === 'bound') {
      // The five seconds in which the band covers the most ground at a bound.
      let t = t0, best = -1
      for (let k = 0; k < group.cycle; k += 1) {
        let fast = 0
        for (let f = 0; f <= seconds; f += 1) for (const p of at(t0 + k + f)) if (p.speed > 1.6) fast++
        if (fast > best) { best = fast; t = t0 + k }
      }
      const path = []
      for (let f = 0; f <= seconds; f += 1) for (const p of at(t + f)) path.push({ x: p.x, y: p.y, z: p.z })
      const all = middle(path); all.y += .5
      const reach = Math.max(...path.map(p => Math.hypot(p.x - all.x, p.z - all.z)))
      const a = path[0], b = path[path.length - 4], across = Math.atan2(b.z - a.z, b.x - a.x) + Math.PI / 2
      const eye = camera(all, (reach * 1.1 + 5) * wide, 1.6, across, [a, b].map(p => new V(p.x, p.y + .5, p.z)))
      cue(t, lead); look(eye, all, phone ? 50 : 36)
      return { t, bounding: best, reach: round(reach), dist: round(eye.distanceTo(all)), eye: spot(eye), at: spot(all) }
    }
    if (name === 'creep' || name === 'weave' || name === 'touch' || name === 'park') {
      const touch = name === 'touch', weaving = name === 'weave' || touch, pace = weaving ? CARELESS : CREEP
      const park = name === 'park', shelf = [...s.terrain.data.graniteShelves ?? [], ...s.terrain.data.goatLedges ?? []].find(l => l.x === home.x && l.z === home.z)
      if (!shelf) throw Error(`band ${band} does not live on a shelf`)
      // The shelf's own line, from the way up to it onto the floor.
      const line = []
      for (let k = shelf.path.length - 4; k >= 0; k -= 4) line.push([shelf.path[k], shelf.path[k + 1]])
      const along = [0]
      for (let k = 1; k < line.length; k++) along.push(along[k - 1] + Math.hypot(line[k][0] - line[k - 1][0], line[k][1] - line[k - 1][1]))
      const onLine = d => {
        let k = 1
        while (k < line.length - 1 && along[k] < d) k++
        const f = (d - along[k - 1]) / (along[k] - along[k - 1])
        return [line[k - 1][0] + (line[k][0] - line[k - 1][0]) * f, line[k - 1][1] + (line[k][1] - line[k - 1][1]) * f]
      }
      const nearest = p => {
        let best = Infinity, d = 0
        for (let q = 0; q <= along[along.length - 1]; q += .5) { const [x, z] = onLine(q), gap = Math.hypot(p.x - x, p.z - z); if (gap < best) { best = gap; d = q } }
        return { d, gap: best }
      }
      // Of the moments all four stand long enough to be driven up to, the one with most of them in the way.
      let t = t0, best = -Infinity
      for (let k = 0; k < group.cycle; k += 2) {
        if (!standing(t0 + k).every(v => v > 6)) continue
        const spots = at(t0 + k).map(nearest), d = spots.reduce((a, q) => a + q.d, 0) / 4
        const score = spots.filter(q => q.gap < 2).length * 10 - Math.max(...spots.map(q => q.gap)) - (d < 24 ? 100 : 0)
        if (score > best) { best = score; t = t0 + k }
      }
      const spots = at(t).map(nearest), d = spots.reduce((a, q) => a + q.d, 0) / 4, from = Math.max(1, d - 20)
      // Beside the goat that stands most in the way, its bonnet level with it.
      const stop = spots.toSorted((a, b) => a.gap - b.gap)[0].d - .6
      const all = middle(poses); all.y += .6
      const [ax, az] = onLine(d - 2), [bx, bz] = onLine(d + 2)
      const eye = camera(all, 14 * wide, park ? 6 : 3, Math.atan2(bz - az, bx - ax) + .75)
      // Two seconds under way before the first recorded frame, at which it is some seventeen metres off.
      cue(t + 1, lead); follow(eye, all, touch || park ? (phone ? 40 : 24) : phone ? 55 : 42, touch || park)
      window.goatDrive = () => {
        const [x, z] = onLine(from), [nx, nz] = onLine(from + 2), dx = (nx - x) / 2, dz = (nz - z) / 2
        s.player.teleport({ x, y: land(x, z) + .8, z }, Math.atan2(-dx, -dz))
        s.player.body.setLinvel({ x: dx * pace, y: 0, z: dz * pace }, true)
        window.__drive = setInterval(() => {
          const p = s.player.body.translation(), q = s.player.body.rotation(), v = s.player.body.linvel()
          const at = nearest(p).d, fx = -2 * (q.x * q.z + q.y * q.w), fz = -(1 - 2 * (q.x * q.x + q.y * q.y))
          let [tx, tz] = onLine(at + 4)
          if (weaving) {
            const [nx, nz] = onLine(at + 5), swing = 1.5 * Math.sin(at / 12 * 2 * Math.PI), goal = window.goatNow().goats
              .map(({ at: [x, , z] }) => ({ x: x - p.x, z: z - p.z })).filter(g => g.x * fx + g.z * fz > 0)
              .sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z))[0]
            if (goal && Math.hypot(goal.x, goal.z) < 8) { tx = p.x + goal.x; tz = p.z + goal.z } else [tx, tz] = [tx - (nz - tz) * swing, tz + (nx - tx) * swing]
          }
          const gx = tx - p.x, gz = tz - p.z
          s.game.input.external.x = Math.max(-1, Math.min(1, Math.atan2(fx * gz - fz * gx, fx * gx + fz * gz) / .5))
          const left = park ? Math.max(0, stop - at) : Infinity, want = Math.min(pace, 1.2 * left), forward = v.x * fx + v.z * fz
          s.game.input.external.y = Math.max(-.6, Math.min(.6, (left ? .12 : 0) + (want - (park ? forward : Math.hypot(v.x, v.z))) * (left ? .5 : .8)))
        }, 16)
      }
      return { t, inTheWay: spots.filter(q => q.gap < 2).length, gaps: spots.map(q => round(q.gap)), length: round(shelf.length), dist: round(eye.distanceTo(all)), eye: spot(eye), at: spot(all) }
    }
    // A buggy passing close by along the hill, already at speed. The goats must have time to answer.
    const t = when(k => standing(k).filter(v => v > 18).length === 4), all = middle(at(t))
    let run, gentlest = Infinity
    for (let k = 0; k < 32; k++) for (const off of [5, 7]) {
      const a = k * Math.PI / 16, dx = Math.cos(a), dz = Math.sin(a), px = all.x - dz * off, pz = all.z + dx * off
      let rough = 0
      for (let d = -24; d < 24; d += 2) rough = Math.max(rough, Math.abs(land(px + dx * (d + 2), pz + dz * (d + 2)) - land(px + dx * d, pz + dz * d)) / 2)
      if (rough < gentlest) { gentlest = rough; run = { dx, dz, x: px - dx * 24, z: pz - dz * 24, px, pz } }
    }
    const aim = new V(all.x * .6 + run.px * .4, 0, all.z * .6 + run.pz * .4); aim.y = land(aim.x, aim.z) + .7
    const eye = camera(aim, 13 * wide, 2, Math.atan2(all.z - run.pz, all.x - run.px) + Math.PI)
    cue(t + 2, lead); look(eye, aim, 52)
    window.goatDrive = () => {
      s.player.teleport({ x: run.x, y: land(run.x, run.z) + 1, z: run.z }, Math.atan2(-run.dx, -run.dz))
      s.player.body.setLinvel({ x: run.dx * 8, y: 0, z: run.dz * 8 }, true)
      window.__drive = setInterval(() => {
        const p = s.player.body.translation(), q = s.player.body.rotation()
        const ahead = (p.x - run.x) * run.dx + (p.z - run.z) * run.dz + 8
        const ax = run.x + run.dx * ahead - p.x, az = run.z + run.dz * ahead - p.z
        const fx = -2 * (q.x * q.z + q.y * q.w), fz = -(1 - 2 * (q.x * q.x + q.y * q.y))
        s.game.input.external.x = Math.max(-1, Math.min(1, Math.atan2(fx * az - fz * ax, fx * ax + fz * az) / .35))
        const v = s.player.body.linvel(); s.game.input.external.y = Math.hypot(v.x, v.y, v.z) < 9 ? .7 : 0
      }, 16)
    }
    return { t, steepestStep: round(gentlest), dist: round(eye.distanceTo(aim)), eye: spot(eye), at: spot(aim), run: [run.x, run.z, run.px, run.pz].map(round) }
  }
  window.goatStop = () => { clearInterval(window.__drive); s.game.input.external.x = s.game.input.external.y = 0 }
  const NAMES = ['nanny', 'kid', 'yearling', 'billy'].map(n => `Mountain goat ${n}`)
  /** Hold every goat at one level of detail; `null` gives the choice back to distance. */
  window.goatLevel = level => {
    for (const name of NAMES) {
      const data = game.scene.getObjectByName(name).userData
      delete data.level
      if (level != null) Object.defineProperty(data, 'level', { configurable: true, get: () => level, set() {} })
    }
  }
  window.goatNow = () => {
    const b = s.player.body.translation(), v = s.player.body.linvel()
    return {
      goats: NAMES.map(name => { const o = game.scene.getObjectByName(name); return { at: spot(o.position), visible: o.visible, level: o.userData.level } }),
      drawn: game.scene.getObjectByName('Mountain goats').visible,
      buggy: { at: spot(b), speed: round(Math.hypot(v.x, v.y, v.z)) },
    }
  }
  const canvas = game.renderer.domElement
  for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
  return { seed: s.terrain.data.seed, bands: bands.homes.length, band, home, cycle: round(group.cycle), stops: group.stops.length, backend: game.backend }
}

const SECONDS = 5
/** Let time run on by exactly `n` frames, and stop there. */
const ticks = async (page, n) => {
  const until = await page.evaluate(n => window.__until = window.__frames + n, n)
  await page.waitForFunction(until => window.__frames >= until, until, { timeout: 180000 })
}
const run = page => page.evaluate(() => { window.__until = Infinity })
const veil = page => page.waitForFunction(() => !document.querySelector('.quality-change-veil'), null, { timeout: 120000 })
const shot = async (page, path) => {
  await page.evaluate(() => { window.__hold = true })
  const now = await page.evaluate(() => window.goatNow?.())
  await page.screenshot({ path, ...(path.endsWith('.jpg') ? { type: 'jpeg', quality: 92 } : {}) })
  await page.evaluate(() => { window.__hold = false })
  return now
}

/** A page in the game, on the hour and the graphics level it is told, with nobody else about. */
const open = async (size, query, hour) => {
  const phone = size === 'phone'
  const page = await browser.newPage({ viewport: VIEW[size], deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone, ...(phone ? { userAgent: PHONE_AGENT } : {}) })
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => { if (m.type() === 'error' && !/WebSocket connection to .* failed/.test(m.text())) errors.push(m.text()) })
  await page.addInitScript(initHook)
  await page.goto(`${base}?${query}&autoplay=1&vehicle=buggy&daydream=0`)
  await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
  const profile = await page.evaluate(async () => (await import('/src/core/quality.ts')).resolvedQualityProfile())
  if (profile !== (phone ? 'mobile' : 'desktop')) throw Error(`the game runs its ${profile} profile on a ${size} page`)
  await page.evaluate(level => {
    const { game, params } = window.mira
    game.quality.setAuto(false); game.quality.setLevel(level === 0 ? 1 : 0); game.quality.setLevel(level)
    params.set('sun.dayLength', 0); params.set('sun.spatialScale', 0)
    params.set('bots.keepCount', true); params.set('bots.count', 0)
  }, LEVEL)
  await page.waitForFunction(l => window.mira.game.quality.governor.level === l, LEVEL, { timeout: 120000 })
  await veil(page)
  await page.evaluate(hour => window.mira.params.set('sun.timeOfDay', hour), hour)
  return { page, errors, profile }
}

const report = []
const save = () => writeFile(`${out}/report.json`, JSON.stringify(report, null, 1))
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
let failed = 0
try {
  for (const size of SIZES) {
    const phone = size === 'phone'
    const { page, errors, profile } = await open(size, `planet=alpine&seed=${SEED}&room=goat-${Date.now().toString(36)}`, HOURS[0])
    let world, band
    const shelf = await page.evaluate(() => {
      const { data, fauna } = window.mira.terrain, made = data.graniteShelves ?? []
      return fauna.goats.bands().homes.findIndex(home => made.some(at => at.x === home.x && at.z === home.z))
    })
    /** Whether a take is to be filmed at this hour. */
    const wanted = (at, hour) => !at || at.split('+').map(Number).includes(hour)
    for (const hour of HOURS) for (const [name, own = BAND, at] of TAKES.map(take => take.split('@'))) {
      if (name === 'start' || !wanted(at, hour)) continue
      const asked = own === 'shelf' ? shelf : Number(own)
      if (asked < 0) { failed++; console.log(JSON.stringify({ size, name, error: 'no band lives on a shelf here' })); continue }
      if (band !== asked) {
        band = asked
        world = await page.evaluate(install, [band, SECONDS])
        console.log(JSON.stringify({ size, profile, world }))
      }
      await page.evaluate(hour => window.mira.params.set('sun.timeOfDay', hour), hour)
      /** What a take's files are called: with its band and hour where there is more than one. */
      const file = `${size}-${name}${TAKES.some(take => take.includes('@')) ? `-band${band}` : ''}${HOURS.length > 1 ? `-${hour}h` : ''}`
      const entry = { size, profile, name, level: LEVEL, hour, world }
      report.push(entry)
      try {
        const driven = name === 'aside' || name === 'creep' || name === 'weave' || name === 'touch' || name === 'park', clip = driven || name === 'bound'
        entry.take = await page.evaluate(([n, lead, phone]) => window.goatTake(n, lead, phone), [name, 3, phone])
        // The camera settles and the goats are about their business before anything is recorded.
        await ticks(page, 30); await run(page); await veil(page)
        // Time runs on while the veil lifts, by many seconds on a busy machine: the goats would have walked off.
        await page.evaluate(() => window.goatRecue(2.5))
        await ticks(page, clip ? 60 : 150)
        if (name === 'detail') {
          entry.frames = []
          for (const level of [0, 1, 2]) {
            await page.evaluate(l => window.goatLevel(l), level)
            await ticks(page, 3)
            entry.frames.push(await shot(page, `${out}/${file}-${level}.png`))
          }
          await page.evaluate(() => window.goatLevel(null))
        } else if (name === 'park') {
          await page.evaluate(() => window.goatDrive())
          entry.frames = []
          // It drives up in some thirteen seconds. The goat may stay in its bubble for ten more.
          for (let f = 0; f < 9; f++) { await ticks(page, 210); entry.frames.push(await shot(page, `${out}/${file}-${f}.png`)) }
          await page.evaluate(() => window.goatStop())
        } else if (!clip) {
          entry.frames = [await shot(page, `${out}/${file}.png`)]
          const [x, , z] = entry.take.at, off = Math.min(...entry.frames[0].goats.map(({ at }) => Math.hypot(at[0] - x, at[2] - z)))
          if (off > 3) throw Error(`the nearest goat is ${off.toFixed(1)} m from where the camera looks`)
        } else {
          const dir = `${out}/${file}`
          await mkdir(dir, { recursive: true })
          // The buggy is set down out of frame and is at speed before the first recorded frame.
          if (driven) { await page.evaluate(() => window.goatDrive()); await ticks(page, name === 'aside' ? 66 : name === 'creep' ? 120 : name === 'touch' ? 210 : 60) } else await ticks(page, 90)
          entry.frames = []
          const count = (name === 'creep' ? 22 : name === 'weave' ? 14 : name === 'touch' ? 9 : name === 'aside' ? 9 : SECONDS) * 30
          for (let f = 0; f < count; f++) {
            await ticks(page, 2)
            entry.frames.push(await shot(page, `${dir}/f${String(f).padStart(3, '0')}.jpg`))
          }
          await page.evaluate(() => window.goatStop())
        }
        console.log(JSON.stringify({ size, name, take: entry.take, first: entry.frames[0], errors: errors.length }))
      } catch (e) { failed++; entry.error = String(e); console.log(JSON.stringify({ size, name, error: entry.error })) }
      await run(page)
      entry.errors = errors.splice(0)
      await save()
    }
    await page.close()
    // What the link shows: the animal's own world and the first view of it, with nothing chosen here but the hour. The lobby would offer that
    // world; straight into play it has to be named. A room named in it would choose the world.
    for (const hour of HOURS) if (TAKES.map(take => take.split('@')).some(([name, , at]) => name === 'start' && wanted(at, hour))) {
      const { page, errors } = await open(size, 'planet=alpine&meet=goat', hour)
      await ticks(page, 90)
      await page.evaluate(() => { const canvas = window.mira.game.renderer.domElement; for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden' })
      // How large each goat stands in this first view, in the page's own pixels, and whether the ground hides it.
      const seen = await page.evaluate(() => {
        const { game, terrain } = window.mira, { camera, scene } = game, c = camera.position, V = c.constructor, tall = 2 * Math.tan(camera.fov * Math.PI / 360)
        const herd = ['nanny', 'kid', 'yearling', 'billy'].map(n => `Mountain goat ${n}`).map(name => scene.getObjectByName(name)).filter(Boolean).map(o => {
          const p = o.getWorldPosition(new V()), dist = p.distanceTo(c), on = p.clone().project(camera)
          let clear = Infinity
          for (let f = .04; f < .97; f += .04) clear = Math.min(clear, c.y + (p.y + .6 - c.y) * f - terrain.heightAt(c.x + (p.x - c.x) * f, c.z + (p.z - c.z) * f))
          return { name: o.name, visible: o.visible, dist: +dist.toFixed(1), pixels: +(o.scale.y / dist / tall * innerHeight).toFixed(1),
            x: Math.round((on.x + 1) / 2 * innerWidth), y: Math.round((1 - on.y) / 2 * innerHeight), inFront: on.z < 1, clear: +clear.toFixed(2) }
        })
        return { seed: terrain.data.seed, eye: [c.x, c.y, c.z], fov: camera.fov, backend: game.backend, herd }
      })
      await shot(page, `${out}/${size}-start${HOURS.length > 1 ? `-${hour}h` : ''}.png`)
      report.push({ size, name: 'start', level: LEVEL, hour, seen, errors })
      console.log(JSON.stringify(report.at(-1)))
      await save()
      await page.close()
    }
  }
} finally {
  await browser.close()
  await server.close()
}
console.log(`goat-shots: ${report.length} takes, ${failed} failed, in ${out}`)
process.exit(failed ? 1 : 0)
