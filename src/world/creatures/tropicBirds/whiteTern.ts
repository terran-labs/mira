import { Euler, Quaternion, Vector3, type Group } from 'three/webgpu'
import { carryHead, Chain } from '../chain'
import { solveLimb } from '../rig'
import { part, type Plumage } from '../skyFauna/birds/plumage'
import type { BirdModel, BirdPose } from '../skyFauna/birds/types'
import { wing } from '../skyFauna/birds/wings'
import { color, joint, mix, sides, smooth, type Coat, type Paint } from '../worldFauna/sculpt'
import { fixed, strand, type Hold } from '../worldFauna/skin'
import { sections } from './sections'

const white = color(0xfffdf6), pearl = color(0xd2e0f0), shade = color(0x96afc9)
const down: Paint = (_, top) => mix(pearl,white,smooth(top,-1,.63))
const V = (x: number, y: number, z = 0) => new Vector3(x,y,z)
const across = V(0,0,1), ahead = V(1,0)
const branch = .128
const plum: Plumage = {
  name: 'White tern', length: .304, span: .768,
  bill: .136, tip: .202, hook: 0, iris: 0x262130, cere: 0x425b87, leg: 0x4e6081,
  neck: 0, throat: 0, wristLead: 1.87, wristLag: .36, sweep: .87,
  breast: down, nape: down, face: down, tail: down, fan: .249, wedge: -.077,
  outline: [[.122,-.166],[.248,-.07],[.238,-.008],[-.135,-.147]],
  split: 1, tips: [],
  wing(u, chord, top) {
    // A dense, blue-grey leading edge in shade. Leave light in the
    // thin vanes behind it, even on the underside of the opaque wing.
    const vane = smooth(chord,.21,.72)
    const under = mix(shade,white,vane)
    // Pale feather edges cast a much softer line on white than on a
    // brown wing. Keep the line of each shaft down the length of the hand.
    const lap = .5 + .5*Math.cos(2*Math.PI*(15.5*u + (.3-u*.47)*(1-chord)))
    const edge = smooth(chord,.32,.56)*(1-smooth(u,.69,.82))
    const long = smooth(u,.29,.55)*(1-smooth(u,.92,1))
    const stripe = Math.cos(6*Math.PI*chord)
    const lit = mix(pearl,white,.56 + .32*top).multiplyScalar(
      (.91 + edge*(.48*lap*lap-.08))*(1 - .12*long*stripe))
    const thin = smooth(u,.16,.84)*smooth(chord,.34,.82)*(1-smooth(top,-.44,.12))
    return mix(under,lit,smooth(top,-.85,.42)).multiplyScalar(1 + vane*(.24 + .21*u))
      .lerp(color(0xffe8bd).multiplyScalar(2.55),thin)
  },
  vane: (_, top) => mix(pearl,white,.7 + .3*top),
}

/** On a perch, sweep the bill through the coverts of the right wing. */
export interface TernPose extends BirdPose {
  preen?: number
}

