import * as THREE from 'three/webgpu'
import { color, joint, mix, sides, smooth, Sculpt, type Coat } from '../../worldFauna/sculpt'
import { carryHead, placeOf } from '../../chain'
import { fixed, strand } from '../../worldFauna/skin'
import { legs } from './shared'
import { at, V, valleySkeleton, pelt, sockets, lids, tailFur, finishCoat, type ValleyBones } from './pelt'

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

function mantle(ctx: Coat, b: ValleyBones, cub: boolean, fur: THREE.Color, end: number) {
  const root = b.rig.root, hide = pelt(b, bearLegs, true), eyes = sockets(b, true, cub)
  const body = new Sculpt(ctx, root, 'Sierra black bear', false, hide.back)
  const poll = at(b.head, root), size = b.head.scale.x
  const face = (x: number, y: number, h: number, w: number) =>
    [poll.x + x * size, poll.y + y * size, 0, h * size, w * size]
  // The rump stands above the blades. The cub's deeper flank rounds into its cheek.
  body.loft([
    [-.674,.675,0,.068,.079],[-.619,.66,0,.211,.195],[-.516,.655,0,.308,.258],
    [-.398,.667,0,.346,.288],[-.287,.657,0,.342,.29],[-.158,.633,0,.325,.283],
    [-.043,.616,0,cub ? .34 : .314,cub ? .301 : .267],[.082,.626,0,.304,.246],
    [.196,.646,0,.316,.241],[.295,.657,0,.322,.249],[.387,.66,0,.298,.23],
    [.461,.678,0,.246,.201],[.52,.698,0,.197,.172],
    face(-.064,-.045,.176,.157),face(.002,-.009,.155,.15),face(.055,.001,.139,.139),
    face(.106,-.007,.114,.116),face(.139,-.017,.088,.099),
    face(end*.68,-.034,.066,.084),face(end*.84,-.037,.061,.078),
    face(end*.96,-.034,.055,.063),face(end,-.032,.037,.043),
  ], (p,h,f) => {
    const x = (p.x - poll.x) / size
    const warm = .28 + .18 * h + .12 * Math.cos(p.x * 9 + p.y * 14)
    const wool = mix(mix(fur, umber, warm), dark, .48 * smooth(-h, .15, .99))
    const mask = mix(wool, dark, smooth(x, -.05, .098) * .5)
    const throat = smooth(p.x,.31,.457) * (1 - smooth(Math.abs(p.x - .503 + .42 * Math.abs(p.z)), .015, .084)) * smooth(-h, .42, .99)
    const bridge = smooth(x, .093 + .044 * h, .185 + .039 * h)
    return mix(mix(mask, cinnamon, .43 * throat), mix(umber,cinnamon,.67 - .31 * h), bridge)
  }, {rings:14, nearRings:22, steps:2, fixedUp:[0,1,0], sockets:[...hide.legs.map(l => l.socket), ...eyes]})
  const blink = lids(ctx, body, b, eyes, fur)
  hide.legs.forEach(({ socket, skin, elbow, wrist, pad: sole }, i) => {
    const { footX:x, footZ:z, fore } = bearLegs[i]
    const row = (shift: number, y: number, h: number, w: number) =>
      [lerp(x, elbow.x, shift), y, z, h, w]
    const bulge = fore ? 1 : 1.055
    const broad = cub ? 1.09 : 1
    body.over(skin).limb(socket, [
      row(.54,elbow.y-.041,.123*bulge,.108),row(.51,elbow.y-.073,.112*bulge,.102),
      row(.39,lerp(elbow.y,wrist.y,.54),.098,.091),row(.18,wrist.y+.032,.089,.082),
      row(.04,wrist.y,.081,.078),row(0,.166,.081,.078),row(0,.123,.085,.084),
      [x+.017,.094,z,.105,.092*broad],[x+.027,.078,z,.115,.097*broad],
      [x+.034,.062,z,.123,.099*broad],[x+.037,.048,z,.127,.099*broad],
      [x+.038,.033,z,.128,.098*broad],[x+.04,.016,z,.122,.091*broad],[x+.041,.004,z,.103,.077*broad],
    ], (p,h,f) => {
      const digit = Math.acos(h) * (10 / Math.PI)
      const front = (1 - smooth(digit,4,5)) * (1 - smooth(p.y,.038,.098))
      if (front) {
        const valley = .5 - .5*Math.cos(Math.PI*digit)
        p.y -= .004*valley*front*smooth(p.y,.014,.044)
        const rounding = .021*(1-smooth(p.y,.004,.033)) + .031*smooth(p.y,.026,.088)
        const arc = .169 - .0017*digit*digit - .006*valley - rounding
        p.x = lerp(p.x,x+arc,front)
        p.z = lerp(p.z,z+Math.sign(f)*.016*digit*broad,front)
      }
      const guard = mix(fur, dark, .37 * smooth(-p.y, -.37, -.098) + .21 * (1 - f * Math.sign(z)))
      return mix(pad,guard,smooth(p.y,.006,.027))
    }, {rings:11, nearRings:20, steps:1, fixedUp:[1,0,0]})
    body.over(fixed(root, sole))
    for (let toe = -2; toe <= 2; toe++) {
      const tip = x + .168 - .007 * toe * toe, lateral = z + toe * .032 * broad
      body.loft([[tip-.022,.043,lateral,.006],[tip+.008,.034,lateral,.005],[tip+.022,.015,lateral,.001]],
        pad, {rings:5,steps:1,near:'only'})
    }
  })
  finishCoat(ctx, body, {
    hairs:[2570,480,0,0], length:.055, root:1.115, tip:1.25,
    thick(p,n) {
      if (p.x > poll.x + .065 && p.y > poll.y - .038) return 0
      return smooth(p.y,.019,.049) * (.19 + .67 * (1 - Math.abs(n.z)) + 2.16 * (1 - smooth(p.y,.062,.153)))
    },
    lie(p,n,random,along,hair) {
      const foot = 1 - smooth(p.y,.063,.208), face = smooth(p.x,poll.x-.084,poll.x+.134)
      const sleeve = 1 - smooth(p.y,.29,.56)
      const wave = Math.sin(23*p.y + 33*p.x + 2*Math.sin(26*p.z))
      along.set(-.96 + .69*sleeve + 1.14*foot + .22*wave, -.92 - .43*sleeve,
        .24*Math.sin(27*p.z+1.6*wave) + .11*(random()-.5)).projectOnPlane(n).normalize()
      const long = smooth(-n.y,.21,.94) + sleeve*smooth(-n.x,.15,.89)
      hair.spread = .68
      hair.lift = (.74 + .14*long)*(1-.43*foot)
      const length = (.044+.023*long) * (1-.79*face) * (.69+.64*random())
      return lerp(.016,length,1-foot)
    },
  })
  return blink
}

