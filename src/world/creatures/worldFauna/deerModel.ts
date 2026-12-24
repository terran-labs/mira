/** Mule deer. The haunch, brisket, neck, skull and four legs share one skin. */
import * as THREE from 'three/webgpu'
import { placeOf } from '../chain'
import type { LegSpec } from '../plan'
import type { CreatureRig } from '../rig'
import { deerMotion, deerSkeleton, type DeerSkeleton } from './deerSkeleton'
import { fixed, strand, type Hold } from './skin'
import { color, mix, Sculpt, sides, smooth, type Coat, type Ground, type Paint, type Socket } from './sculpt'

const V = (x: number, y: number, z = 0) => new THREE.Vector3(x, y, z)
const cream = color(0xe6d4b7), ivory = color(0xf8ebd1), chocolate = color(0x493126)
const ash = color(0x776250), dark = color(0x271c19), black = color(0x110f10)
const pollX = .666, pollY = 1.35

// The same field covers both sides of a socket. The back keeps the midline,
// while the outer skin follows the blade and arm or the sweep of the thigh.
function pelt(back: Hold, legs: readonly LegSpec[], limbs: DeerSkeleton['limbs']): Hold {
  const { root } = back
  const down = V(0, -1)
  const holds = legs.map(({ footX, hipX, hipY, ankle }, i) => {
    const { upper, lower, cannon, foot, blade } = limbs[i]
    const elbow = V(0,0), wrist = V(0,0)
    placeOf(lower, root, elbow)
    placeOf(cannon, root, wrist)
    return strand(root, blade ?? upper, [
      { bone: upper, at: V(hipX, hipY - .06), way: down, soft: .147 },
      { bone: lower, at: elbow, way: down, soft: .126 },
      { bone: cannon, at: wrist, way: down, soft: .088 },
      { bone: foot, at: V(footX, ankle), way: down, soft: .05 },
    ])
  })
  return {
    root, bones: [...new Set([...back.bones, ...holds.flatMap(h => h.bones)])],
    weigh(p, amount, shares) {
      const fore = p.x > 0
      const i = legs.findIndex(l => l.fore === fore && l.hipZ * p.z > 0)
      if (i < 0) return back.weigh(p,amount,shares)
      const x = legs[i].hipX + (fore ? -.067 : .064)
      const breadth = 1 - smooth(Math.abs(x-p.x), .04, .302)
      const side = smooth(Math.abs(p.z), 0, .126)
      const flank = side * breadth * (1 - smooth(p.y, .63, fore ? 1.058 : 1.034))
      const leg = (1 - smooth(p.y, .52, .786)) * smooth(Math.abs(p.z), 0, .066)
      const share = leg + (1-leg)*flank
      if (share < 1) back.weigh(p,amount*(1-share),shares)
      if (share > 0) holds[i].weigh(p,amount*share,shares)
    },
  }
}

