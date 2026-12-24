import * as THREE from 'three/webgpu'
import { color, joint, mix, sides, Sculpt, type Coat } from '../../worldFauna/sculpt'
import type { LegSpec } from '../../plan'
import type { CreatureRig } from '../../rig'

export const cream = color(0xe7d6b8), black = color(0x2e221d), ivory = color(0xf3e5c9)
export const velvet = color(0x664637), brow = color(0x473327)

// Select the profiles deliberately. A thin antler or the round rim of an
// ear can still define the silhouette after individual toes disappear.
export function part(ctx: Coat, parent: THREE.Group, name: string,
  sculpt: (s: Sculpt, level: number) => void, gloss = false, last = 2) {
  const single = { ...ctx, batch: undefined, mobile: false }
  if (!ctx.batch) {
    const s = new Sculpt(single, parent, name, gloss)
    sculpt(s, 0)
    return s.finish(true)
  }
  const anchor = joint(parent, name)
  const staging = new THREE.Group()
  const levels = [0, 1, 2].map(level => {
    if (level > last) return
    const s = new Sculpt(single, staging, name, gloss)
    sculpt(s, level)
    return (s.finish(true) as THREE.Mesh).geometry as THREE.BufferGeometry
  })
  ctx.batch.add(anchor, gloss, levels)
  return anchor
}

export function legs(fore: Omit<LegSpec,'hipZ'|'footZ'|'fore'>, hind: typeof fore, hip: number, foot: number) {
  return [true,false].flatMap(front => [1,-1].map(side => ({
    ...(front ? fore : hind), fore:front, hipZ:hip*side, footZ:foot*side,
  })))
}

