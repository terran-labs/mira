import { Group, Vector3 } from 'three/webgpu'
import { Sculpt, joint, sides, color, mix, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'
import { fixed } from '../../worldFauna/skin'
import { swimArm, swimBody, swimSpine, swimWave, type Fin } from '../../seaFauna/swimBody'
import { signed, unit } from './face'
import type { IceBuilder, IceModelBuild, WhalePose } from './types'

const cream = color(0xfffbeb), blue = color(0xbaccdc), slate = color(0x3c4a5a)
const mouth = color(0x534447), rim = color(0xd8b9af)

export const buildBeluga: IceBuilder<WhalePose> = (ctx,scale = 1) => whale(ctx,scale)

// Both whales bend along one surface. The narwhal carries the weight of
// its tusk close to the chest. The beluga can turn further and raise its melon.
export function whale(ctx: Coat, scale: number, tusk?: (skull: Sculpt) => void): IceModelBuild<WhalePose> {
  const root = new Group()
  root.name = tusk ? 'Narwhal' : 'Beluga'
  root.scale.setScalar(scale)
  const end = tusk ? -2.335 : -2.12
  const body = swimSpine(root,[.99,.74,.44,-.17,-.79,-1.42,end],2)
  const head = body.spine[0], chest = body.spine[2]
  const eyes = joint(head,'eyes',.337,-.038)
  const melon = tusk ? undefined : joint(head,'melon',.319,.105)
  const lips = joint(head,'lips',tusk ? .749 : .779,-.123)
  const nose = joint(lips,'nose',.016)
  const vent = joint(head,'blowhole',.073,tusk ? .367 : .34)
  // Follow the changing depth of the cheek, lifting the corner under the eye.
  const smile = (x: number) => -.42 + (tusk ? .135 : .057)*(1-smooth(x,1.33,1.505))
    + .31*smooth(x,1.47,1.77)
  const coat: Paint = (p,top) => {
    const { x,y,z } = p
    const patch = Math.cos(11*x + 1.6*Math.sin(16*z))*Math.sin(15*y + 13*z)
    const mottles = smooth(patch+.26*Math.sin(43*x-28*y),-.23,.38)
    const back = smooth(y,-.28,.23)*(1-.28*smooth(x,.7,1.7))
    const skin = tusk ? mix(cream,slate,back*(.45+.55*mottles)) : mix(cream,blue,.33*smooth(-y,.047,.42))
    const lip = smooth(x,1.36,1.44)*(1-smooth(Math.abs(top-smile(x)),.02,.135))
    return mix(skin,mouth,.81*lip)
  }
  const edge: Paint = (_,top,side,t) => tusk ? mix(blue,slate,smooth(top,-.91,.42)+.21*side*side)
    : mix(cream,blue,.47*side*side + .39*t)
  const lobe = (s: number): Fin => ({
    from:1, to:4, angle:s*Math.PI/2, paint:edge,
    sections:[
      [end,0,s*.063,.11,.053],[end-.038,.002,s*.106,.174,.056],
      [end-.056,.007,s*.245,.198,.048],[end-(tusk ? .128:.066),.014,s*.392,.153,.036],
      [end-(tusk ? .208:.093),.017,s*.502,.10,.023],[end-(tusk ? .304:.143),.023,s*.586,.046,.009],
      [end-(tusk ? .349:.192),.029,s*.617,0,0],
    ],
  })
  const spread = tusk ? .81 : 1
  const paddles = sides.map(s => ({
    s,...swimArm(chest,.154,-.223,.387*s,-.184,-.101,s*.304*spread),
  }))
  const fins: Fin[] = paddles.map(({s,arm,tip}) => ({
    arm,tip,from:13,to:15,angle:s*.66*Math.PI,paint:edge,
    sections:[
      [.594,-.223,s*.4,.147,.071],[.519,-.298,s*(.387+.139*spread),.148,.062],
      [.41,-.324,s*(.387+.304*spread),.176,.058],[.316,-.309,s*(.387+.47*spread),.138,.045],
      [.255,-.255,s*(.387+.553*spread),.081,.029],[.203,-.2,s*(.387+.571*spread),0,0],
    ],
  }))
  swimBody(ctx,body,[
    [end-.089,0,.009,.011],[end-.067,0,.039,.047],[end,0,.067,.079],
    [end+.101,0,.092,.09],[end+.19,0,.106,.092],[-1.68,0,.177,.131],
    [-1.36,0,.229,.183],[-1.153,0,.277,.233],[-.941,0,.322,.289],[-.73,0,.373,.349],
    [-.53,0,.427,.405],[-.306,.01,.495,.469],[0,.012,.541,.517],
    [.392,0,.514,.499],[.595,0,.484,.478],[.78,0,.43,.424],
    [.99,0,tusk ? .38 : .355,.369],[1.12,0,tusk ? .365 : .337,.354],
    [1.22,tusk ? 0 : .027,.362,.344],[1.36,tusk ? 0 : .053,tusk ? .343 : .361,.318],
    [1.475,tusk ? -.032 : .046,tusk ? .316 : .34,.281],
    [1.573,tusk ? -.068 : .014,tusk ? .249 : .272,.219],
    [1.627,tusk ? -.095 : -.048,.194,.183],
    [1.665,-.099,.123,.15],[tusk ? 1.712 : 1.725,-.113,.087,.111],
    [tusk ? 1.744 : 1.771,-.123,.041,.063],
  ],coat,[lobe(-1),lobe(1),...fins],{
    detail:[ctx.mobile ? [24,2,8] : [32,3,11], [20,1,7], [12,1,4]],
    flank:smile,
    flex:melon && {bone:melon,weight:(x,y)=>smooth(x,1.1,1.36)*smooth(y,.02,.34)},
  })
  if (tusk) {
    const skull = new Sculpt(ctx,head,'Spiral ivory',false,fixed(root,head))
    tusk(skull)
    skull.finish()
  }
  const glass = new Sculpt(ctx,eyes,'Whale eyes',true,fixed(root,eyes))
  for (const s of sides) glass.oval([0,0,s*(tusk ? .322 : .313)],[.034,.026,.018],0x192533,0,10)
  // The eye sits flush with the slope of each cheek. A soft outer ring and
  // a low upper lid leave the polished centre to reflect the sky.
  glass.finish(false,g=>{
    const { position,normal,color } = g.attributes
    for (let i=0;i<position.count;i++) {
      const x = position.getX(i), y = position.getY(i), z = position.getZ(i)
      const s = Math.sign(z), slope = tusk ? .10 : .22
      const lid = smooth(Math.hypot(x/.034,y/.026),.67,1)
      const shade = mix(slate,tusk ? blue : cream,.18 + .34*smooth(y,.001,.024))
      const amount = .78*lid
      color.setXYZ(i,
        color.getX(i)*(1-amount) + shade.r*amount,
        color.getY(i)*(1-amount) + shade.g*amount,
        color.getZ(i)*(1-amount) + shade.b*amount)
      position.setZ(i,z + s*(-.21*x + slope*y))
      const nz = normal.getZ(i)*s
      normal.setXY(i,normal.getX(i)+.21*nz,normal.getY(i)-slope*nz)
    }
    g.normalizeNormals()
  })
  const ring = new Sculpt(ctx,lips,'Bubble lips',false,fixed(root,lips))
  ring.oval([0,0,0],[.018,.052,.069],rim,0,9)
  ring.oval([.009,0,0],[.012,.037,.05],mouth,0,8)
  ring.finish()
  const air = new Sculpt(ctx,vent,'Breathing slit',false,fixed(root,vent))
  air.oval([0,0,0],[.034,.01,.055],slate,0,9)
  air.finish()
  return { root, model: {
    length:tusk ? 4.2 : 4, stand:0, nose, halfExtents:new Vector3(tusk ? 3.8 : 2.43,.59,1.06),
    pose(p) {
      const wave = unit(p.stroke), phase = p.strokePhase
      const turn = signed(p.bend), rise = signed(p.arch)
      const limit = tusk ? .38 : .698
      swimWave(body,phase,wave,turn,-limit*signed(p.headYaw/limit),.21*rise-limit*signed(p.headPitch/limit),-.52*rise)
      head.rotation.x = .45*signed(p.headRoll/.45)
      eyes.scale.y = 1-.96*unit(p.blink)
      if (melon) melon.scale.set(1+.085*signed(p.melon),1+.28*signed(p.melon),1+.06*signed(p.melon))
      lips.scale.set(1+.54*unit(p.purse),.12+.88*unit(p.purse),1-.22*unit(p.purse))
      vent.scale.x = .17+.83*unit(p.blowhole)
      for (const {s,arm,tip} of paddles) {
        const tuck = 1-unit(s < 0 ? p.flipperL : p.flipperR)
        arm.rotation.set(.52*tuck*s-.31*turn,-.76*tuck*s,0,'YXZ')
        tip.rotation.x = .21*s*wave*Math.sin(phase-1.1)
      }
    },
  } }
}
