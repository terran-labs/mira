import { Vector3, type Group } from 'three/webgpu'
import { color, joint, mix, smooth, type Coat, type Sculpt, type Socket } from '../worldFauna/sculpt'
import { strand, type Hold } from '../worldFauna/skin'
import { part, type Plumage, type Tier } from './plumage'
import type { BirdPose } from './types'

const V = (x: number, y: number, z = 0) => new Vector3(x, y, z)
const shoulder = .076, height = .032
const rootAt = .035, elbowAt = .235, wristAt = .52
// Width retained at the shoulder and along a closing wing depends on
// how much feather stacks over the next section. The broad, fingered
// hand needs more clearance from the body as the elbow comes home.
const broad = {
  clearance: .07, shoulderTurn: .12, forearmSlide: .4, handSlide: .27,
  shoulderStack: .84, forearmStack: .63, handStack: .78, flatten: .47,
}
const slender = {
  clearance: .039, shoulderTurn: 0, forearmSlide: .35, handSlide: .21,
  shoulderStack: .77, forearmStack: .575, handStack: .948, flatten: .85,
}
const quill = color(0x190f18)

/** The bones carry the leading edge. The secondaries lie across the fold,
 * overlapping the inner primaries. Give each section one set of weights
 * across the whole chord so the hand cannot shear through its own fan. */
