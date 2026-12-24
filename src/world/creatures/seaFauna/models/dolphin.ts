import type * as THREE from 'three/webgpu'
import { Sculpt, color, mix, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'
import { fixed } from '../../worldFauna/skin'
import { swimArm, swimBody, swimSpine, type Fin } from '../swimBody'

export function dolphinJoints(root: THREE.Group, scale = 1) {
  root.scale.setScalar(scale)
  const body = swimSpine(root, [.43,.335,.24,.13,0,-.14,-.28,-.42,-.56,-.7,-.82,-.91,-1], 3)
  const chest = body.spine[3]
  const fin = (s: number) => swimArm(chest,.085,-.076,s*.136,-.09,-.06,s*.129)
  return { ...body, left: fin(-1), right: fin(1) }
}

export type DolphinJoints = ReturnType<typeof dolphinJoints>
export type DolphinSkin = ReturnType<typeof dolphinSkin>

const ink = color(0x192e43), cape = color(0x364d65), silver = color(0x99b6c5), pearl = color(0xffefdd)

// The mouth turns upwards beneath the eye. Follow it with a whole row of
// vertices so the very fine dark line survives the taper into the beak.
const mouth = (x: number) => -.36 - .15*smooth(x,.5,.61) + .37*smooth(x,.61,.679) + .1*smooth(x,.745,.85)

function spinner(mark: number): Paint {
  return (p, top) => {
    const x = p.x
    const back = .46 - (.37 + .06*mark)*Math.exp(-10*(x+.12)**2) + .19*smooth(-x,.35,1)
    const belly = -.54 + .13*smooth(-x,.3,1) + .13*smooth(x,.31,.66)
    const flank = mix(pearl,silver,smooth(top,belly-.23,belly+.29))
    const skin = mix(flank,cape,smooth(top,back-.16,back+.13))
    const chin = mix(pearl,silver,smooth(top,-.88,-.28))
    const beak = mix(chin,cape,smooth(top,-.24,.47))
    const lip = (1-smooth(Math.abs(top-mouth(x)),.02,.115))*smooth(x,.47,.53)
    const crease = smooth(top,.45,.91)*(1-smooth(Math.abs(x-.636),.003,.026))
    const socket = 1-smooth(((x-.495)/.045)**2 + ((p.y+.018)/.032)**2,.1,1)
    const mask = Math.max(.54*socket,lip,.3*crease,.62*smooth(x,.81,.846))
    return mix(mix(skin,beak,smooth(x,.59,.68)),ink,mask)
  }
}

const fin: Paint = (_, top, side, t) => mix(mix(silver, cape, smooth(top, -.95, .14)), ink,
  .7 * smooth(t, .4, 1) + .28 * Math.abs(side))

export function dolphinSkin(ctx: Coat, j: DolphinJoints) {
  const fluke = (s: number): Fin => ({
    from: 1, to: 4, angle: s*Math.PI/2, paint: fin,
    sections: [
      [-.985,0,s*.025,.059,.024],[-1.01,.001,s*.061,.086,.023],
      [-1.029,.004,s*.128,.078,.018],[-1.055,.009,s*.197,.052,.013],
      [-1.099,.017,s*.248,.027,.007],[-1.14,.024,s*.272,0,0],
    ],
  })
  const pectoral = (s: number): Fin => ({
    from: 14, to: 17, angle: s*.67*Math.PI, paint: fin, ...(s < 0 ? j.left : j.right),
    sections: [
      [.215,-.076,s*.136,.075,.035],[.2,-.11,s*.184,.071,.026],
      [.157,-.137,s*.246,.061,.021],[.096,-.16,s*.301,.044,.015],
      [.032,-.176,s*.339,.024,.009],[-.013,-.178,s*.35,0,0],
    ],
  })
  const mark = Math.sin(275 * j.root.scale.x)
  const body = swimBody(ctx,j,[
    [-1.052,.001,.004,.006],[-1.042,0,.016,.021],[-1.016,0,.028,.031],
    [-.96,0,.036,.034],[-.919,0,.041,.032],[-.808,0,.061,.04],
    [-.674,.003,.08,.056],[-.56,.005,.099,.074],[-.45,.006,.118,.091],
    [-.33,.007,.138,.114],[-.207,.008,.157,.134],[-.115,.008,.168,.147],
    [-.013,.007,.176,.157],[.077,.006,.178,.16],[.14,.006,.176,.159],
    [.19,.008,.173,.156],[.244,.011,.168,.151],[.293,.014,.161,.146],
    [.408,.016,.143,.133],[.496,.015,.127,.118],[.557,.011,.11,.102],
    [.596,.001,.091,.084],[.619,-.012,.074,.07],[.636,-.026,.058,.056],
    [.651,-.035,.047,.046],[.677,-.039,.038,.036],[.738,-.04,.03,.028],
    [.795,-.039,.024,.022],[.829,-.037,.019,.017],[.842,-.036,.013,.011],[.848,-.036,.004,.004],
  ],spinner(mark),[
    fluke(-1),fluke(1),pectoral(-1),pectoral(1),
    { from: 10, to: 13, angle: 0,
      paint: (p,top) => mix(cape,ink,smooth(p.y,.19,.38)*(.82+.18*top)),
      sections: [
        [-.065,.17,0,.144,.045],[-.074,.198,0,.104,.032],
        [-.08,.238,0,.075,.023],[-.104,.289,0,.054,.017],
        [-.14,.339,0,.035,.012],[-.167,.367,0,.018,.007],[-.183,.375,0,0,0],
      ] },
  ], { flank:mouth })
  const eyes = new Sculpt(ctx,j.root,'Spinner eyes',true,fixed(j.root,j.spine[0]))
  for (const s of [-1,1]) {
    // Let the polished dome take its single glint from the sun.
    eyes.oval([.494,-.018,s*.113], [.018,.012,.008], 0x101e2a, -.08, 12)
  }
  // Set the eye in a soft rim that narrows at both corners. The upper lid
  // follows the slope of the cheek, leaving only the cornea to catch the sun.
  const eyeSkin = eyes.finish(false, geometry => {
    const { position, color, normal } = geometry.attributes
    for (let i = 0; i < position.count; i++) {
      const x = position.getX(i) - .494, y = position.getY(i) + .018
      const z = position.getZ(i), rim = smooth(Math.hypot(x/.018,y/.012),.67,1)
      const lid = smooth(y,.002,.008)
      const tint = mix(ink,silver,.42*rim + .31*lid)
      if (rim > 0 || lid > 0) color.setXYZ(i,tint.r,tint.g,tint.b)
      position.setY(i,position.getY(i) - .002*lid)
      const nz = normal.getZ(i)*Math.sign(z)
      normal.setXY(i,normal.getX(i)+.26*nz,normal.getY(i)-.21*nz)
      position.setZ(i,z + Math.sign(z)*(-.26*x+.21*y+.002*rim))
    }
    geometry.normalizeNormals()
  })
  return { body, eyes: eyeSkin }
}