// Frame for the load-bearing skeleton and for poses off the walking cycle.
// Keep the rig's solved joints intact so a second pose at the same instant
// starts with the very same planted feet.
export function skeleton(ctx: Coat, root: THREE.Group, specs: readonly LegSpec[], fur: THREE.Color, bear: boolean) {
  const height = specs[0].hipY
  const trunk = joint(root,'Walking trunk',0,height)
  const body = joint(root,'Spine',0,height)
  const controls = specs.map(() => ({
    upper:joint(root,'Hip'), lower:joint(root,'Knee'), cannon:joint(root,'Hock'), foot:joint(root,'Sole'),
  }))
  const rig: CreatureRig = { root, trunk, legs:controls, fold:bear ? [.63,.43] : [.89,.54] }
  const limbs = specs.map(({upper:u,lower:l,cannon:c,fore,hipZ},i) => {
    const source = controls[i]
    const length = [u,l,c]
    const driver = [source.upper,source.lower,source.cannon,source.foot]
    const skin = ['Upper leg','Shin','Cannon','Foot'].map(name => joint(root,name))
    const upperWidth = bear ? .162 : fore ? .141 : .183
    const widths = bear ? [upperWidth,.108,.078,.076] : [upperWidth,.083,.041,.034]
    for (let j = 0; j < 3; j++) {
      const a = widths[j], b = widths[j+1], len = length[j]
      part(ctx,skin[j],'Leg fur',(s,d) => {
        const side = j ? 1 : .72
        const rows = [[0,a*.56,0,a*.6,a*side*.66],[0,0,0,a,side*a],
          [0,-len*.36,0,a*.99,side*a],[0,-len,0,b,b*.91],[0,-len-.52*b,0,b*.73]]
        const shape = d === 2 ? (j ? [rows[1],rows[4]] : [rows[0],rows[2],rows[4]])
          : j ? [rows[0],rows[1],rows[3],rows[4]] : rows
        s.loft(shape,(p,h,f,t) => mix(fur,black,.07+j*.21+t*.16-h*.09),
          {rings:d === 2 ? 4 : d ? 6 : 10-j,steps:d || j === 2 ? 1 : 2,
            coat:!d && j === 0 ? .016 : 0,direction:1})
      })
    }
    part(ctx,skin[3],bear ? 'Plantigrade paw' : 'Paired hoof',(s,d) => {
      if (bear) {
        const heel = fore ? -.074 : -.118
        const rows = [[heel,.039,0,.031,.057],[-.018,.073,0,.073,.094],
          [.062,.061,0,.061,.099],[.121,.039,0,.037,.084],[.145,.036,0,.018,.048]]
        s.loft(d === 2 ? [rows[0],rows[2],rows[4]] : rows,fur,{rings:[9,6,4][d],steps:d ? 1 : 2})
        if (!d) {
          for (let toe = -2; toe <= 2; toe++) {
            const x = .168-.007*toe*toe, z = toe*.034
            s.tube([[.085,.042,z,.024],[x-.026,.032,z,.027],[x,.025,z,.012]],black,5,1)
          }
          s.oval([.023,.01,0],[.083,.01,.064],0x453632,0,6)
        }
      } else if (!d) {
        for (const toe of sides) {
          s.loft([[-.045,.043,toe*.017,.031,.021],[0,.049,toe*.019,.049,.024],
            [.076,.031,toe*.024,.031,.023],[.106,.016,toe*.023,.014,.016]],
          0x392c26,{rings:7,steps:1})
        }
      } else {
        s.loft([[-.035,.047,0,.047,.04],[.103,.023,0,.023,.041]],black,{rings:d === 2 ? 4 : 6,steps:1})
      }
    })
    return { driver, skin, length, side:Math.sign(hipZ) }
  })
  const euler = new THREE.Euler(), target = new THREE.Quaternion()
  // At rest, reconstruct the chain from its upper pivot rather than
  // interpolating endpoints, which would pull the knees apart.
  function limb(i: number, blend: number, angles: readonly number[], splay = 0, roll = 0) {
    const { driver, skin, length, side } = limbs[i]
    const spec = specs[i]
    for (let j = 0; j < 4; j++) {
      const node = skin[j]
      node.quaternion.copy(driver[j].quaternion)
      if (!blend) {
        node.position.copy(driver[j].position)
        continue
      }
      euler.set(roll - side*splay,0,angles[j])
      node.quaternion.slerp(target.setFromEuler(euler),blend)
      if (!j) {
        node.position.set(spec.hipX,0,spec.hipZ).applyQuaternion(body.quaternion).add(body.position)
      } else {
        const prev = skin[j-1]
        node.position.set(0,-length[j-1],0).applyQuaternion(prev.quaternion).add(prev.position)
        if (j === 3) node.position.y -= Math.cos(roll)*spec.ankle
      }
    }
  }
  // When folding a leg, its knee travels through an arc. Lift the whole
  // resting pose just enough to keep a passing knee or toe above the turf.
  // Never interfere with a planted stride from the terrain solver.
  const tip = new THREE.Vector3()
  function settle() {
    let lift = 0
    for (const {skin} of limbs) {
      const sole = skin[3]
      tip.set(bear ? .16 : .103,bear ? .021 : .015,0).applyQuaternion(sole.quaternion)
      lift = Math.max(lift, (bear ? .1 : .074)-skin[1].position.y,
        (bear ? .08 : .039)-skin[2].position.y,
        -sole.position.y, -sole.position.y-tip.y)
    }
    if (lift > 0) {
      body.position.y += lift
      for (const {skin} of limbs) for (const node of skin) node.position.y += lift
    }
  }
  return { rig, body, limb, settle }
}

// Amber iris, black cornea and a small catchlight. Keep the moist nose
// on the skull so it never blinks with the eyes.
export function face(ctx: Coat, head: THREE.Group, x: number, y: number, z: number,
  r: number, noseX: number, noseY: number, width: number) {
  const eyes = joint(head,'Eyelids',x,y)
  const nose = joint(head,'Nose tip',noseX+width*.65,noseY)
  part(ctx,eyes,'Corneas',(s,d) => {
    for (const side of sides) {
      s.oval([0,0,side*z],[r*1.11,r*.87,r*.61],0x56341e,0,d ? 6 : 10)
      if (!d) {
        s.oval([r*.17,r*.03,side*(z+r*.28)],[r*.84,r*.72,r*.48],0x110f0d,0,8)
        s.oval([r*.49,r*.34,side*(z+r*.69)],[r*.16,r*.145,r*.14],0xfff8ee,0,5)
      }
    }
  },true,1)
  part(ctx,head,'Rhinarium',(s,d) => {
    s.oval([noseX,noseY,0],[width*.65,width*.55,width],0x251f1e,-.22,d ? 6 : 10)
    if (!d) for (const side of sides)
      s.oval([noseX+width*.44,noseY+.005,side*width*.57],[width*.17,width*.135,width*.19],0x100e0c,.37,5)
  },true,1)
  return { eyes,nose }
}
