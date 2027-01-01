import * as T from 'three/webgpu'
import { Chain, carryHead, placeOf } from '../../chain'
import { solveLimb } from '../../rig'
import { joint, mix, color, sides, smooth, Sculpt, type Coat, type Socket } from '../../worldFauna/sculpt'
import { fixed, strand, type Hold } from '../../worldFauna/skin'
import type { Slope } from './types'

/** A centimetre frame keeps even the jerboa's ankles above Sculpt's
 * metre-scale detail cutoffs. Only explicitly marked trim disappears. */
export function skeleton(root: T.Group) {
  const frame = joint(root, 'skeleton')
  frame.scale.setScalar(.01)
  return frame
}

export const V = (x = 0, y = 0, z = 0) => new T.Vector3(x,y,z)
export const grain = .032
export const dark = color(0x261b20), milk = color(0xffedcf)
const down = V(0,-1)
const at = V(), pole = V(), turn = new T.Quaternion()
const up = V(0,1), normal = V()

/** Tilt the whole stance onto the sampled plane. The long toes, heels
 * and tail then share one surface even as the animal turns in place. */
export function onSand(frame: T.Group, { slopeX = 0, slopeZ = 0 }: Slope) {
  frame.quaternion.setFromUnitVectors(up,normal.set(-slopeX,1,-slopeZ).normalize())
}

/** Cutting a socket can leave complete rings of unused vertices inside
 * the opening. They have no surface normal and would still be skinned
 * for bounds. Keep the seam copies that are referenced by either side. */
export function trimSockets(g: T.BufferGeometry) {
  const index = g.index!.array
  const slot = new Int32Array(g.attributes.position.count).fill(-1)
  for (const i of index) slot[i] = 0
  let count = 0
  for (let i=0;i<slot.length;i++) if (slot[i]===0) slot[i] = count++
  if (count===slot.length) return
  for (let i=0;i<index.length;i++) index[i] = slot[index[i]]
  for (const [name,attribute] of Object.entries(g.attributes)) {
    const { array,itemSize,normalized } = attribute
    for (let i=0;i<slot.length;i++) {
      if (slot[i]>=0 && slot[i]!==i) array.copyWithin(slot[i]*itemSize,i*itemSize,(i+1)*itemSize)
    }
    g.setAttribute(name,new T.BufferAttribute(array.slice(0,count*itemSize),itemSize,normalized))
  }
}

/** The sole is the foot's origin. Solve in the animal frame after moving
 * the spine, so the chest can sink between two stationary forepaws. */
export function leg(frame: T.Group, parent: T.Group, fore: boolean, side: number,
  hip: T.Vector3, foot: T.Vector3, upper: number, lower: number, ankle: number) {
  const name = (side < 0 ? 'left ' : 'right ') + (fore ? 'fore' : 'hind')
  const arm = joint(parent, name + ' upper', hip.x, hip.y, hip.z)
  const shin = joint(arm, name + ' lower')
  const paw = joint(shin, name + ' paw')
  const joints = { upper: arm, lower: shin, foot: paw }
  const spec = { upper, lower, fore, ankle }
  function plant(x: number, y: number, z: number, pitch = 0, yaw = 0, out = 0, under = 0) {
    at.set(x,y,z)
    turn.setFromEuler(angles.set(0,yaw,pitch,'YZX'))
    pole.set(fore ? -1 : 1,-under,side*out)
    return solveLimb(joints,frame,spec,{ at,turn,pole })
  }
  const angles = new T.Euler()
  plant(foot.x,foot.y,foot.z)
  const knee = V(), pivot = V()
  placeOf(shin,frame,knee)
  placeOf(arm,frame,pivot)
  return { arm, shin, paw, side, fore, plant, pivot, knee, foot, ankle }
}
export type Leg = ReturnType<typeof leg>

export function socket(l: Leg, x: number, y: number, z: number, along: number, across: number): Socket {
  return { at: V(x,y,l.side*z), way: V(0,-1,l.side*.48), along, across }
}

/** The duplicated rim gets the back's exact weights from Sculpt.limb.
 * Transfer to the arm across the haunch, then through knee and wrist.
 * The final two rings belong entirely to the paw, including the toes. */
export function limbSkin(back: Hold, l: Leg, width: number) {
  const { arm, shin, paw, pivot, knee, foot, ankle } = l
  return strand(back.root, back, [
    { bone:arm, at:pivot, way:down, soft:width*1.45 },
    { bone:shin, at:knee, way:down, soft:width*.88 },
    { bone:paw, at:V(foot.x,foot.y+ankle,foot.z), way:down, soft:ankle*.48 },
  ])
}

