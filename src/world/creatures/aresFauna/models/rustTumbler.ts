import * as T from 'three/webgpu'
import { color, joint, mix, Sculpt, sides, smooth, type Coat, type Socket } from '../../worldFauna/sculpt'
import { fixed, restOf, strand } from '../../worldFauna/skin'
import { Skin, surfaces, type Tier } from './parts'
import type { SliceStep } from '../../../../core/sliced'
import type { TumblerModel, TumblerPose } from './types'

const { cos, sin, PI, min, max, abs } = Math
const V = T.Vector3
const radius = .25, arc = PI / 4, step = .1, spine = step / (2 * sin(arc / 2))
const ochre = color(0xc76237), clay = color(0x8a4135), sand = color(0xf2ae69)
const velvet = color(0x673839), cream = color(0xffdfb5), patina = color(0x45837a)
const ink = color(0x271823)
const station = (i: number) => step * (i - 3.5)

// Start with the exact rolling sphere. Undo the two neighbouring vertebrae's
// blended turn at each point to find its place on the uncurled back.
// Neighbouring saddles share the same boundary and bone weights. The
// rounded lip rises just inside that boundary, above a shallow groove.
function* shell(ctx: Coat, root: T.Group, back: T.Group[]) {
  const plates = (tier: Tier) => {
    const skin = new Skin(), slots: number[] = [], weights: number[] = []
    const columns = tier === 2 ? 3 : tier ? 8 : ctx.mobile ? 12 : 16
    // Station relative to this bone, outside radius, amount of honey at the lip.
    const profile = tier === 2 ? [[-.5, .244, .7], [0, .25, 0], [.5, .244, .14]]
      : tier ? [[-.5, .243, .5], [-.39, .25, .68], [-.06, .249, .06], [.32, .247, 0], [.5, .243, 0]]
      : [[-.5, .243, .36], [-.477, .248, .85], [-.44, .25, 1], [-.38, .25, .61],
        [-.23, .25, .08], [.025, .249, 0], [.24, .248, .06], [.39, .246, 0], [.5, .243, 0]]
    const half = arc * .5, h = sin(half), k = cos(half)
    for (let i = 0; i < back.length; i++) {
      skin.patch(profile.length - 1, columns, true, (_u, v, row) => {
        const [along, r, honey] = profile[row]
        const latitude = tier === 2 && v > 0 && v < 1 ? Math.sign(v - .5) * .32 : (v - .5) * PI
        const tile = .5 + .5 * cos(6 * latitude)
        const end = i === 0 && along < 0 || i === 7 && along > 0
        const t = end || tier === 2 ? along : along + .023 * tile * (1 - 4 * along * along)
        const s = i + t
        const a = max(0, min(6, Math.floor(s)))
        const w = max(0, min(1, s - a))
        slots.push(a, a + 1, 0, 0)
        weights.push(1 - w, w, 0, 0)
        const d = (s - a - .5) * arc, b = (2 * w - 1) * h
        // The two ends meet on one meridian. All eight saddles gather
        // to a common point on each side of the closed ball.
        // Round the hood and the tail over the same curve.
        const outer = end ? radius - .001 * smooth(abs(t), .21, .5) : r
        const size = .246 + (outer - .246 - .003 * (1 - tile)) * cos(latitude)
        const rho = size * cos(latitude), z = size * sin(latitude)
        const dx = rho * sin(d) - (2 * w - 1) * (spine * h - step * .5 * k)
        const dy = rho * cos(d) - spine * k - step * .5 * h
        const x = station(a + .5) + (k * dx - b * dy) / (k * k + b * b)
        const y = (b * dx + k * dy) / (k * k + b * b)
        const crown = mix(clay, ochre, .37 + .45 * tile + .12 * sin(i * 3.7) - .43 * smooth(along, .18, .54))
        const rim = mix(sand, patina, .87 * smooth(abs(latitude), .45, .99))
        return [x, y, z, mix(crown, rim, honey * (.68 + .32 * tile))]
      })
    }
    // Fan each skirt inward to its vertebra. Adjacent fans meet on
    // the same weighted edge, even with the plates fully spread.
    const stride = columns + 1, plate = stride * profile.length
    const rim = plate * back.length
    for (let i = 0; i < back.length; i++) {
      const centre = skin.vertex(station(i), 0, 0, cream)
      slots.push(i, 0, 0, 0)
      weights.push(1, 0, 0, 0)
      const start = i * plate, end = start + plate - stride
      for (let j = start; j < end; j += stride) {
        skin.triangle(j, j + stride, centre)
        skin.triangle(j + columns + stride, j + columns, centre)
      }
      if (i) {
        skin.triangle(start, centre, centre - 1)
        skin.triangle(start + columns, centre - 1, centre)
      }
      if (i === 0 || i === back.length - 1) for (let j = 0; j < columns; j++) {
        if (i === 0) skin.triangle(j + 1, j, centre)
        else skin.triangle(end + j, end + j + 1, centre)
      }
    }
    const geometry = skin.finish()
    const normal = geometry.attributes.normal
    for (let j = 0; j < rim; j += stride) {
      normal.setXYZ(j, 0, 0, -1)
      normal.setXYZ(j + columns, 0, 0, 1)
    }
    geometry.setAttribute('skinIndex', new T.Uint16BufferAttribute(slots, 4))
    geometry.setAttribute('skinWeight', new T.Float32BufferAttribute(weights, 4))
    return geometry
  }
  if (ctx.batch) ctx.batch.add(root, false, yield* surfaces(ctx, plates),
    { root, frame: new T.Matrix4(), bones: back, rests: back.map(b => restOf(b, root)) })
  else root.add(new T.Mesh(plates(0), ctx.palette.fur))
}

