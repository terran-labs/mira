import { Group, Vector3 } from 'three/webgpu'
import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { currentDeclination } from '../../sky/dayCycle'
import { hourWhere } from '../../sky/hourWhere'
import { sunDirection } from '../../sky/skyMath'
import { sunTilt } from '../../sky/skyParams'
import type { Whereabouts } from '../meet'
import { smooth, type Coat } from '../worldFauna/sculpt'
import { blueFootedBooby } from './blueFootedBooby'
import { answerDelay, displayLength } from './boobyFeet'
import { flight, glide, weave, type Look } from './flight'
import type { SandSeat, Shore } from './shore'
import { goldenEagle } from './trial/goldenEagle'
import { whiteTern, type TernPose } from './whiteTern'

export const notices = 16
const up = new Vector3(0, 1, 0)
const surface = new Vector3()
const turn = Math.PI * 2
const sun: [number, number, number] = [0, 0, 0]
const mod = (v: number, period: number) => ((v % period) + period) % period

export function beside(shore: Shore, animal: string, size: number): (Whereabouts & { long?: number }) | undefined {
  if (animal === 'booby') {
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
  place(shore: Shore, t: number, size: number, look?: Look): boolean
  pose(shore: Shore, t: number, size: number, people: readonly WorldPerson[], look?: Look): void
}

/** One pair dances at a time, the next begins when it has finished. */
const slot = displayLength + answerDelay + 1

/** 0 by day, 1 in the dark. */
export function night(x: number, t: number, size: number) {
  sunDirection(hourWhere(x, size, t), sunTilt.value, 0, sun, currentDeclination(t))
  return 1 - smooth(sun[1], -.12, .1)
}

export function dancer(coat: Coat, answer: boolean, pair = 0) {
  const root = new Group()
  root.name = 'Blue-footed booby'
  root.userData.onLegs = true
  const model = blueFootedBooby(coat, root, answer ? 'female' : 'male')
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
      const display = mod(t - pair * slot, Math.max(round, slot + 10))
      const look = glance(root, heading, people, size) + (answer ? -.25 : .25) + .1 * Math.sin(1.7 * t + pair)
      model.pose({ display, answer, sleep: night(shore.pair[0].x, t, size), look }, t)
    },
  }
}

