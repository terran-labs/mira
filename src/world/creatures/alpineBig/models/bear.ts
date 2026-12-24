import * as THREE from 'three/webgpu'
import { color, joint, mix, sides, smooth, type Coat } from '../../worldFauna/sculpt'
import { brow, cream, face, legs, part, skeleton } from './shared'

export type BearKind = 'adult' | 'cub'
export interface BearLook {
  stand: number
  sit: number
  roll: number
  scratch: number
  sniff: number
  yaw: number
  blink: number
}

export const bearScale = { adult:1, cub:.49 }
export const bearLegs = legs(
  {hipX:.37,hipY:.67,upper:.256,lower:.27,cannon:.16,ankle:.078,footX:.398},
  {hipX:-.39,hipY:.67,upper:.265,lower:.245,cannon:.168,ankle:.078,footX:-.413},
  .174,.192)

// Black bears in the Sierra are brown more often than black. A brown coat also keeps its shape in
// the shade of the firs, where a black one was a hole in the picture.
const night = color(0x3d2b24), sable = color(0x76523a), chestnut = color(0x8a6244)
const cinnamon = color(0xc09a6e), lip = color(0x22191a)
const { lerp } = THREE.MathUtils

export function blackBear(ctx: Coat, root: THREE.Group, kind: BearKind = 'adult') {
  const cub = kind === 'cub'
  root.scale.setScalar(bearScale[kind])
  const fur = cub ? color(0x5e4232) : sable
  const { rig, body, limb, settle } = skeleton(ctx,root,bearLegs,fur,true)
  part(ctx,body,'Black bear mantle',(s,d) => {
    // A level back, a full rump and a deep chest. The coat falls in
    // warmer bands as it turns under the belly.
    const rows = [[-.661,.024,0,.064,.071],[-.599,.018,0,.203,.187],
      [-.463,-.002,0,.314,.269],[-.286,-.011,0,.328,.288],
      [-.055,-.028,0,cub ? .352 : .318,cub ? .306 : .282],
      [.152,-.023,0,.314,.264],[.344,-.007,0,.303,.243],
      [.486,.004,0,.252,.201],[.554,.028,0,.177,.17],[.608,.047,0,.082,.095]]
    s.loft(d === 2 ? [rows[0],rows[2],rows[4],rows[6],rows[8],rows[9]] : rows,
      (p,h,f,t) => {
        const guard = mix(fur,night,.28+.4*h+.11*Math.cos(14*f+23*t))
        return mix(guard,chestnut,.43*smooth(-h,.23,.98)+.16*smooth(h,.76,1))
      }, {rings:[19,11,6][d],steps:d ? 1 : 2,coat:d ? 0 : .027})
    if (d < 2) s.loft([[-.564,.097,0,.047],[-.658,.073,0,.061],[-.704,.02,0,.029]],
      night,{rings:d ? 6 : 9,steps:d ? 1 : 2})
  })

  const neck = joint(body,'Ruff',.38,.035)
  part(ctx,neck,'Cinnamon bib',(s,d) => {
    const rows = [[-.099,-.014,0,.191],[.039,.026,0,.24,.208],
      [.17,.016,0,.214,.189],[.268,0,0,.166,.161],[.346,0,0,.122]]
    s.loft(d === 2 ? [rows[0],rows[2],rows[4]] : rows,(p,h,f,t) => {
      const bib = 1-smooth(Math.abs(t-.54+.42*Math.abs(f)),.03,.17)
      return mix(mix(fur,night,.45*h+.29*t),cream,bib*smooth(-h,.54,.98)*(cub ? .68 : .38))
    },{rings:[15,8,4][d],steps:d ? 1 : 2,coat:d ? 0 : .027})
  })
  const head = joint(body,'Bear skull')
  head.scale.setScalar(cub ? 1.22 : 1)
  const end = cub ? .229 : .298
  part(ctx,head,'Honey muzzle',(s,d) => {
    const rows = [[-.178,.012,0,.06],[-.124,.008,0,.14,.151],[-.056,.018,0,.167,.177],
      [.052,.009,0,.159,.165],[.122,-.009,0,.129,.136],
      [end*.72,-.042,0,.098,.103],[end*.94,-.057,0,.076,.084],[end,-.046,0,.046,.065]]
    s.loft(d === 2 ? [rows[0],rows[2],rows[4],rows[6],rows[7]] : rows,
      (p,h,f,t) => {
        const mask = mix(night,fur,.25+.58*Math.abs(f))
        const bridge = smooth(t,.49+.12*h,.77+.11*h)
        return mix(mask,mix(chestnut,cinnamon,.61-.39*h),bridge)
      },{rings:[17,10,5][d],steps:d ? 1 : 2,coat:d ? 0 : .009,grain:2})
    if (!d) {
      s.loft([[.066,-.081,0,.046,.076],[end*.59,-.118,0,.045,.076],
        [end*.9,-.111,0,.024,.063],[end*.96,-.089,0,.009,.034]],
        brow,{rings:9,steps:2})
      for (const side of sides) {
        s.tube([[end*.46,-.087,side*.098,.002],[end*.7,-.103,side*.081,.006],
          [end*.92,-.097,side*.056,.004],[end*.966,-.093,0,.002]],lip,6)
        s.tube([[.039,.071,side*.145,.005],[.085,.073,side*.139,.014],
          [.124,.048,side*.115,.004]],chestnut,7)
      }
    }
  })
  const { eyes,nose } = face(ctx,head,.094,.033,.142,cub ? .036 : .029,end,-.04,.077)
  const ears = sides.map(side => {
    const ear = joint(head,'Round ear',-.069,.122,side*.099)
    if (cub) ear.scale.setScalar(1.15)
    part(ctx,ear,'Ear velvet',(s,d) => {
      const rows = [[0,-.012,0,.022,.042],[0,.036,side*.017,.032,.068],
        [-.005,.081,side*.023,.027,.062],[-.008,.113,side*.025,.019,.039],[-.011,.124,side*.023,.006,.01]]
      s.loft(d === 2 ? [rows[0],rows[2],rows[4]] : rows,
        (p,h,f,t) => mix(night,chestnut,smooth(-h,.26,.84)*(1-smooth(t,.59,.91))),
        {rings:[11,7,4][d],steps:d ? 1 : 2,coat:d ? 0 : .006})
    })
    return ear
  })

  const spine = new THREE.Quaternion(), angles = new THREE.Euler()
  const reach = new THREE.Vector3(), forward = new THREE.Vector3(1,0,0)
  const hanging = [.27,1.22,.04,-.59], seated = [.16,.74,.32,-.13]
  const haunch = [1.31,1.44,.61,.34]
  const frontCurl = [-.62,1.48,.14,-.48], rearCurl = [1.27,-1.02,.65,.38]
  return {
    rig, nose, eyes, ears,
    pose(p: BearLook) {
      const roll = Math.PI*p.roll
      const standing = p.stand*(1-p.roll), sitting = p.sit*(1-p.stand)*(1-p.roll)
      const pitch = 1.445*standing+1.06*sitting
      const rub = p.scratch*standing
      const tuck = smooth(p.roll,0,.25)
      body.quaternion.copy(rig.trunk.quaternion).multiply(spine.setFromEuler(angles.set(roll+.105*rub,0,pitch)))
      // Pivot over the planted hips. The shoulders can rub sideways without
      // translating the hind paws, and the head counter-rotates to look ahead.
      body.position.set(.39,0,0).applyQuaternion(body.quaternion)
      body.position.x -= .39
      body.position.y += lerp(.67-.357*sitting,.339,tuck)
      for (let i = 0; i < 4; i++) {
        const front = i < 2
        if (p.roll > 0) limb(i,tuck,front ? frontCurl : rearCurl,0,roll)
        else if (front) limb(i,standing+sitting,standing ? hanging : seated,.27*(standing+sitting))
        else limb(i,sitting,haunch,.11*sitting)
      }
      if (sitting || p.roll) settle()
      const lifted = standing+sitting
      head.position.set(.682+.028*p.sniff-.061*lifted,.053+.074*p.sniff-.103*lifted-.044*tuck,.092*Math.sin(p.yaw))
      head.rotation.set(0,-p.yaw,-pitch+.28*p.sniff-.045+.21*tuck,'YZX')
      reach.subVectors(head.position,neck.position)
      neck.scale.x = reach.length()/.31
      neck.quaternion.setFromUnitVectors(forward,reach.normalize())
      eyes.scale.y = Math.max(.02,1-p.blink)
      for (let i = 0; i < 2; i++) ears[i].rotation.set(sides[i]*(.17-.13*p.sniff),-.21*p.yaw,-.11*p.sniff)
    },
  }
}
