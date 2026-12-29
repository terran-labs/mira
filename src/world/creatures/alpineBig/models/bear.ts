import * as THREE from 'three/webgpu'
import { drain } from '../../../../core/sliced'
import { color, joint, mix, sides, smooth, Sculpt, type Coat } from '../../worldFauna/sculpt'
import { carryHead, placeOf } from '../../chain'
import { fixed, strand } from '../../worldFauna/skin'
import { legs } from './shared'
import { RIDE } from '../ride'
import { at, V, valleySkeleton, pelt, sockets, lids, tailFur, coatSteps, type ValleyBones } from './pelt'

export type BearKind = 'adult' | 'cub'
export interface BearLook {
  stand: number
  sit: number
  roll: number
  scratch: number
  sniff: number
  yaw: number
  blink: number
  time?: number
  gather?: number
  brace?: number
  chew?: number
}

export const bearScale = { adult:1, cub:.49 }
export const bearLegs = legs(
  {hipX:.37,hipY:.67,upper:.256,lower:.27,cannon:.16,ankle:.078,footX:.398},
  {hipX:-.39,hipY:.67,upper:.265,lower:.245,cannon:.168,ankle:.078,footX:-.413},
  .174,.192)

const dark = color(0x271c1b), sable = color(0x51382d), umber = color(0x744f36)
const cinnamon = color(0xbf9163), pad = color(0x21191a)
const { lerp } = THREE.MathUtils

// The last two forepaw prints leave the rump together. The wrist is free
// until the paw has folded under the chest and starts reaching for land.
const letGo = 8.93, carried = 9.13