/** The tern on its lookout by the water, or the one on the wing, which comes to look at visitors. */
export function tern(coat: Coat, flying = false) {
  const root = new Group()
  root.name = 'White tern'
  root.userData.onLegs = !flying
  const model = whiteTern(coat, root), f = flight()
  const p: TernPose = {
    onSand: !flying, spread: +flying, level: +flying, legs: +!flying, grip: +!flying, tail: flying ? .8 : 0,
    flex: 0, tuck: 0, flap: 0, dihedral: .1, tailTwist: 0, tailPitch: 0,
    headYaw: 0, headPitch: 0, stride: 0, beak: 0,
  }
  function perched(shore: Shore, t: number, size: number, people: readonly WorldPerson[]) {
    const s = mod(t, 17)
    p.preen = smooth(s, 5, 6.4) * (1 - smooth(s, 8, 9.4))
    p.headPitch = .04 + .06 * Math.sin(2.2 * t)
    p.headYaw = .24 * Math.sin(1.2 * t) + glance(root, shore.perch.heading, people, size)
  }
  function winging(t: number, size: number, people: readonly WorldPerson[], look?: Look) {
    const speed = Math.hypot(f.vx, f.vz), slow = 1 - smooth(speed, 1.5, 4.5)
    // The wingbeats ease out as the bird gives up height. Hanging in one place takes all of them.
    const beat = turn * mod(t, 1) * 5
    const effort = 1 - (1 - smooth(f.vy, -.95, .8)) * (1 - slow)
    p.flap = .88 * effort * Math.sin(beat)
    p.strokeSpeed = effort * Math.cos(beat)
    p.flex = .25 * effort * (1 - Math.cos(beat))
    p.legs = .3 * slow
    p.tail = .8 + .2 * slow
    p.tailTwist = -.35 * root.rotation.x
    p.headYaw = .15 * (1 - f.attention) + glance(root, f.heading, people, size) * (1 - f.attention)
    p.headPitch = .2 + .1 * Math.sin(1.1 * t)
    const guest = f.attention > 0 ? people.find(o => o.id === look?.who) : undefined
    if (!guest) return
    // Eye to eye with the visitor, wherever the car goes meanwhile.
    const dx = wrapDelta(root.position.x, guest.x, size), dz = wrapDelta(root.position.z, guest.z, size)
    const far = Math.max(1, Math.hypot(dx, dz)), down = Math.atan2(Math.max(0, root.position.y - guest.y - .6), far)
    p.headYaw += f.attention * .9 * (dz * Math.cos(f.heading) - dx * Math.sin(f.heading)) / far
    p.headPitch += f.attention * (Math.min(.75, down) - p.headPitch)
  }
  return {
    root, model, kind: 'lagoon-tern', label: root.name,
    fit: [-.88, 0, .88].map(flap => () => model.pose({ ...p, flap: flying ? flap : 0 }, 0)),
    place(shore: Shore, t: number, size: number, look?: Look) {
      if (!flying) {
        stand(root, shore.perch, -model.perch.y)
        return true
      }
      if (look) look.at(t, f)
      else weave(t, f)
      const { sky } = shore, speed = Math.hypot(f.vx, f.vz)
      root.position.set(wrapCoord(sky.x + f.x, size), sky.y + f.y, wrapCoord(sky.z + f.z, size))
      // It rolls into its turns by what they pull.
      const pull = f.az * Math.cos(f.heading) - f.ax * Math.sin(f.heading)
      root.rotation.set(Math.atan(pull / 9.81), -f.heading, Math.atan(f.vy / Math.hypot(speed, 3)), 'YZX')
      return true
    },
    pose(shore: Shore, t: number, size: number, people: readonly WorldPerson[], look?: Look) {
      if (!flying) perched(shore, t, size, people)
      else winging(t, size, people, look)
      model.pose(p, t)
    },
  }
}

/** TRIAL: the golden eagle's shape on a large dark sea bird's flight, to see whether a player finds it in the sky. */
export function glider(coat: Coat, bird: number) {
  const root = new Group()
  root.name = 'Dark glider'
  const model = Object.assign(goldenEagle(coat, root), { near: coat.mobile ? 8 : 22, mid: coat.mobile ? 20 : 45 }), f = flight()
  const p = {
    spread: 1, flex: .12, tuck: 0, flap: 0, dihedral: .08, tail: .5, tailTwist: 0, tailPitch: 0,
    headYaw: 0, headPitch: .1, legs: 0, grip: 0, level: 1, stride: 0, beak: 0,
  }
  return {
    root, model, kind: 'dark-glider', label: root.name,
    fit: [-.3, 0, .3].map(flap => () => model.pose({ ...p, flap }, 0)),
    place(shore: Shore, t: number, size: number) {
      glide(bird, t, f)
      root.position.set(wrapCoord(shore.sky.x + f.x, size), shore.sky.y + f.y, wrapCoord(shore.sky.z + f.z, size))
      const pull = f.az * Math.cos(f.heading) - f.ax * Math.sin(f.heading)
      root.rotation.set(Math.atan(pull / 9.81), -f.heading, 0, 'YZX')
      return true
    },
    pose(_shore: Shore, t: number) {
      // Two slow strokes now and then, and still wings between.
      const s = mod(t + 7 * bird, 19), share = smooth(s, 0, .5) * (1 - smooth(s, 2.1, 2.6))
      p.flap = .3 * share * Math.sin(turn * s / 1.3)
      p.headYaw = .3 * Math.sin(.5 * t + bird)
      model.pose(p, t)
    },
  }
}
