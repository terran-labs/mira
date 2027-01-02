import { drain } from '../../../../core/sliced'
import * as T from 'three/webgpu'
import { paintedEyes } from '../../worldFauna/paintedEyes'
import { color, joint, mix, randomStream, sides, smooth, Sculpt, type Coat } from '../../worldFauna/sculpt'
import { fixed, grip, restOf, strand, type Hold, type Shares } from '../../worldFauna/skin'

export interface MothPose {
  spread: number
  beat: number
  /** Signed stroke speed, including the fade into a glide. */
  sweep?: number
  breath?: number
  pitch?: number
  feelers: number
  /** The same sweep a little earlier, sampled from the family clock. */
  feelerTips?: number
  glow: number
  /** 0 near by, 1 where a feeler is far thinner than a pixel. It would come and go in dots, so it draws in to nothing on the way. */
  far?: number
}

const V = T.Vector3
const { lerp } = T.MathUtils
const wine = color(0x532e41), soot = color(0x2d2131), ash = color(0x756071)
// Even the brightest tip of the down stays below the lantern mask.
const copper = color(0x854639), fawn = color(0xae9184), silk = color(0xecddd5)
const cinnamon = color(0x9c4635)
const lantern = color(0xff922c), honey = color(0xffc058)

// Outline in millimetres from the hinge, from the leading edge round
// to the inner margin. The shorter rear fan slips under the front one.
const outline = [
  [[19,14],[35,30],[47,55],[55,87],[54,114],[46,131],[34,133],[17,125],
    [3,113],[-9,96],[-17,71],[-20,44],[-15,19]],
  [[16,17],[22,40],[20,66],[15,84],[2,98],[-16,101],[-35,95],[-51,81],
    [-61,60],[-62,41],[-55,24],[-41,12],[-20,6]],
].map(points => new T.CatmullRomCurve3(points.map(([x,z]) => new V(x,0,z)),false,'catmullrom'))

// A pair of cool samples very close to each filament keeps the light
// narrow even on the small meshes. Keep the same scallops and silk hem.
const lanterns = [.27,.44,.61,.78]
const nearHem = Array.from({length:49},(_,i) => i/48)
const middleHem = Array.from({length:13},(_,i) => i/12)
const middleBand = [0,.14,.27,.41,.5,.61,.765,.89,1]
const pattern = [
  { rays:[0,.13,.253,.27,.287,.36,.423,.44,.457,.51,.593,.61,.627,.70,.763,.78,.797,.9,1],
    veins:lanterns, rows:[.05,.22,.36,.43,.51,.59,.69,.746,.79,.864,.951,1] },
  { rays:[0,.253,.27,.287,.423,.44,.457,.51,.593,.61,.627,.763,.78,.797,1],
    veins:lanterns, rows:[.05,.43,.51,.59,.69,.746,.814,1] },
  { rays:[0,.26,.395,.45,.505,.77,1],
    veins:[.45], rows:[.05,.46,.75,1] },
]

/** Two faces on a single curved sheet. Stations run along the veins,
 * so the hems bend about the same joints as the light in them. */