function mantle(ctx: Coat, body: Group, spine: Hold) {
  const wings = sides.map(side => wing(body,side,plum))
  const stack = joint(body,'Long coverts',.097,0)
  const skin: Hold = {
    root: spine.root, bones: [...spine.bones, ...wings.flatMap(w => w.hold.bones)],
    weigh(p, amount, shares) {
      if (Math.abs(p.z) > .104) wings[p.z < 0 ? 0 : 1].hold.weigh(p,amount,shares)
      else spine.weigh(p,amount,shares)
    },
  }
  part(ctx,body,'Breast and wings',skin,(s,tier) => {
    s.loft(sections(tier,[
      [-.292,.017,0,.009,.017],[-.244,.014,0,.035,.042],[-.206,.013,0,.048,.056],
      [-.164,.011,0,.06,.068],[-.123,.008,0,.071,.075],
      [-.087,.004,0,.078,.081],[-.043,-.002,0,.087,.088],[.005,-.005,0,.094,.094],
      [.071,-.004,0,.097,.095],[.103,-.001,0,.094,.092],[.125,.003,0,.089,.086],
      [.143,.008,0,.084,.081],[.159,.014,0,.079,.075],
      [.182,.022,0,.074,.071],[.204,.03,0,.073,.071],
      [.221,.035,0,.075,.072],[.236,.039,0,.074,.071],[.252,.04,0,.049,.045],
    ],[2,4,5,6,7,8,10,12,13,15],[5,8,10,13,15]),plum.breast,
    { rings: [22,10,4][tier], steps: 1, fixedUp: [0,1,0], sockets: wings.map(w => w.socket) })
    for (const w of wings) w.draw(s,tier)
  })

  // A narrow white shoulder overlaps the innermost secondaries. The
  // whole patch follows the upper arm as it swings behind the back.
  for (const [i,side] of sides.entries()) {
    const arm = wings[i].hold
    part(ctx,body,'Shoulder feathers',fixed(arm.root,arm.bones[0]),(s,tier) => {
      s.loft(sections(tier,[[-.171,.034,0,.004,.061],[-.134,.041,0,.012,.101],
        [-.065,.046,0,.023,.126],[.017,.044,0,.027,.125],
        [.096,.038,0,.019,.11],[.121,.033,0,.007,.074]],[2,3],[3]),
      (p,top,f) => {
        p.z += side*.142
        p.x += .022*(1+side*f)
        p.y -= .009*side*f
        const row = Math.cos(62*p.x + .7*Math.cos(91*p.z))
        return plum.wing(Math.abs(p.z),(.15-p.x)/.31,top).multiplyScalar(.98 + .06*row)
      },{ rings: [10,5,3][tier], steps: 1, fixedUp: [0,1,0] })
    })
  }
  // Four overlapping rows of long coverts slide out of the flanks over
  // the packed secondaries. The actual wing still supplies the crossed tips.
  part(ctx,stack,'Long coverts',fixed(spine.root,stack),(s,tier) => {
    for (const side of sides) for (let i = 0; i < 4; i++) {
      const row = (i-1.5)/1.5
      const section = (x: number, y: number, z: number, width: number, depth: number) =>
        [x-.097,y+row*width,side*(z-.42*depth*row*row),.46*width,depth]
      s.loft(sections(tier,[section(-.498-.019*i,.018,.021,.002,.002),
        section(-.417,.011,.051,.019,.013),section(-.327,.003,.078,.029,.018),
        section(-.229,.002,.094,.042,.021),section(-.143,.008,.104,.05,.022),
        section(-.056,.009,.106,.052,.021),section(.011,.014,.098,.047,.018),
        section(.059,.023,.078,.036,.013),section(.092,.031,.051,.011,.004)],[2,4,6],[4]),
      (v,h,f,t) => mix(pearl,white,.47+.36*h+.1*row).multiplyScalar(.96+.04*t-.093*h*h),
      { rings: [7,4,3][tier], steps: 1, fixedUp: [0,1,0] })
    }
  })
  return (p: BirdPose, ripple: number, brake: number) => {
    const closed = smooth(1-p.spread,.52,1)*(1-brake)
    stack.scale.set(.36+.64*closed,.53+.47*closed,.43+.57*closed)
    for (const [i,w] of wings.entries()) {
      w.move(p,ripple,brake)
      // The tern has a long, narrow hand. Leave the wrist outside the
      // rump, then let the two hands cross just past the fork of the tail.
      const [shoulder,inner,hand] = w.hold.bones
      const turn = sides[i]*closed
      shoulder.position.x = -.015*closed
      // Carry the root back as it comes in. Otherwise the rear of
      // the first ring crosses its seam on the breast at full fold.
      shoulder.position.z = .014*turn
      shoulder.rotation.y -= .19*turn
      inner.parent!.rotation.y += .135*turn
      inner.position.y = .006*closed
      inner.scale.y *= 1 - .73*closed
      inner.scale.x *= 1 - .41*closed
      inner.rotation.z += .13*closed
      hand.parent!.rotation.y -= .186*turn
      hand.parent!.rotation.x += .44*turn
      hand.scale.z *= 1 + .44*closed
      hand.scale.x += .22*closed
    }
  }
}

