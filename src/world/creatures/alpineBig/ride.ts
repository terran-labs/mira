import { creaturePose, newCreaturePose, type CreatureGround } from '../pose'
import type { ValleyPlan } from './plan'
import type { Frame } from './pose'

/**
 * A cub on his mother's back (#1148). He used to walk up a smooth hump laid over her, steeper than a trunk can tilt, with
 * paws above his own shoulders. Now he walks up behind her on the ground and hops: paws gathered, forepaws down first. He
 * stands a moment, lies down along her with a paw on each flank, and slides off tail first, hand under hand down her rump.
 * He ends in the prints he left, so his round knows nothing of it. A function of the room's clock like everything else.
 */

/** How far behind her middle he stands before and after, metres. Then seconds: how long he waits there, and from then until he lies on her, slides, and is back. */
export const RIDE = { from: 1.25, waits: .3, lies: 3.4, slides: 7.1, takes: 9.75 } as const

/** Her trunk turns about the height of her hips. */
const PIVOT = .67
/** Her coat from the root of her tail to her shoulders: metres along her, the middle of the trunk there, and its half height and half width (models/bear.ts). */
const COAT = [
  [-.662, .69, .067, .076], [-.645, .689, .13, .134], [-.622, .686, .18, .18], [-.577, .681, .235, .222], [-.52, .678, .282, .25],
  [-.454, .678, .313, .263], [-.369, .679, .325, .27], [-.249, .667, .334, .277], [-.06, .651, .331, .267], [.105, .651, .329, .251],
  [.269, .67, .325, .249], [.407, .672, .29, .223],
] as const

/**
 * The middle of his trunk: seconds, metres along her, metres up, degrees nose up. The hop falls as a thing falls. From the lie
 * he goes back over her rump on a circle and down the line that leaves it, until his hind paws find the ground.
 */
const TRUNK = [
  [0, -1.25, .328, 0], [.35, -1.29, .262, 6], [.55, -1.3, .25, 12], [.7, -1.17, .4, 38], [.86, -.9, .945, 36], [1.01, -.635, 1.27, 22], [1.155, -.378, 1.38, 5],
  [1.3, -.12, 1.285, -5], [1.42, -.1, 1.245, -3], [1.8, -.1, 1.313, 0], [2.6, -.1, 1.313, 0], [3.4, -.1, 1.166, 0], [7.1, -.1, 1.166, 0], [7.5, -.234, 1.166, 0],
  [7.725, -.463, 1.157, 11], [7.95, -.707, 1.027, 45], [8.175, -.85, .786, 63], [8.4, -.948, .578, 65], [8.7, -1, .457, 64], [8.85, -1.02, .425, 60],
  [9, -1.07, .445, 50], [9.15, -1.17, .43, 28], [9.3, -1.25, .33, 6], [9.45, -1.25, .285, -2], [9.75, -1.25, .328, 0],
] as const

const smooth = (f: number) => { const x = Math.min(1, Math.max(0, f)); return x * x * (3 - 2 * x) }
interface Point { x: number; y: number; z: number }
const point = (): Point => ({ x: 0, y: 0, z: 0 })
function mix(a: Point, b: Point, f: number, out: Point): Point {
  out.x = a.x + (b.x - a.x) * f; out.y = a.y + (b.y - a.y) * f; out.z = a.z + (b.z - a.z) * f
  return out
}

/** Column `c` of `TRUNK` at second `r`: through every key, no further than its neighbours, and never with a kink. */
function trunkAt(r: number, c: 1 | 2 | 3): number {
  let k = 1
  while (k < TRUNK.length - 1 && r > TRUNK[k][0]) k++
  const slope = (i: number) => (TRUNK[i][c] - TRUNK[i - 1][c]) / (TRUNK[i][0] - TRUNK[i - 1][0])
  const bend = (i: number) => {
    if (i <= 0 || i >= TRUNK.length - 1) return 0
    const a = slope(i), b = slope(i + 1)
    return a * b > 0 ? 2 * a * b / (a + b) : 0
  }
  const long = TRUNK[k][0] - TRUNK[k - 1][0], f = Math.min(1, Math.max(0, (r - TRUNK[k - 1][0]) / long)), g = 1 - f
  return TRUNK[k - 1][c] * (1 + 2 * f) * g * g + TRUNK[k][c] * f * f * (3 - 2 * f) + long * f * g * (g * bend(k - 1) - f * bend(k))
}