// Cutting a socket removes faces. Leave the old interior points out of
// the draw and shield fit too, while keeping every pair on the welded rim.
function packTorso(surface: T.BufferGeometry, level: number) {
  // At a distance the shell has straight sides from crown to skirt.
  // Draw the flanks and both copies of each socket rim inside that chord.
  if (level === 2) {
    const p = surface.attributes.position
    for (let i = 0; i < p.count; i++) {
      p.setZ(i, p.getZ(i) * (1 - .25 * smooth(p.getY(i), -.099, -.035)))
    }
  }
  const index = surface.index!, map = new Int32Array(surface.attributes.position.count)
  for (let i = 0; i < index.count; i++) map[index.getX(i)] = 1
  let count = 0
  for (let i = 0; i < map.length; i++) map[i] = map[i] ? count++ : -1
  if (count === map.length) return
  for (const [name, attribute] of Object.entries(surface.attributes)) {
    const { array, itemSize } = attribute
    for (let i = 0; i < map.length; i++) {
      if (map[i] >= 0 && map[i] !== i) array.copyWithin(map[i] * itemSize, i * itemSize, (i + 1) * itemSize)
    }
    surface.setAttribute(name, new T.BufferAttribute(array.subarray(0, count * itemSize), itemSize))
  }
  for (let i = 0; i < index.count; i++) index.setX(i, map[index.getX(i)])
}