export function paw(body: Sculpt, back: Hold, l: Leg, hole: Socket, width: number,
  reach: number, coat: T.Color | ((p: T.Vector3) => T.Color), pad: T.Color, fine = false, thickness = 1,
  upper?: number[][]) {
  const { pivot, knee, foot, ankle, side } = l
  const z = foot.z, x = foot.x, y = foot.y, h = ankle*.48
  const first = pivot.clone().lerp(knee,.57)
  const wrist = knee.clone().lerp(V(x,y+ankle,z),fine ? .47 : .68)
  const wristRadius = h*(fine ? .72 : thickness)
  // Each foot ends in a single flattened pad. Its centre moves forwards
  // as the section broadens, leaving the heel behind the wrist.
  const shoulder = upper ?? [
    [first.x,first.y,first.z,width,width*.69],
    [knee.x,knee.y+width*.26,z,width*.81,width*.61],
    [knee.x,knee.y,z,width*.68,width*.53],
  ]
  body.over(limbSkin(back,l,width)).limb(hole,[
    ...shoulder,
    [wrist.x,wrist.y,z,wristRadius*.93,wristRadius*.88],
    [x,y+ankle,z,wristRadius,wristRadius*.91],
    [x+reach*.26,y+h,z,reach*.63,h*1.31],
    [x+reach*.33,y+h*.6,z,reach*.69,h*1.38],
    [x+reach*.34,y+h*.16,z,reach*.57,h*1.23],
    [x+reach*.34,y,z,reach*.4,h*.88],
  ], (p,_,f) => typeof coat==='function'
    ? mix(coat(p),pad,smooth(ankle-p.y,-1.62,.8))
    : mix(coat,pad,smooth(knee.y-p.y,-width,width*1.1)+.26*smooth(-f*side,0,1)),
  { rings:9, nearRings:10, steps:2, fixedUp:[1,0,0], grain })
}

/** Hold the face in the animal frame even while the back and neck bend. */
export function neckMotion(frame: T.Group, chest: T.Group, base: T.Group, middle: T.Group, head: T.Group) {
  const neck = new Chain([base,middle],head,[1.32,1.12],[.56,.44])
  const parent = new T.Quaternion(), wanted = new T.Quaternion(), position = V(), angles = new T.Euler()
  const centre = V()
  return (yaw: number, pitch: number, bend: number, nod: number, tilt = 0) => {
    neck.spread(bend,nod)
    placeOf(chest,frame,position,parent)
    // Look in the visitor's direction independently of the slope underfoot.
    parent.premultiply(frame.quaternion)
    wanted.setFromEuler(angles.set(tilt,yaw,pitch,'YZX')).premultiply(parent.invert())
    carryHead(neck,head,centre,wanted,1.68)
  }
}

/** A dark limbal ring around a shallow cornea, with the catchlight
 * tucked into the upper third. Both eyes close on a level seam. */
export function eyes(ctx: Coat, frame: T.Group, head: T.Group, x: number, y: number, z: number,
  radius: number, iris = color(0x653925), owl = false) {
  const line = joint(head,'eyes',x,y)
  const glass = new Sculpt(ctx,line,'corneas',true,fixed(frame,line))
  for (const s of sides) {
    const profile = [[-.64,.47],[-.31,.95],[0,1],[.21,.88],[.32,.67],[.39,.57],[.44,.08]]
    const face = owl ? 1 : .61, flank = owl ? 0 : .792
    glass.loft(profile.map(([d,r]) => [d*radius*face,0,s*(z+d*radius*flank),r*radius]),
      (_,h,__,u) => owl ? mix(iris,dark,smooth(u,.69,.84))
        : mix(dark,iris,smooth(u,.19,.41)*(1-smooth(u,.67,.82))*(.87-.12*h)),
      { rings:10, nearRings:12, steps:2, fixedUp:[0,1,0] })
    glass.oval([radius*(.37*face+.19*flank),.31*radius,s*(z+radius*(.37*flank-.19*face))],
      [radius*.12,radius*.138,radius*.13],0xfff7e5,0,6,'only')
  }
  glass.finish()
  return (blink: number) => { line.scale.y = 1-.958*blink }
}

export function whiskers(face: Sculpt, x: number, y: number, z: number, length: number, thin?: true) {
  for (const s of sides) for (const i of [-1,0,1]) {
    face.loft([[x,y,s*z,length*.011],[x+length*.08,y+length*.09*i,s*(z+length*.46),length*.007],
      [x+length*(.21*i-.09),y+length*(.22*i-.055),s*(z+length),length*.001]],
    milk,{ rings:thin && face.mobile ? 9 : 4, steps:2, near:'only', thin:thin ? 'whisker' : undefined })
  }
}
