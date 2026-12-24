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

// The cape dips below the dorsal fin. Evaluate in rest space across the moving sections.
function spinner(origin: number): Paint {
  return p => {
    const x = p.x + origin
    const back = .10 - .086 * Math.exp(-18 * (x + .08) ** 2) - .11 * smooth(-x, .26, 1)
    const belly = -.115 + .099 * smooth(-x, .12, 1) + .041 * smooth(x, .30, .66)
    const flank = mix(pearl, silver, smooth(p.y, belly - .018, belly + .026))
    const skin = mix(flank, cape, smooth(p.y, back - .015, back + .02))
    const stripe = Math.abs(p.y - (.38 * (x - .48) - .026))
    return mix(skin, ink, smooth(x, .135, .20) * (1 - smooth(x, .50, .61)) * (1 - smooth(stripe, .014, .041)))
  }
}

export function dolphinSkin(ctx: Coat, j: DolphinJoints) {
  const chest = new Sculpt(ctx, j.chest, 'Spinner cape')
  const head = new Sculpt(ctx, j.head, 'Melon and rostrum')
  const eyes = new Sculpt(ctx, j.head, 'Spinner eyes', true)
  const tail1 = new Sculpt(ctx, j.tail1, 'Loin')
  const tail2 = new Sculpt(ctx, j.tail2, 'Keel')
  const fluke = new Sculpt(ctx, j.fluke, 'Notched flukes')
  const skin = { rings: 26, steps: 3, grain: .08 }
  chest.loft([
    [-.36,0,0,.012],[-.335,0,0,.093,.08],[-.26,0,0,.15,.135],[-.1,0,0,.183,.163],
    [.10,0,0,.201,.176],[.27,0,0,.195,.174],[.41,0,0,.172,.15],[.48,0,0,.131,.116],[.53,0,0,.018],
  ], spinner(0), skin)
  chest.loft([
    [-.07,.145,0,.186,.043],[-.08,.193,0,.129,.032],[-.103,.247,0,.084,.024],
    [-.133,.31,0,.045,.014],[-.17,.367,0,.016,.006],[-.181,.374,0,.003],
  ], p => mix(cape, ink, smooth(p.y, .18, .36)), { ...skin, rings: 16 })
  tail1.loft([
    [-.48,0,0,.008],[-.45,0,0,.063,.036],[-.40,0,0,.091,.064],[-.25,0,0,.112,.088],
    [-.09,0,0,.135,.115],[0,0,0,.15,.135],[.065,0,0,.121,.108],[.105,0,0,.02],
  ], spinner(-.25), skin)
  tail2.loft([
    [-.4,0,0,.008],[-.355,0,0,.031,.036],[-.29,0,0,.045,.03],[-.15,0,0,.066,.042],
    [0,0,0,.091,.064],[.048,0,0,.067,.052],[.07,0,0,.009],
  ], spinner(-.65), { ...skin, rings: 20 })
  head.loft([
    [-.121,0,0,.018],[-.078,0,0,.131,.114],[0,0,0,.172,.15],[.096,0,0,.144,.132],
    [.164,-.01,0,.11,.095],[.211,-.029,0,.072,.068],[.224,-.046,0,.042,.045],
    [.26,-.05,0,.032,.037],[.36,-.046,0,.027,.028],[.404,-.039,0,.019,.019],[.414,-.038,0,.005],
  ], (p, top, side, t) => {
    const jaw = mix(pearl, ink, smooth(p.y, -.054, -.043) + smooth(p.x, .37, .407))
    return mix(face(p, top, side, t), jaw, smooth(p.x, .186, .24))
  }, { ...skin, rings: 32 })
  for (const s of sides) {
    head.tube([[.086,-.029,s*.131,.004],[.161,-.049,s*.09,.005],[.23,-.055,s*.041,.003],
      [.34,-.05,s*.029,.003],[.404,-.041,s*.018,.001]], ink)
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
