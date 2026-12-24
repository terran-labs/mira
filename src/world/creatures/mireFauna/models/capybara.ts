import { Group, MathUtils, Vector3 } from 'three/webgpu'
import { Sculpt, color, joint, mix, sides, smooth, type Paint } from '../../worldFauna/sculpt'
import type { CapybaraModel, MireBuilder } from './types'

const honey = color(0xc08b56), flax = color(0xf4cc91), cocoa = color(0x694331), dark = color(0x302127)
const fur: Paint = (p,top) => mix(mix(honey,flax,smooth(-top,.32,.99)),cocoa,
  .22*smooth(top,.1,1)+.065*Math.cos(p.x*106+33*p.z))
const unit = (v: number) => MathUtils.clamp(v,0,1)

export const buildCapybara: MireBuilder<CapybaraModel> = (ctx, scale = 1) => {
  const root = new Group()
  root.scale.setScalar(scale)
  const body = joint(root,'body')
  const perch = joint(body,'perch',-.105,.258)
  const head = joint(body,'head',.336,.107)
  const nose = joint(head,'nose',.369,.075)
  const eyes = joint(head,'eyes',.204,.151)
  const coat = { rings:16,steps:2,coat:.014,grain:2.7 }
  const barrel = new Sculpt(ctx,body,'Straw coat')
  barrel.loft([
    [-.529,.001,0,.074],[-.512,.004,0,.125,.129],[-.475,.009,0,.171,.173],
    [-.417,.014,0,.204,.201],[-.337,.017,0,.227,.223],
    [-.206,.007,0,.241,.245],[-.037,0,0,.24,.248],[.117,.002,0,.233,.231],
    [.244,.018,0,.217,.207],[.353,.05,0,.187,.173],[.421,.08,0,.132,.127],[.46,.089,0,.039],
  ],fur,coat)
  barrel.finish()
  const face = new Sculpt(ctx,head,'Blunt muzzle')
  face.loft([
    [-.132,-.05,0,.047],[-.067,-.022,0,.161,.158],[.036,.007,0,.192,.178],
    [.137,.008,0,.196,.184],[.211,.004,0,.175,.168],[.272,-.008,0,.146,.149],
    [.336,-.011,0,.124,.126],[.364,-.012,0,.084,.093],
  ],(p,top,side,t) => mix(fur(p,top,side,t),cocoa,smooth(p.x,.231,.35)*.84),{...coat,coat:.009})
  // Spend the distant ring on the rump. Subdivide the nose only up close.
  face.loft([[.313,.058,0,.009,.03],[.345,.058,0,.049,.101],
    [.377,.058,0,.012,.039]],cocoa,{rings:12,steps:4})
  const gaze = new Sculpt(ctx,eyes,'Calm eyes',true)
  // Short profiles keep the brow and dark eye at distance. Extra subdivisions
  // round the same profiles up close without adding distant rings.
  const rounded = {rings:10,steps:4}
  for (const s of sides) {
    face.oval([.368,.081,.051*s],[.016,.010,.010],dark,0,9)
    face.loft([[.132,.136,s*.109,.009],[.194,.136,s*.109,.042,.048],
      [.256,.136,s*.109,.009]],honey,rounded)
    gaze.loft([[-.019,0,.144*s,.004],[.006,0,.144*s,.021,.014],
      [.031,0,.144*s,.004]],dark,rounded)
    gaze.oval([.014,.005,.155*s],[.005,.005,.003],flax,0,6)
    face.loft([[.029,.118,s*.116,.026],[.036,.168,s*.149,.045,.037],
      [.038,.22,s*.166,.033,.024],[.037,.234,s*.17,.012]],
    (p,top) => mix(cocoa,dark,smooth(-top,.14,.73)),{rings:10,steps:2,grain:1.8})
    face.tube([[.294,-.06,s*.135,.002],[.353,-.067,s*.09,.0032],
      [.365,-.072,0,.002]],cocoa,5,2)
  }
  face.finish()
  gaze.finish()
  const legs = [true,false].flatMap(front => sides.map(s => {
    const id = (front ? 'fore' : 'hind') + (s < 0 ? 'L' : 'R')
    const hip = joint(body,id,front ? .236 : -.312,-.091,s*.141)
    const ankle = joint(hip,id+'Foot',front ? -.021 : .039,-.157)
    const leg = new Sculpt(ctx,hip,'Haunch')
    leg.loft([[0,.107,front ? -s*.034 : 0,front ? .038 : .069],
      [0,.023,0,front ? .088 : .124,front ? .078 : .091],
      [.006,-.083,0,front ? .066 : .074,.068],[ankle.position.x,-.185,0,.036]],
    honey,{...coat,coat:.006,rings:10,steps:3})
    leg.finish()
    const paw = new Sculpt(ctx,ankle,'Webbed foot')
    paw.loft([[0,.035,0,.041,.039],[.001,-.073,0,.038,.032],
      [.023,-.116,0,.035,.045],[.081,-.124,0,.019,.052]],
    (_p,_top,_side,t) => mix(honey,cocoa,smooth(t,.12,.93)),{rings:10,steps:3})
    const toes = front ? 4 : 3
    for (let i=0;i<toes;i++) {
      const side = i-(toes-1)*.5
      // The webbed foot carries the silhouette once individual toes disappear.
      paw.loft([[.057,-.122,.021*side,.010],[.091,-.127,.026*side,.0105],
        [.119-.009*Math.abs(side),-.132,.032*side,.007]],cocoa,{rings:6,steps:1})
    }
    paw.finish()
    return {front,s,hip,ankle}
  }))
  return { root, model: {
    length:1.24,stand:.396,perch,nose,waterline:.267,halfExtents:new Vector3(.73,.41,.29),
    pose(p) {
      const roll = MathUtils.clamp(p.side,-1,1), resting = Math.abs(roll)
      const swim = unit(p.float)*(1-resting)
      const loaf = unit(p.loaf)*(1-swim)*(1-resting)
      const gait = unit(p.gait)*(1-loaf)*(1-resting)
      body.position.y = -.151*loaf-.133*resting
      body.rotation.x = Math.PI*.5*roll+.024*gait*Math.sin(p.stride)
      head.position.y = .107+.034*swim-.031*loaf
      head.rotation.set(0,-MathUtils.clamp(p.headYaw,-.61,.61),.148*swim-.08*loaf-
        MathUtils.clamp(p.headPitch,-.42,.42),'ZYX')
      eyes.scale.y = 1-.96*unit(p.blink)
      for (const {front,s,hip,ankle} of legs) {
        const phase = p.stride + (s < 0 ? Math.PI : 0) + (front ? Math.PI : 0)
        const tuck = (front ? -1 : 1)*(1.12*loaf+.39*resting)
        const lift = Math.max(0,Math.sin(phase))*gait
        hip.rotation.z = tuck-.88*swim+.43*gait*Math.cos(phase)
        ankle.rotation.z = -1.82*tuck-.44*lift-.41*swim
        hip.position.y = -.091+.041*lift
      }
    },
  } }
}
