import { Vector3, type Group } from 'three/webgpu'
import { color, joint, mix, smooth, type Coat, type Sculpt, type Socket } from '../../worldFauna/sculpt'
import { strand, type Hold } from '../../worldFauna/skin'
import { part, type Plumage, type Tier } from './plumage'
import type { BirdPose } from './types'

const V = (x: number, y: number, z = 0) => new Vector3(x, y, z)
const shoulder = .076, height = .032
const elbowAt = .235, wristAt = .52
const quill = color(0x190f18)

/** The bones carry the leading edge. The secondaries lie across the fold,
 * overlapping the inner primaries. Give each section one set of weights
 * across the whole chord so the hand cannot shear through its own fan. */
export function wing(body: Group, side: number, plum: Plumage) {
  const reach = plum.span / (2 * plum.length) - shoulder
  const span = side * reach
  const arm = joint(body, 'Shoulder', 0, height, side * shoulder)
  const elbow = joint(arm, 'Elbow', 0, 0, span * elbowAt)
  const wrist = joint(elbow, 'Wrist', 0, 0, span * (wristAt - elbowAt))
  // The feather beds turn edge-on to the breast. Their projected chord
  // narrows as the feathers slide over one another, independently of the joints.
  const coverts = joint(arm, 'Scapulars')
  const inner = joint(elbow, 'Secondaries')
  const hand = joint(wrist, 'Primaries')
  const socket: Socket = { at: V(.038, .036, side * .085), way: V(0, .28, side), along: .066, across: .031 }
  const hold: Hold = {
    root: body.parent!, bones: [body, coverts, inner, hand],
    weigh(p, amount, shares) {
      const u = (side * p.z - shoulder) / reach
      // Keep the inside of the armpit on the breast. A rigid first
      // section would pull the socket through itself when the wrist turns.
      const shoulderShare = smooth(u, 0, .15)
      shares.set(body, amount * (1 - shoulderShare))
      amount *= shoulderShare
      const forearm = smooth(u, .035, .3)
      const fingers = smooth(u, .36, .72)
      shares.set(coverts, amount * (1 - forearm))
      shares.set(inner, amount * forearm * (1 - fingers))
      shares.set(hand, amount * forearm * fingers)
    },
  }

  function move(p: BirdPose, ripple: number, flare: number) {
    const open = (p.spread + (1-p.spread)*flare) * (1 - p.tuck), shut = 1 - open
    const bend = open * p.flex, stroke = open * p.flap
    const brake = Math.max(flare, p.legs * (1 - p.grip)) * open
    const lift = p.dihedral * open + .82 * stroke + .39 * brake
    const pack = smooth(shut, 0, 1)
    // Once the wrist comes home the narrow hand follows the slope of
    // the tail, with the two outermost primaries crossing at the rump.
    const settle = pack * (1 - p.level)
    const back = 1.46 * pack + .49 * bend + .12 * brake
    const forward = 1.72 * pack - .45 * bend - .21 * brake
    const sweep = 1.96 * pack + .76 * bend - .09 * brake
    const length = 1 + pack * (.54 / reach - 1)
    arm.position.set(.115 * pack, height - .023 * pack, side * (shoulder + .019 * pack))
    arm.rotation.set(-side * lift, -side * back, 0, 'XYZ')
    elbow.position.z = span * elbowAt * length
    elbow.rotation.set(side * (.14 * stroke - .095 * settle), side * (back - forward), 0, 'YXZ')
    wrist.position.z = span * (wristAt - elbowAt) * length
    wrist.rotation.set(side * (.29 * stroke - .08 * open * ripple + .2 * brake - .36 * settle), side * (forward - sweep), 0, 'YXZ')
    // Turn the leading edge down. A positive twist exposes the underside
    // when the wing is shut and points the trailing feathers at the breast.
    const twist = -1.36 * pack
    coverts.rotation.z = twist
    inner.rotation.z = twist + .08 * stroke
    hand.rotation.z = twist + .18 * stroke + .19 * brake
    coverts.scale.set(1 - .71 * pack, .9 + .1 * open, length)
    inner.scale.set(1 - .78 * pack, 1 - .4 * pack, length)
    hand.scale.set(1 - .84 * pack - .2 * bend, 1 - .85 * pack, length)
  }

  function draw(s: Sculpt, tier: Tier) {
    const { outline, split, tips } = plum
    const axis: [number, number, number] = [-side, 0, 0]
    const stations = [.035, elbowAt, wristAt, split]
    const cuts = tier === 2 ? [1, 1, 1] : tier ? [2, 3, 3] : [5, 6, 6]
    const rows: number[][] = [], centers: number[] = []
    for (let i = 0; i < 3; i++) {
      const [a,b] = outline[i], [c,d] = outline[i+1]
      for (let j = i ? 1 : 0; j <= cuts[i]; j++) {
        const u = j / cuts[i], t = stations[i] + (stations[i+1] - stations[i]) * u
        const arch = 4 * u * (1 - u)
        const front = a + (c-a)*u + arch * (i === 2 && !tips.length ? .065 : .014) - (i ? 0 : .044*(1-u)**3)
        const back = b + (d-b)*u - arch * (i === 1 ? .042 : .023) + (i ? 0 : .057*(1-u)**3)
        centers.push((front + back) / 2)
        rows.push([0, height, side*shoulder + span*t, .043 - .039*t, (front - back) / 2])
      }
    }
    // Parallel sections keep the wrist round as its leading edge bows.
    s.limb(socket, rows, (v, top, flank, along) => {
      const u = (side*v.z - shoulder) / reach, chord = .5 + .5 * side * flank
      v.x += centers[Math.round(along*(rows.length-1))]
      v.y += .018 * Math.sin(Math.PI*chord) * (1 - .7*u)
      const scallop = .5 - .5*Math.cos(2*Math.PI*(u*21 - .3*chord))
      v.x += .009 * scallop * smooth(chord,.77,1)
      return plum.wing(u,chord,top).multiplyScalar(.98 - .18*scallop)
    }, { axis, rings: [16,8,4][tier], steps: 1, grain: 1.4 })

    // The vanes start inside the continuous hand. At distance keep every
    // gap in the silhouette and just two cross sections per feather.
    const [front, back] = outline[3]
    const profile = tier === 2 ? [0,1] : tier ? [0,.54,.92,1] : [0,.25,.46,.64,.81,.94,1]
    for (let i = 0; i < tips.length; i++) {
      const [x,z,up] = tips[i], k = (i + .5) / tips.length
      const base = front + (back - front)*k
      const start = split - (tier === 2 ? .027 : .128)
      const width = (front-back) * .79 / tips.length
      s.loft(profile.map(u => [0, height, side*shoulder + span*(start + u*(z-start)),
        .013*(1-.92*u), width*(u === 1 ? (tier === 2 ? .34 : .12) : 1-.57*u*u)]),
      (v, top, edge, along) => {
        const u = profile[Math.round(along*(profile.length-1))]
        v.x += base + (x-base)*u*u + .009*Math.sin(Math.PI*u)
        v.y += up*u*u + .005
        return plum.vane(start+u*(z-start), top, u).multiplyScalar(1 - .29*Math.abs(edge))
      }, { axis, rings: [8,4,3][tier], steps: 1 })
    }
    if (tier) return
    // Round overlapping ends break the trailing edge behind the elbow.
    for (let i = 0; i < 12; i++) {
      const t = .078 + .047*i, z = side*shoulder + span*t
      const a = t < elbowAt ? 0 : t < wristAt ? 1 : 2
      const u = (t - stations[a]) / (stations[a+1] - stations[a])
      const x = outline[a][1]*(1-u) + outline[a+1][1]*u - (a === 1 ? .042 : .023)*4*u*(1-u)
      const w = .032*reach
      s.loft([[x-.021,height,z-side*.021,.002,w*.32], [x-.01,height,z-side*.018,.006,w],
        [x+.044,height+.004,z,.019,w], [x+.114,height+.008,z+side*.012,.022,w*.72]],
      (_,top,edge,f) => mix(plum.vane(t,top,1-f), quill, .37*Math.abs(edge)), { rings: 4, steps: 1 })
    }
  }
  return { hold, socket, draw, move }
}