export function wing(body: Group, side: number, plum: Plumage, articulatedFan = false) {
  const reach = plum.span / (2 * plum.length) - shoulder
  const span = side * reach
  const fold = articulatedFan ? broad : slender
  // A broad hand needs more overlap at the wrist. Align its shafts
  // with the forearm before their trailing edges meet in the fold.
  const slide = .08 * smooth(edge(wristAt,0) - edge(wristAt,1),.38,.45)
  const arm = joint(body, 'Shoulder', 0, height, side * shoulder)
  const elbow = joint(arm, 'Elbow', 0, 0, span * elbowAt)
  const wrist = joint(elbow, 'Wrist', 0, 0, span * (wristAt - elbowAt))
  // The feather beds turn edge-on to the breast. Their projected chord
  // narrows as the feathers slide over one another, independently of the joints.
  const coverts = joint(arm, 'Scapulars')
  const inner = joint(elbow, 'Secondaries')
  const hand = joint(wrist, 'Primaries')
  const fan = articulatedFan ? joint(hand, 'Finger fan', 0, 0, span * (Math.min(.785,plum.split) - wristAt)) : undefined
  // A broad wing grows along most of the keel. Sew the trailing edge
  // to the flank at the tail root, so it can follow the fold in one piece.
  const socket: Socket = articulatedFan
    ? { at: V(.005,.026,side*.092), way: V(0,0,side), along: .108, across: .033 }
    : { at: V(.038,.036,side*.085), way: V(0,.28,side), along: .066, across: .031 }
  const hold: Hold = {
    root: body.parent!, bones: fan ? [coverts, inner, hand, fan] : [coverts, inner, hand],
    weigh(p, amount, shares) {
      const u = (side * p.z - shoulder) / reach
      const forearm = smooth(u,.105,.33)
      const fingers = smooth(u, .36, .72)
      shares.set(coverts, amount * (1 - forearm))
      shares.set(inner, amount * forearm * (1 - fingers))
      const tips = fan ? smooth(u, .69, .89) : 0
      shares.set(hand, amount * forearm * fingers * (1 - tips))
      if (fan) shares.set(fan, amount * forearm * fingers * tips)
    },
  }

  function move(p: BirdPose, ripple: number, flare: number) {
    const open = (p.spread + (1-p.spread)*flare) * (1 - p.tuck), shut = 1 - open
    const bend = open * p.flex * (plum.sweep ?? 1), stroke = open * p.flap
    // The elbow starts the recovery, then the wrist. At the two level
    // crossings the hand is on opposite sides of the forearm.
    const speed = open * (p.strokeSpeed ?? 0)
    const recovery = Math.max(0,speed)**2, press = Math.max(0,-speed)**2
    const brake = Math.max(flare, p.legs * (1 - p.grip)) * open
    const lift = p.dihedral * open + .82 * stroke + .39 * brake
    const pack = smooth(shut, 0, 1)
    // Once the wrist comes home the narrow hand follows the slope of
    // the tail, with the two outermost primaries crossing at the rump.
    const settle = pack * (1 - p.level)
    // The Alpine bird sits more upright. As the elbow closes, carry
    // its primaries a little higher so they still lie along the tail.
    const perch = articulatedFan ? settle : 0
    const close = .31 * pack
    // The web ahead of the elbow holds the upper arm and forearm in
    // one line in a glide. Sweep the outer hand back from the wrist.
    // The elbow goes behind the shoulder and the wrist comes forward.
    // Once the forearm is home, lay the hand along the tail.
    const crook = plum.wristLead * (4 * pack * (1 - pack))**2
    const back = 1.46 * pack + close - .034 * perch - .09 * bend + .12 * brake - .115 * crook
    const forward = 1.85 * pack - .085 * perch - .12 * bend - .21 * brake - crook
    const sweep = 1.78 * pack + .078 * perch + .76 * bend - .09 * brake + .28 * recovery + .08 * crook + .55 * press
    const length = 1 + pack * (.562 / reach - 1)
    // The shoulder slides around the breast as the arm descends. A
    // fixed pivot lets the upper rim turn into the flank on a power stroke.
    const reachDown = articulatedFan ? Math.max(0,-stroke) : 0
    // Clear the breast while moving, then nest the wrists against it.
    const nest = articulatedFan ? smooth(pack,.73,1) : 0
    arm.position.set(.03 * pack, height - .014 * pack + .015 * reachDown,
      side * (shoulder + fold.clearance * pack - .029 * nest + .033 * reachDown))
    arm.rotation.set(-side * lift, -side * back, 0, 'XYZ')
    elbow.position.set(0, -.016 * pack, span * elbowAt * length * (1 - .09 * pack))
    elbow.rotation.set(side * (.14 * stroke - .17 * settle - .176 * perch + .115 * speed), side * (back - forward), 0, 'YXZ')
    wrist.position.z = span * (wristAt - elbowAt) * length
    const lag = plum.wristLag ?? .29
    const wristTurn = lag * stroke - .08 * open * ripple + .2 * brake - .305 * settle - .079 * perch + lag * speed - .24 * press
    wrist.rotation.set(side * wristTurn, side * (forward - sweep), 0, 'YXZ')
    // Turn the leading edge down. A positive twist exposes the underside
    // when the wing is shut and points the trailing feathers at the breast.
    const twist = -1.38 * pack
    // Follow the forearm at first so the web stays behind the leading
    // edge. Ease out of the twist before it pulls the rim over the back.
    const overlap = pack * (1 - pack * pack)
    // The feathers slide across the returning forearm. Keep their shafts
    // closer to parallel than the bones so neither edge pinches shut.
    const lay = fold.shoulderTurn * pack - (articulatedFan ? .18 * smooth(pack,.7,1) : 0)
    coverts.rotation.set(0, side * (close + lay - .39 * overlap + .09 * crook), -.74 * pack - .4 * overlap)
    inner.rotation.y = -side * (fold.forearmSlide + slide) * crook
    hand.rotation.y = side * (fold.handSlide + slide) * crook
    // Roll the last few secondaries flat under the scapulars as the wrist nests.
    inner.rotation.z = twist + .16 * settle + .08 * stroke + .13 * nest
    hand.rotation.z = twist + .18 * stroke + .19 * brake - .22 * speed
    coverts.scale.set(1 - fold.shoulderStack * pack, .9 + .1 * open - .31 * pack, length)
    inner.scale.set(1 - fold.forearmStack * pack - .047 * nest, 1 - .37 * pack, length)
    // Primaries stack edgewise on recovery and part on the power stroke.
    // Let the ends of the long feathers trail the wrist. They part as
    // the wing pushes down and close behind it on the return stroke.
    if (fan) {
      fan.scale.x = 1 - .63 * pack*pack + .14 * press - .21 * recovery + .09 * brake
      fan.rotation.x = side * (.065 * perch + .13 * speed - .10 * press - .075 * brake)
    }
    hand.scale.set((1 - fold.handStack * pack - .2 * bend) * (1 - .32 * recovery + .2 * press),
      1 - fold.flatten * pack, length)
  }

  // A single curve crosses both joints. The three detail levels
  // sample it at different densities, including the same endpoints.
  function edge(t: number, k: 0 | 1) {
    const u = (t-rootAt) / (plum.split-rootAt), v = 1-u
    const [a,b,c,d] = plum.outline
    return v*v*v*a[k] + 3*u*v*v*b[k] + 3*u*u*v*c[k] + u*u*u*d[k]
  }

  // The inner feathers and the wing share a pattern, including the
  // shadow cast by each feather on the one underneath.
  function scallop(u: number, chord: number) {
    return .5 + .5*Math.cos(2*Math.PI*(15.5*u + (.3-u*.47)*(1-chord)))
  }

  function shade(u: number, chord: number, top: number, rim: number) {
    const flight = smooth(chord,.32,.56)
    const shaft = (1-rim)**4
    const hood = Math.cos(12*Math.PI*chord + 1.25*Math.cos(108*u + 9*chord))
    const short = (1-flight)*smooth(top,-.1,.45)*smooth(u,0,.09)
    return plum.wing(u,chord,top).multiplyScalar(.96 - .19*short*hood + flight*(.09*shaft - .14*rim - .34*rim*rim))
  }

  // The web and the inner flight feathers ride on the upper arm. They
  // bridge the narrow socket from the front of the breast to the rump.
  function tertials(ctx: Coat) {
    // Only the front of the web follows the forearm. Keep the thin rear
    // fan on one bone so the returning wrist cannot twist its corners.
    const web: Hold = {
      root: body.parent!, bones: [coverts,inner],
      weigh(p,amount,shares) {
        const u = (side*p.z-shoulder)/reach
        const front = smooth(p.x,-.12,-.015) * smooth(u,.105,.33)
        shares.set(coverts,amount*(1-front))
        shares.set(inner,amount*front)
      },
    }
    part(ctx,body,'Inner flight feathers',web,(s,tier) => {
      const [front,back] = plum.outline[0]
      const rows = [
        [back,.033,0,.006,.092],[back*.84,.035,0,.015,.143],
        [-.065,.044,0,.023,.16],[front*.63,.042,0,.021,.148],[front,.036,0,.009,.112],
      ]
      const far = [[back,.035,0,.012,.197],[front,.038,0,.015,.19]]
      if (!tier) {
        const x = (c: number) => front + (back-front)*c
        rows.splice(2,2,[x(.66),.044,0,.024,.149],[x(.46),.045,0,.026,.155],
          [x(.29),.044,0,.024,.15],[x(.16),.041,0,.02,.137],[x(.066),.038,0,.015,.122])
      }
      // Each end of the web closes with a flat fan of triangles. Join
      // two points on the outline with a straight cut so these triangles
      // share a plane, even where the inner feathers bow out sharply.
      const inner = tier === 2 ? .006 : .084, outer = tier === 2 ? .346 : .268
      const station = (outer-shoulder)/reach
      const lead = edge(station,0)-front, trail = edge(station,1)-back
      s.loft(tier === 2 ? far : rows, (v,top,f) => {
        v.z += side*.176
        const chord = (front-v.x)/(front-back)
        const across = (side*v.z-inner)/(outer-inner)
        v.x += across*(lead*(1-chord) + trail*chord)
        v.y += .012*(1-side*f) - .012*across
        const u = Math.max(0,(side*v.z-shoulder)/reach)
        return shade(u,chord,top,scallop(u,chord) * smooth(u,0,.075))
      },{ rings: [8,6,3][tier], steps: 1, fixedUp: [0,1,0] })
    })
  }

  function draw(s: Sculpt, tier: Tier, jointsOnly = false) {
    const { outline, split, tips } = plum
    const axis: [number, number, number] = [-side, 0, 0]
    const stations = [rootAt, elbowAt, wristAt, split]
    // The pointed wing has no separated fingers. Spend those distant
    // triangles on the long curve from the wrist to its single tip.
    // For the smallest distant birds keep just the joints and the tip.
    const far = articulatedFan ? [2,1,1] : tips.length || jointsOnly ? [1,1,1] : [1,2,3]
    const cuts = tier === 2 ? far : tier ? [3, articulatedFan ? 6 : 4, 4] : [8,12,14]
    // At a 50 pixel wingspan keep the flying hand one pixel deep.
    // The far fan needs a little more from the wrist to the tip as
    // the section tilts and foreshortens on a fast stroke.
    const farFan = tier === 2 && tips.length > 0
    const pixel = plum.span / (plum.length * 50)
    const depth = tier && tips.length ? .5 * pixel * (farFan ? 1.15 : 1) : 0
    const lastSecondary = tips.length ? split : .7
    const rootFront = articulatedFan ? .133 : .08
    const rootBack = articulatedFan ? -.11 : tier === 2 ? -.004 : .004 - .005*(1-smooth(reach,.9,1.12))
    const rows: number[][] = [], centers: number[] = []
    for (let i = 0; i < 3; i++) {
      for (let j = i ? 1 : 0; j <= cuts[i]; j++) {
        const u = j / cuts[i], t = stations[i] + (stations[i+1] - stations[i]) * u
        // Ease the first section from the width of the opening.
        const root = i ? 0 : (1-u)**4
        const front = edge(t,0)*(1-root) + rootFront*root
        // The aft point of the first ring needs clearance from the
        // breast as the elbow comes in on the last part of the fold.
        const back = edge(t,1)*(1-root) + rootBack*root
        centers.push((front + back) / 2)
        const minimum = i === 2 || (farFan && i === 1) ? depth : 0
        const thickness = Math.max(.043 - .039*t - (articulatedFan ? .021 : .017)*root, minimum)
        rows.push([0, height, side*shoulder + span*t, thickness, (front - back) / 2])
      }
    }
    if (farFan) {
      // At distance each pair of primaries reads as a single finger.
      const a = (tips[0][0] + tips[1][0]) / 2
      const b = (tips[tips.length-2][0] + tips[tips.length-1][0]) / 2
      centers.push((a+b)/2)
      rows.push([0, height, side*shoulder + span, depth, (a-b)/2])
    }
    // Parallel sections keep the wrist round as its leading edge bows.
    s.limb(socket, rows, (v, top, flank, along) => {
      const u = (side*v.z - shoulder) / reach
      let chord = .5 + .5 * side * flank
      const row = Math.round(along*(rows.length-1))
      v.x += centers[row]
      if (farFan && along === 1) {
        // Bring the middle of the section back towards the wrist.
        // Keep the leading and trailing fingers at their full reach.
        const i = chord < .5 ? 0 : tips.length - 2
        const notch = Math.abs(top) > .5
        const end = notch ? split + .052 : (tips[i][1] + tips[i+1][1]) / 2
        v.z = side*shoulder + span*end
        v.y += notch ? .019 : .36 * (tips[i][2] + tips[i+1][2])
      }
      if (!tier && row) {
        // Sample the two small rows in front more closely than the
        // long shafts behind them, on the same elliptical section.
        const before = chord
        chord -= .18 * Math.sin(Math.PI*chord)**2
        v.x += 2*rows[row][4]*(before-chord)
        const rise = Math.sign(top)*2*Math.sqrt(chord*(1-chord))
        v.y += rows[row][3]*(rise-top)
        top = rise
      }
      const relief = smooth(rows[row][4],.01,.075)
      v.y += .018 * Math.sin(Math.PI*chord) * (1 - .7*u) * relief
      const rim = tier === 1 ? .5 - .5*Math.cos(Math.PI*row) : scallop(u,chord)
      if (tier !== 2) {
        // Adjacent secondary tips overlap at the shoulder and round off
        // together just before the separated primaries.
        const depth = smooth(u,.13,.22) * (1 - smooth(u,lastSecondary-.075,lastSecondary))
        v.x += .021 * depth * rim * rim * smooth(chord,.68,1)
        v.y -= .005 * depth * rim * smooth(chord,.3,.95)
        if (!tips.length && !tier && u > lastSecondary) {
          // The closed primaries of the pointed wing have narrow dark
          // edges. Use the angle on the ring to follow the taper.
          const join = smooth(u,lastSecondary,.82) * (1 - smooth(u,.96,1))
          const vane = .5 + .5*Math.cos(6*Math.asin(flank))
          return shade(u,chord,top,rim*(1-join) + join*(.12 + .61*vane))
        }
      } else {
        // Only one section between socket and wrist at this distance.
        // Taper both ends together to keep that section facing out.
        const inset = row <= cuts[0] ? .009 : .005*rim
        v.x += inset * relief * smooth(chord,.77,1)
      }
      return shade(u,chord,top,rim)
    }, { axis, rings: [12,6,4][tier], steps: 1, grain: 1.4 })

    if (farFan) {
      // The central primary starts inside the hand. A triangular section
      // runs from +1 to -1/2. Recenter it and use 4/3 of the wrist radius
      // to keep a pixel of thickness when viewed edge on.
      const mid = Math.floor(tips.length/2)
      const [x, end, up] = tips[Math.floor((tips.length-1)/2)]
      const start = split - .036
      const radius = depth*4/3
      s.loft([[0,height,side*shoulder + span*start,radius,.082],
        [0,height,side*shoulder + span*end,radius,.021]], (v, top, _flank, u) => {
        v.x += (x + tips[mid][0])*.5*u
        v.y += .005 - depth/3 + .76*up*u
        return plum.vane(end,top,1)
      }, { axis, rings: 3, steps: 1 })
      return
    }
    // The vanes start inside the continuous hand.
    const [front, back] = outline[3]
    const profile = tier ? [0,.54,.92,1] : [0,.28,.53,.76,.92,1]
    for (let i = 0; i < tips.length; i++) {
      const [x,z,up] = tips[i], k = (i + .5) / tips.length
      const base = front + (back - front)*k
      const start = split - .128
      const width = (front-back) * .79 / tips.length
      s.loft(profile.map(u => [0, height, side*shoulder + span*(start + u*(z-start)),
        u === 1 ? .001 : Math.max(.014-.009*u*u,depth), width*(u === 1 ? .12 : 1-.57*u*u)]),
      (v, top, flank, along) => {
        const u = profile[Math.round(along*(profile.length-1))]
        // Hide the root inside the curved trailing edge. The last
        // primary continues that edge as it emerges from the hand.
        const t = start+u*(z-start), join = smooth(t,start,split)
        const at = Math.min(t,split), a = edge(at,0), b = edge(at,1)
        v.x *= .36 + (i===tips.length-1 ? .36 : .64)*join
        v.x += a + (b-a)*k + (x-base)*u*u
        v.y += up*u*u + .005
        return plum.vane(t, top, u).multiplyScalar(1 - .29*Math.abs(flank))
      }, { axis, rings: [8,4,3][tier], steps: 1 })
    }
  }
  return { hold, socket, draw, move, tertials }
}