function fan(hold: Hold, pivot: T.Vector3, fore: boolean, side: number, variant: number, level: number) {
  const { rays, veins, rows } = pattern[level]
  const xyz: number[] = [], rgb: number[] = [], uv: number[] = [], index: number[] = []
  const slots: number[] = [], weights: number[] = [], shares: Shares = new Map()
  const edge = outline[fore ? 0 : 1]
  const p = new V()
  const blush = mix(wine,cinnamon,(fore ? .36 : .64)+.08*Math.sin(variant*2))
  const rings = rows.map(r => {
    if (level===0 && r>=.864) return nearHem
    if (level===1 && r>.69) return r===1 ? middleHem : middleBand
    return rays
  })
  for (const face of sides) {
    const point = (r: number, u: number) => {
      const wave = Math.cos(2*Math.PI*(u*7+.18))
      const arch = Math.sin(Math.PI*u)
      const t = r*(1+.018*wave*r*r*arch)
      edge.getPoint(u,p).multiplyScalar(.001*t)
      p.z *= side
      p.x += .005*Math.sin(r*Math.PI)*arch
      p.y = .006*Math.sin(Math.PI*r)*arch - .003*r*r + .0011*wave*r*r*arch
      p.add(pivot)
      xyz.push(p.x,p.y,p.z)
      uv.push(16*p.x,16*p.z)
      shares.clear()
      hold.weigh(p,1,shares)
      grip(shares,hold.bones,slots,weights)

      const margin = r+.013*wave
      const moon = Math.abs(u-(fore ? .535 : .49))
      const crescent = Math.abs(r-.51+3.4*moon*moon)<.047 && moon<(fore ? .094 : .135)
      const hot = veins.includes(u) && (level===1 || r>.14) && r<.71
      let shade = mix(blush,soot,.23+.54*r+.09*wave)
      if (u===0 || u===1) shade = mix(fawn,ash,level ? .78 : .34)
      else if (r===1) shade = mix(soot,fawn,level ? .08 : .34)
      else if (level===1 && r===.814) shade = mix(wine,ash,.4+.16*wave)
      else if (margin>.9) shade = soot
      else if (margin>.805) shade = mix(wine,ash,.56+.24*wave)
      else if (margin>.772) shade = cinnamon
      else if (margin>.719) shade = level===2 ? mix(wine,silk,.25) : mix(silk,fawn,.22)
      else if (hot) shade = mix(lantern,honey,.41+.32*Math.cos(variant+8*r))
      else if (level!==2 && crescent) shade = silk
      else if (r<.28) shade = mix(blush,fawn,level ? .12 : .32)
      if (face<0 && !hot) shade = mix(shade,ash,.21)
      rgb.push(shade.r,shade.g,shade.b)
      return xyz.length/3-1
    }
    const tri = (a: number, b: number, c: number) => {
      if (a===b || b===c || a===c) return
      if (face===side) index.push(a,b,c)
      else index.push(a,c,b)
    }
    let last: number[] = []
    for (const [j,r] of rows.entries()) {
      const ring = rings[j]
      // At middle distance, only the three rays through the crescent
      // need its two dark borders. The other rays span the whole panel.
      const moon = level===1 && r>=.43 && r<=.59
      const row = ring.map((u,i) => moon && (u<.457 || u>.593) ? last[i] : point(r,u))
      if (j) {
        const prev = rings[j-1]
        let a = 0, b = 0
        while (a+1<prev.length || b+1<ring.length) {
          if (ring[b]+(ring[b+1] ?? Infinity)<=prev[a]+(prev[a+1] ?? Infinity)) {
            tri(last[a],row[b+1],row[b])
            b++
          } else {
            tri(last[a],last[a+1],row[b])
            a++
          }
        }
      }
      last = row
    }
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position',new T.Float32BufferAttribute(xyz,3))
  g.setAttribute('color',new T.Float32BufferAttribute(rgb,3))
  g.setAttribute('uv',new T.Float32BufferAttribute(uv,2))
  g.setAttribute('skinIndex',new T.Uint16BufferAttribute(slots,4))
  g.setAttribute('skinWeight',new T.Float32BufferAttribute(weights,4))
  g.setIndex(index)
  g.computeVertexNormals()
  return g
}

export function cinderMoth(ctx: Coat, root: T.Group, variant = 0) {
  return drain(cinderMothSteps(ctx, root, variant))
}

export function* cinderMothSteps(ctx: Coat, root: T.Group, variant = 0) {
  const thorax = joint(root,'Thorax')
  thorax.userData.moth = true // for the coat (volcanicMaterials)
  const abdomen = joint(thorax,'Abdomen',-.012)
  const head = joint(thorax,'Face',.024,.003)
  const eyes = joint(head,'Eyes',.006,.001)
  const down = strand(root,thorax,[
    { bone:head, at:new V(.022,0,0), way:new V(1,0,0), soft:.009 },
  ])
  const coat = { ...ctx, random:randomStream(0x17c0+variant) }
  const body = new Sculpt(coat,root,'Cinder down',false,strand(root,down,[
    { bone:abdomen, at:abdomen.position, way:new V(-1,0,0), soft:.016 },
  ]))
  // One continuous ruff. The down rolls over the shoulder in low waves,
  // so the edge stays soft even when the whole collar is a few pixels.
  const cream = color(0xefdac1)
  body.loft([[-.062,-.004,0,.001],[-.054,-.003,0,.007],[-.043,-.002,0,.011],
    [-.031,-.001,0,.013],[-.018,0,0,.012],[-.01,0,0,.014],
    [.001,.001,0,.017,.017],[.012,.002,0,.021,.02],[.021,.003,0,.018,.0185],
    [.029,.003,0,.013,.015],[.036,.0018,0,.01,.011],[.039,.0012,0,.00625,.0072],[.0405,.001,0,.0018,.0024]],
  (p,h,f) => {
    const band = smooth(Math.cos((p.x+.031)*553),-.1,.77)
    if (p.x<-.014) return mix(wine,fawn,.23+.65*band)
    const bib = smooth(p.x,.003,.013)*(1-smooth(p.x,.022,.028))
    const a = Math.atan2(f,h)
    const wave = .67*Math.cos(7*a+132*p.x)+.33*Math.sin(4*a-194*p.x)
    const roll = bib*(.0008+.0016*wave)
    p.x -= roll
    p.y += h*roll
    p.z += f*roll
    const collar = mix(mix(copper,wine,.28+.25*h),cream,Math.max(.16-.37*h,bib*(.91+.09*wave)))
    // Carry the collar down over the face, darker where it meets each eye.
    // On phones this shading replaces the few isolated hairs under the chin.
    const socket = Math.hypot(p.x-.03,p.y-.004,Math.abs(p.z)-.012)
    const nap = mix(fawn,silk,.66+.09*h+.07*Math.cos(1420*p.z+310*p.x))
    const cheek = mix(ash,nap,smooth(socket,.0068,.013))
    return mix(collar,cheek,smooth(p.x,.019,.029))
  },{ rings:13,nearRings:ctx.mobile ? 22 : 24,steps:2,grain:7 })

  // Three pairs settle on the same plane, 32 mm below the thorax.
  const feet = [-1,0,1].map(i => {
    const x = .003+.011*i
    const hip = joint(thorax,'Coxa',x,-.01)
    body.over(strand(root,thorax,[{ bone:hip,at:hip.position,way:new V(0,-1,0),soft:.004 }]))
    for (const s of sides) {
      const toe = x+.012*i
      body.loft([[x,-.008,s*.006,.0036],[x+.006*i,-.014,s*.019,.0023],
        [toe,-.026,s*.021,.0016],[toe,-.031,s*.024,.001],
        [toe+.003*i,-.0314,s*.027,.00056]],
      (_,__,___,u) => mix(soot,fawn,.76*smooth(u,.44,.85)),{ rings:5,steps:1 })
    }
    return hip
  })
  yield* body.finishSteps()
  const face = new Sculpt(coat,eyes,'Dew eyes',true,fixed(root,head))
  for (const s of sides) {
    // Sections in millimetres, facing halfway between front and side so
    // the round rim and its small reflection read from either direction.
    const lens = (depth: number, radius: number, up = 0) => {
      const d = .001*depth*Math.SQRT1_2
      return [d,.001*up,s*(.012+d),.001*radius]
    }
    face.loft([lens(-6.2,4.6),lens(-3.7,7.05),lens(-.6,8.03),lens(2.4,7.65),
      lens(4.95,6.12),lens(6.97,3.61),lens(7.76,.86)],0x180f20,
    { rings:10,nearRings:ctx.mobile ? 20 : 15,steps:1,fixedUp:[0,1,0],near:true })
    face.loft([lens(6.14,1.24,3.22),lens(7.65,1.28,3.22)],0xfff4de,
      { rings:11,nearRings:ctx.mobile ? 16 : 11,steps:1,fixedUp:[0,1,0],near:'only' })
  }
  yield* face.finishSteps(false,paintedEyes(.012,.008,Math.SQRT1_2,.0048,color(0x180f20),ash))

  // Draw the combs in millimetres. Even the far silhouette needs
  // both shafts. Only the teeth fall away with distance.
  const mm = joint(root,'Feather combs')
  mm.scale.setScalar(.001)
  const feelers = sides.map(side => {
    const base = joint(head,'Feeler',.004,.009,side*.006)
    const shaft = (t: number) => [28+34*t,12+34*t-21*t*t,side*(6+15*t+16*t*t)]
    // Sculpt works in millimetres here. The skin cuts and pivots are in metres.
    const start = new V().fromArray(shaft(0)).multiplyScalar(.001)
    const bend = new V().fromArray(shaft(.5)).multiplyScalar(.001)
    const tip = joint(base,'Feeler tip')
    tip.position.subVectors(bend,start)
    const way = new V(1,.25,side)
    const feather = new Sculpt(coat,mm,'Feather comb',false,strand(root,down,[
      { bone:base, at:start.clone().lerp(bend,.29), way, soft:.009 },
      { bone:tip, at:bend, way, soft:.018 },
    ]))
    feather.loft([[...shaft(0),1.4],[...shaft(.36),1.25,3.2],
      [...shaft(.73),1,2.8],[...shaft(1),.43]],(_,__,___,u) => mix(soot,fawn,u),
    { rings:6,steps:1,fixedUp:[0,1,0] })
    for (let i=1;i<=9;i++) for (const edge of sides) {
      const t = i/11, [x,y,z] = shaft(t)
      const width = edge*9*Math.sin(Math.PI*t)
      feather.loft([[x,y,z,.84],[x+4-width*.65,y+1,z+side*(3+width),.19]],
        mix(fawn,silk,.37*t),{ rings:4,steps:1,near:'only' })
    }
    feather.finish()
    return { base, tip, side }
  })

  const fans: { hinge: T.Group; rim: T.Group; side: number; fore: boolean }[] = []
  for (const fore of [true,false]) for (const side of sides) {
    yield
    const hinge = joint(thorax,fore ? 'Forewing' : 'Hindwing',fore ? .009 : -.011,fore ? .01 : .005,side*.007)
    const rim = joint(hinge,'Silk hem',0,0,side*(fore ? .077 : .056))
    const way = new V(0,0,side)
    const hold = strand(root,thorax,[
      { bone:hinge, at:new V(0,0,side*.01), way, soft:.006 },
      { bone:rim, at:hinge.position.clone().add(rim.position), way, soft:fore ? .041 : .032 },
    ])
    const levels = ctx.batch!.worn ? [] : [0,1,2].map(level => fan(hold,hinge.position,fore,side,variant,level))
    ctx.batch!.add(hinge,false,levels,{
      root, frame:new T.Matrix4(), bones:hold.bones, rests:hold.bones.map(b => restOf(b,root)),
    })
    fans.push({ hinge,rim,side,fore })
  }
  return {
    span:.28, eyes, wings:fans.map(f => f.hinge),
    pose(p: MothPose) {
      thorax.userData.volcanicLight = .38+1.32*p.glow
      const { beat, sweep = 0, breath = 0 } = p
      const open = p.spread+.16*breath
      const carry = smooth(p.spread,.68,1)
      thorax.rotation.z = p.pitch ?? 0
      abdomen.rotation.z = .13*carry+.054*breath-.06*beat
      head.rotation.z = .07+.08*p.feelers+.035*breath
      for (const { hinge,rim,side,fore } of fans) {
        // The hindwing follows the forewing by .18 radians. Each hem
        // trails its hinge by a further half radian, including on reversal.
        const stroke = fore ? beat : .984*beat-.179*sweep
        const edge = fore ? .878*beat-.479*sweep : .778*beat-.629*sweep
        const amplitude = fore ? 1.02 : .82
        const lift = (fore ? .13 : .07)+amplitude*stroke
        const yaw = (1-open)*(fore ? 1.21 : 1.04)+.055*sweep
        hinge.rotation.set(side*lerp(fore ? .48 : .41,-lift,open),-side*yaw,0)
        hinge.scale.x = lerp(fore ? .55 : .36,1,open)
        rim.rotation.x = side*(lerp(.05,fore ? .17 : .12,open)+amplitude*(stroke-edge))
      }
      // The front pair reach forward. Folding them back through the
      // contact plane would put the toes inside the shell on departure.
      for (let i=0;i<feet.length;i++) feet[i].rotation.z = (i===2 ? .71 : -.92)*carry
      for (const { base, tip, side } of feelers) {
        const twitch = p.feelers+.14*side*breath-.1*sweep
        // The tip inherits the base turn. Add only the difference to the
        // trailing angle, including the small flick on each wing reversal.
        const lag = (p.feelerTips ?? p.feelers)-p.feelers+.012*sweep-.048*beat
        base.rotation.set(0,side*.24*twitch,.28*twitch)
        base.scale.setScalar(1-.999*(p.far ?? 0))
        tip.rotation.set(0,side*.24*lag,.28*lag)
      }
    },
  }
}
