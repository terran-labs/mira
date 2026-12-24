import { color, joint, mix, sides, smooth, type Coat } from '../../worldFauna/sculpt'
import type { Group } from 'three/webgpu'
import { part, sculpt, Skin, type Tier } from './parts'
import type { TumblerBuilder, TumblerPose } from './types'

const { cos, sin, PI, min, max, abs } = Math
const radius = .25, spine = .135, arc = PI / 4
const ochre = color(0xc65d32), clay = color(0x76312a), sand = color(0xffcd85)
const velvet = color(0x493032), cream = color(0xf8dab2), patina = color(0x43847f)

// Each shield is a half hoop of the closed ball's radius, wider and taller than the animal it
// covers, so on a standing tumbler seen from the front the shields floated off its back like a
// hoop with a gap, and at the far level, where they have no lips, showed as loose lines beside
// it. Standing, each shrinks about its own centre to this share of the ball's radius: the
// belly's width under it and a little clearance, rear shield first. The two over the head stay
// looser so they never touch the face. Rolled up they are the ball's radius again.
const standHug = [.57, .71, .79, .83, .83, .79, .74, .68]
/** Curl at which the face is fully drawn back under the shields: sooner than it shrinks, so the nose never pokes through a closing shield. */
const FACE_TUCKED = .6

// A saddle in the open back is a meridian of the closed ball. The
// overlapping lips follow the same radius instead of jutting out as spikes.
function saddle(tier: Tier, index: number) {
  const skin = new Skin()
  const crown = index % 2 ? ochre : color(0xb65330)
  if (tier === 2) {
    // Closed plates meet at exactly one eighth of a turn. A separate row of
    // faces keeps the rim intact instead of crossing the next plate's lip.
    const far = (u: number, v: number, band: boolean): [number, number, number, ReturnType<typeof color>] => {
      const longitude = (u - .5) * arc, latitude = (v - .5) * 3.09
      const dome = sin(PI * u), r = radius - .006 * (1 - dome)
      const ring = r * cos(latitude)
      const tint = band ? mix(sand, patina, .76 * smooth(abs(v - .5), .17, .47))
        : mix(clay, crown, .52 + .48 * dome)
      return [ring * sin(longitude), ring * cos(longitude) - spine, r * sin(latitude), tint]
    }
    skin.patch(1, 4, true, (u, v) => far(.15 * u, v, true))
    skin.patch(2, 4, true, (u, v) => far(.15 + .85 * u, v, false))
    return skin.finish()
  }
  const rows = tier ? 4 : 8, columns = tier ? 9 : 18
  const scallop = (v: number) => .5 + .5 * cos(v * 6 * PI)
  const sample = (u: number, v: number, inside: number): [number, number, number, ReturnType<typeof color>] => {
    const longitude = (u - .5) * .91 + .038 * scallop(v)
    const latitude = (v - .5) * 3.09
    const tile = scallop(v)
    const dome = sin(PI * u)
    const r = radius - .009 * (1 - dome) - .006 * (1 - tile) - inside
    const ring = r * cos(latitude)
    const honey = mix(clay, crown, dome * .55 + tile * .4)
    const stripe = smooth(1 - u, .69, .95)
    const rim = mix(sand, patina, .87 * smooth(abs(v - .5), .14, .28))
    const tint = mix(honey, rim, stripe * (.52 + .46 * tile))
    if (inside) tint.multiplyScalar(.44)
    return [ring * sin(longitude), ring * cos(longitude) - spine, r * sin(latitude), tint]
  }
  skin.patch(rows, columns, true, (u, v) => sample(u, v, 0))
  // Round the exposed rear lip over a darker return.
  skin.patch(tier ? 1 : 2, columns, true, (u, v) => sample(.055 * (1 - u) ** 2, v, .017 * (1 - u)))
  skin.patch(1, columns, true, (u, v) => sample(1 - .08 * u, v, .018 * u))
  return skin.finish()
}