function* torso(ctx: Coat, root: T.Group, back: T.Group[]) {
  const legs = sides.flatMap(side => [limb(ctx, root, back[2], -1, side), limb(ctx, root, back[5], 1, side)])
  yield
  const hold = strand(root, back[0], back.slice(1).map((bone, i) => ({
    bone, at: new V(station(i + .5), 0, 0), way: new V(1, 0, 0), soft: .064,
  })))
  const body = new Sculpt(ctx, root, 'Tawny underside', false, hold)
  body.loft([[-.301, .015, 0, .038, .08], [-.245, -.008, 0, .081, .165],
    [-.17, -.011, 0, .095, .183], [-.075, -.013, 0, .099, .188], [.052, -.013, 0, .099, .188],
    [.18, -.011, 0, .094, .182], [.254, .002, 0, .081, .162], [.308, .008, 0, .046, .085]],
  (_, top, flank) => mix(cream, velvet, smooth(top + .06 * cos(8 * flank), -.78, -.08)),
  { rings: 10, nearRings: 16, fixedUp: [0, 1, 0], sockets: legs.map(l => l.socket) })
  for (const leg of legs) {
    const { x, z } = leg.socket.at
    body.over(leg.skin).limb(leg.socket, [
      [x, -.099, z, leg.sign > 0 ? .052 : .059, .046], [x, -.139, z, .049, .043],
      [x, -.074 - upper, z, .039], [x, -.237, z, .036], [x, -.282, z, .029],
      [x, -.304, z, .023], [x + .041, -.311, z, .015, .022],
    ], (_, _top, _side, t) => mix(velvet, ochre, .17 + .45 * t), { rings: 8, nearRings: 9 })
  }
  yield
  yield* body.finishSteps(true, packTorso)
  return legs
}

function head(ctx: Coat, root: T.Group, shoulder: T.Group) {
  const neck = joint(shoulder, 'Nape', -.026, -.027)
  const face = joint(neck, 'Brow', .11)
  const nose = joint(face, 'Nose', .182, -.029)
  const gaze = joint(face, 'Gaze', .072, .012)
  const nape = new Sculpt(ctx, neck, 'Throat', false, strand(root, shoulder, [
    { bone: neck, at: new V(.233, 0, 0), way: new V(1, 0, 0), soft: .05 },
    { bone: face, at: new V(.332, 0, 0), way: new V(1, 0, 0), soft: .043 },
  ]))
  nape.loft([[-.028, 0, 0, .079, .125], [.023, 0, 0, .083, .114], [.079, 0, 0, .074, .094],
    [.135, .003, 0, .05, .066]], (_, top) => mix(cream, clay, smooth(top, -.63, .42)),
  { rings: 8, nearRings: 12 })
  nape.finish(true)
  const skull = new Sculpt(ctx, face, 'Cheeks', false, fixed(root, face))
  skull.loft([[-.045, 0, 0, .042, .059], [-.008, .003, 0, .078, .091],
    [.042, .005, 0, .079, .092], [.079, 0, 0, .068, .079], [.115, -.015, 0, .048, .057],
    [.155, -.024, 0, .035, .041], [.174, -.028, 0, .024, .031]],
  (p, top, flank) => {
    const mask = smooth(abs(flank), .6, .96) * (1 - smooth(p.x, .065, .133))
    const cheek = mix(cream, velvet, mask * smooth(top, -.62, .14))
    return mix(mix(cheek, ochre, smooth(top, .28, .8)), ink, smooth(p.x, .15, .174))
  }, { rings: 11, nearRings: 16 })
  const eyes = new Sculpt(ctx, gaze, 'Lidded eyes', true, fixed(root, gaze))
  for (const side of sides) {
    skull.oval([.003, .049, side * .074], [.024, .031, .022], 0xb95935, .42, 7, true)
    skull.oval([.011, .056, side * .086], [.013, .017, .011], 0xffb376, .48, 5, 'only')
    skull.loft([[.045, .015, side * .085, .003], [.068, .032, side * .081, .007],
      [.094, .018, side * .069, .004]], clay, { rings: 6, steps: 2, near: 'only' })
    eyes.oval([0, 0, side * .076], [.023, .022, .016], 0x231423, 0, 8, true)
    eyes.oval([.009, .008, side * .088], [.004, .004, .004], 0xfff4d4, 0, 5, 'only')
  }
  skull.oval([.169, -.024, 0], [.017, .019, .032], 0x34212a, -.16, 8, true)
  skull.finish(true)
  eyes.finish(true)
  return { nose, neck, face, gaze }
}

