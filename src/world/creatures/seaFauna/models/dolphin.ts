import type * as THREE from 'three/webgpu'
import { Sculpt, color, joint, mix, sides, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'

export function dolphinJoints(root: THREE.Group, scale = 1) {
  root.scale.setScalar(scale)
  const chest = joint(root, 'chest')
  const head = joint(chest, 'head', .42)
  const tail1 = joint(chest, 'tail1', -.25)
  const tail2 = joint(tail1, 'tail2', -.40)
  const fluke = joint(tail2, 'fluke', -.36)
  const flipperL = joint(chest, 'flipperL', .20, -.10, -.13)
  const flipperR = joint(chest, 'flipperR', .20, -.10, .13)
  return { chest, head, tail1, tail2, fluke, flipperL, flipperR }
}

export type DolphinJoints = ReturnType<typeof dolphinJoints>
export type DolphinSkin = ReturnType<typeof dolphinSkin>

const ink = color(0x192e43), cape = color(0x364d65), silver = color(0x99b6c5), pearl = color(0xffefdd)

// A single spindle in rest space. Even stations survive at a distance.
// Each joint shares its last full ring with the following part. Two more
// rings turn inside the neighbour to keep the joint closed as the tail beats.
const spine = [
  [-1.05,.007,.011],[-1.012,.029,.036],[-.938,.042,.032],[-.80,.065,.043],
  [-.65,.089,.062],[-.54,.106,.08],[-.45,.12,.096],[-.35,.136,.116],
  [-.25,.154,.135],[-.14,.173,.151],[-.035,.19,.166],[.075,.199,.175],
  [.19,.20,.177],[.31,.191,.169],[.42,.171,.151],[.512,.145,.132],[.574,.114,.101],
]
function body(first: number, last: number, origin: number) {
  const from = Math.max(0,first-2)
  return spine.slice(from,last+3).map(([x,h,w],i) => {
    const station = from+i
    if (station >= first && station <= last) return [x-origin,0,0,h,w]
    const edge = station < first ? first : last
    const inset = Math.abs(station-edge)
    const [pivot,r,b] = spine[edge]
    // Keep the collar almost tangent to the neighbouring skin. A steep
    // inward cap tilts the averaged normals and leaves a bright ring.
    const overlap = Math.min(1, .35*inset*r/Math.abs(x-pivot))
    const gain = inset === 1 ? .99 : .89
    return [pivot-origin+(x-pivot)*overlap,0,0,(r+(h-r)*overlap)*gain,(b+(w-b)*overlap)*gain]
  })
}

// Follow the girth rather than a fixed height through the taper of the stock.
function spinner(origin: number): Paint {
  return (p, top) => {
    const x = p.x + origin
    const back = .46 - .38 * Math.exp(-12 * (x + .06) ** 2) + .25 * smooth(-x,.35,1)
    const belly = -.58 + .18 * smooth(-x,.3,1) + .15 * smooth(x,.31,.66)
    // A wide, soft rise from the pale belly into the grey flank, as on the head: a narrow band
    // followed the mesh and read as a hard line along the body from below (frame 03, e2fe67d50).
    const flank = mix(pearl, silver, smooth(top, belly-.34, belly+.5))
    const skin = mix(flank, cape, smooth(top, back-.16, back+.12))
    const path = -.59 + .46 * smooth(x,.14,.51)
    const stripe = smooth(x,.09,.18) * (1-smooth(x,.48,.55)) * (1-smooth(Math.abs(top-path),.073,.245))
    const patch = 1-smooth(((x-.497)/.073)**2 + ((top+.135)/.29)**2,.24,1.25)
    return mix(skin,ink,Math.max(stripe,patch))
  }
}

export function dolphinSkin(ctx: Coat, j: DolphinJoints) {
  const chest = new Sculpt(ctx, j.chest, 'Spinner cape')
  const head = new Sculpt(ctx, j.head, 'Melon and rostrum')
  const eyes = new Sculpt(ctx, j.head, 'Spinner eyes', true)
  const tail1 = new Sculpt(ctx, j.tail1, 'Loin')
  const tail2 = new Sculpt(ctx, j.tail2, 'Keel')
  const fluke = new Sculpt(ctx, j.fluke, 'Notched flukes')
  const skin = { rings: 24, steps: 3, grain: 0 }
  tail2.loft(body(0,4,-.65), spinner(-.65), skin)
  tail1.loft(body(4,8,-.25), spinner(-.25), skin)
  chest.loft(body(8,14,0), spinner(0), skin)
  // Broad root, full leading edge and a hollow trailing edge below the tip.
  chest.loft([
    [-.07,.14,0,.195,.059],[-.073,.179,0,.155,.046],[-.075,.202,0,.121,.036],
    [-.082,.222,0,.094,.028],[-.095,.252,0,.068,.022],[-.117,.295,0,.052,.016],
    [-.145,.34,0,.034,.012],[-.168,.366,0,.018,.008],[-.182,.374,0,.003],
  ], (p,top) => mix(cape, ink, smooth(p.y,.19,.38)*(.82+.18*top)), { ...skin, rings: 16, steps: 2 })
  head.loft([
    ...body(14,16,.42),[.183,-.015,0,.092,.08],[.204,-.032,0,.068,.061],
    [.219,-.046,0,.043,.041],[.237,-.052,0,.032,.029],[.26,-.051,0,.03,.026],
    [.315,-.048,0,.026,.023],[.37,-.043,0,.022,.02],[.396,-.04,0,.018,.016],
    [.409,-.039,0,.012,.011],[.414,-.039,0,.004],
  ], (p, top, side, t) => {
    // One rounded rostrum. Paint a narrow mouth line on the surface so
    // the jaw stays joined to the tip in profile and from below.
    const chin = mix(pearl,silver,smooth(top,-.95,-.28))
    const beak = mix(chin,cape,smooth(top,-.38,.42))
    const smile = 1-smooth(Math.abs(top+.23),.035,.16)
    const crease = smooth(top,.28,.81)*(1-smooth(Math.abs(p.x-.242),.005,.022))
    const lip = mix(beak,ink,Math.max(smile,crease,.62*smooth(p.x,.37,.411)))
    return mix(face(p, top, side, t),lip,smooth(p.x,.183,.23))
  }, skin)
  for (const s of sides) {
    eyes.oval([.077,-.022,s*.134], [.022,.015,.01], 0x0c1826, .1, 12)
    eyes.oval([.083,-.017,s*.143], [.004,.003,.002], 0xe0f9ff, 0, 6)
    fluke.loft([
      [.004,0,0,.025,.049],[-.014,0,s*.048,.023,.082],[-.027,.002,s*.115,.018,.073],
      [-.052,.006,s*.183,.013,.051],[-.094,.012,s*.241,.007,.026],[-.132,.021,s*.269,.002,.004],
    ], fin, { ...skin, axis: [-s,0,0], rings: 16 })
  }
  // A shallow crescent behind the melon.
  head.oval([.011,.170,0], [.009,.002,.022], ink, -.12, 8)
  function pectoral(anchor: THREE.Group, s: number) {
    const part = new Sculpt(ctx, anchor, 'Swept pectoral')
    part.loft([
      [.018,.009,-s*.038,.022,.032],[0,0,0,.029,.068],[-.045,-.034,s*.074,.022,.064],
      [-.11,-.068,s*.145,.016,.046],[-.18,-.092,s*.195,.009,.022],[-.213,-.095,s*.209,.002],
    ], fin, { ...skin, axis: [-s,0,0], rings: 16 })
    return part.finish()
  }
  return { chest: chest.finish(), head: head.finish(), tail1: tail1.finish(), tail2: tail2.finish(),
    fluke: fluke.finish(), flipperL: pectoral(j.flipperL, -1), flipperR: pectoral(j.flipperR, 1), eyes: eyes.finish() }
}

const face = spinner(.42)
const fin: Paint = (_, top, side, t) => mix(mix(silver, cape, smooth(top, -.95, .14)), ink,
  .7 * smooth(t, .4, 1) + .28 * Math.abs(side))
