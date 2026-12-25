import { Quaternion, Vector3, type Group } from 'three/webgpu'
import { solveLimb } from '../../rig'
import { placeOf } from '../../chain'
import { color, joint, mix, smooth, type Coat, type Sculpt, type Socket } from '../../worldFauna/sculpt'
import { fixed, strand } from '../../worldFauna/skin'
import { part, type Plumage, type Tier } from './plumage'
import type { BirdPose } from './types'

export const gripDepth = .272
const across = new Vector3(0, 0, 1), below = new Vector3(0, -1, 0)

/** Knee inside the breast, feathered shin, backward hock and bare ankle.
 * The foot goal lives outside the pitching body, just as on a walking animal. */
export function leg(ctx: Coat, body: Group, side: number, plum: Plumage) {
  const root = body.parent!, z = side * .046
  const upper = joint(body, 'Shin', .002, -.053, z)
  const lower = joint(upper, 'Feathered hock')
  const foot = joint(lower, 'Gripping toes')
  const limb = { upper, lower, foot }
  const spec = { upper: .119, lower: .117, fore: true }
  const goal = { at: new Vector3(0, -.25, z), turn: new Quaternion(), pole: new Vector3(-1, 0, 0) }
  solveLimb(limb, root, spec, goal)
  const hock = new Vector3()
  placeOf(lower, root, hock)
  const socket: Socket = {
    at: new Vector3(-.027,-.084,z), way: new Vector3(0,-1,.33*side), along: .046, across: .026,
  }
  const hold = strand(root, body, [
    { bone: lower, at: new Vector3(0,-.142,z), way: below, soft: .046 },
  ])

  function draw(s: Sculpt, tier: Tier) {
    const ankle = goal.at.y, { x,y } = hock
    const rows = [
      [-.035,-.119,z,.051,.041], [x+.016,y+.024,z,.056,.043],
      [x+.008,y,z,plum.boots ? .05 : .03,.039], [x*.78,y-.019,z,plum.boots ? .041 : .016,plum.boots ? .035 : .014],
      [x*.42,ankle+.049,z,plum.boots ? .032 : .012,plum.boots ? .028 : .011], [0,ankle,z,plum.boots ? .022 : .011,plum.boots ? .02 : .012],
    ]
    s.limb(socket, tier === 2 ? [rows[1],rows[5]] : rows, (v,h,f,u) => {
      const sock = plum.boots ? 0 : smooth(u, .31, .57)
      return mix(plum.breast(v,h,f,u), color(plum.leg), sock)
    }, { rings: [8,5,3][tier], steps: 1, fixedUp: [1,0,0] })
  }
  part(ctx, foot, 'Toes', fixed(root, foot), (s,tier) => {
    if (tier) {
      // At distance keep the foot's reach and spend its small cross
      // sections on the outline of the inner flight feathers instead.
      const toes = [[-.066,-.019,0,.002],[0,0,0,.012,.029],[.088,-.02,0,.002]]
      s.loft(tier === 2 ? [toes[0],toes[2]] : toes,plum.leg,{ rings: tier === 2 ? 3 : 5, steps: 1 })
      return
    }
    for (const i of [-1,0,1,2]) {
      const x = i === 2 ? -.068 : i === 0 ? .093 : .068
      const w = i === 2 ? 0 : i*.039
      s.loft([[0,.004,0,.012],[x*.52,.001,w*.67,.009],[x,-.009,w,.0065],
        [x*1.07,-.02,w,.0038],[x*.92,-.027,w,.0009]],
      (_,top,_side,t) => mix(color(plum.leg),color(0x30222a), t > .6 ? 1 : .18-.16*top), { rings: 5, steps: 1 })
    }
  }, false, 2)

  function move(p: BirdPose) {
    const step = side * Math.sin(p.stride) * p.legs
    const down = smooth(p.legs, .04, .55)
    const reach = down * (1 - smooth(p.grip, .53, 1))
    // Swing the feet forward while the tail is braking. The last few
    // centimetres are taken up by the joints above the feet as the bird sits.
    goal.at.set(-.187*(1-down) + .113*reach + .048*step,
      -.046 - .204*down + .012*reach + .027*Math.max(0,step), z)
    goal.turn.setFromAxisAngle(across, -2.78*(1-down) - .12*reach)
    goal.pole.set(-down, 1-down, 0)
    solveLimb(limb, root, spec, goal)
    foot.scale.set(.63 + .37*down - .26*p.grip, .58 + .42*p.grip, .75 + .25*down)
  }
  return { hold, socket, draw, move }
}
