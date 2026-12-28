import { Group, Vector3 as V } from 'three/webgpu'
import { Chain } from '../chain'
import { type IceModelBuild, type SealPose } from '../iceFauna/models/types'
import { color, joint, mix, Sculpt, sides, smooth, type Coat, type Paint } from '../worldFauna/sculpt'
import { fixed, strand, type Hold } from '../worldFauna/skin'

export type MonkCoat = 'adult' | 'elder' | 'pup'
export interface MonkPose extends SealPose {
  submerged: number
  fan: number
  buoyancy: number
  sand: number
}

const stand = .267
const up: [number, number, number] = [0, 1, 0]
const iris = color(0x493227), pupil = color(0x11121a), lip = color(0x502934)
const soot = color(0x28232a), nail = color(0x594437), algae = color(0x706e58)
const fade = (d: number) => Math.exp(-d * d)

// Longitudinal sections in metres, from the heel to the divided muzzle.
// Each carries a centre height, vertical radius and half breadth.
const stations = [
  [-.955,-.159,.014,.035],[-.917,-.152,.058,.098],[-.848,-.137,.091,.141],
  [-.727,-.106,.14,.182],[-.588,-.069,.197,.232],[-.443,-.035,.253,.286],
  [-.29,-.029,.286,.324],[-.14,-.019,.305,.351],[.017,-.008,.318,.357],
  [.159,0,.323,.342],[.264,-.004,.31,.32],[.348,-.014,.288,.298],
  [.411,-.021,.265,.276],[.46,-.024,.246,.253],[.5,-.025,.231,.238],
  [.532,-.026,.219,.222],[.56,-.027,.207,.205],[.59,-.027,.193,.191],
  [.62,-.027,.18,.177],[.642,-.027,.171,.17],[.661,-.028,.165,.164],[.705,-.027,.158,.157],
  [.746,-.03,.145,.143],[.782,-.038,.126,.127],[.814,-.051,.1,.112],
  [.838,-.063,.082,.103],[.868,-.07,.072,.093],[.892,-.072,.057,.074],
  [.906,-.072,.04,.053],[.91,-.072,.022,.028],
]

function mantle(kind: MonkCoat): Paint {
  const pup = kind === 'pup'
  const dorsal = color(pup ? 0x292629 : 0x665b53)
  const side = color(pup ? 0x463c38 : 0x9c9691)
  const cream = color(pup ? 0x675949 : 0xede1c9)
  return (p, top) => {
    const { x, y, z } = p
    const cheek = smooth(x, .674, .848)
    const pad = smooth(x, .8, .89) * (1 - smooth(y, -.077, -.01))
    const fold = fade((x - .6 - .24*y)/.022) * smooth(-y, -.1, .13)
    p.y += fold * .017
    p.z *= 1 - .043 * fold + .061 * pad
    p.x -= pad * .007 * fade(z / .012)
    p.y -= pad * .009 * smooth(Math.abs(z), .002, .032)
    const wrinkle = fade((x - .52 - .42*y)/.021) * smooth(-y, -.035, .14)
    p.y += .009 * wrinkle
    p.z *= 1 - .022 * wrinkle
    const socket = fade((x - .785)/.046) * fade((y + .013)/.042)
    const brow = fade((x - .764)/.048) * fade((y - .036)/.027)
    p.z *= 1 + .045*brow - .055*socket
    const shade = mix(side, dorsal, smooth(top, -.54, .62))
    if (kind === 'elder') {
      const wash = Math.min(1, .39 + .22*Math.sin(6*x + 46*z) + .16*Math.sin(65*y - 6*x) + .45*(fold+wrinkle))
      shade.lerp(algae, wash*smooth(top, -.78, .16)*(1 - smooth(x, .46, .79)))
    }
    const belly = smooth(-top, .23, .91)
    const fleck = Math.sin(37*x - 8*z) * Math.cos(39*y + 20*x)
    const tide = smooth(top, -.13, .18) * (1 - smooth(top, .22, .65))
    const throat = cheek * (1 - smooth(y, -.096, -.045))
    return shade.lerp(cream, Math.max(belly, throat * .72))
      .multiplyScalar(1 - .26*fold - .15*wrinkle - .64*socket - .16*pad + .066*brow + .051*fleck + .16*tide)
  }
}