function paw(ctx: Coat, parent: Group, side: number, fore: boolean) {
  const hip = joint(parent, fore ? 'Forepaw' : 'Hind paw', fore ? .189 : -.172, -.061, side * .121)
  sculpt(ctx, hip, 'Soft pads', (s, tier) => {
    const profile = [[0, .034, 0, .044], [-.018, -.025, 0, .059],
      [-.038, -.096, 0, .037], [-.013, -.145, 0, .044],
      [.03, -.159, 0, .04, .058], [.084, -.163, 0, .023, .043]]
    s.loft(tier === 2 ? [profile[0], profile[2], profile[5]] : profile,
      (_, top, _edge, t) => mix(velvet, ochre, smooth(t, .55, .95) * (.78 + .16 * top)),
      { rings: [9, 5, 4][tier], steps: tier ? 1 : 2 })
    if (tier) return
    for (const toe of [-1, 0, 1]) {
      s.oval([.078, -.164, .033 * toe], [.029, .022, .021], 0xe29c60, 0, 4)
    }
  })
  return (p: TumblerPose, stand: number) => {
    const c = p.curl
    const phase = p.stride + (side === (fore ? 1 : -1) ? PI : 0)
    const walk = p.trot * (1 - stand) * (1 - c)
    hip.position.y = -.061 + .034 * max(0, sin(phase)) * walk + .05 * c
    hip.position.x = (fore ? .189 : -.172) * (1 - c) + .064 * cos(phase) * walk
    hip.rotation.z = .18 * cos(phase) * walk - (fore ? stand * .84 : 0)
    hip.scale.setScalar(1 - .9 * smooth(c, 0, .64))
  }
}

