import { Group, Vector3 } from 'three/webgpu'
import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { currentDeclination } from '../../sky/dayCycle'
import { hourWhere } from '../../sky/hourWhere'
import { sunDirection } from '../../sky/skyMath'
import { sunTilt } from '../../sky/skyParams'
import { memberOf, type Whereabouts } from '../meet'
import { smooth, type Coat } from '../worldFauna/sculpt'
import { blueFootedBooby } from './blueFootedBooby'
import { answerDelay, displayLength } from './boobyFeet'
import { descent, flight, glide, gliders } from './flight'
import { frigatebird } from './frigatebird'
import type { SandSeat, Shore } from './shore'
import { whiteTern, type TernPose } from './whiteTern'

export const notices = 16
const up = new Vector3(0, 1, 0)
const surface = new Vector3()
const turn = Math.PI * 2
const sun: [number, number, number] = [0, 0, 0]
const mod = (v: number, period: number) => ((v % period) + period) % period

export function beside(shore: Shore, animal: string, size: number, t = 0): (Whereabouts & { long?: number }) | undefined {
  const which = memberOf(animal, 'frigatebird')
  if (which !== undefined && which < gliders) {
    const { sky } = shore, f = flight(), at = Array.from({ length: gliders }, (_, i) => {
      glide(i, t, sky.facing, f)
      return { x: wrapCoord(sky.x + f.x, size), y: sky.y + f.y - .25, z: wrapCoord(sky.z + f.z, size), hx: Math.cos(f.heading), hz: Math.sin(f.heading), tall: .5 }
    }), [one] = at.splice(which, 1)
    return {
      ...one, long: 1, span: 2.3, herd: at,
      // From the side they lean away from, and a little below, where the whole of both wings shows. It rounds a bend in every six
      // seconds, so a lens that turned with it would swing the whole beach about.
      film: { back: aspect => aspect < 1 ? 6.8 : 5.2, sides: [0, .4, -.4, .8, -.8, 1.3, -1.3, Math.PI], up: -1.1, level: true, toward: { hx: Math.sin(sky.facing), hz: Math.cos(sky.facing) }, shore: sky },
      about: () => ({ home: sky.x, hour: 11, way: [] }),
    }
  }
  const booby = memberOf(animal, 'booby')
  if (booby) {
    // One of the other pairs, by its place in the first pair's `herd`. The tern who sits by them is none of them, and answers to its own name.
    const others = shore.pairs.slice(1).flat(), one = others[booby - 2]
    return one && { x: one.x, y: one.y, z: one.z, hx: Math.cos(one.heading), hz: Math.sin(one.heading), tall: .56, keep: 5, herd: [shore.perch, ...shore.pair, ...others.filter(at => at !== one)] }
  }
  if (booby === 0) {
    const [a, b] = shore.pair
    const middle = (u: number, v: number) => wrapCoord(u + wrapDelta(u, v, size) / 2, size)
    // Both headings are offsets from the same approach. The space for a
    // centred view includes the outstretched wing on the downhill side.
    const heading = (a.heading + b.heading) / 2
    return {
      x: middle(a.x, b.x), y: (a.y + b.y) / 2, z: middle(a.z, b.z),
      hx: Math.cos(heading), hz: Math.sin(heading), tall: .56, keep: 5, long: 1.9, herd: [shore.perch, ...shore.pairs.slice(1).flat()],
    }
  }
  if (animal !== 'lagoon-tern') return
  const { x, y, z, heading } = shore.perch
  return { x, y, z, hx: Math.cos(heading), hz: Math.sin(heading), tall: .14, keep: 5, herd: shore.pair }
}

function stand(root: Group, seat: SandSeat, lift = 0) {
  const { x, y, z, heading, up: normal } = seat
  root.position.set(x, y, z)
  root.rotation.order = 'YZX'
  root.quaternion.setFromUnitVectors(up, surface.copy(normal))
  root.rotateY(-heading)
  root.translateY(lift)
}

/** A glance, not a change of course. Weight every visitor by distance so
 * two people exchanging places cannot snap the head from side to side. */
function glance(root: Group, a: number, people: readonly WorldPerson[], size: number) {
  let sum = 0, weight = 0
  for (const p of people) {
    const dx = wrapDelta(root.position.x, p.x, size), dz = wrapDelta(root.position.z, p.z, size)
    const d = Math.hypot(dx, dz)
    const w = 1 - smooth(d, 3, notices)
    if (w <= 0) continue
    sum += w * (dz * Math.cos(a) - dx * Math.sin(a)) / Math.max(d, 1)
    weight += w
  }
  return .83 * sum / Math.max(1, weight)
}

/** One bird of the beach. `place` puts it where it is at room time `t` and says whether this shore has it at all.
 * `pose` moves its joints, and is asked only for a bird that is drawn. */