export function buildMonkSeal(ctx: Coat, kind: MonkCoat = 'adult'): IceModelBuild<MonkPose> {
  const root = new Group()
  root.name = 'Monk seal ' + kind
  const pup = kind === 'pup'
  root.scale.setScalar(pup ? .51 : 1)
  const ribs = joint(root, 'ribs')
  const loin = joint(ribs, 'loin', -.17), hips = joint(loin, 'hips', -.28), heel = joint(hips, 'heel', -.25, -.08)
  const shoulder = joint(ribs, 'shoulder', .22), neck = joint(shoulder, 'neck', .2, -.012)
  const head = joint(neck, 'head', .18, -.02), nose = joint(head, 'nose', .314, -.037)
  const jaw = joint(head, 'jaw', .145, -.077)
  const blink = joint(head, 'lids', .18, .018)
  const nares = joint(nose, 'nostrils')
  const spine = new Chain([loin, hips, heel], joint(heel, 'tail', -.24, -.076),
    [.5, .52, .5], [.30, .43, .27])
  const look = new Chain([shoulder, neck, head], nose, [.34, .51, .58], [.24, .41, .35])
  const way = new V(1, 0, 0)
  const back = strand(root, heel, [
    {bone: hips, at: new V(-.7), way, soft:.16}, {bone: loin, at: new V(-.45), way, soft:.2},
    {bone: ribs, at: new V(-.17), way, soft:.22}, {bone: shoulder, at: new V(.22), way, soft:.19},
    {bone: neck, at: new V(.42), way, soft:.14}, {bone: head, at: new V(.6), way, soft:.115},
  ])
  // Let gravity move the bottom of each rib more than the top. Both sets of
  // weights bend with the spine, including the skin shared with the flippers.
  const loaded = [hips, loin, ribs, shoulder].map(b => joint(b, 'weight ' + b.name))
  const folds = joint(neck, 'scruff')
  const hide: Hold = {
    root, bones: [...back.bones, ...loaded, folds],
    weigh(p, amount, shares) {
      back.weigh(p, amount, shares)
      const weight = smooth(p.x,-.73,-.42)*(1-smooth(p.x,.24,.48))
      for (const b of loaded) {
        const bone = b.parent!
        const share = shares.get(bone) ?? 0
        if (!share) continue
        const w = share * weight
        shares.set(bone, share-w)
        shares.set(b,w)
      }
      const neckShare = shares.get(neck) ?? 0
      if (neckShare) {
        const x = p.x + .06*p.y
        const crease = fade((x-.49)/.018) + fade((x-.551)/.018)
        const w = neckShare * crease * smooth(p.y,-.15,.09)
        shares.set(neck,neckShare-w)
        shares.set(folds,w)
      }
    },
  }
  const skin = new Sculpt(ctx, ribs, 'Monk seal hide', false, hide)
  const paint = mantle(kind)
  const profile = stations.map(([x,y,h,w]) => {
    const round = pup ? 1 + .045 * (1 - smooth(x, .4, .73)) : 1
    return [x, y, 0, h*round, w*round]
  })
  skin.loft(profile, paint, { fixedUp: up, rings: 30, nearRings: 38, steps: 2 })

  const flank = new V()
  const blade = color(pup ? 0x332d2b : 0x615954)
  const arms = sides.map(s => {
    const extra = pup ? .012 : 0
    const elbow = joint(shoulder, 'elbow' + s, .13, -.109, s*(.272 + extra))
    const wrist = joint(elbow, 'wrist' + s, -.048, -.072, s*.152)
    const ankle = joint(heel, 'ankle' + s, -.176, -.067, s*.079)
    const web = joint(ankle, 'web', -.147, -.069, s*.055)
    const out = new V(0, -.32, s)
    const fore = strand(root, hide, [
      {bone: elbow, at: new V(.35, -.109, s*(.302 + extra)), way: out, soft:.074},
      {bone: wrist, at: new V(.302, -.181, s*(.424 + extra)), way: new V(-1, -.25, s*.7), soft:.079},
    ])
    // Bury the first section 6 cm inside the flank and leave almost normally.
    // The paddle starts to sweep back only once the elbow has cleared the ribs.
    const hand = [
      [.351,-.093,.207,.075,.089],[.35,-.114,.277,.069,.085],
      [.343,-.139,.339,.057,.078],[.33,-.159,.388,.049,.069],
      [.302,-.181,.424,.04,.067],[.247,-.208,.465,.035,.077],
      [.172,-.235,.501,.028,.087],[.082,-.253,.536,.02,.078],
      [.018,-.255,.557,.013,.057],[-.018,-.251,.565,.005,.019],
    ]
    skin.over(fore).loft(hand.map(([x,y,z,h,w]) => [x,y,s*(z+extra),h,w]), (p,top,side,t) => {
      // Give the web a pillowed leading edge and five shallow digit ridges.
      const groove = .5 + .5*Math.cos(5*Math.PI*side)
      p.y += .003*top*groove*smooth(t,.49,.8)
      p.x += .008*(1-groove)*smooth(t,.75,1)
      return mix(paint(flank.copy(p),Math.max(-.3,p.y/.315),side,t), blade, smooth(t,.07,.5))
        .multiplyScalar(1 - .29*(1-groove)*smooth(t,.5,.9))
    }, { rings: 14, nearRings: 20, steps: 2, fixedUp: up })
    for (let i=-2; i<=2; i++) {
      const x = .001 + .009*i*i + .006*i, z = .557 + extra + i*.021
      skin.loft([[x,-.248,s*z,.006],[x-.012,-.25,s*(z+.004),.004],
        [x-.028,-.26,s*(z+.005),.001]], nail, { rings: 5, steps: 1, near: 'only' })
    }

    const aft = strand(root, hide, [
      {bone: ankle, at: new V(-.876,-.147,s*.079), way:new V(-1,-.19,s*.38), soft:.064},
      {bone: web, at: new V(-1.023,-.216,s*.134), way:new V(-1,0,0), soft:.082},
    ])
    skin.over(aft).loft([
      [-.806,-.123,s*.058,.042,.046],[-.872,-.151,s*.078,.058,.057],
      [-.934,-.183,s*.105,.055,.066],[-1.014,-.214,s*.131,.044,.083],
      [-1.099,-.235,s*.16,.032,.112],[-1.182,-.245,s*.181,.026,.126],
      [-1.235,-.249,s*.195,.018,.124],[-1.257,-.248,s*.202,.008,.111],
    ], (p,top,side,t) => {
      const rib = .5 + .5*Math.cos(4.65*Math.PI*side)
      const tips = smooth(t,.6,1)
      p.x += tips*(.049 - .025*rib - .059*side*side)
      p.y += top* .009 * rib * smooth(t,.24,.86)
      const ankleTint = mix(paint(flank.copy(p),(p.y+.14)/.095,side,t),blade,smooth(-p.x,.86,1.01))
      return mix(ankleTint, soot, (.18 + .5*(1-rib))*smooth(t,.33,.95))
    }, { fixedUp: up, rings: 18, nearRings: 26, steps: 2 })
    return {s, elbow, wrist, ankle, web}
  })

  const face = fixed(root, head)
  skin.over(face)
  skin.oval([.893,-.062,0],[.024,.024,.048],pup ? 0x403635 : 0x77675b,0,12)
  const glass = new Sculpt(ctx, ribs, 'Monk seal eyes', true, fixed(root, blink))
  for (const s of sides) {
    // The eye faces partly forward. Sink the back of the cornea into the socket.
    glass.loft([[.775,-.014,s*.106,.019,.024],[.782,-.014,s*.117,.022,.026],
      [.786,-.014,s*.123,.018,.021],[.789,-.014,s*.127,.011,.014],
      [.79,-.014,s*.128,.002,.003]], (_p,top,_side,t) =>
      mix(iris,pupil,smooth(t+.24*top,.12,.57)),
      {fixedUp: up, rings: 14, steps:2})
    glass.oval([.796,-.007,s*.125],[.0025,.0025,.0025],0xe9f7ff,0,6,true)
    // A shallow, swept lid follows the crown of the eye.
    skin.over(fixed(root,blink)).loft([[.758,-.014,s*.129,.001],[.766,-.002,s*.129,.003],
      [.782,.005,s*.121,.0035],[.799,0,s*.111,.003],[.808,-.011,s*.098,.001]],soot,{rings:6,near:true})
    skin.over(fixed(root,nares)).loft([[.914,-.076,s*.011,.002],
      [.914,-.064,s*.016,.005],[.91,-.052,s*.025,.004],[.903,-.049,s*.031,.001]],
      0x261c1c,{rings:8,steps:2})
    skin.over(face)
    skin.oval([.636,-.004,s*.16],[.009,.005,.005],0x4a403a,.22,6,'only')
    skin.loft([[.881,-.14,0,.0016],[.875,-.143,s*.026,.0018],
      [.861,-.147,s*.045,.0017],[.848,-.148,s*.052,.0007]],0x534236,{rings:5,steps:2,near:'only'})
    for (let i=0; i<7; i++) {
      const row = i%3, x = .841 + .005*i, y = -.072 - row*.014 - i*.0014, z = .099 - .004*i - row*.005
      skin.loft([[x,y,s*(z-.027),.0018],[x+.017,y+.005-row*.006,s*(z+.025),.00125],
        [x+.032+i*.002,y+.002-row*.013,s*(z+.061),.00091],
        [x+.045+i*.004,y-.044-row*.015,s*(z+.1-i*.004),.0002]],
        pup ? 0x988979 : 0xb4a183, { rings:4, steps:2, near:'only' })
    }
  }
  glass.finish()
  skin.over(face).loft([[.914,-.065,0,.0012],[.91,-.096,0,.0014],[.891,-.128,0,.0015],
    [.878,-.141,0,.0014]],0x685447,{rings:6,near:true})
  const chin = color(pup ? 0x56463d : 0xb5a590)
  skin.over(fixed(root,jaw)).loft([
    [.712,-.094,0,.035,.065],[.764,-.118,0,.042,.079],[.82,-.132,0,.031,.063],
    [.851,-.14,0,.021,.049],[.874,-.141,0,.011,.032],
  ], (_p,top) => mix(chin,lip,smooth(top,-.15,.4)),
  {fixedUp: up, rings:16,steps:2})
  const grit = joint(ribs,'damp sand')
  if (kind === 'elder') {
    skin.over(fixed(root,grit))
    for (let i=0; i<5; i++) {
      skin.oval([.14*Math.sin(i*5),.01*i,.09*Math.sin(i*2)], [.018,.012,.022],0xb99669,0,5,'only')
    }
  }
  // Carry the flank normal across the elbow. The normal turns with the paddle
  // from the second ring out, leaving the fold under the shoulder in shade.
  skin.finish(false, ({attributes:{position, normal, uv}}) => {
    // Negative UVs address scutes and luminous suckers on the lagoon
    // material. The seals use only the unpatterned skin.
    uv.array.fill(0)
    const n = new V(), rib = new V()
    for (let i=0; i<position.count; i++) {
      const x = position.getX(i), y = position.getY(i), z = position.getZ(i)
      if (x < -.805 && x > -1) {
        const t = smooth(-x,.805,.875)*(1-smooth(-x,.89,.99))
        rib.set(-.53,(y+.15)/.082,z/.132).normalize()
        n.fromBufferAttribute(normal,i).lerp(rib,t).normalize()
        normal.setXYZ(i,n.x,n.y,n.z)
      }
      if (Math.abs(x-.35) > .14 || Math.abs(y+.112) > .108 || Math.abs(z)<.17) continue
      const r = Math.hypot((x-.35)/.115,(y+.112)/.09)
      const depth = Math.abs(z) - (.304 + (pup ? .012 : 0) - .36*(x-.35) - 1.6*y*y)
      const blend = (1 - smooth(r,.84,1.22))*(1 - smooth(depth,.009,.09))
      rib.set(.36,3.2*y,Math.sign(z)).normalize()
      n.fromBufferAttribute(normal,i).lerp(rib,blend).normalize()
      normal.setXYZ(i,n.x,n.y,n.z)
    }
  })

  return {root, model:{
    stand, length:2.2, nose, halfExtents:new V(1.31,.42,.68),
    pose(p) {
      const weight = 1 - p.buoyancy
      for (const b of loaded) {
        b.scale.set(1,1-.168*weight,1+.19*weight)
        b.position.y = .168*weight*b.parent!.position.y
      }
      const raised = smooth(-p.headPitch,.04,.68)
      folds.scale.set(1,1-.094*raised,1-.069*raised)
      const flight = Math.sin(Math.PI*p.sand)
      grit.position.set(.32-.34*p.sand,-.195+.47*p.sand+.41*flight,.48*(1-p.sand))
      grit.scale.setScalar(Math.max(.001,Math.min(1,flight*5)))
      const wave = (p.hump)*Math.sin(p.humpPhase)
      ribs.position.y = .036*Math.max(0,wave)
      const beat = p.stroke*Math.sin(p.strokePhase)
      spine.spread(.65*p.bend + .44*beat, -.56*p.arch + .21*wave)
      look.spread(-.8*p.headYaw, .52*p.arch - .67*p.headPitch + .115*p.hump*Math.cos(p.humpPhase), .53*p.headRoll)
      jaw.rotation.z = -.64*p.yawn
      blink.scale.y = 1 - .96*p.blink
      nares.scale.y = 1 - .94*p.submerged
      for (const {s,elbow,wrist,ankle,web} of arms) {
        const lift = s < 0 ? p.foreL : p.foreR
        elbow.rotation.set(-s*.63*lift,s*1.62*lift,0,'YXZ')
        wrist.rotation.set(-s*.55*lift,s*.18*lift,1.52*lift,'YXZ')
        ankle.rotation.y = .41*beat + s*.21*p.fan
        web.rotation.x = s*(.42*beat - .16*p.fan)
      }
    },
  }}
}