function deerLeg(ctx: Coat, body: Sculpt, socket: Socket, root: THREE.Group, spec: LegSpec,
  limb: DeerSkeleton['limbs'][number], coat: THREE.Color) {
  const { lower, cannon, foot } = limb
  const { fore, footX: x, footZ: z, ankle } = spec
  const elbow = V(0,0), wrist = V(0,0)
  placeOf(lower, root, elbow)
  placeOf(cannon, root, wrist)
  // Taper through the elbow or stifle. Level rings and a broad transfer to
  // the lower bone keep the leading edge from folding over like a cuff.
  const e = elbow.y, w = wrist.y, dx = x - elbow.x, k = fore ? 1 : 1.14
  body.limb(socket, [
    [elbow.x + .53*dx,e+.117,.83*z,.127*k,.077],
    [elbow.x + .39*dx,e+.069,.83*z,.11*k,.076],
    [elbow.x + .29*dx,e+.026,.82*z,.094*k,.07],
    [elbow.x + .24*dx,e-.008,.85*z,.083*k,.064],
    [elbow.x + .24*dx,e-.046,.87*z,.074*k,.057],
    [elbow.x + .36*dx,e-.094,.9*z,.062*k,.049],
    [elbow.x + .72*dx,w+.081,.94*z,.04*k,.034],
    [wrist.x,w+.025,wrist.z,.033*k,.028],
    [wrist.x,w,wrist.z,.036*k,.031],
    [wrist.x,w-.028,wrist.z,.029,.025],
    [x,.19,z,.019,.018], [x,.105,z,.021,.019], [x-.003,.077,z,.027,.024],
    [x,ankle,z,.026,.024], [x+.009,.039,z,.022,.019],
  ], (p,h,f) => {
    const inside = smooth(-Math.sign(z)*f, .1, .96)
    // The outside rises onto the haunch. The inside meets the lower rim
    // beneath the belly instead of doubling back through it.
    p.y += (.049 - .134*inside) * smooth(p.y, e-.061, e+.117)
    const sock = mix(ash, dark, .34 + .27*h)
    return mix(mix(coat, cream, .56*inside), sock, 1-smooth(p.y, .09, .58))
  }, { rings: 9, nearRings: 12, steps: 2, fixedUp: [1,0,0] })

  const hoof = new Sculpt(ctx, foot, 'Cloven hoof', false, fixed(root, foot))
  for (const s of sides) {
    hoof.loft([[-.023,.021,.009*s,.016,.01], [.002,.028,.012*s,.028,.014],
      [.035,.021,.014*s,.021,.012], [.064,.009,.017*s,.009,.006]],
    (p,h) => mix(dark, ash, .33 * smooth(h, -.45, .9)), { rings: 7, steps: 1, fixedUp: [0,1,0] })
  }
  hoof.finish(true)
}

function hide(ctx: Coat, root: THREE.Group, b: DeerSkeleton, legs: readonly LegSpec[], coat: THREE.Color, bulk: number, kind: string) {
  const { pelvis, loin, chest, base, middle, upper, head, tail, tip } = b
  const buck = kind === 'buck'
  const forward = V(1,0)
  const back = strand(root, pelvis, [
    { bone: loin, at: V(-.195,.86), way: forward, soft: .23 },
    { bone: chest, at: V(.066,.88), way: forward, soft: .205 },
    { bone: base, at: V(.34,.964), way: V(.85,.72), soft: .244 },
    { bone: middle, at: V(.408,1.105), way: V(.71,.94), soft: .156 },
    { bone: upper, at: V(.501,1.21), way: V(.84,.66), soft: .17 },
    { bone: head, at: V(.595,1.30), way: V(1,.34), soft: .15 },
  ])
  const body = new Sculpt(ctx, root, 'Mule deer', false, pelt(back,legs,b.limbs))
  const sockets = legs.map(({ fore, hipX, hipZ }) => {
    const s = Math.sign(hipZ)
    return { at: V(hipX + (fore ? -.067 : .064), .727, .131*s),
      way: V(0, -.79, .61*s), along: fore ? .143 : .152, across: .112 }
  })
  const trunk = [
    [-.553,.864,0,.04,.044],[-.533,.871,0,.111,.108],[-.481,.865,0,.161,.147],
    [-.386,.851,0,.203,.184],[-.298,.846,0,.194,.178],[-.191,.85,0,.173,.153],
    [-.095,.836,0,.187,.159],[.025,.822,0,.211,.182],[.137,.813,0,.232,.194],
    [.224,.824,0,.239,.191],[.285,.849,0,.252,.182],[.337,.889,0,.266,.164],
    [.382,.94,0,.276,.149],[.422,1.001,0,.272,.135],[.462,1.071,0,.25,.118],
    [.503,1.155,0,.207,.098],[.545,1.232,0,.158,.087],[.583,1.291,0,.128,.081],
  ].map(([x,y,z,h,w]) => {
    // A narrower brisket and a long, fine throat leave the doe's lower jaw
    // clear of her neck, even with the muzzle folded down to the grass.
    const throat = smooth(x,.24,.49) * (1 - smooth(x,.52,.624))
    const rib = 1 - smooth(x,.20,.46)
    const depth = buck ? 1 : 1 - .19*throat - .056*rib
    const width = buck ? 1 : 1 - .16*throat - .068*rib
    return [x,y + h*(1-depth)*.56,z,h*bulk*depth,w*bulk*width]
  })
  const skull = [
    [-.046,-.018,.119,.094], [.001,.002,.112,.101], [.047,-.005,.1,.098],
    [.083,-.025,.089,.088],[.124,-.05,.073,.07],[.17,-.077,.057,.053],
    [.215,-.095,.049,.046],[.253,-.105,.04,.039],[.275,-.115,.018,.022],
  ].map(([x,y,h,w]) => [pollX+x,pollY+y,0,h,w])
  body.loft([...trunk,...skull], (p,h,f) => {
    const x = p.x, eye = ((x-.733)/.058)**2 + ((p.y-1.345)/.039)**2
    const ridge = smooth(h,.31,1)
    const chestnut = mix(coat,chocolate,(.16+(buck ? .38 : .21)*smooth(x,.17,.53))*ridge)
    const rump = (1-smooth(x,-.505,-.37)) * (1-smooth(h,.28,.89))
    const pale = (1-smooth(h,-.99,-.62)) * (.57+.38*smooth(x,.43,.65))
    const hide = mix(chestnut,ivory, Math.max(pale,.97*rump))
    const brow = mix(hide, cream, .68*(1-smooth(eye,.74,2.35)))
    const face = mix(brow, dark, .86*(1-smooth(eye,.18,.94)))
    return mix(face,ash,.58*smooth(x,.785,.925))
  }, { rings: 21, nearRings: 30, steps: 3, fixedUp: [0,1,0], sockets })
  legs.forEach((spec,i) => deerLeg(ctx, body, sockets[i], root, spec, b.limbs[i], coat))
  body.finish(true)
  const flag = new Sculpt(ctx, tail, 'Black-tipped flag', false, strand(root,pelvis,[
    { bone: tail, at: V(-.514,.939), way: V(-1,-.28), soft: .086 },
    { bone: tip, at: V(-.56,.86), way: V(-.16,-1), soft: .061 },
  ]))
  flag.loft([[.027,-.007,0,.021],[-.026,-.019,0,.033],[-.05,-.077,0,.031],
    [-.053,-.134,0,.024],[-.047,-.18,0,.005]],
  (p,h,f,t) => mix(ivory,dark,smooth(t,.57,.74)),{rings:8, steps:2})
  flag.finish(true)
}