function face(ctx: Coat, head: Group, frame: Group) {
  const tip = plum.tip!, base = tip - plum.bill
  const jaw = joint(head,'Mandible',base,-.017)
  const beakTip = joint(head,'Bill tip',tip,-.002)
  const lids = joint(head,'Lids',.032,.032)
  const bone = fixed(frame,head)
  part(ctx,head,'Crown and cheeks',bone,(s,tier) => {
    s.loft(sections(tier,[[-.095,0,0,.015,.018],[-.071,.004,0,.049,.051],[-.034,.005,0,.069,.069],
      [.004,.006,0,.074,.072],[.035,.004,0,.07,.068],[.059,0,0,.058,.056],
      [.078,-.006,0,.036,.035],[.088,-.01,0,.016,.021]],[1,2,3,4,5,6],[2,4,5]),
    plum.face,{ rings: [36,10,5][tier], steps: tier ? 1 : 2, fixedUp: [0,1,0] })
  })
  const blue = color(plum.cere), ink = color(0x131723)
  part(ctx,head,'Bill and eyes',bone,(s,tier) => {
    s.loft(sections(tier,[[base,-.01,0,.021,.031],[.09,-.009,0,.018,.024],
      [.119,-.009,0,.013,.016],[.169,-.005,0,.006,.008],[tip,-.002,0,.001,.001]],[2],[2]),
    (_,top,side,t) => mix(blue,ink,smooth(t,.08,.76)).multiplyScalar(.93+.29*top),
    { rings: [20,6,3][tier], steps: 1 })
    for (const side of sides) {
      // Turn a round eye slightly forward. One narrow ring of dark
      // feathers surrounds the iris, with no raised brow above it.
      const ring = (d: number, r: number) => [.032+.41*d,.012+.09*d,side*(.066+.908*d),r]
      s.loft(sections(tier,[ring(-.008,.017),ring(-.002,.022),ring(.001,.022),ring(.002,.0195),
        ring(.005,.0165),ring(.007,.011),ring(.008,.002)],[2,4],[2]),
      (_,h,f,t) => color(t < .47 ? 0x39353e : t < .6 ? plum.iris : 0x080e15),
      { rings: [18,7,3][tier], steps: 1, axis: [-side*.908,0,.41] })
      if (tier) continue
      s.oval([.04,.019,side*.0705],[.0026,.0026,.002],0xfff9ef,0,6)
      s.oval([.099,-.004,side*.021],[.006,.0016,.0016],ink,-.08,4)
    }
  },true)
  part(ctx,jaw,'Lower bill',fixed(frame,jaw),(s,tier) => {
    s.loft(sections(tier,[[0,0,0,.012,.025],[.041,-.003,0,.007,.017],
      [.086,.003,0,.004,.01],[plum.bill-.004,.013,0,.001,.001]],[1],[]),
    ink,{ rings: [14,5,3][tier], steps: 1 })
  },true)
  part(ctx,lids,'Blink',fixed(frame,lids),(s,tier) => {
    for (const side of sides) {
      s.loft(sections(tier,[[0,0,side*.068,.012,.005],[0,-.015,side*.078,.023,.007],
        [0,-.026,side*.079,.023,.007],[0,-.042,side*.069,.014,.006]],[1],[1]),
      pearl,{ rings: [8,4,3][tier], steps: 1, fixedUp: [1,0,0] })
    }
  })
  return { beakTip, jaw, lids }
}

function fork(ctx: Coat, body: Group) {
  const fan = joint(body,'Tail fan',-.174,.014)
  const hold = strand(body.parent!,body,[{ bone: fan, at: V(-.205,.014), way: V(-1,0), soft: .05 }])
  // Twelve vanes. The middle pair end first, the outer pair form
  // two fine points even when the fan closes under the folded hands.
  part(ctx,fan,'Forked tail',hold,(s,tier) => {
    for (let i = 0; i < 12; i++) {
      const f = (i-5.5)/5.5, z = f*plum.fan
      const end = -.317 + plum.wedge*f**4
      const y = .008 - .012*f*f
      s.loft(sections(tier,[[end,y,z,.001,tier ? .018 : .005],[end+.025,y,.96*z,.005,.026],
        [end*.74,y+.006,z*.78,.009,.035],[end*.36,y+.004,z*.47,.013,.026],
        [.012,0,z*.18,.014,.016]],[2],[2]),(v,h,edge,t) =>
        plum.tail(v,h,edge,t).multiplyScalar(1.12-.22*edge*edge),{ rings: [6,4,3][tier], steps: 1 })
    }
  })
  return (p: BirdPose, brake: number) => {
    fan.scale.z = .25 + .75*Math.max(brake,p.tail)
    fan.rotation.set(p.tailTwist,0,p.tailPitch + .23*brake - .17*(1-p.level) + .034*p.flap,'ZXY')
  }
}