function tailFan(ctx: Coat, root: T.Group, rump: T.Group) {
  const tail = joint(rump, 'Tail brace', -.061, -.018)
  const brush = new Sculpt(ctx, tail, 'Tail rings', false, strand(root, rump, [
    { bone: tail, at: new V(-.312, 0, 0), way: new V(-1, 0, 0), soft: .054 },
  ]))
  brush.loft([[-.208, 0, 0, .012, .019], [-.173, 0, 0, .029, .035], [-.111, .008, 0, .042, .045],
    [-.042, .007, 0, .055, .068], [.041, 0, 0, .056, .088], [.076, 0, 0, .028, .052]],
  (_, top, _side, t) => mix(clay, sand, .17 + .32 * cos(PI * 5 * t) ** 6 + .14 * top),
  { rings: 8, nearRings: 11 })
  brush.finish(true)
  return tail
}

const upper = .112, lower = .11, ankle = .031
function limb(ctx: Coat, root: T.Group, spineBone: T.Group, sign: number, side: number) {
  const fore = sign > 0
  const hip = joint(spineBone, fore ? 'Shoulder' : 'Hip', .03 * sign, -.074, side * .124)
  const knee = joint(hip, fore ? 'Elbow' : 'Knee', 0, -upper)
  const wrist = joint(knee, fore ? 'Wrist' : 'Ankle', 0, -lower)
  const down = new V(0, -1, 0)
  const socket: Socket = {
    at: new V(.18 * sign, -.077, side * .124), way: new V(0, -1, side * .23), along: .064, across: .067,
  }
  const skin = strand(root, spineBone, [
    { bone: hip, at: new V(0, -.069, 0), way: down, soft: .042 },
    { bone: knee, at: new V(0, -.074 - upper, 0), way: down, soft: .039 },
    { bone: wrist, at: new V(0, -.074 - upper - lower, 0), way: down, soft: .026 },
  ])
  const foot = new Sculpt(ctx, wrist, fore ? 'Folded fingers' : 'Pads', false, fixed(root, wrist))
  foot.loft([[-.03, -.001, 0, .014, .018], [-.012, -.003, 0, .027, .031],
    [.025, -.008, 0, .023, .038], [.056, -.011, 0, .012, .029]],
  (_, top, _side, t) => mix(velvet, sand, .34 + .21 * top + .21 * t),
  { rings: 8, nearRings: 9, near: true })
  for (const toe of [-1, 0, 1]) {
    const z = toe * .02
    foot.loft([[.033, -.005, z, .011], [.052, -.008, z, .012], [.063, -.017, z, .005]],
      0xffce8d, { rings: 5, steps: 1, near: 'only' })
  }
  foot.finish(true)
  return { hip, knee, wrist, sign, side, socket, skin }
}