/** How high her coat is over a point of her, standing on level ground. */
function coatAt(along: number, side: number): number {
  let k = 1
  while (k < COAT.length - 1 && along > COAT[k][0]) k++
  const a = COAT[k - 1], b = COAT[k], f = Math.min(1, Math.max(0, (along - a[0]) / (b[0] - a[0])))
  const middle = a[1] + (b[1] - a[1]) * f, high = a[2] + (b[2] - a[2]) * f, wide = a[3] + (b[3] - a[3]) * f
  return middle + high * Math.sqrt(Math.max(.04, 1 - (side / wide) ** 2))
}

/** A trunk as it stands in the world: the point it turns about, its heading, pitch and roll. */
interface Trunk extends Point { hx: number; hz: number; cp: number; sp: number; cr: number; sr: number }
const trunk = (): Trunk => ({ x: 0, y: 0, z: 0, hx: 1, hz: 0, cp: 1, sp: 0, cr: 1, sr: 0 })
function tilt(t: Trunk, hx: number, hz: number, pitch: number, roll: number): void {
  t.hx = hx; t.hz = hz; t.cp = Math.cos(pitch); t.sp = Math.sin(pitch); t.cr = Math.cos(roll); t.sr = Math.sin(roll)
}
/** A way in a trunk's own frame, in the world's; and a point of it. */
function wayOf(t: Trunk, along: number, up: number, side: number, out: Point): Point {
  const px = along * t.cp - up * t.sp, py = along * t.sp + up * t.cp, qz = py * t.sr + side * t.cr
  out.x = px * t.hx - qz * t.hz; out.y = py * t.cr - side * t.sr; out.z = px * t.hz + qz * t.hx
  return out
}
function pointOf(t: Trunk, along: number, up: number, side: number, out: Point): Point {
  wayOf(t, along, up, side, out)
  out.x += t.x; out.y += t.y; out.z += t.z
  return out
}

/** A paw's print: where, and the way out of what it lies on. None on the ground, whose slope the rig feels itself. */
interface Print { at: Point; face?: Point }
const print = (): Required<Print> => ({ at: point(), face: point() })

const mother = newCreaturePose(4), her = trunk(), him = trunk()
const onLand = point(), onHer = point(), carried = point(), held = point()
const stood = print(), flank = print(), grip = print(), rump = print(), drag = print(), start: Print = { at: point() }, below: Print = { at: point() }

/** A print on her coat. */
function onCoat(along: number, side: number, out: Required<Print>): void {
  pointOf(her, along, coatAt(along, side) - PIVOT, side, out.at)
  coatFace(her, along, side, out.face)
}

function coatFace(frame: Trunk, along: number, side: number, face: Point): void {
  const d = .012
  const a = (coatAt(along + d, side) - coatAt(along - d, side)) / (2 * d), s = (coatAt(along, side + d) - coatAt(along, side - d)) / (2 * d)
  const long = Math.sqrt(1 + a * a + s * s)
  wayOf(frame, -a / long, 1 / long, -s / long, face)
}

/**
 * Pose a cub `r` seconds into his ride. `out.body` is as his round has him, standing behind her: it is where the ride begins
 * and ends. `t` is the room's clock, for where she stands.
 */