function* mantle(ctx: Coat, b: ValleyBones, cub: boolean, fur: THREE.Color, end: number) {
  const root = b.rig.root, hide = pelt(b, bearLegs, true), eyes = sockets(b, true, cub)
  const body = new Sculpt(ctx, root, 'Sierra black bear', false, hide.back)
  const poll = at(b.head, root), size = b.head.scale.x
  const face = (x: number, y: number, h: number, w: number) =>
    [poll.x + x * size, poll.y + y * size, 0, h * size, w * size]
  if (!cub) {
    // Shrink the opening with the eye so the lid still covers it.
    for (const eye of eyes) {
      eye.radius *= .78
      eye.unit *= .78
      eye.along *= .78
      eye.across *= .78
    }
  }
  // Keep the brow and bridge on the sections that survive at distance.
  // The cub keeps its shorter, steeper forehead.
  const profile = cub ? [
    face(-.064,-.045,.176,.157),face(.002,-.009,.155,.15),face(.055,.001,.139,.139),
    face(.106,-.007,.114,.116),face(.139,-.017,.091,.101),
    face(end*.68,-.044,.076,.089),face(end*.84,-.051,.073,.082),
    face(end*.96,-.054,.064,.068),face(end,-.054,.047,.048),
  ] : [
    face(-.064,-.045,.176,.157),face(.002,-.012,.159,.153),face(.056,-.005,.137,.138),
    face(.106,-.015,.12,.117),face(.146,-.024,.103,.101),
    face(.199,-.035,.082,.081),face(.251,-.046,.062,.067),
    face(.284,-.056,.046,.053),face(.301,-.058,.023,.026),
  ]
  // The rump stands above the blades. The cub's deeper flank rounds into its cheek.
  body.loft([
    [-.662,.69,0,.067,.076],[-.645,.689,0,.13,.134],[-.622,.686,0,.18,.18],
    [-.577,.681,0,.235,.222],[-.52,.678,0,.282,.25],[-.454,.678,0,.313,.263],
    [-.369,.679,0,.325,.27],[-.249,.667,0,.334,.277],[-.06,.651,0,cub ? .344 : .331,cub ? .301 : .267],
    [.105,.651,0,.329,.251],[.269,.67,0,.325,.249],[.407,.672,0,.29,.223],[.52,.698,0,.197,.172],
    ...profile,
  ], (p,h,f) => {
    const x = (p.x - poll.x) / size
    const warm = .28 + .18 * h + .12 * Math.cos(p.x * 9 + p.y * 14)
    const wool = mix(mix(fur, umber, warm), dark, .48 * smooth(-h, .15, .99))
    const mask = mix(wool, dark, smooth(x, -.05, .098) * .5)
    const throat = smooth(p.x,.31,.457) * (1 - smooth(Math.abs(p.x - .503 + .42 * Math.abs(p.z)), .015, .084)) * smooth(-h, .42, .99)
    const bridge = cub ? smooth(x, .093 + .044 * h, .185 + .039 * h)
      : smooth(x - .046*h, .046, .248) * (.91 - .47*smooth(h,.17,.98))
    return mix(mix(mask, cinnamon, .43 * throat), mix(umber,cinnamon,.67 - .31 * h), bridge)
  }, {rings:14, nearRings:20, steps:2, fixedUp:[0,1,0], sockets:[...hide.legs.map(l => l.socket), ...eyes]})
  const blink = lids(ctx, body, b, eyes, fur)
  // A dark rim surrounds the glossy pupil up close. At middle distance
  // the pupil drops out, so close the rim over the iris on the same bone.
  body.over(fixed(root, b.gaze))
  for (const eye of eyes) {
    const { at, way, up, unit } = eye
    const rim = (depth: number, radius: number) =>
      [...at.clone().addScaledVector(way, depth * unit).toArray(), .9 * radius * unit, 1.13 * radius * unit]
    body.loft([rim(.08, .91), rim(.25, .76)], 0x090707, {
      middlePoints: [rim(.18, .77), rim(.44, .66), rim(.54, .005)],
      near: true, nearRings: 10, rings: 13, steps: 1, fixedUp: [up.x, up.y, up.z],
    })
  }
  hide.legs.forEach(({ socket, skin, elbow, wrist, pad: sole }, i) => {
    const { footX:x, footZ:z, fore } = bearLegs[i]
    const row = (shift: number, y: number, h: number, w: number, outside = 1) =>
      [lerp(x, elbow.x, shift), y, z * outside, h, w]
    const broad = cub ? 1.09 : 1
    const heel = fore ? .014 : .067
    // The hock runs behind the ankle and the hind pad carries weight
    // through a long heel. The toes still reach the same prints.
    const foot = (y: number, shift: number, length: number, width: number) =>
      [x+shift-heel*.5,y,z,length+heel*.5,width*broad]
    // One interpolated taper through the wrist. At distance its
    // control points alone carry the outline down to the toes.
    const profile = fore ? [
      row(.48,elbow.y-.035,.133,.113),
      row(.34,lerp(elbow.y,wrist.y,.48),.117,.105),
      row(.18,wrist.y+.03,.103,.098),
      row(.094,wrist.y-.031,.094,.092),
      foot(.144,.001,.091,.088),foot(.099,.014,.105,.092),
      foot(.061,.034,.124,.099),foot(.031,.039,.128,.098),
      foot(.01,.039,.083,.065),
    ] : [
      // Leave the rump almost vertically. Keep the back edge full as
      // the knee travels forward, then narrow into the long heel.
      row(.12,elbow.y-.018,.205,.135,.89),
      row(.14,lerp(elbow.y,wrist.y,.29),.184,.128,.94),
      row(.11,lerp(elbow.y,wrist.y,.48),.159,.118,.98),
      row(.018,wrist.y+.061,.14,.106),
      [x-.31*heel,wrist.y+.03,z,.121,.098],
      [x-.57*heel,wrist.y,z,.107,.09],
      [x-.74*heel,wrist.y-.027,z,.096,.086],
      [x-.82*heel,.183,z,.09,.083],[x-.82*heel,.145,z,.088,.083],
      foot(.106,.011,.099,.09),foot(.083,.026,.114,.096),
      foot(.062,.034,.123,.099),foot(.048,.037,.127,.099),
      foot(.033,.038,.128,.098),foot(.021,.04,.119,.092),
      foot(.013,.041,.104,.081),foot(.01,.039,.083,.065),
    ]
    body.over(skin).limb(socket, profile, (p,h,f) => {
      const digit = Math.acos(h) * (10 / Math.PI)
      const front = (1 - smooth(digit,4,5)) * (1 - smooth(p.y,.038,.098))
      if (front) {
        const valley = .5 - .5*Math.cos(Math.PI*digit)
        p.y -= .004*valley*front*smooth(p.y,.014,.044)
        const rounding = .056*(1-smooth(p.y,.01,.034)) + .031*smooth(p.y,.026,.088)
        const arc = .169 - .0017*digit*digit - .006*valley - rounding
        p.x = lerp(p.x,x+arc,front)
        p.z = lerp(p.z,z+Math.sign(f)*.016*digit*broad,front)
      }
      const guard = mix(fur, dark, .37 * smooth(-p.y, -.37, -.098) + .21 * (1 - f * Math.sign(z)))
      return mix(pad,guard,smooth(p.y,.006,.027))
    }, {rings:11, nearRings:20, steps:fore ? 2 : 1, fixedUp:[1,0,0]})
    body.over(fixed(root, sole))
    const palm = x + .013 - heel*.51
    body.loft([[palm,.025,z,.087+heel*.5,.076],[palm,.008,z,.083+heel*.5,.069],
      [palm,0,z,.064+heel*.46,.056]],pad,{rings:8,steps:1,fixedUp:[1,0,0],near:'only'})
    for (let toe = -2; toe <= 2; toe++) {
      const tip = x + .168 - .007 * toe * toe, lateral = z + toe * .032 * broad
      body.loft([[tip-.078,.014,lateral,.009,.013],[tip-.05,.011,lateral,.011,.016],
        [tip-.024,.017,lateral,.006,.009]],pad,{rings:5,steps:1,near:'only'})
      body.loft([[tip-.022,.043,lateral,.006],[tip+.008,.034,lateral,.005],[tip+.022,.015,lateral,.001]],
        pad, {rings:5,steps:1,near:'only'})
    }
  })
  yield* coatSteps(ctx, body, {
    hairs:[1580,384,0,0], length:.055, root:1.115, tip:1.25,
    thick(p,n) {
      if (p.x > poll.x + .065 && p.y > poll.y - .038) return 0
      return smooth(p.y,.019,.049) * (.19 + .67 * (1 - Math.abs(n.z)) + 2.16 * (1 - smooth(p.y,.062,.153)))
    },
    lie(p,n,random,along,hair) {
      const foot = 1 - smooth(p.y,.063,.208), face = smooth(p.x,poll.x-.084,poll.x+.134)
      const sleeve = 1 - smooth(p.y,.29,.56)
      const shoulder = (1-smooth(Math.abs(p.x-.31),.045,.22))*smooth(p.y,.38,.72)
      const belly = smooth(-n.y,.24,.91)
      const long = Math.max(belly,shoulder,.47*sleeve*smooth(-n.x,.15,.89))
      // Nearby strands converge towards the same locks. Keep the flat
      // hair over the spine short and spend the length below the shoulder.
      const curl = Math.sin(28*p.y + 17*p.x + 3*Math.sin(19*p.z))
      const part = Math.sin(61*p.z + 14*p.x + 1.6*curl)
      const wave = Math.sin(58*p.y - 31*p.x + 1.5*part)
      along.set(-1.12 + .74*sleeve + 1.27*foot + .16*curl,
        -.58-.64*sleeve-.45*shoulder-.24*wave,-.35*part+.103*curl).projectOnPlane(n).normalize()
      hair.spread = .82
      hair.lift = (.39+.37*long)*(1-.46*foot)
      const length = (.038+.031*long) * (1-.79*face) * (1+.24*curl+.19*wave+.12*(random()-.5))
      return lerp(.015,length,1-foot)
    },
  })
  return blink
}