function forkedAntler(head: Sculpt, side: number, variation: number) {
  // The main beam divides and both branches fork again. Tips are rubbed pale.
  const bone: Paint = (p, h, f, t) => mix(chocolate, cream, .13 + .15*h + .56*t*t)
  function branch(rows: number[][]) {
    head.tube(rows.map(([x,y,z,r]) => [x,y*variation,side*z,r]), bone, 7, 2)
  }
  branch([[-.052,.075,.055,.023],[-.06,.127,.075,.025],[-.103,.194,.126,.018],
    [-.138,.24,.196,.016],[-.15,.318,.244,.014],[-.114,.419,.254,.009],[-.08,.50,.24,.0005]])
  branch([[-.115,.219,.162,.016],[-.048,.234,.215,.015],[.039,.276,.245,.012],
    [.122,.346,.237,.008],[.176,.428,.196,.0005]])
  branch([[-.145,.292,.232,.012],[-.193,.335,.22,.011],[-.214,.39,.203,.006],[-.209,.454,.189,.0004]])
  branch([[.032,.274,.244,.011],[.038,.349,.253,.009],[.063,.434,.246,.005],[.091,.479,.212,.0004]])
  branch([[-.074,.154,.096,.011],[-.024,.181,.097,.008],[.02,.227,.08,.0006]])
  head.oval([-.063,.129,side*.078],[.031,.017,.028],0x795b3f,.13,7,true)
}

