import { drain } from '../../../../core/sliced'
/** The walking rig supplies four contacts. A second solve hangs the skin
 * from the moving shoulders and haunches and can lift an individual paw. */
import * as THREE from 'three/webgpu'
import { Chain, placeOf } from '../../chain'
import type { LegSpec } from '../../plan'
import { solveLimb, standLeg, type CreatureRig } from '../../rig'
import { groom, type Groom } from '../../worldFauna/groom'
import { fixed, strand, type Hold } from '../../worldFauna/skin'
import { color, joint, mix, sides, smooth, Sculpt, type Coat } from '../../worldFauna/sculpt'

export const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z)
export function at(node: THREE.Object3D, root: THREE.Group) {
  const p = V()
  placeOf(node, root, p)
  return p
}

export function valleySkeleton(root: THREE.Group, specs: readonly LegSpec[], bear: boolean, size: number) {
  const high = specs[0].hipY
  const trunk = joint(root, 'Walking trunk', 0, high)
  const contacts = specs.map((spec) => {
    const leg = { upper: joint(root, 'Hip'), lower: joint(root, 'Knee'), cannon: joint(root, 'Hock'), foot: joint(root, 'Sole') }
    standLeg(leg, spec)
    return leg
  })
  const rig: CreatureRig & { root: THREE.Group } = { root, trunk, legs: contacts, fold: bear ? [.63, .43] : [.89, .54] }
  const pelvis = joint(trunk, 'Pelvis', specs[2].hipX)
  const loin = joint(pelvis, 'Loin', -specs[2].hipX)
  const chest = joint(loin, 'Chest', bear ? .264 : .342)
  const base = joint(chest, 'Neck base', .062, bear ? .041 : .066)
  const middle = joint(base, 'Middle neck', bear ? .119 : .177, bear ? .041 : .209)
  const upper = joint(middle, 'Upper neck', bear ? .105 : .169, bear ? .022 : .223)
  const head = joint(upper, 'Poll', bear ? .092 : .182, bear ? .009 : .186)
  head.scale.setScalar(size)
  const shares = [.41, .33, .26]
  const neck = new Chain([base, middle, upper], head, bear ? [.85, .76, .66] : [1.57, .99, .9], shares)
  const jaw = joint(head, 'Chewing jaw', .047, bear ? -.078 : -.092)
  const eyes = joint(head, 'Eyelids', bear ? .109 : .079, bear ? .019 : .006)
  const gaze = joint(head, 'Gaze', eyes.position.x, eyes.position.y)
  const ears = sides.map(s => joint(head, 'Listening ear', bear ? -.05 : -.062, bear ? .099 : .076, s * (bear ? .106 : .079)))
  const tail = joint(pelvis, 'Tail', bear ? -.244 : -.223, bear ? .033 : .112)
  const tip = joint(tail, 'Tail tip', -.04, bear ? -.05 : -.078)
  const flag = new Chain([tail, tip], joint(tip, 'Brush', -.003, -.045), [.68, .52], [.59, .41])
  const limbs = specs.map((spec, i) => {
    const blade = spec.fore ? joint(chest, 'Shoulder blade', .049, .095, .83 * spec.hipZ) : undefined
    const leg = { upper: joint(root, spec.fore ? 'Upper arm' : 'Thigh', spec.hipX, high, spec.hipZ),
      lower: joint(root, spec.fore ? 'Forearm' : 'Shin'), cannon: joint(root, spec.fore ? 'Wrist' : 'Hock'),
      foot: joint(root, 'Foot') }
    const goal = { at: contacts[i].foot.position.clone(), turn: new THREE.Quaternion(), pole: V(spec.fore ? -1 : 1), walk: 0 }
    solveLimb(leg, root, spec, goal)
    const parent = blade ?? pelvis
    parent.attach(leg.upper)
    leg.upper.attach(leg.lower)
    leg.lower.attach(leg.cannon)
    leg.cannon.attach(leg.foot)
    // The skin at the sole follows the final pad frame, including its slope.
    const pad = joint(leg.foot, bear ? 'Paw' : 'Hoof')
    return { ...leg, blade, pad, goal, rest: blade?.position.clone() }
  })

  const wanted = new THREE.Quaternion(), offset = V()
  function step(i: number, weight: number, target: THREE.Vector3, angle: THREE.Euler, pole: THREE.Vector3, spread = 0, unroll = 0) {
    const spec = specs[i], limb = limbs[i], { at, turn, pole: bend } = limb.goal, foot = contacts[i].foot
    at.copy(foot.position)
    turn.copy(foot.quaternion)
    if (unroll) turn.multiply(wanted.setFromEuler(angle.set(0, 0, unroll)))
    // When a cub folds its wrist level with the shoulder, a purely
    // fore and aft bend would flip the elbow to the other side.
    bend.set(spec.fore ? -1 : 1, 0, spread)
    if (weight) {
      at.lerp(target, weight)
      at.y += .072 * Math.sin(Math.PI * weight)
      turn.slerp(wanted.setFromEuler(angle), weight)
      bend.lerp(pole, weight)
    }
    limb.goal.walk = 1 - weight
    solveLimb(limb, root, spec, limb.goal)
  }
  const hip = V(), ankle = V(), correction = V(), inverse = new THREE.Quaternion()
  // A foot tilted onto a slope has a different ankle position. When the
  // moving shoulder takes it past full extension, let the body take the load.
  function balance(support: (i: number) => number) {
    let sink = 0
    for (let i = 0; i < limbs.length; i++) {
      const load = support(i)
      if (load <= 0) continue
      const { foot } = contacts[i], spec = specs[i]
      placeOf(limbs[i].upper, root, hip)
      ankle.set(0,spec.ankle,0).applyQuaternion(foot.quaternion).add(foot.position)
      const length = spec.upper + spec.lower + spec.cannon - .00021
      const rise = Math.sqrt(Math.max(0, length*length - (hip.x-ankle.x)**2 - (hip.z-ankle.z)**2))
      sink = Math.max(sink, (hip.y - ankle.y - rise)*load)
    }
    if (sink) pelvis.position.add(correction.set(0,-sink,0).applyQuaternion(inverse.copy(trunk.quaternion).invert()))
  }
  // Lean the shoulder over the loaded paw, following the actual stride on turns too.
  function shoulders(load: number, lift: number, reach: number) {
    for (let i = 0; i < 2; i++) {
      const { blade, rest } = limbs[i]
      const swing = load * THREE.MathUtils.clamp((contacts[i].foot.position.x - specs[i].footX) / (bear ? .22 : .35), -1, 1)
      const stretch = i ? 0 : reach
      blade!.position.copy(rest!).add(offset.set(.024 * swing + .038 * stretch, lift + .025 * stretch, 0))
      blade!.rotation.z = .124 * swing + .19 * stretch
    }
  }
  return { rig, high, pelvis, loin, chest, base, middle, upper, head, neck, shares, jaw, eyes, gaze, ears, tail, tip, flag, limbs, step, shoulders, balance }
}

