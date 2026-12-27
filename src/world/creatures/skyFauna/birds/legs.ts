import { Quaternion, Vector3, type Group } from 'three/webgpu'
import { solveLimb } from '../../rig'
import { placeOf } from '../../chain'
import { color, joint, mix, smooth, type Coat, type Sculpt, type Socket } from '../../worldFauna/sculpt'
import { strand } from '../../worldFauna/skin'
import { part, type Plumage, type Tier } from '../../tropicBirds/plumage'
import type { BirdPose } from './types'

export const gripDepth = .272
const across = new Vector3(0, 0, 1), below = new Vector3(0, -1, 0)

/** Knee inside the breast, feathered shin, backward hock and bare ankle.
 * The foot goal lives outside the pitching body, just as on a walking animal. */
export function leg(ctx: Coat, body: Group, side: number, plum: Plumage) {
  const root = body.parent!, z = side * .046
  const upper = joint(body, 'Thigh', .002, -.053, z)
  const lower = joint(upper, 'Feathered hock')
  const foot = joint(lower, 'Foot')
  const talons = joint(foot, 'Talons', .024, 0)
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
    { bone: upper, at: new Vector3(0,-.115,z), way: below, soft: .044 },
    { bone: lower, at: new Vector3(0,-.155,z), way: below, soft: .036 },
  ])

  function draw(s: Sculpt, tier: Tier) {
    const ankle = goal.at.y, { x,y } = hock
    const rows = [
      [-.034,-.119,z,.042,.04], [x+.013,y+.024,z,.048,.042],
      [x+.008,y,z,plum.boots ? .046 : .03,.038], [x*.78,y-.019,z,plum.boots ? .041 : .016,plum.boots ? .035 : .014],
      [x*.42,ankle+.049,z,plum.boots ? .032 : .012,plum.boots ? .028 : .011], [0,ankle,z,plum.boots ? .022 : .011,plum.boots ? .02 : .012],
    ]
    s.limb(socket, tier === 2 ? [rows[1],rows[5]] : rows, (v,h,f,u) => {
      const sock = plum.boots ? 0 : smooth(u, .31, .57)
      return mix(plum.breast(v,h,f,u), color(plum.leg), sock)
    }, { rings: [8,5,3][tier], steps: 1, fixedUp: [1,0,0] })
  }
  // The rear toe opposes the three forward talons. Keep its root on
  // the foot while the front joints close round a branch.
  const toes = strand(root, foot, [
    { bone: talons, at: new Vector3(.034,-.25,z), way: new Vector3(1,0,0), soft: .024 },
  ])
  part(ctx, foot, 'Toes', toes, (s,tier) => {
    if (tier === 2) {
      s.loft([[-.066,-.019,0,.002],[0,0,0,.012,.029],[.088,-.02,0,.002]],plum.leg,{ rings: 3, steps: 1 })
      return
    }
    for (const i of [-1,0,1,2]) {
      const x = i === 2 ? -.068 : i === 0 ? .093 : .068
      const w = i === 2 ? 0 : i*.039
      const rows = [[0,.004,0,.012],[x*.52,.001,w*.67,.009],[x,-.009,w,.0065],
        [x*1.07,-.02,w,.0038],[x*.92,-.027,w,.0009]]
      s.loft(tier ? [rows[0],rows[2],rows[4]] : rows,
      (_,top,_side,t) => mix(color(plum.leg),color(0x30222a), t > .6 ? 1 : .18-.16*top), { rings: tier ? 3 : 5, steps: 1 })
    }
  })

  function move(p: BirdPose) {
    const step = side * Math.sin(p.stride) * p.legs
    const down = smooth(p.legs, .04, .55)
    const reach = down * (1 - smooth(p.grip, .53, 1))
    // Tuck the toes into the flank. Carry them with the breast while
    // they are up, then reach for the perch as the tail brakes.
    const tucked = 1 - down
    goal.at.set(-.134*tucked + .113*reach + .048*step,
      -.25 + (.226 + body.position.y)*tucked + .012*reach + .027*Math.max(0,step), z*(1-.25*tucked))
    goal.turn.setFromAxisAngle(across, -3.17*tucked - .12*reach)
    goal.pole.set(-down, 1-down, 0)
    solveLimb(limb, root, spec, goal)
    talons.rotation.z = .2*reach - .23*p.grip
    talons.scale.z = .74 + .44*reach
    foot.scale.set(.51 + .49*down - .26*p.grip, .58 + .42*down, .69 + .31*down)
  }
  return { hold, socket, draw, move }
}
