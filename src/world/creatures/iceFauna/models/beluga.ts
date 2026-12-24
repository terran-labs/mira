import { Group, Vector3 } from 'three/webgpu'
import { Sculpt, joint, sides, color, mix, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'
import { look, signed, unit } from './face'
import type { IceBuilder, IceModelBuild, WhalePose } from './types'

const cream = color(0xfffbeb), blue = color(0xbaccdc), slate = color(0x3c4a5a)
const mouth = color(0x534447), rim = color(0xd8b9af)

export const buildBeluga: IceBuilder<WhalePose> = (ctx,scale = 1) => whale(ctx,scale)

// One travelling spine for both Arctic whales. Each species has its own head
// profile, tail sweep, paddle size and pigmentation.
export function whale(ctx: Coat, scale: number, tusk?: (skull: Sculpt) => void): IceModelBuild<WhalePose> {
  const root = new Group()
  root.scale.setScalar(scale)
  const chest = joint(root,'chest')
  const head = joint(chest,'head',.99)
  const eyes = joint(head,'eyes',.337,-.038)
  const tail1 = joint(chest,'tail1',-.53)
  const tail2 = joint(tail1,'tail2',-.83)
  const stock = tusk ? .975 : .76
  const fluke = joint(tail2,'fluke',-stock)
  const melon = tusk ? undefined : joint(head,'melon',.319,.119)
  const lips = joint(head,'lips',tusk ? .749 : .779,-.123)
  const nose = joint(lips,'nose',.016)
  const vent = joint(head,'blowhole',.073,tusk ? .359 : .34)
  lips.scale.y = .12
  vent.scale.x = .17
  const skin = { grain: .068, rings: 24, steps: 3 }
  function coat(offset: number): Paint {
    return p => {
      const x = p.x + offset
      if (!tusk) return mix(cream,blue,.26*smooth(-p.y,.047,.42))
      const patch = Math.cos(18*x + 1.6*Math.sin(22*p.z)) * Math.sin(19*p.y + 15*p.z)
      const mottles = smooth(patch+.26*Math.sin(43*x - 28*p.y),-.23,.38)
      const back = smooth(p.y,-.28,.23) * (1-.28*smooth(x,.7,1.7))
      return mix(cream,slate,back*(.45+.55*mottles))
    }
  }

  const trunk = new Sculpt(ctx,chest,'Low Arctic ridge')
  trunk.loft([
    [-.858,0,0,.052],[-.747,0,0,.304,.287],[-.53,0,0,.427,.405],[-.306,0,0,.491,.469],
    [0,0,0,.533,.517],[.32,0,0,.526,.509],[.595,0,0,.489,.478],
    [.825,0,0,.413,.397],[.99,0,0,.355,.36],[1.119,0,0,.275,.287],[1.23,0,0,.052],
  ],coat(0),skin)
  trunk.loft([[-.52,.403,0,.012,.026],[-.36,.481,0,.031,.05],[-.14,.513,0,.047,.056],
    [.041,.526,0,.036,.042],[.246,.515,0,.009,.021]],coat(0),{...skin,rings:10,steps:2})
  trunk.finish()
  const loin = new Sculpt(ctx,tail1,'Arched loin')
  loin.loft([
    [-1.02,0,0,.036],[-.96,0,0,.16,.12],[-.83,0,0,.229,.183],[-.623,0,0,.284,.224],
    [-.332,0,0,.344,.309],[0,0,0,.427,.405],[.18,0,0,.341,.327],[.305,0,0,.027],
  ],coat(-.53),{...skin,rings:20,steps:2})
  loin.finish()
  const keel = new Sculpt(ctx,tail2,'Tail stock')
  keel.loft([
    [-stock-.089,0,0,.014],[-stock,0,0,.067,.079],[-stock*.73,0,0,.105,.092],
    [-stock*.39,0,0,.177,.122],[0,0,0,.229,.183],[.133,0,0,.18,.153],[.194,0,0,.022],
  ],coat(-1.36),{...skin,rings:20,steps:2})
  keel.finish()
  const edge: Paint = (_,top,side,t) => tusk ? mix(blue,slate,smooth(top,-.91,.42)+.21*side*side)
    : mix(cream,blue,.47*side*side + .39*t)
  const lobes = new Sculpt(ctx,fluke,'Curved flukes')
  const paddles = sides.map(s => {
    const spread = tusk ? .81 : 1
    lobes.loft([
      [.003,0,0,.063,.095],[-.038,.002,s*.096,.056,.174],[-.056,.007,s*.245,.048,.198],
      [tusk ? -.128 : -.066,.014,s*.392,.036,.153],[tusk ? -.208 : -.093,.017,s*.502,.023,.10],
      [tusk ? -.304 : -.143,.023,s*.586,.009,.046],[tusk ? -.349 : -.192,.029,s*.617,.003,.006],
    ],edge,{...skin,rings:14,steps:2,axis:[-s,0,0]})
    const jointFin = joint(chest,s < 0 ? 'flipperL' : 'flipperR',.594,-.223,.387*s)
    const fin = new Sculpt(ctx,jointFin,'Upturned paddle')
    fin.loft([
      [.035,.036,-s*.099,.055,.093],[0,0,0,.073,.142],[-.075,-.075,s*.139*spread,.062,.148],
      [-.184,-.101,s*.304*spread,.058,.176],[-.278,-.086,s*.47*spread,.045,.138],
      [-.339,-.032,s*.553*spread,.029,.081],[-.391,.023,s*.571*spread,.006,.023],
    ],edge,{...skin,rings:16,steps:2,axis:[-s,0,0]})
    fin.finish()
    return {s,jointFin}
  })
  lobes.finish()
  const skull = new Sculpt(ctx,head,'Short whale muzzle')
  skull.loft([
    [-.25,0,0,.029],[-.166,0,0,.29,.294],[0,0,0,.355,.36],
    [.195,-.012,0,tusk ? .37 : .318,.357],[.358,-.026,0,tusk ? .346 : .284,.326],
    [.518,-.054,0,tusk ? .294 : .208,.265],[.637,-.095,0,tusk ? .194 : .136,.183],
    [tusk ? .722 : .735,-.113,0,.087,.111],[tusk ? .754 : .781,-.123,0,.041,.063],
  ],coat(.99),skin)
  if (melon) {
    const dome = new Sculpt(ctx,melon,'Flexible melon')
    dome.loft([[-.207,-.011,0,.046],[-.141,.012,0,.192,.209],[.022,.026,0,.234,.301],
      [.163,.011,0,.219,.263],[.275,-.022,0,.143,.184],[.326,-.049,0,.054,.078]],cream,
    {...skin,rings:18,steps:2})
    dome.finish()
  }
  const glass = new Sculpt(ctx,eyes,'Whale eyes',true)
  for (const s of sides) {
    glass.oval([0,0,s*.323],[.031,.029,.018],0x192533,0,10)
    glass.oval([.009,.011,s*.338],[.006,.006,.003],0xe3fbff,0,6)
    skull.tube([[.371,-.088,s*.316,.003],[.522,-.145,s*.247,.008],[.642,-.152,s*.17,.008],
      [.714,-.133,s*.116,.006],[lips.position.x,-.122,s*.05,.004]],mouth,6,2)
  }
  tusk?.(skull)
  glass.finish()
  skull.finish()
  const ring = new Sculpt(ctx,lips,'Bubble lips')
  ring.oval([0,0,0],[.018,.052,.069],rim,0,9)
  ring.oval([.009,0,0],[.012,.037,.05],mouth,0,8)
  ring.finish()
  const air = new Sculpt(ctx,vent,'Breathing slit')
  air.oval([0,0,0],[.034,.01,.055],slate,0,9)
  air.finish()
  return { root, model: {
    length: tusk ? 4.2 : 4, stand: 0, nose, halfExtents: new Vector3(tusk ? 3.8 : 2.43,.59,1.06),
    pose(p) {
      const wave = unit(p.stroke), phase = p.strokePhase
      const turn = signed(p.bend), rise = signed(p.arch)
      chest.rotation.z = .21*wave*Math.sin(phase)+.31*rise
      tail1.rotation.set(0,.28*turn,.314*wave*Math.sin(phase-.78)-.39*rise)
      tail2.rotation.set(0,.21*turn,.419*wave*Math.sin(phase-1.56)-.34*rise)
      fluke.rotation.z = .558*wave*Math.sin(phase-2.34)-.1*rise
      look(head,eyes,p,tusk ? .38 : .698,.21*rise)
      if (melon) melon.scale.set(1+.085*signed(p.melon),1+.28*signed(p.melon),1+.06*signed(p.melon))
      lips.scale.set(1+.54*unit(p.purse),.12+.88*unit(p.purse),1-.22*unit(p.purse))
      vent.scale.x = .17+.83*unit(p.blowhole)
      for (const {s,jointFin} of paddles) {
        const tuck = 1-unit(s < 0 ? p.flipperL : p.flipperR)
        jointFin.rotation.set(.52*tuck*s,-.76*tuck*s,0,'YXZ')
      }
    },
  } }
}