export type ValleyBones = ReturnType<typeof valleySkeleton>

// The same field runs across both sides of a graft. At the inner belly it
// belongs to the spine. Past the first bend it belongs entirely to the leg.
export function pelt(b: ValleyBones, specs: readonly LegSpec[], bear: boolean, bareNeck = false) {
  const { pelvis, loin, chest, base, middle, upper, head, rig: { root } } = b
  const way = V(1), neck = V(1, bear ? .26 : 1.14)
  const back = strand(root, pelvis, [
    { bone: loin, at: at(loin, root).add(V(-.13)), way, soft: .26 },
    { bone: chest, at: at(chest, root).add(V(-.13)), way, soft: .221 },
    { bone: base, at: at(base, root), way: neck, soft: bareNeck ? .266 : .134 },
    { bone: middle, at: at(middle, root), way: neck, soft: bareNeck ? .207 : .128 },
    { bone: upper, at: at(upper, root), way: neck, soft: bareNeck ? .166 : .107 },
    { bone: head, at: at(head, root).add(V(-.02)), way: neck, soft: .081 },
  ])
  const down = V(0, -1)
  const legs = b.limbs.map(({ blade, upper, lower, cannon, pad }, i) => {
    const { hipX, hipY, footX, ankle = 0, fore, hipZ } = specs[i]
    const elbow = at(lower, root), wrist = at(cannon, root)
    const hold = strand(root, back, [
      ...(blade ? [{ bone: blade, at: V(hipX, hipY + .047), way: down, soft: .142 }] : []),
      { bone: upper, at: V(hipX, hipY - .052), way: down, soft: .148 },
      { bone: lower, at: elbow, way: down, soft: bear && fore ? .148 : .12 },
      { bone: cannon, at: wrist, way: down, soft: bear && fore ? .112 : .089 },
      { bone: pad, at: V(footX, ankle + .019), way: down, soft: bear ? .052 : .048 },
    ])
    const x = hipX + (fore ? -.054 : bear ? .005 : .059), s = Math.sign(hipZ)
    const socket = { at: V(x, hipY - (bear ? .161 : .178), s * (bear ? .176 : .167)),
      way: V(0, -.78, s * .63), along: bear ? (fore ? .162 : .202) : (fore ? .153 : .181), across: bear ? .148 : .145 }
    return { hold, socket, elbow, wrist, pad, x }
  })
  const bones = [...new Set(legs.flatMap(l => l.hold.bones))]
  const skin = (own?: typeof legs[number]): Hold => ({
    root, bones,
    weigh(p, amount, shares) {
      const l = own ?? legs[(p.x > 0 ? 0 : 2) + (p.z > 0 ? 0 : 1)]
      const flank = smooth(Math.abs(p.z), .027, .168) * (1 - smooth(Math.abs(p.x - l.x), .04, .319))
      const share = own ? 1 - (1 - flank) * smooth(p.y - l.elbow.y, -.12, .048) : flank
      back.weigh(p, amount * (1 - share), shares)
      l.hold.weigh(p, amount * share, shares)
    },
  })
  return { back: skin(), legs: legs.map(l => ({ ...l, skin: skin(l) })) }
}