function features(ctx: Coat, b: ValleyBones, end: number, fur: THREE.Color) {
  const { head, jaw, ears, rig:{ root } } = b
  const nose = joint(head, 'Nose tip', end+.022, -.019)
  const leather = new Sculpt(ctx, head, 'Nose pad', true, fixed(root,head))
  leather.loft([[end-.046,-.026,0,.031,.051],[end-.009,-.019,0,.038,.059],
    [end+.016,-.017,0,.026,.047],[end+.022,-.018,0,.014,.028]],0x1b1516,{rings:8,nearRings:12})
  for (const side of sides) leather.oval([end+.016,-.014,side*.032],[.007,.008,.012],0x080607,-.38,6,'only')
  leather.finish()
  const chin = new Sculpt(ctx, head, 'Lower lip', false, strand(root, head, [
    {bone:jaw, at:at(jaw,root), way:V(.48,-1), soft:.05},
  ]))
  chin.loft([[.037,-.072,0,.051,.076],[.114,-.093,0,.044,.09],[end*.7,-.103,0,.036,.072],
    [end*.91,-.092,0,.023,.057],[end*.96,-.08,0,.01,.04]],
    (p,h,f,t) => mix(mix(fur,cinnamon,.73*t),dark,smooth(h,.06,.56)), {rings:8,nearRings:12,near:true})
  chin.finish()
  ears.forEach((ear,i) => {
    const s = sides[i]
    const rim = new Sculpt(ctx,ear,'Round ear',false,fixed(root,ear))
    rim.loft([[0,-.019,0,.026,.047],[0,.037,s*.012,.032,.067],
      [.003,.078,s*.016,.029,.062],[.006,.113,s*.019,.018,.043],[.006,.126,s*.02,.006,.012]],
      (p,h,f,t) => {
        const hollow = smooth(h,.36,.96) * (1-smooth(t,.61,.92))
        p.x -= .014*hollow
        return mix(mix(fur,umber,.55*t),dark,hollow)
      }, {rings:8,nearRings:13, fixedUp:[1,0,0]})
    rim.finish()
  })
  return nose
}