export const rustTumbler: TumblerBuilder = (ctx, root) => {
  const wheel = joint(root, 'Rust tumbler', 0, .26)
  const body = joint(wheel, 'Breast')
  const belly = sculpt(ctx, body, 'Velvet belly', (s, tier) => {
    const profile = [[-.396, 0, 0, .036, .042], [-.309, -.004, 0, .111, .151],
      [-.174, 0, 0, .158, .188], [0, .009, 0, .169, .195], [.173, .002, 0, .157, .184],
      [.305, -.01, 0, .127, .139], [.375, -.015, 0, .064, .072]]
    s.loft(tier === 2 ? [profile[0], profile[1], profile[3], profile[5], profile[6]] : profile,
      (_, top, flank) => mix(cream, velvet, smooth(top + .1 * cos(13 * flank), -.75, .02)),
      { rings: [13, 8, 4][tier], steps: tier ? 1 : 2 })
  })
  const bands = Array.from({ length: 8 }, (_, i) =>
    part(ctx, body, 'Rolling shield ' + i, tier => saddle(tier, i)))
  const face = joint(body, 'Head')
  const nose = joint(face, 'Nose', .192, -.039)
  sculpt(ctx, face, 'Mask and cheeks', (s, tier) => {
    const profile = [[-.085, 0, 0, .064], [-.033, .003, 0, .109, .127],
      [.045, .008, 0, .121, .13], [.109, -.006, 0, .098, .106],
      [.154, -.024, 0, .058, .073], [.183, -.04, 0, .034, .047]]
    s.loft(tier === 2 ? [profile[0], profile[2], profile[3], profile[5]] : profile,
      (p, top, flank) => {
        const cap = smooth(top, .22, .78)
        const cheek = mix(cream, velvet, smooth(abs(flank), .61, .98) * (1 - smooth(p.x, .1, .157)))
        return mix(mix(cheek, ochre, cap), velvet, smooth(p.x, .159, .184))
      }, { rings: [14, 7, 4][tier], steps: tier ? 1 : 2 })
    if (tier === 2) return
    if (!tier) s.oval([.178, -.037, 0], [.014, .023, .043], 0x372028, 0, 6)
    for (const side of sides) {
      s.oval([.006, .074, side * .106], [.037, .046, .033], 0xbc633a, .31, tier ? 4 : 7)
      if (!tier) s.oval([.013, .08, side * .127], [.019, .027, .014], 0xf3ac76, .33, 5)
    }
  })
  const eyes = joint(face, 'Blink', .104, .027)
  sculpt(ctx, eyes, 'Amber eyes', (s, tier) => {
    for (const side of sides) {
      const z = .093 * side
      s.loft([[-.028, 0, z, .011], [.001, 0, z, .035], [.033, 0, z, .012]],
        (_, top) => mix(color(0x170f20), color(0x995434), max(0, -top) * .65),
        { rings: [10, 6, 3][tier], steps: tier ? 1 : 3 })
      if (tier === 2) continue
      s.oval([.024, .014, z + side * .015], [.008, .009, .008], 0xfffbea, 0, tier ? 4 : 6)
      if (!tier) s.oval([.018, -.008, z + side * .024], [.004, .004, .004], 0xffb855, 0, 4)
    }
  }, true)
  const tail = joint(body, 'Tail brace')
  sculpt(ctx, tail, 'Rounded tail scales', (s, tier) => {
    const profile = [[-.257, .004, 0, .014, .029], [-.216, .02, 0, .039, .049],
      [-.134, .014, 0, .048, .065], [-.072, 0, 0, .065, .077], [.04, .004, 0, .082, .103]]
    s.loft(tier === 2 ? [profile[0], profile[2], profile[4]] : profile,
      (_, top, _side, t) => mix(clay, sand, .15 + .42 * cos(PI * 4 * t) ** 4 + .13 * top),
      { rings: [10, 6, 4][tier], steps: tier ? 1 : 2 })
  })
  const paws = sides.flatMap(side => [paw(ctx, body, side, true), paw(ctx, wheel, side, false)])
  return {
    radius, length: 1.08, nose,
    pose(p) {
      const c = p.curl, open = 1 - c, stand = p.stand * open
      const pitch = stand * 1.04
      const turn = .127 + (arc - .127) * c
      const bend = spine * arc / turn
      const rise = .1 + .035 * c
      // The leading and trailing shields swing through the lowest point
      // before they meet. Lift the hub just enough to clear the sand.
      const low = rise - bend + (bend - spine) * cos(turn * 3.5) +
        radius * min(0, cos(min(PI, turn * 3.5 + .5)))
      wheel.position.y = max(.26 - .01 * c, -low)
      // A completed turn must not unwind through the opening animation.
      wheel.rotation.z = -Math.atan2(sin(p.roll), cos(p.roll)) * smooth(c, .98, 1)
      body.rotation.z = pitch
      body.position.set(.225 * (cos(pitch) - 1) - .071 * sin(pitch),
        .225 * sin(pitch) + .071 * (cos(pitch) - 1), 0)
      for (let i = 0; i < bands.length; i++) {
        const angle = (i - 3.5) * turn
        // The hoop's centre sits `spine` under its anchor: hold it still while the hoop shrinks.
        const hug = 1 - stand * (1 - standHug[i])
        bands[i].position.set(bend * sin(angle), rise + bend * (cos(angle) - 1) + spine * (hug - 1), 0)
        bands[i].rotation.z = -angle
        bands[i].scale.set(1, hug, hug)
      }
      belly.scale.set(1 - .48 * c, 1 + .15 * c, 1 + .095 * c)
      const hide = smooth(c, 0, .79)
      face.position.set(.378 * (1 - smooth(c, 0, FACE_TUCKED)), -.026 + .016 * stand, 0)
      face.scale.setScalar(1 - .85 * hide)
      face.rotation.set(0, -p.yaw * open, p.pitch * open - .84 * pitch, 'ZYX')
      eyes.scale.y = 1 - .96 * p.blink
      tail.position.set(-.302 * open, -.044, 0)
      tail.rotation.z = .5 * open - pitch + .02 * stand
      tail.scale.setScalar(1 - .85 * hide)
      for (const posePaw of paws) posePaw(p, stand)
    },
  }
}