export interface Resident {
  place(shore: Shore, t: number, size: number): boolean
  pose(shore: Shore, t: number, size: number, people: readonly WorldPerson[], evade?: number): void
  /** Metres it still stands over its place while it comes in from above. Only on the page it comes in on. */
  entry?: { over: number }
}

/** One pair dances at a time, the next begins when it has finished. */
const slot = displayLength + answerDelay + 1

/** 0 by day, 1 in the dark. Cached per `(x, t, size)` so every booby on a beach shares one solar lookup per frame. */
let nightT = NaN, nightX = NaN, nightSize = NaN, nightTilt = NaN, nightCached = 0
function night(x: number, t: number, size: number) {
  const tilt = sunTilt.value
  if (t === nightT && x === nightX && size === nightSize && tilt === nightTilt) return nightCached
  sunDirection(hourWhere(x, size, t), tilt, 0, sun, currentDeclination(t))
  nightT = t; nightX = x; nightSize = size; nightTilt = tilt
  nightCached = 1 - smooth(sun[1], -.12, .1)
  return nightCached
}

export function dancer(coat: Coat, answer: boolean, pair = 0) {
  const root = new Group()
  root.name = 'Blue-footed booby'
  root.userData.onLegs = true
  const model = blueFootedBooby(coat, root, answer ? 'female' : 'male')
  const poseScratch = { display: 0, answer, sleep: 0, look: 0 }
  return {
    root, model, kind: 'booby', label: root.name,
    fit: [0, 1.5, 7].map(display => () => model.pose({ display }, display)),
    place(shore: Shore) {
      const seats = shore.pairs[pair]
      if (seats) stand(root, seats[answer ? 1 : 0])
      return !!seats
    },
    pose(shore: Shore, t: number, size: number, people: readonly WorldPerson[]) {
      const { heading } = shore.pairs[pair][answer ? 1 : 0], round = shore.pairs.length * slot
      poseScratch.display = mod(t - pair * slot, Math.max(round, slot + 10))
      poseScratch.sleep = night(shore.pair[0].x, t, size)
      poseScratch.look = glance(root, heading, people, size) + (answer ? -.25 : .25) + .1 * Math.sin(1.7 * t + pair)
      model.pose(poseScratch, t)
    },
  }
}

/** The tern on its lookout by the water. */
export function tern(coat: Coat) {
  const root = new Group()
  root.name = 'White tern'
  root.userData.onLegs = true
  const model = whiteTern(coat, root)
  const p: TernPose = {
    onSand: true, spread: 0, level: 0, legs: 1, grip: 1, tail: 0, flex: 0, tuck: 0, flap: 0, dihedral: .1,
    tailTwist: 0, tailPitch: 0, headYaw: 0, headPitch: 0, stride: 0, beak: 0,
  }
  return {
    root, model, kind: 'lagoon-tern', label: root.name, fit: [() => model.pose(p, 0)],
    place(shore: Shore) {
      stand(root, shore.perch, -model.perch.y)
      return true
    },
    pose(shore: Shore, t: number, size: number, people: readonly WorldPerson[], evade = 0) {
      const s = mod(t, 17)
      const flare = evade > 0.01 ? Math.min(1, evade) : 0
      p.onSand = flare <= 0
      p.spread = flare > 0 ? Math.min(1, flare * 1.5) : 0
      p.level = flare
      p.legs = 1 - flare
      p.grip = 1 - flare
      p.flap = flare > 0 ? Math.sin(t * turn * 3.8) * Math.min(1, flare * 1.4) : 0
      p.preen = flare > 0 ? 0 : smooth(s, 5, 6.4) * (1 - smooth(s, 8, 9.4))
      p.headPitch = .04 + .06 * Math.sin(2.2 * t)
      p.headYaw = .24 * Math.sin(1.2 * t) + glance(root, shore.perch.heading, people, size)
      model.pose(p, t)
    },
  }
}

/** A frigatebird, high over the shore. It never comes down and takes no notice of anybody. */
export function glider(coat: Coat, bird: number) {
  const root = new Group()
  root.name = 'Frigatebird'
  const model = frigatebird(coat, root, bird), f = flight(), entry = { over: 0 }
  let last = NaN
  return {
    root, model, kind: 'frigatebird', label: root.name, fit: model.fit, entry,
    place(shore: Shore, t: number, size: number) {
      const { sky } = shore
      glide(bird, t, sky.facing, f)
      if (t > last) entry.over = Math.max(0, entry.over - descent(entry.over, f.vy) * (t - last))
      last = t
      root.position.set(wrapCoord(sky.x + f.x, size), sky.y + f.y + entry.over, wrapCoord(sky.z + f.z, size))
      root.rotation.set(f.bank, -f.heading, Math.atan((f.vy - descent(entry.over, f.vy)) / Math.hypot(f.vx, f.vz)), 'YZX')
      return true
    },
    pose(_shore: Shore, t: number) { model.pose(t) },
  }
}