function features(ctx: Coat, b: ValleyBones, end: number, fur: THREE.Color, cub: boolean) {
  const { head, jaw, ears, rig:{ root } } = b
  const nose = joint(head, 'Nose tip', end+.022, -.041)
  const leather = new Sculpt(ctx, head, 'Nose pad', false, fixed(root,head))
  const front = cub ? end+.014 : end+.002, y = cub ? -.032 : -.039
  const charcoal = color(0x3a3532), ridge = color(0x5e5650), hollow = color(0x060504)
  // Bury the back of the pad in the bridge. The wings curl back from
  // the flat face and narrow towards the lip.
  leather.loft([
    [front-.056,y+.007,0,.016,.03], [front-.023,y+.003,0,.029,.052],
    [front-.005,y,0,.027,.056], [front,y,0,.022,.044],
  ], (p,h) => {
    p.z *= 1+.18*h
    p.x -= 3*p.z*p.z
    return mix(charcoal,ridge,smooth(h,.1,.96))
  }, {rings:8,nearRings:12,farRings:4,fixedUp:[0,1,0]})
  for (const s of sides) {
    // Each nostril widens by the septum and trails off around the wing.
    leather.loft([
      [front-.001,y-.003,s*.012,.0015,.002], [front-.001,y+.001,s*.021,.003,.009],
      [front-.001,y+.003,s*.03,.003,.008], [front-.002,y-.001,s*.04,.003,.004],
      [front-.006,y-.009,s*.047,.002,.001],
    ], p => {
      p.x -= 3*p.z*p.z
      return hollow
    }, {rings:6,steps:1,near:'only',fixedUp:[1,0,0]})
  }
  // Use the coat's rough surface without stretching hairs across the leather.
  leather.finish(false, geometry => { geometry.attributes.uv.array.fill(0) })
  const chin = new Sculpt(ctx, head, 'Lower lip', false, strand(root, head, [
    {bone:jaw, at:at(jaw,root), way:V(.48,-1), soft:.05},
  ]))
  // Nest the shorter jaw under the cheek. The adult keeps its chin in
  // the distant silhouette and the chewing hinge stays where it was.
  const lip = cub ? [
    [.037,-.072,0,.051,.076],[.114,-.10,0,.049,.092],[end*.7,-.12,0,.041,.077],
    [end*.91,-.127,0,.031,.063],[end*.96,-.112,0,.016,.045],
  ] : [
    [.056,-.083,0,.046,.051],[.114,-.092,0,.047,.063],[.156,-.098,0,.041,.063],
    [.214,-.101,0,.032,.053],[.254,-.099,0,.025,.041],[.273,-.096,0,.009,.019],
  ]
  chin.loft(lip, (p,h,f,t) => cub ? mix(mix(fur,cinnamon,.73*t),dark,smooth(h,.06,.56))
    : mix(mix(fur,cinnamon,.69*smooth(t,.13,.87)),dark,smooth(h,-.22,.16)*smooth(t,.17,.64)),
    {rings:8,nearRings:12,near:cub,fixedUp:cub ? undefined : [0,1,0]})
  chin.finish()
  ears.forEach((ear,i) => {
    const s = sides[i]
    const rim = new Sculpt(ctx,ear,'Round ear',false,fixed(root,ear))
    const cup = cub ? [
      [0,-.019,0,.023,.038],[0,.033,s*.008,.029,.054],
      [.003,.069,s*.013,.025,.052],[.006,.094,s*.015,.017,.035],[.006,.104,s*.016,.005,.009],
    ] : [
      [0,-.032,0,.03,.035],[-.005,.01,s*.012,.04,.054],
      [-.012,.049,s*.027,.038,.055],[-.016,.079,s*.032,.026,.036],[-.017,.09,s*.033,.006,.009],
    ]
    rim.loft(cup,
      (p,h,f,t) => {
        const hollow = smooth(h,.36,.96) * (1-smooth(t,.61,.92))
        if (!cub) {
          p.x -= .57*s*p.z + .023*hollow
          return mix(mix(fur,umber,.75*t),dark,hollow)
        }
        p.x -= .014*hollow
        return mix(mix(fur,umber,.55*t),dark,hollow)
      }, {rings:8,nearRings:13, fixedUp:[1,0,0]})
    rim.finish()
  })
  return nose
}