export function rideMother(plan: ValleyPlan, t: number, r: number, land: CreatureGround, scale: number, out: Frame): void {
  if (!(r > 0 && r < RIDE.takes)) return
  creaturePose(plan.plan, plan.bears, 0, t, land, mother)
  tilt(her, mother.hx, mother.hz, mother.pitch, mother.roll)
  her.x = mother.x; her.y = mother.y + PIVOT; her.z = mother.z
  const { body } = out, hips = PIVOT * scale
  // On her he goes by her trunk, which leans with the slope she stands on. Off her, by the ground under him.
  const on = r < 5 ? smooth((r - .72) / .58) : 1 - smooth((r - 8) / .7)
  const along = trunkAt(r, 1), up = trunkAt(r, 2) + .005 * Math.sin(2.1 * r) * smooth((r - 3.6) / .8) * smooth(7 - r)
  const ahead = along + RIDE.from
  // On the ground the keys give the change from his standing height.
  onLand.x = body.x + ahead * body.hx; onLand.y = body.y + hips + (up - TRUNK[0][2]); onLand.z = body.z + ahead * body.hz
  mix(onLand, pointOf(her, along, up - PIVOT, 0, onHer), on, him)
  // He wriggles as he goes over the edge.
  const wriggle = .1 * Math.sin(11 * r) * smooth((r - 7.2) / .3) * smooth((8.6 - r) / .4)
  const pitch = body.pitch + (mother.pitch - body.pitch) * on + trunkAt(r, 3) * Math.PI / 180
  const roll = body.roll + (mother.roll - body.roll) * on + wriggle
  tilt(him, body.hx, body.hz, pitch, roll)

  for (let i = 0; i < 4; i++) {
    const foot = body.feet[i], fore = i < 2, side = i % 2 ? -1 : 1, face = out.faces[i]
    start.at.x = foot.x; start.at.y = foot.y; start.at.z = foot.z
    const plant = (p: Print) => {
      foot.x = p.at.x; foot.y = p.at.y; foot.z = p.at.z; foot.stance = 1; foot.swing = foot.lift = 0
      foot.face = p.face && Object.assign(face, p.face)
    }
    // From one print to the next, `w` of the way. `carry` is where he holds the paw meanwhile, in his own trunk's frame. A
    // short step has none and is only lifted, away from what it stood on.
    const step = (from: Print, to: Print, w: number, carry?: readonly [number, number, number], hop = false) => {
      if (carry) {
        // During the hop the rear pads leave before the rising trunk
        // straightens the leg. Gather early, then open onto the coat.
        const fold = hop ? .31 : .45, reach = hop ? .61 : .5
        mix(from.at, pointOf(him, carry[0], carry[1], side * carry[2], carried), smooth(w / fold), held)
        mix(held, to.at, smooth((w - reach) / (1 - reach)), held)
      } else {
        mix(from.at, to.at, smooth(w), held)
        const off = .045 * Math.sin(Math.PI * w), way = to.face ?? from.face
        held.x += off * (way?.x ?? 0); held.y += off * (way?.y ?? 1); held.z += off * (way?.z ?? 0)
      }
      foot.x = held.x; foot.y = held.y; foot.z = held.z; foot.stance = 0; foot.swing = w
      foot.lift = .045 * Math.sin(Math.PI * w)
      const lies = w < .5 ? from.face : to.face
      foot.face = lies && Object.assign(face, lies)
    }
    /** `w` of a step between two moments. */
    const between = (a: number, b: number) => (r - a) / (b - a)

    const leaves = fore ? .58 : .64, lands = fore ? 1.24 : 1.31, down = 2.6 + .16 * [0, 2, 3, 1][i]
    if (r < leaves) { plant(start); continue }
    onCoat(-.1 + (fore ? .195 : -.202), side * .094, stood)
    if (r < lands) { step(start, stood, between(leaves, lands), fore ? [.15, -.18, .093] : [-.155, -.213, .09], true); continue }
    if (r < down) { plant(stood); continue }
    const reach = fore ? .15 : -.2, x = -.1 + reach, z = side * .2
    if (r < RIDE.slides) {
      onCoat(x, z, flank)
      if (r < down + .3) step(stood, flank, between(down, down + .3))
      else plant(flank)
      continue
    }
    // Each paw keeps the slope of its own print as he starts to slide.
    pointOf(him, reach, coatAt(x, z) - 1.166, z, drag.at)
    coatFace(him, x, z, drag.face)
    if (r < (fore ? 7.72 : 7.6)) { plant(drag); foot.stance = 0; continue }
    if (fore) {
      onCoat(-.47, side * .13, grip)
      if (r < 7.95) { step(drag, grip, between(7.72, 7.95)); continue }
      if (r < 8.12) { plant(grip); continue }
      onCoat(-.648, side * .1, rump)
      if (r < 8.36) { step(grip, rump, between(8.12, 8.36)); continue }
      if (r < 8.93) {
        plant(rump)
        // Weight transfers to the hind pads as they land. The forepaws
        // brush off the rump before they fold under the chest.
        if (r >= 8.7) foot.stance = 0
        continue
      }
      if (r < 9.29) { step(rump, start, between(8.93, 9.29), [.17, -.2, .08]); continue }
    } else {
      // Straight under him where he comes down.
      below.at.x = mother.x - 1.01 * mother.hx - side * .1 * mother.hz; below.at.z = mother.z - 1.01 * mother.hz + side * .1 * mother.hx
      below.at.y = land(below.at.x, below.at.z)
      if (r < 8.7) { step(drag, below, between(7.6, 8.7), [-.4, -.17, .11]); continue }
      if (r < 9.02) { plant(below); continue }
      if (r < 9.31) { step(below, start, between(9.02, 9.31), [-.18, -.22, .09]); continue }
    }
    plant(start)
  }
  body.x = him.x; body.y = him.y - hips; body.z = him.z; body.pitch = pitch; body.roll = roll
}
