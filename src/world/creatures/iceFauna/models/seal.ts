import { Group, Vector3, MathUtils } from 'three/webgpu'
import { Sculpt, joint, sides, color, mix, smooth, type Paint } from '../../worldFauna/sculpt'
import { look, signed, unit } from './face'
import type { IceBuilder, SealPose } from './types'

const slate = color(0x374655), grey = color(0x81909d), silver = color(0xe5e0d4)
const colorLip = color(0x693f4a), velvet = color(0x273541)

function dapple(offset: number): Paint {
  return p => {
    const x = p.x + offset
    const cloud = Math.cos(19*x + Math.sin(36*p.y)) * Math.sin(23*p.z + 8*p.y)
    const coat = mix(grey,slate,smooth(p.y,-.03,.27))
    const belly = smooth(-p.y,.025,.28)
    return mix(coat,silver,belly + smooth(cloud,.24,.9)*.68)
  }
}

export const buildSeal: IceBuilder<SealPose> = (ctx, scale = 1) => {
  const root = new Group()
  root.scale.setScalar(scale)
  const chest = joint(root,'chest')
  const head = joint(chest,'head',.795,.07)
  const hips = joint(chest,'hips',-.44)
  const jaw = joint(head,'jaw',.17,-.065)
  const eyes = joint(head,'eyes',.226,.042)
  const nose = joint(head,'nose',.415,.006)
  const skin = { rings: 26, steps: 3, grain: .09 }
  const trunk = new Sculpt(ctx,chest,'Silver dapple')
  trunk.loft([
    [-.67,0,0,.061],[-.56,0,0,.287,.286],[-.44,0,0,.349,.362],[-.25,0,0,.395,.404],
    [0,0,0,.413,.43],[.26,0,0,.401,.412],[.5,.01,0,.355,.357],[.7,.028,0,.281,.28],
    [.795,.07,0,.224,.231],[.908,.084,0,.142,.15],[.947,.09,0,.024],
  ],dapple(0),skin)
  trunk.finish()
  const rump = new Sculpt(ctx,hips,'Hindquarters')
  rump.loft([
    [-.78,-.025,0,.026,.066],[-.697,-.02,0,.104,.16],[-.558,-.015,0,.171,.223],
    [-.33,-.01,0,.251,.287],[-.16,0,0,.308,.337],[0,0,0,.349,.362],[.14,0,0,.299,.294],[.23,0,0,.044],
  ],dapple(-.44),skin)
  rump.finish()
  const skull = new Sculpt(ctx,head,'Weddell muzzle')
  skull.loft([
    [-.162,0,0,.024],[-.111,0,0,.19],[0,0,0,.224,.231],[.122,.013,0,.222,.223],
    [.207,.01,0,.187,.201],[.278,-.009,0,.129,.169],[.344,-.018,0,.086,.123],[.398,-.008,0,.044,.061],
  ],dapple(.795),skin)
  skull.oval([.392,.004,0],[.025,.038,.063],velvet,0,10)
  const glass = new Sculpt(ctx,eyes,'Seal eyes',true)
  for (const s of sides) {
    glass.oval([0,0,s*.18],[.047,.046,.027],0x14212f,0,12)
    glass.oval([.017,.017,s*.202],[.009,.008,.005],0xc8ecff,0,6)
    skull.oval([.333,-.036,s*.067],[.067,.064,.077],0xcad0c9,0,10)
    for (let i = -1; i <= 1; i++) {
      skull.tube([[.346,-.034+i*.02,s*.126,.0029],[.379,-.043+i*.031,s*.19,.002],
        [.366,-.094+i*.044,s*.288,.0006]],silver,5,2)
    }
  }
  glass.finish()
  skull.finish()
  const chin = new Sculpt(ctx,jaw,'Lower lip')
  chin.loft([[0,-.027,0,.073,.144],[.086,-.044,0,.055,.137],
    [.173,-.041,0,.033,.093],[.211,-.022,0,.017,.05]],
  (_,top) => mix(silver,colorLip,smooth(top,.36,.77)),{...skin,rings:14})
  chin.finish()
  const fins = sides.map(s => {
    const fore = joint(chest,s < 0 ? 'foreL' : 'foreR',.35,-.158,s*.315)
    const hind = joint(hips,s < 0 ? 'hindL' : 'hindR',-.66,-.026,s*.093)
    const front = new Sculpt(ctx,fore,'Short fore flipper')
    front.loft([[.098,.023,-s*.042,.039,.061],[0,0,0,.069,.107],
      [-.127,-.046,s*.087,.048,.115],[-.235,-.088,s*.125,.032,.099],
      [-.344,-.103,s*.13,.016,.073],[-.376,-.094,s*.128,.006,.033]],
    (_,top,side,t) => mix(grey,velvet,.35+.25*top + smooth(t,.77,1)*Math.abs(Math.cos(7*side))),
    {...skin,rings:14})
    front.finish()
    const rear = new Sculpt(ctx,hind,'Paired hind fan')
    rear.loft([[.094,0,-s*.026,.036,.05],[0,0,0,.074,.085],
      [-.112,0,s*.047,.052,.108],[-.231,.004,s*.09,.038,.133],
      [-.355,.014,s*.154,.018,.134],[-.467,.024,s*.203,.005,.051]],
    (_,top,side,t) => mix(grey,slate,.48 + .26*top + .26*Math.cos(10*side)*t),{...skin,rings:16})
    rear.finish()
    return {s,fore,hind}
  })
  return { root, model: {
    length: 2.8, stand: .413, nose, halfExtents: new Vector3(1.61,.44,.56),
    pose(p) {
      const beat = unit(p.stroke)*Math.sin(p.strokePhase)
      const arch = unit(p.arch), bend = signed(p.bend)
      chest.rotation.z = .18*arch
      hips.rotation.set(0,.45*bend+.23*beat,-.67*arch)
      look(head,eyes,p,.59,.32*arch)
      jaw.rotation.z = -.54*unit(p.yawn)
      for (const {s,fore,hind} of fins) {
        const lift = unit(s < 0 ? p.foreL : p.foreR)
        const wave = MathUtils.smoothstep(lift,.3,1)*Math.sin(p.scratch)
        fore.rotation.set(-s*(.53*lift+.15*wave),s*(.97*lift+.17*wave),-.6*lift)
        hind.rotation.set(.26*s*beat,.45*beat+.13*bend,-.27*arch)
      }
    },
  } }
}