export function blackBear(ctx: Coat, root: THREE.Group, kind: BearKind = 'adult') {
  return drain(bearSteps(ctx, root, kind))
}

export function* bearSteps(ctx: Coat, root: THREE.Group, kind: BearKind) {
  const cub = kind === 'cub', end = cub ? .247 : .313
  root.scale.setScalar(bearScale[kind])
  const b = valleySkeleton(root,bearLegs,true,cub ? 1.15 : 1)
  const { rig, pelvis, loin, chest, head, neck, jaw, eyes, ears } = b
  const fur = cub ? color(0x49332a) : sable
  yield
  const blink = yield* mantle(ctx,b,cub,fur,end)
  yield
  const nose = features(ctx,b,end,fur,cub)
  tailFur(ctx,b,fur,dark)

  const aim = new THREE.Quaternion(), turn = new THREE.Euler()
  const target = V(), pole = V(), chin = V(), reach = V()
  const support = [1,1,1,1]
  const load = (i: number) => smooth(support[i],.82,1)
  const sway = (t: number, angle: THREE.Euler) => angle.set(0,.17*Math.sin(t*2.7),.08*Math.sin(t*3.4))
  const wrists = cub ? b.limbs.slice(0,2).map(({ cannon }) => ({
    cannon, planted: new THREE.Quaternion(), folded: new THREE.Quaternion(),
  })) : []
  return {
    rig, nose, eyes, ears,
    // Read the two angles once at the actual slope of this climb. A viewer
    // joining mid-swing has never seen the planted pose.
    prepareRelease(sample: (ride: number) => void) {
      sample(letGo)
      for (const w of wrists) placeOf(w.cannon, root, chin, w.planted)
      sample(carried)
      for (const w of wrists) placeOf(w.cannon, root, chin, w.folded)
    },
    pose(p: BearLook, ride = 0) {
      const time = p.time ?? 0, roll = cub ? 0 : Math.PI*p.roll, tuck = smooth(p.roll,0,.34)
      const rest = cub ? smooth(ride,2.6,RIDE.lies) * (1-smooth(ride,RIDE.slides-.3,RIDE.slides+.3)) : 0
      const stand = p.stand*(1-p.roll), sit = p.sit*(1-p.stand)*(1-p.roll)
      const draw = sit*(p.gather ?? 0), chew = p.chew ?? 0, rub = p.scratch*stand
      const yaw = lerp(p.yaw,.29,draw), pitch = 1.31*stand + .59*sit
      const lean = Math.sin(time*2.4)
      // Gather the paws before the hips settle. On the way out the hips
      // rise first, leaving the hocks below them as the knees open.
      pelvis.position.set(bearLegs[2].hipX, -.368*sit - .332*(cub ? tuck*tuck : tuck), 0)
      pelvis.rotation.set(roll+.092*rub,0,pitch,'ZXY')
      loin.rotation.set(.094*rub,-.048*yaw,.073*stand-.082*sit-.11*rest)
      chest.rotation.set(.066*rub-.065*draw,-.046*yaw,.007*lean-.124*draw)
      // Let the chest lie on the coat. The shoulder blades slide back
      // while the forepaws keep their prints on either side of her.
      b.shoulders(1-stand-sit-tuck, .009*lean - .023*sit - .115*rest, draw)
      if (rest) for (const limb of b.limbs) if (limb.blade) limb.blade.position.x -= .095*rest
      support[1] = (1 - stand)*(1 - tuck)
      support[0] = support[1]*(1 - draw)
      support[2] = support[3] = (1 - sit)*(1 - tuck)
      b.balance(load)
      neck.spread(-.55*yaw,.22*p.sniff-.81*stand-.48*sit-.46*draw-.28*rest,.13*draw)
      aim.setFromEuler(turn.set(.19*draw,-yaw,.245*p.sniff-pitch-.37*draw+.14*tuck-.18*rest,'YZX'))
      carryHead(neck,head,nose.position,aim,1.18)
      jaw.rotation.z = -.068*chew
      jaw.position.z = .009*chew
      blink(p.blink,yaw)
      for (let i = 0; i < ears.length; i++) {
        ears[i].rotation.set(sides[i]*(.19-.08*p.sniff),-.24*yaw-.27*sides[i]+.036*Math.sin(time*3.2+i),-.066*p.sniff-.052)
      }
      b.flag.trail(time,.13,sway)
      // Draw the paw back to the tilted mouth. The other arm carries the
      // chest while both hind pads come forward to either side of the belly.
      placeOf(jaw,root,chin)
      placeOf(nose,root,reach)
      reach.lerp(chin,.31).add(target.set(-.056,-.15,.073))
      for (let i = 0; i < 4; i++) {
        const { fore, footZ:z, hipX } = bearLegs[i], side = Math.sign(z)
        pole.set(fore ? -1 : 1,0,side*.13)
        let weight = 1-support[i]
        if (tuck) {
          weight = tuck
          if (cub) {
            // Measure from the tilted trunk so the low hip on a slope
            // has the same clearance above its folded pad as the high hip.
            target.set(hipX + (fore ? .125 : -.086),(fore ? .108 : .042) - b.high,z*1.08)
              .applyQuaternion(rig.trunk.quaternion).add(rig.trunk.position)
          } else {
            target.set(hipX + (fore ? .125 : -.086),-.416,z*1.33).applyAxisAngle(axis,roll)
            target.y = Math.max(.116,target.y + .358)
          }
          turn.set(roll,0,fore ? -.53 : .43,'XYZ')
          pole.z = side*.42
        } else if (fore) {
          target.set(.177,.898,z*1.23)
          const gather = i === 0 && sit > 0
          if (gather) {
            target.copy(reach)
            target.x += .232*(1-draw)
          }
          turn.set(gather ? -.69 : 0,gather ? .46 : -.13*side,gather ? .52 : -.85,'XYZ')
          pole.set(gather ? -.21 : -1,-.91,side*.31)
        } else {
          target.set(-.064,rig.legs[i].foot.position.y+.063,z*1.37)
          turn.set(.08*side,-.33*side,.69,'XYZ')
        }
        b.step(i,weight,target,turn,pole,p.brace ? side*1.3*p.brace : 0)
        if (cub && fore && ride > letGo && ride < carried) {
          // As the elbow folds, solving back from a free pad turns the wrist
          // by 97 degrees in 50 ms. Unwind it on the ride clock,
          // easing into and out of a steady turn. Keep the pad's own tilt.
          const u = (ride - letGo) / (carried - letGo)
          const f = u < .2 ? u*u/.32 : u > .8 ? 1-(1-u)*(1-u)/.32 : (u-.1)/.8
          const { lower, cannon, foot, goal } = b.limbs[i]
          const { planted, folded } = wrists[i]
          placeOf(lower,root,chin,aim)
          aim.invert()
          // Meet this instant's shoulder sway exactly at both ends.
          const blend = smooth(u,0,.1) * (1-smooth(u,.85,1))
          const wrist = foot.quaternion.slerpQuaternions(planted,folded,f).premultiply(aim)
          cannon.quaternion.slerp(wrist,blend)
          foot.quaternion.copy(cannon.quaternion).invert().multiply(aim).multiply(goal.turn)
          foot.position.set(0,-bearLegs[i].ankle,0).applyQuaternion(foot.quaternion)
          foot.position.y -= bearLegs[i].cannon
        }
      }
      // Fold against the belly first. Turning the paws through the ground
      // frame made the wrist and hock change sides as the cub rolled.
      if (cub && p.roll) pelvis.rotation.x += Math.PI * smooth(p.roll,.34,1)
    },
  }
}

const axis = V(1)