function leg(ctx: Coat, body: Group, side: number) {
  const frame = body.parent!, z = .047*side
  const upper = joint(body,'Shin',-.022,-.051,z)
  const lower = joint(upper,'Ankle')
  const foot = joint(lower,'Foot')
  const bones = { upper, lower, foot }, lengths = { upper: .063, lower: .055, fore: true }
  const goal = { at: V(0,-branch+.006,z), turn: new Quaternion(), pole: V(-1,0) }
  solveLimb(bones,frame,lengths,goal)
  part(ctx,upper,'Flank',fixed(frame,upper),(s,tier) => {
    s.loft(sections(tier,[[0,0,0,.023,.02],[0,-.034,0,.018,.016],[0,-.054,0,.009,.008],
      [0,-.064,0,.007,.007]],[1],[]),pearl,{ rings: [9,4,3][tier], steps: tier ? 1 : 2 })
  })
  part(ctx,lower,'Shank',fixed(frame,lower),(s,tier) => {
    s.tube(sections(tier,[[0,0,0,.008],[0,-.018,0,.007],[0,-.044,0,.0055],[0,-lengths.lower,0,.007]],[],[]),
      (_,h,f,t) => mix(color(0x292638),color(plum.leg),t),[7,4,3][tier],1)
  })
  const toes = joint(foot,'Toes',.017,0)
  part(ctx,foot,'Web and heel',fixed(frame,foot),(s,tier) => {
    s.tube(sections(tier,[[.018,0,0,.006],[0,0,0,.006],[-.021,-.008,0,.004],
      [-.027,-.021,0,.003],[-.023,-.03,0,.001]],[2],[]),plum.leg,tier ? 3 : 5,1)
    s.loft(sections(tier,[[0,-.002,0,.003,.006],[.018,-.002,0,.002,.014],[.025,-.003,0,.001,.016]],[],[]),
      0xdecda0,{ rings: tier ? 3 : 6, steps: 1 })
  })
  part(ctx,toes,'Three front toes',fixed(frame,toes),(s,tier) => {
    for (const i of [-1,0,1]) {
      const x = .047 - .011*Math.abs(i), w = i*.024
      s.tube(sections(tier,[[-.012,0,w*.2,.004],[0,0,w*.55,.004],[x*.62,-.006,w,.0034],
        [x*.88,-.014,w,.0026],[x*.96,-.023,w,.0007]],[2],[]),plum.leg,tier ? 3 : 5,1)
    }
  })
  return (p: BirdPose) => {
    const down = smooth(p.legs,.08,.75), tucked = 1-down
    const reach = down*(1-p.grip)
    goal.at.set(-.116*tucked + .061*reach, .006-branch + .105*tucked - .016*reach, z*(1-.36*tucked))
    goal.turn.setFromAxisAngle(across,-3.05*tucked - .08*reach)
    goal.pole.set(-down,tucked,-.57*side*p.grip)
    solveLimb(bones,frame,lengths,goal)
    toes.rotation.z = -.97*p.grip
    toes.scale.z = 1 - .36*p.grip
  }
}

export function whiteTern(ctx: Coat, root: Group): BirdModel & { pose(p: TernPose, t: number): void } {
  const offset = ctx.random()*2*Math.PI
  const frame = joint(root,plum.name)
  frame.scale.setScalar(plum.length)
  const body = joint(frame,'Mantle')
  const chest = joint(body,'Breast',.07,0)
  const nape = joint(chest,'Nape',.078,.017)
  const head = joint(nape,'Head',.08,.02)
  const neck = new Chain([chest,nape],head,[.56,1.14],[.32,.68])
  const spine = strand(frame,body,[
    { bone: chest, at: V(.093,0), way: ahead, soft: .056 },
    { bone: nape, at: V(.17,.019), way: ahead, soft: .042 },
    { bone: head, at: V(.206,.037), way: V(1,-.15), soft: .034 },
  ])
  const wings = mantle(ctx,body,spine)
  const steer = fork(ctx,body)
  const legs = sides.map(side => leg(ctx,body,side))
  const { beakTip, jaw, lids } = face(ctx,head,frame)
  const angles = new Euler(), look = new Quaternion(), inverse = new Quaternion(), origin = V(0,0)
  return {
    beakTip, length: plum.length, span: plum.span, perch: V(0,-branch*plum.length),
    pose(p: TernPose, t: number) {
      const rest = 1-p.level, preen = rest*(p.preen ?? 0)
      const ripple = Math.sin(2.69*t+offset)
      const breath = rest*.015*Math.sin(2.16*t+offset)
      const brake = smooth(p.legs,.06,.58)*(1-smooth(p.grip,.03,.96))
      const rise = -.017*(p.strokeSpeed ?? 0)*p.level*p.spread
      body.position.y = rise
      body.rotation.z = (.5-.13*p.grip)*rest + .42*brake + breath
      wings(p,ripple,brake)
      steer(p,brake)
      for (const step of legs) step(p)
      // The neck follows the look. For a preen the base turns first,
      // leaving the bill free to comb back along one folded wing.
      const yaw = p.headYaw*(1-preen)
      neck.spread(-.39*yaw - 1.22*preen,.19*rest + .32*preen - breath - rise/.115)
      const pitch = -p.headPitch*(1-preen) - (.54 + .06*ripple)*preen
      look.setFromEuler(angles.set(-root.rotation.x + .17*Math.sin(yaw),-yaw - 2.94*preen,pitch,'YZX'))
      look.premultiply(inverse.copy(body.quaternion).invert())
      carryHead(neck,head,origin,look,2.12)
      jaw.rotation.z = -.33*p.beak - .065*preen*(1+ripple)
      const blink = 1-smooth(Math.abs(Math.sin(t*.78+offset+.11*ripple)),.007,.065)
      lids.scale.set(.35+.65*blink,.08+.92*blink,.61+.39*blink)
    },
  }
}