/** The lid hangs from the upper arch of a socket cut into the face.
 * Its bone compresses towards the lower rim. The eye beneath stays round. */
export function sockets(b: ValleyBones, bear: boolean, young: boolean) {
  const radius = (bear ? .0195 : .026) * (young ? 1.23 : 1)
  const size = b.head.scale.x, unit = radius * size
  const width = bear ? .112 : .109
  const center = at(b.eyes, b.rig.root)
  return sides.map(side => {
    const way = V(bear ? .55 : .27, .16, side * .85).normalize()
    const axis = V(1, .11).projectOnPlane(way).normalize()
    const up = V().crossVectors(way, axis).multiplyScalar(side)
    return { way, axis, up, radius, unit, side, width, bear, at: center.clone().add(V(0, 0, side * size * width)),
      along: 1.85 * unit, across: (bear ? 1.53 : 1.28) * unit }
  })
}

export function lids(ctx: Coat, body: Sculpt, b: ValleyBones, openings: ReturnType<typeof sockets>, fur: THREE.Color) {
  const { rig: { root }, head, eyes, gaze } = b
  const iris = new Sculpt(ctx, gaze, 'Eyes', true, fixed(root, gaze))
  const dark = color(0x271817)
  for (const socket of openings) {
    const { way, axis, up, radius, unit, side, width } = socket
    const off = V()
    body.over({
      root, bones: [head, eyes],
      weigh(p, amount, shares) {
        off.subVectors(p, socket.at).divideScalar(unit)
        const h = off.dot(up), w = off.dot(axis)
        // Anchor the outer arch to the skull even on the shallower elk lid.
        const pin = socket.bear ? smooth(h*h + w*w, 1.48, 1.95) : smooth(h*h + w*w, .88, 1.27)
        const move = THREE.MathUtils.clamp(h / .94, 0, 1) * (1 - pin)
        shares.set(eyes, amount * move)
        shares.set(head, amount * (1 - move))
      },
    })
    const rim = (d: number, x: number, y: number) => [
      ...socket.at.clone().addScaledVector(way, d * unit).toArray(), x * unit, y * unit,
    ]
    const arch = socket.bear ? [rim(.02, 1.68, 1.41), rim(.39, 1.18, .91), rim(.42, 1.08, .81)]
      : [rim(-.105, 1.61, 1.13), rim(.125, 1.25, .87), rim(.17, 1.09, .74)]
    body.limb(socket, arch,
      (p, h, f, t) => {
        // Recess only the lip. The loft centres must keep advancing or
        // the final section reverses its winding across the opening.
        if (!socket.bear) {
          p.addScaledVector(up, -f * side * unit * .28 * h * h)
          p.addScaledVector(way, -unit * (.19 * h * h + .095 * h))
        }
        if (t === 1) p.addScaledVector(way, (socket.bear ? -.44 : -.23) * unit)
        return mix(fur, dark, smooth(t, 0, .86))
      }, { fixedUp: [axis.x, axis.y, axis.z], rings: 8, nearRings: 12, steps: 1, near: true })
    for (const pupil of [false, true]) {
      const r = radius * (pupil ? .75 : 1)
      const origin = V(0, 0, side * width).addScaledVector(way, (pupil ? .205 : -.237) * radius)
      const rows = [-.99, -.7, 0, .7, .99].map(x => {
        const h = Math.sqrt(1 - x * x) * r
        return [...origin.clone().addScaledVector(axis, x * 1.13 * r).toArray(), .9 * h, (pupil ? .39 : .68) * h]
      })
      iris.loft(rows, pupil ? 0x090707 : 0x42271a, { rings: 7, nearRings: 10, steps: 1,
        near: pupil ? 'only' : true, fixedUp: [up.x, up.y, up.z] })
    }
  }
  iris.finish()
  const r = openings[0].radius, rest = eyes.position.clone()
  return (blink: number, lead: number) => {
    eyes.position.copy(rest)
    eyes.position.x += .49 * r * blink
    eyes.position.y -= 1.01 * r * blink
    eyes.scale.set(1, 1 - .98 * blink, 1 + .178 * blink)
    // The globe withdraws behind the closing lid. Both eyes are in
    // the same frame, so change their separation symmetrically.
    const close = smooth(blink,.55,1)
    gaze.position.x = rest.x - .46 * r * close
    gaze.position.z = -.16 * r * lead * (1 - blink)
    gaze.scale.z = 1 - .82 * r * close / openings[0].width
  }
}