export function* rustTumbler(ctx: Coat, root: T.Group): Generator<SliceStep, TumblerModel> {
  const wheel = joint(root, 'Rolling centre', 0, radius)
  const body = joint(wheel, 'Breast', 0, -radius)
  const back = Array.from({ length: 8 }, (_, i) => joint(body, 'Saddle ' + i, station(i)))
  yield* shell(ctx, root, back)
  const feet = yield* torso(ctx, root, back)
  yield
  const { nose, neck, face, gaze } = head(ctx, root, back[6])
  const tail = tailFan(ctx, root, back[1])
  return {
    radius, length: 1.08, nose,
    pose(p: TumblerPose) {
      const c = p.curl, stand = p.stand * (1 - c), tilt = .97 * stand
      // The route finishes on whole turns. The shell rolls about the
      // centre of the ball, then the hind feet unfold below the hips.
      wheel.rotation.z = -Math.atan2(sin(p.roll), cos(p.roll)) * smooth(c, .98, 1)
      const lounge = (p.lounge ?? 0) * (1 - c)
      const turn = .164 + (arc - .164) * c - .055 * lounge
      const bend = step / (2 * sin(turn * .5))
      // The feet bear the weight until the outer plates land. From
      // there the height follows the lower of the two rounded edges.
      const floor = bend - (bend - spine) * cos(turn * 3.5) - radius * cos(turn * 3.5 + arc / 2)
      const apex = max(floor, .324 + .014 * stand - .052 * lounge)
      for (let i = 0; i < back.length; i++) {
        const a = (i - 3.5) * turn
        back[i].position.set(bend * sin(a), apex - bend * (1 - cos(a)), 0)
        back[i].rotation.z = -a
      }
      const tuck = smooth(c, .035, .36)
      // Give the elbows room to straighten after the plates take the load.
      const gather = smooth(c, .605, .92)
      const fold = smooth(c, .17, .47)
      back[7].rotation.z += .095 * (1 - tuck) * (1 - stand)
      const pelvis = back[2]
      const hx = pelvis.position.x - .03 * cos(1.5 * turn) + .074 * sin(1.5 * turn)
      const hy = pelvis.position.y - .03 * sin(1.5 * turn) - .074 * cos(1.5 * turn)
      body.rotation.z = tilt
      body.position.set(hx * (1 - cos(tilt)) + hy * sin(tilt), hy * (1 - cos(tilt)) - hx * sin(tilt) - radius, 0)
      // Draw the nape back before the chin comes under. The skull
      // passes between the hands while the feet are still planted.
      const nest = smooth(c, .44, .94)
      // The last fold brings the brow and tail inside the flatter
      // chords of the distant shell before the ball starts rolling.
      const close = smooth(c, .83, .98)
      neck.position.set(.041 - .123 * tuck + .036 * nest, -.053 + .065 * tuck - .023 * nest - .017 * close, 0)
      neck.rotation.z = .18 - .02 * tuck - .22 * stand
      const angle = -.2 - 2.28 * fold + p.pitch * (1 - tuck)
      face.rotation.set(0, -p.yaw * (1 - tuck), angle - tilt + 2.5 * turn - neck.rotation.z, 'ZYX')
      gaze.position.x = .072 - .019 * p.blink
      gaze.scale.set(1, 1 - .98 * p.blink, 1 - .19 * p.blink)
      tail.position.set(-.096 + .17 * tuck, -.018 + .052 * tuck - .017 * close, 0)
      tail.rotation.z = .035 - 1.07 * stand - .135 * tuck
      // After the feet lift, fold the elbows and knees together under
      // the shell. Even the distant plates must cover the outsides.
      const hipWidth = .124 - .056 * close
      for (const { hip, knee, wrist, sign, side } of feet) {
        hip.position.z = side * hipWidth
        const arm = sign > 0 ? stand : 0
        // During stance, pay out exactly the ground covered by the
        // route's 42 cm stride. Only the airborne paw catches up.
        const cycle = p.stride / (2 * PI) + (side === sign ? .5 : 0)
        const phase = cycle - Math.floor(cycle)
        const swing = p.trot * (1 - stand) * (1 - c)
        const x = .42 * (.25 - phase + smooth(phase, .5, 1)) * swing + sign * .085 * lounge
        const drop = hy - ankle - .041 * sin(PI * max(0, phase * 2 - 1)) ** 2 * swing
        const reach = Math.hypot(x, drop)
        const a = Math.atan2(x, drop) - sign * Math.acos(min(1, (reach * reach + upper * upper - lower * lower) / (2 * upper * reach)))
        const b = a + sign * Math.acos(max(-1, min(1, (reach * reach - upper * upper - lower * lower) / (2 * upper * lower))))
        const shoulder = a * (1 - gather) + .64 * sign * gather + .6 * arm
        const shin = b * (1 - gather) - 1.04 * sign * gather + .82 * arm
        hip.rotation.z = shoulder - tilt + sign * 1.5 * turn
        knee.rotation.z = shin - shoulder
        wrist.rotation.z = 1.65 * gather - .52 * arm - shin
      }
    },
  }
}
