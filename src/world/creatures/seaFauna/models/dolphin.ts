import type * as THREE from 'three/webgpu'
import { Sculpt, color, mix, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'
import { fixed } from '../../worldFauna/skin'
import { swimArm, swimBody, swimSpine } from '../swimBody'

export function dolphinJoints(root: THREE.Group, scale = 1) {
  root.scale.setScalar(scale)
  const body = swimSpine(root, [.43,.335,.24,.13,0,-.14,-.28,-.42,-.56,-.7,-.82,-.91,-1], 3)
  const chest = body.spine[3]
  const fin = (s: number) => swimArm(chest,.085,-.09,s*.145,-.09,-.06,s*.129)
  return { ...body, left: fin(-1), right: fin(1) }
}

export type DolphinJoints = ReturnType<typeof dolphinJoints>
export type DolphinSkin = ReturnType<typeof dolphinSkin>

const ink = color(0x192e43), cape = color(0x364d65), silver = color(0x99b6c5), pearl = color(0xffefdd)

const spinner: Paint = (p, top) => {
  const x = p.x
  const back = .46 - .38 * Math.exp(-12 * (x + .06) ** 2) + .25 * smooth(-x,.35,1)
  const belly = -.58 + .18 * smooth(-x,.3,1) + .15 * smooth(x,.31,.66)
  // A wide, soft rise from the pale belly into the grey flank, as on the head: a narrow band
  // followed the mesh and read as a hard line along the body from below (frame 03, e2fe67d50).
  const flank = mix(pearl, silver, smooth(top, belly-.34, belly+.5))
  const skin = mix(flank, cape, smooth(top, back-.16, back+.12))
  const path = -.59 + .46 * smooth(x,.14,.51)
  const stripe = smooth(x,.09,.18) * (1-smooth(x,.48,.55)) * (1-smooth(Math.abs(top-path),.073,.245))
  const patch = 1-smooth(((x-.497)/.073)**2 + ((top+.135)/.29)**2,.24,1.25)
  const flankSkin = mix(skin,ink,Math.max(stripe,patch))
  const chin = mix(pearl,silver,smooth(top,-.95,-.28))
  const beak = mix(chin,cape,smooth(top,-.38,.42))
  const smile = 1-smooth(Math.abs(top+.2),.045,.18)
  return mix(flankSkin,mix(beak,ink,Math.max(smile,.72*smooth(x,.81,.85))),smooth(x,.58,.66))
}


const fin: Paint = (_, top, side, t) => mix(mix(silver, cape, smooth(top, -.95, .14)), ink,
  .7 * smooth(t, .4, 1) + .28 * Math.abs(side))

export function dolphinSkin(ctx: Coat, j: DolphinJoints) {
  const fluke = (s: number): Parameters<typeof swimBody>[4][number] => ({
    from: 1, to: 4, angle: s*Math.PI/2, paint: fin,
    sections: [
      [-.985,0,s*.025,.059,.024],[-1.01,.001,s*.061,.086,.023],
      [-1.029,.004,s*.128,.078,.018],[-1.055,.009,s*.197,.052,.013],
      [-1.099,.017,s*.248,.027,.007],[-1.14,.024,s*.272,0,0],
    ],
  })
  const pectoral = (s: number): Parameters<typeof swimBody>[4][number] => ({
    from: 14, to: 17, angle: s*.67*Math.PI, paint: fin, ...(s < 0 ? j.left : j.right),
    sections: [
      [.215,-.091,s*.145,.075,.035],[.2,-.11,s*.184,.071,.026],
      [.157,-.137,s*.246,.061,.021],[.096,-.16,s*.301,.044,.015],
      [.032,-.176,s*.339,.024,.009],[-.013,-.178,s*.35,0,0],
    ],
  })
  const body = swimBody(ctx,j,[
    [-1.052,.001,.004,.006],[-1.042,0,.016,.021],[-1.016,0,.028,.031],
    [-.96,0,.036,.034],[-.919,0,.041,.032],[-.808,0,.061,.04],
    [-.674,0,.084,.058],[-.56,.002,.101,.077],[-.45,.004,.12,.096],
    [-.33,.006,.14,.115],[-.207,.008,.158,.134],[-.115,.009,.171,.147],
    [-.013,.009,.182,.158],[.077,.007,.191,.17],[.14,.005,.195,.174],
    [.19,.003,.196,.176],[.244,.001,.194,.174],[.293,0,.189,.17],
    [.408,.002,.17,.151],[.496,.006,.15,.134],[.557,.006,.124,.113],
    [.596,-.004,.097,.089],[.619,-.022,.068,.064],[.636,-.041,.044,.042],
    [.651,-.05,.033,.032],[.677,-.05,.03,.027],[.738,-.048,.026,.023],
    [.795,-.043,.022,.019],[.829,-.04,.018,.016],[.842,-.039,.012,.011],[.848,-.039,.004,.004],
  ],spinner,[
    fluke(-1),fluke(1),pectoral(-1),pectoral(1),
    { from: 10, to: 13, angle: 0,
      paint: (p,top) => mix(cape,ink,smooth(p.y,.19,.38)*(.82+.18*top)),
      sections: [
        [-.065,.182,0,.144,.045],[-.074,.208,0,.104,.032],
        [-.08,.238,0,.075,.023],[-.104,.289,0,.054,.017],
        [-.14,.339,0,.035,.012],[-.167,.367,0,.018,.007],[-.183,.375,0,0,0],
      ] },
  ])
  const eyes = new Sculpt(ctx,j.root,'Spinner eyes',true,fixed(j.root,j.spine[0]))
  for (const s of [-1,1]) eyes.oval([.495,-.022,s*.131], [.024,.016,.011], 0x0c1826, .1, 12)
  return { body, eyes: eyes.finish() }
}