export function blackBear(ctx: Coat, root: THREE.Group, kind: BearKind = 'adult') {
  const cub = kind === 'cub', end = cub ? .247 : .313
  root.scale.setScalar(bearScale[kind])
  const b = valleySkeleton(root,bearLegs,true,cub ? 1.15 : 1)
  const { rig, pelvis, loin, chest, head, neck, jaw, eyes, ears } = b
  const fur = cub ? color(0x49332a) : sable
  const blink = mantle(ctx,b,cub,fur,end)
  const nose = features(ctx,b,end,fur)
  tailFur(ctx,b,fur,dark)

  const aim = new THREE.Quaternion(), turn = new THREE.Euler()
  const target = V(), pole = V(), chin = V(), reach = V()
  const support = [1,1,1,1]
  const load = (i: number) => smooth(support[i],.82,1)
  const sway = (t: number, angle: THREE.Euler) => angle.set(0,.17*Math.sin(t*2.7),.08*Math.sin(t*3.4))
  return {
    rig, nose, eyes, ears,
    pose(p: BearLook) {
      const time = p.time ?? 0, roll = Math.PI*p.roll, tuck = smooth(p.roll,0,.34)
      const stand = p.stand*(1-p.roll), sit = p.sit*(1-p.stand)*(1-p.roll)
      const draw = sit*(p.gather ?? 0), chew = p.chew ?? 0, rub = p.scratch*stand
      const yaw = lerp(p.yaw,.29,draw), pitch = 1.31*stand + .59*sit
      const lean = Math.sin(time*2.4)
      pelvis.position.set(bearLegs[2].hipX, -.368*sit - .332*tuck, 0)
      pelvis.rotation.set(roll+.092*rub,0,pitch,'ZXY')
      loin.rotation.set(.094*rub,-.048*yaw,.073*stand-.082*sit)
      chest.rotation.set(.066*rub-.065*draw,-.046*yaw,.007*lean-.124*draw)
      b.shoulders(1-stand-sit-tuck, .009*lean - .023*sit, draw)
      support[1] = (1 - stand)*(1 - tuck)
      support[0] = support[1]*(1 - draw)
      support[2] = support[3] = (1 - sit)*(1 - tuck)
      b.balance(load)
      neck.spread(-.55*yaw,.22*p.sniff-.81*stand-.48*sit-.46*draw,.13*draw)
      aim.setFromEuler(turn.set(.19*draw,-yaw,.245*p.sniff-pitch-.37*draw+.14*tuck,'YZX'))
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
          // On its flank a cub reaches past the shoulder and rump.
          // Once on its back it tucks the legs and turns its pads up.
          const stretch = Math.sin(roll)
          const sweep = fore ? .144+.218*stretch : -.103-.23*stretch
          target.set(hipX+sweep,-.47,z*1.38).applyAxisAngle(axis,roll)
          target.y = Math.max(.15,target.y+.367)
          turn.set(roll,.17*side*stretch,fore ? -.42 : .39,'XYZ')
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
        b.step(i,weight,target,turn,pole)
      }
    },
  }
}

const axis = V(1)