export function tail(ctx: Coat, body: Group, plum: Plumage) {
  // Hinge at the end of the mantle. The closed primaries meet the
  // tail at the same height even on a bird with a long neck.
  const x = -.166
  const fan = joint(body, 'Tail fan', x, .015)
  const skin = strand(body.parent!, body, [{ bone: fan, at: V(x-.028,.015), way: V(-1,0), soft: .083 }])
  part(ctx, fan, 'Tail feathers', skin, (s,tier) => {
    const length = .425 - plum.neck, width = plum.fan
    const edge = -length + plum.wedge
    const rows = [
      [-length,.003,0,.003,width*.095], [-length+plum.wedge*.46,.003,0,.005,width*.56],
      [edge,.005,0,.008,width], [edge*.8,.006,0,.012,width*.91],
      [edge*.43,.006,0,.022,width*.67], [0,0,0,.043,.074], [.066,-.008,0,.028,.045],
    ]
    // The far cross section has its sides at 120 and 240 degrees.
    // Preserve the width of the fan seen from above.
    const far = [rows[0],rows[2],rows[5]]
    if (tier === 2) for (const row of far) row[4] *= 2/Math.sqrt(3)
    s.loft(tier === 2 ? far : rows, plum.tail, { rings: [12,6,3][tier], steps: 1 })
    if (tier) return
    for (let i = -5; i <= 5; i++) {
      const f = i/5, end = -length + plum.wedge*Math.abs(f)
      const z = width*f, w = width*.134
      s.loft([[end,.004,z,.002,w*.4],[end+.023,.005,z*.96,.008,w],
        [end*.66,.007,z*.78,.016,w*.91],[.027,0,z*.22,.021,w*.43]],
      (v,top,edge,t) => mix(plum.tail(v,top,edge,t),quill,.34*Math.abs(edge)), { rings: 5, steps: 1 })
    }
  })
  return (p: BirdPose, follow: number, flare: number, twist = p.tailTwist) => {
    // The outer vanes slide under the middle pair as the wrists settle.
    const closed = (1-p.level)*smooth(1-p.spread,.72,1)
    const width = .34 - .14*closed
    fan.scale.z = width + (1-width)*Math.max(p.tail,flare)*(1-p.tuck)
    fan.rotation.set(twist, 0, p.tailPitch - .43*(1-p.level) + .16*flare + .066*closed + follow, 'ZXY')
  }
}