function face(ctx: Coat, root: THREE.Group, b: DeerSkeleton, coat: THREE.Color, kind: string) {
  const { head, ears, jaw, lids, gaze } = b
  const bone = fixed(root, head)
  const rack = kind === 'buck' ? new Sculpt(ctx, head, 'Forked rack', false, bone) : undefined
  const snout = new Sculpt(ctx, head, 'Muzzle', true, bone)
  const lower = new Sculpt(ctx, head, 'Jaw', false, strand(root,head,[
    { bone: jaw, at: V(.748,1.261), way: V(.46,-1), soft: .081 },
  ]))
  lower.loft([[.017,-.061,0,.031,.05],[.076,-.095,0,.037,.057],[.16,-.135,0,.029,.043],
    [.228,-.149,0,.019,.037],[.266,-.14,0,.011,.026]],
  (p,h,f,t) => mix(cream,dark,smooth(t,.73,1)*.78), { rings: 10, steps: 2 })
  snout.loft([[.228,-.102,0,.018,.038],[.25,-.104,0,.026,.045],
    [.27,-.112,0,.024,.042],[.281,-.12,0,.013,.032],[.284,-.127,0,.005,.019]],
  (p,h) => mix(black,ash,.19*(1+h)), {rings: 10, steps: 1})
  const eyes = new Sculpt(ctx, gaze, 'Cinnamon eyes', true, fixed(root,gaze))
  const eyelids = new Sculpt(ctx, lids, 'Upper lids', false, fixed(root,lids))
  for (const [i,s] of sides.entries()) {
    if (rack) forkedAntler(rack,s,.955+.09*ctx.random())
    snout.tube([[.245,-.113,s*.042,.001],[.26,-.103,s*.044,.006],
      [.274,-.106,s*.039,.005],[.28,-.115,s*.032,.001]],black,5,1)
    lower.tube([[.179,-.125,s*.044,.001],[.222,-.134,s*.043,.0027],
      [.259,-.137,s*.032,.002],[.272,-.135,s*.011,.001]],dark,5,1)
    // One dark, convex surface. The iris catches the sun and the lid sweeps
    // over the cornea without ever shrinking the eyeball.
    eyes.loft([[-.028,0,s*.092,.004,.004],[-.013,.002,s*.094,.015,.012],
      [.004,.001,s*.093,.017,.014],[.018,-.002,s*.09,.013,.011],[.028,-.006,s*.084,.002,.003]],
    (p,h) => mix(black,chocolate,.92*smooth(Math.abs(p.y),.003,.011)),{rings:10,steps:2})
    eyelids.loft([[-.032,.017,s*.094,.005,.005],[-.015,.018,s*.103,.008,.009],
      [.004,.018,s*.104,.008,.009],[.019,.017,s*.098,.008,.009],[.032,.015,s*.086,.005,.006]],
    (p,h) => mix(dark,coat,smooth(h,-1,-.43)), {rings:6,steps:1,near:true,fixedUp:[0,1,0]})
    const pivot = ears[i]
    const ear = new Sculpt(ctx,pivot,'Listening ear',false,strand(root, head, [
      { bone: pivot, at: V(.60,1.414,s*.072), way: V(-.22,.9,s), soft: .11 },
    ]))
    ear.loft([[0,0,0,.016,.015],[-.018,.043,s*.042,.024,.031],
      [-.038,.096,s*.092,.032,.054],[-.049,.148,s*.148,.029,.056],
      [-.045,.187,s*.184,.016,.034],[-.032,.217,s*.203,.002,.003]],
    (p,h,f,t) => {
      const cup = smooth(s*h,.22,1) * smooth(t,0,.36) * (1-smooth(t,.7,1))
      p.x -= .042 * cup * cup
      const edge = mix(coat,dark,smooth(t,.57,.99))
      return mix(edge,mix(ivory,color(0xb18172),.67*cup),smooth(s*h,.08,.46)*(1-smooth(t,.75,.99)))
    }, { rings: 11, nearRings: 16, steps: 3, axis: [0,1,0] })
    ear.finish()
  }
  rack?.finish()
  snout.finish()
  lower.finish()
  eyes.finish()
  eyelids.finish()
  return V(.28,-.13)
}

export function buildDeer(ctx: Coat, root: THREE.Group, kind: string, legs: readonly LegSpec[], height: number, land: Ground) {
  const bones = deerSkeleton(root,legs,height)
  const coat = kind === 'buck' ? mix(color(0x88644a), ash, .14+.4*ctx.random())
    : mix(color(0xad7850),ash,.08+.32*ctx.random())
  hide(ctx,root,bones,legs,coat,.986+.028*ctx.random(),kind)
  const lip = face(ctx,root,bones,coat,kind)
  const rig: CreatureRig = { root, trunk:bones.trunk, legs:bones.limbs, fold:[.95,.45], tread:land }
  return { rig, animate:deerMotion(root,bones,lip,land,kind,ctx.random()*2*Math.PI) }
}
