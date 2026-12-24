import type * as THREE from 'three/webgpu'
import { Sculpt, color, joint, mix, sides, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'

type Arm = `arm${0|1|2|3|4|5|6|7}${'a'|'b'|'c'}`
const arm = (k: number, part: 'a'|'b'|'c') => `arm${k}${part}` as Arm

export function octopusJoints(root: THREE.Group, scale = 1) {
  root.scale.setScalar(scale)
  const head = joint(root, 'head')
  const mantle = joint(head, 'mantle', -.03, .03)
  const arms = {} as Record<Arm, THREE.Group>
  for (let k = 0; k < 8; k++) {
    const theta = (k + .5) * Math.PI / 4
    const a = joint(head, arm(k,'a'), .05 * Math.cos(theta), -.03, .05 * Math.sin(theta))
    a.rotation.y = -theta
    arms[arm(k,'a')] = a
    arms[arm(k,'b')] = joint(a, arm(k,'b'), .25)
    arms[arm(k,'c')] = joint(arms[arm(k,'b')], arm(k,'c'), .25)
  }
  return { head, mantle, ...arms }
}

export type OctopusJoints = ReturnType<typeof octopusJoints>
export type OctopusSkin = ReturnType<typeof octopusSkin>

const rust = color(0xb64c27), cream = color(0xffdeb3), sand = color(0xe6b77e)
const red = color(0x7c2924), chocolate = color(0x49232b), iris = color(0xffbb4c), pupil = color(0x180e22)

export function octopusSkin(ctx: Coat, j: OctopusJoints, coat: 0 | 1) {
  const head = new Sculpt(ctx, j.head, 'Octopus hood')
  const mantle = new Sculpt(ctx, j.mantle, 'Mantle')
  const skin = { grain: .09, rings: 20, steps: 3 }
  // Sample the same chromatophore field on each coat. No randomness or
  // coat-dependent geometry, so a pose can interpolate the colours in place.
  function spots(x: number, y: number, z: number, top: number) {
    const pattern = Math.cos(83*x + Math.sin(121*z)) * Math.sin(127*y + 65*z) + .32 * Math.sin(263*z + 91*x)
    const base = coat ? mix(sand, chocolate, smooth(pattern, .12, .58))
      : mix(mix(red, rust, .6 + .4 * Math.cos(52*z + 42*x)), cream, smooth(pattern, .49, 1))
    return mix(base, cream, .84 * smooth(-top, .42, .98))
  }
  const hood: Paint = (p, top) => {
    const bar = 1 - smooth(Math.abs(p.y - .034 - .14 * p.x), .011, .026)
    return mix(spots(p.x,p.y,p.z,top), chocolate, coat * bar)
  }
  mantle.loft([
    [-.22,.048,0,.009],[-.208,.048,0,.044,.042],[-.17,.046,0,.081,.078],[-.105,.039,0,.093,.092],
    [-.055,.023,0,.084,.083],[-.015,.009,0,.072,.068],[.017,0,0,.059,.059],[.042,-.003,0,.012],
  ], (p, top) => spots(p.x-.03,p.y+.03,p.z,top), { ...skin, rings: 24 })
  head.loft([
    [-.09,.018,0,.019],[-.059,.008,0,.06,.068],[-.01,0,0,.068,.088],
    [.043,-.002,0,.066,.089],[.077,-.016,0,.045,.07],[.098,-.027,0,.009,.028],
  ], hood, skin)
  head.loft([
    [-.05,-.016,.057,.023],[-.009,-.024,.078,.018],[.024,-.031,.087,.011],[.036,-.033,.09,.014],
  ], (_, top, _side, t) => mix(sand, chocolate, smooth(t, .93, 1)), { ...skin, rings: 9 })
  const eyes = coat === 0 ? new Sculpt(ctx, j.head, 'Octopus eyes', true) : undefined
  for (const s of sides) {
    head.loft([[-.023,.023,s*.049,.012],[.007,.041,s*.058,.044,.038],
      [.036,.043,s*.06,.039,.037],[.062,.026,s*.055,.012]], hood, { ...skin, rings: 12 })
    eyes?.loft([[-.006,.044,s*.088,.003],[.005,.044,s*.089,.016,.011],
      [.022,.044,s*.09,.022,.016],[.039,.044,s*.089,.016,.011],[.05,.044,s*.088,.003]],
    (p, top) => mix(iris, pupil, 1 - smooth(Math.abs(p.y-.044), .003, .006) + smooth(Math.abs(top), .84, 1)),
    { ...skin, rings: 16, steps: 2 })
  }

  const arms = {} as Record<Arm, THREE.Object3D>
  const radii = [.036,.022,.012,.0015]
  for (let k = 0; k < 8; k++) {
    for (const [n, letter] of (['a','b','c'] as const).entries()) {
      const key = arm(k, letter)
      const part = new Sculpt(ctx, j[key], 'Sucker arm ' + key)
      const r = radii[n], tip = radii[n+1]
      // Round ends meet at the pivot even when a tip folds under the arm.
      part.loft([
        [-r,0,0,.001],[-.7*r,0,0,.714*r],[0,0,0,r],[.125,0,0,(r+tip)/2],
        [.25,0,0,tip],[.25+.7*tip,0,0,.714*tip],[.25+tip,0,0,.0004],
      ], (p) => {
        const x = n*.25 + p.x
        const h = p.y / Math.max(.0001, Math.hypot(p.y,p.z))
        const skin = spots(x,p.y,p.z + k*.04,h)
        return h < -.55 && h > -.99 ? mix(skin, cream, .65 + .35 * Math.cos(25*x)) : skin
      }, { rings: 8, steps: 1, grain: .08, axis: [0,1,1] })
      // Sub-3.5 mm cups are omitted by Sculpt beyond the near level.
      for (let i = 0; i < 3; i++) {
        const t = (i+.5)/3, x = .25*t, w = r + (tip-r)*t
        const d = Math.min(.0034, w*.32)
        for (const s of sides) {
          const y = -.86*w, z = s*.41*w
          part.loft([[x-2*d,y,z,.0002],[x,y,z,d],[x+2*d,y,z,.0002]], cream, { rings: 5, steps: 1, grain: .08 })
        }
      }
      arms[key] = part.finish()
    }
  }
  return { head: head.finish(), mantle: mantle.finish(), ...arms, ...(eyes && { eyes: eyes.finish() }) }
}