export function tail(ctx: Coat, body: Group, plum: Plumage) {
  const x = plum.train + plum.neck - .591
  const fan = joint(body, 'Tail fan', x, .015)
  const skin = strand(body.parent!, body, [{ bone: fan, at: V(x-.028,.015), way: V(-1,0), soft: .083 }])
  part(ctx, fan, 'Tail feathers', skin, (s,tier) => {
    const length = plum.train, width = plum.fan
    const edge = -length + plum.wedge
    const rows = [
      [-length,.003,0,.003,width*.095], [-length+plum.wedge*.46,.003,0,.005,width*.56],
      [edge,.005,0,.008,width], [edge*.8,.006,0,.012,width*.91],
      [edge*.43,.006,0,.022,width*.67], [0,0,0,.043,.074], [.066,-.008,0,.028,.045],
    ]
    s.loft(tier === 2 ? [rows[0],rows[2],rows[5]] : rows, plum.tail, { rings: [12,6,4][tier], steps: 1 })
    if (tier) return
    for (let i = -5; i <= 5; i++) {
      const f = i/5, end = -length + plum.wedge*Math.abs(f)
      const z = width*f, w = width*.134
      s.loft([[end,.004,z,.002,w*.4],[end+.023,.005,z*.96,.008,w],
        [end*.66,.007,z*.78,.016,w*.91],[.027,0,z*.22,.021,w*.43]],
      (v,top,edge,t) => mix(plum.tail(v,top,edge,t),quill,.34*Math.abs(edge)), { rings: 5, steps: 1 })
    }
  })
  return (p: BirdPose, follow: number, flare: number) => {
    fan.scale.z = .34 + .66*Math.max(p.tail,flare)*(1-p.tuck)
    fan.rotation.set(p.tailTwist, 0, p.tailPitch - .43*(1-p.level) + .16*flare + follow, 'ZXY')
  }
}
