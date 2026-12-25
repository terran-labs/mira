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
import { circuit, type SandSeat, type Shore } from './shore'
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
      hx: Math.cos(heading), hz: Math.sin(heading), tall: .56, keep: 5, long: 1.9, herd: [shore.perch],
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

export function dancer(coat: Coat, answer: boolean) {
  const root = new Group()
  root.name = 'Blue-footed booby'
  root.userData.onLegs = true
  const model = blueFootedBooby(coat, root, answer ? 'female' : 'male')
  return {
    root, model, kind: 'booby', label: root.name,
    fit: [0, 1.5, 7].map(display => () => model.pose({ display }, display)),
    move(shore: Shore, t: number, size: number, people: readonly WorldPerson[]) {
      const seat = shore.pair[answer ? 1 : 0]
      stand(root, seat)
      sunDirection(hourWhere(shore.pair[0].x, size, t), sunTilt.value, 0, sun, currentDeclination(t))
      const sleep = 1 - smooth(sun[1], -.12, .1)
      const display = mod(t, displayLength + answerDelay + 11)
      const look = glance(root, seat.heading, people, size) + (answer ? -.25 : .25) + .1 * Math.sin(1.7 * t)
      model.pose({ display, answer, sleep, look }, t)
    },
  }
}

export function tern(coat: Coat, flying: boolean) {
  const root = new Group()
  root.name = 'White tern'
  root.userData.onLegs = !flying
  const model = whiteTern(coat, root)
  const p: TernPose = {
    onSand: !flying, spread: +flying, level: +flying, legs: +!flying, grip: +!flying, tail: flying ? .8 : 0,
    flex: 0, tuck: 0, flap: 0, dihedral: .1, tailTwist: 0, tailPitch: 0,
    headYaw: 0, headPitch: 0, stride: 0, beak: 0,
  }
  return {
    root, model, kind: 'lagoon-tern', label: root.name,
    fit: [-.88, 0, .88].map(flap => () => model.pose({ ...p, flap: flying ? flap : 0 }, 0)),
    move(shore: Shore, t: number, size: number, people: readonly WorldPerson[]) {
      let heading = shore.perch.heading
      if (!flying) {
        stand(root, shore.perch, -model.perch.y)
        const s = mod(t, 17)
        p.preen = smooth(s, 5, 6.4) * (1 - smooth(s, 8, 9.4))
        p.headPitch = .04 + .06 * Math.sin(2.2 * t)
      } else {
        // Roll into the circle. Two low passes and two climbs per lap,
        // with the wingbeats easing out as the bird gives up height.
        const omega = turn / 11
        const a = mod(t, 11) * omega
        heading = a + Math.PI / 2
        const lift = Math.sin(2 * a), climb = Math.cos(2 * a)
        const x = shore.lagoon.x + circuit * Math.cos(a), z = shore.lagoon.z + circuit * Math.sin(a)
        root.position.set(wrapCoord(x, size), shore.sea + 4.5 + 1.25 * lift, wrapCoord(z, size))
        const bank = Math.atan(circuit * omega * omega / 9.81)
        root.rotation.set(bank, -heading, Math.atan(2.5 * climb / circuit), 'YZX')
        const beat = turn * mod(t, 1) * 5
        const effort = smooth(climb, -.75, .65)
        p.flap = .88 * effort * Math.sin(beat)
        p.strokeSpeed = effort * Math.cos(beat)
        p.flex = .25 * effort * (1 - Math.cos(beat))
        p.tailTwist = -.35 * bank
        p.headPitch = .2 + .12 * lift
      }
      p.headYaw = (flying ? .15 : .24 * Math.sin(1.2 * t)) + glance(root, heading, people, size)
      model.pose(p, t)
    },
  }
}
