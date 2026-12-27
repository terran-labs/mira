/** Short-legged mammals of the Alpine valley. Dimensions in the standing pose, metres. */
import * as THREE from 'three/webgpu'
import type { LegSpec } from '../plan'
import { standLeg } from '../rig'
import { joint, smooth, type Paint, type Sculpt, type Socket } from './sculpt'
import { strand, type Hold, type Link } from './skin'

const V = THREE.Vector3
export const cut = (bone: THREE.Object3D, x: number, soft: number): Link =>
  ({ bone, at: new V(x, 0, 0), way: new V(1, 0, 0), soft })

/** Capture the IK standing pose before parenting. The same weight field covers
 * the sides of the trunk, the rim cut into it and the limb sewn to that rim. */
export function smallLegs(back: Hold, specs: readonly LegSpec[], front: THREE.Group, rear: THREE.Group) {
  const { root } = back
  const legs = specs.map(spec => {
    const { fore, hipX, hipY: h, hipZ, footX, footZ, ankle } = spec
    const side = Math.sign(hipZ)
    const name = (side > 0 ? 'Right ' : 'Left ') + (fore ? 'fore ' : 'hind ')
    const limb = {
      upper: joint(root, name + (fore ? 'upper arm' : 'thigh')),
      lower: joint(root, name + (fore ? 'forearm' : 'shin')),
      cannon: joint(root, name + (fore ? 'wrist' : 'hock')),
      foot: joint(root, name + 'paw'),
    }
    standLeg(limb, spec)
    const elbow = limb.lower.position.clone(), wrist = limb.cannon.position.clone()
    const down = new V(0, -1, 0)
    const hold = strand(root, limb.upper, [
      { bone: limb.lower, at: elbow, way: down, soft: .24*h },
      { bone: limb.cannon, at: wrist, way: down, soft: .14*h },
      { bone: limb.foot, at: new V(footX, ankle, footZ), way: down, soft: .085*h },
    ])
    const socket: Socket = {
      at: new V(hipX, h*.62, hipZ), way: new V(0, -1, side*.6),
      along: h*(fore ? .26 : .42), across: h*(fore ? .23 : .29),
    }
    const girdle = fore ? front : rear
    girdle.attach(limb.upper)
    limb.upper.attach(limb.lower)
    limb.lower.attach(limb.cannon)
    limb.cannon.attach(limb.foot)
    return { limb, spec, elbow, wrist, hold, socket }
  })
  const skin: Hold = {
    root, bones: [...back.bones, ...legs.flatMap(l => l.hold.bones)],
    weigh(p, amount, shares) {
      const leg = legs.find(({ spec }) => spec.fore === (p.x > 0) && spec.hipZ * p.z > 0)
      if (!leg) return back.weigh(p, amount, shares)
      const { hipX, hipY, hipZ, fore } = leg.spec
      const side = smooth(Math.abs(p.z / hipZ), .11, .83)
      const across = 1 - smooth(Math.abs((p.x - hipX) / hipY), .12, fore ? .54 : .87)
      const height = p.y / hipY
      const share = side * across * (1 - smooth(height, .47, fore ? 1.17 : 1.35))
      if (share < 1) back.weigh(p, amount*(1-share), shares)
      if (share > 0) leg.hold.weigh(p, amount*share, shares)
    },
  }
  return { skin, legs, sockets: legs.map(l => l.socket), joints: legs.map(l => l.limb) }
}

/** Rounded haunch, knee, hock and heel. Level rings leave room for the leg to fold.
 * Keep a full rim at the far level even on the chipmunk's little forearm. */
export function foldLeg(body: Sculpt, leg: ReturnType<typeof smallLegs>['legs'][number], shade: Paint) {
  const { spec, elbow, wrist, socket, hold } = leg
  const { footX: x, footZ: z, hipY: h, hipX, fore, ankle } = spec
  const w = fore ? h*.18 : h*.30
  const k = elbow.x*.64 + x*.36
  const y = Math.max(wrist.y + .1*h, Math.min(.54*h, elbow.y))
  body.over(hold)
  body.limb(socket, [
    [hipX*.69+k*.31, .65*h, z*1.07, Math.max(.0115,w*1.25), w],
    [k, y, z*1.02, w, w*.89],
    [k*.54+wrist.x*.46, .5*(y+wrist.y), z, w*.69, w*.61],
    [wrist.x, wrist.y, wrist.z, w*.50, w*.47],
    [x, ankle*1.25, z, w*.44, w*.45],
    [x, ankle*.58, z, w*.40, w*.44],
  ], (p,top,side,t) => {
    p.y += .14*h*side*Math.sign(z)*(1-smooth(t, 0, .4))
    return shade(p,top,side,t)
  }, { rings: 8, nearRings: 10, steps: 2, fixedUp: [1,0,0] })
}