export function tailFur(ctx: Coat, b: ValleyBones, fur: THREE.Color, end: THREE.Color) {
  const { rig: { root }, pelvis, tail, tip } = b
  const flag = new Sculpt(ctx, tail, 'Tail', false, strand(root, pelvis, [
    { bone: tail, at: at(tail, root), way: V(-1, -.4), soft: .047 },
    { bone: tip, at: at(tip, root), way: V(-.5, -1), soft: .056 },
  ]))
  const y = tip.position.y
  flag.loft([[.032, .024, 0, .025], [-.012, -.006, 0, .057], [-.041, y, 0, .041], [-.043, y - .045, 0, .01]],
    (p, h, f, t) => mix(fur, end, t), { rings: 7, nearRings: 10 })
  flag.finish()
}

/** Opening a socket leaves the inside of the old patch unreferenced.
 * Discard those points before sampling the fur or uploading the skin. */
export function finishCoat(ctx: Coat, body: Sculpt, style: Groom) {
  drain(coatSteps(ctx, body, style))
}

export function* coatSteps(ctx: Coat, body: Sculpt, style: Groom,
  pattern?: (surface: THREE.BufferGeometry, level: number) => Generator<void>) {
  const brush = groom(ctx, {
    under(p, uv, n, shade) {
      const wave = Math.sin(21*p.x + 17*p.y + 9*Math.abs(p.z))
      const curl = Math.sin(51*p.x - 32*p.y + 27*Math.abs(p.z) + wave)
      uv.set(-1.8*p.x - 2.2*p.y + 1.7*Math.abs(p.z) + .04*curl,
        4.6*(p.x - .27*p.y + .45*Math.abs(p.z)) + .068*wave)
      shade.multiplyScalar(1 + .058*curl + .032*wave)
    },
    ...style,
  })
  yield* body.finishSteps(true, function* (surface, level) {
    const index = surface.index!, remap = new Int32Array(surface.attributes.position.count)
    for (let i = 0; i < index.count; i++) remap[index.getX(i)] = 1
    let used = 0
    for (let i = 0; i < remap.length; i++) remap[i] = remap[i] ? used++ : -1
    if (used < remap.length) {
      for (const [name, attr] of Object.entries(surface.attributes)) {
        const { array, itemSize } = attr
        for (let i = 0; i < remap.length; i++) if (remap[i] >= 0 && remap[i] !== i)
          array.copyWithin(itemSize*remap[i], itemSize*i, itemSize*(i+1))
        surface.setAttribute(name, new THREE.BufferAttribute(array.subarray(0,itemSize*used),itemSize))
      }
      for (let i = 0; i < index.count; i++) index.setX(i, remap[index.getX(i)])
    }
    if (pattern) yield* pattern(surface, level)
    brush(surface, level)
  })
}
