/** Chime studies. Long pad fingers, a soft mouth and a single continuous passage into each bell. */
import * as THREE from 'three/webgpu'
import { Sculpt, color, mix, smooth, type Coat } from '../worldFauna/sculpt'
import { fixed, strand, type Link } from '../worldFauna/skin'
import type { ChimeBones } from './chime'

const V = THREE.Vector3
const clay = color(0xc16b44), light = color(0xf6bd78), umber = color(0x783c31), dark = color(0x402233)
const link = (bone: THREE.Group, y: number, soft: number, up = false): Link =>
  ({ bone, at: new V(0, y, 0), way: new V(0, up ? 1 : -1, 0), soft })

/** A rolled lip and a dark bore. Continue the last four sections forward to keep the loft frame
 * stable, then fold them back inside the bell. Even rows survive the distant silhouette. */
function pipe(ctx: Coat, b: ChimeBones, rows: number[][], rings: number) {
  const s = new Sculpt(ctx, b.head, 'Hollow crest', false, fixed(b.root, b.head))
  const end = new V().fromArray(rows.at(-1)!), radius = rows.at(-1)![3]
  const normal = end.clone().sub(new V().fromArray(rows.at(-2)!)).normalize()
  const lip = rows.length - 1
  for (const [depth, width] of [[.078,1.065],[.17,.95],[.30,.765],[1.28,.55]]) {
    const p = end.clone().addScaledVector(normal, radius * depth)
    rows.push([p.x,p.y,p.z,width * radius])
  }
  s.tube(rows, (_, top, flank, t) => {
    const k = t * (lip + 4)
    if (k > lip + 2) return k > lip + 3 ? dark : umber
    const base = mix(clay, umber, .52 + .4 * flank - .25 * top)
    return mix(base, light, smooth(k, lip - 1.55, lip))
  }, rings, 1)
  s.finish(true, (g, level) => {
    const { position } = g.attributes
    const stride = position.count / (level === 2 ? (rows.length + 1) / 2 : rows.length)
    const p = new V()
    for (let i = position.count - stride * (level === 2 ? 2 : 3); i < position.count; i++) {
      const t = p.fromBufferAttribute(position, i).sub(end).dot(normal)
      p.add(end).addScaledVector(normal, -2 * (t - .08 * radius))
      position.setXYZ(i, p.x, p.y, p.z)
    }
    g.computeVertexNormals()
  })
}

function crest(ctx: Coat, b: ChimeBones) {
  if (b.form === 'call') {
    pipe(ctx, b, [
      [.014,.121,0,.126],[-.072,.204,-.016,.125],[-.20,.27,-.033,.109],
      [-.372,.289,-.025,.084],[-.542,.293,.015,.073],[-.72,.335,.1,.076],
      [-.816,.413,.168,.092],[-.83,.513,.238,.127],[-.78,.584,.331,.179],
    ], 20)
  } else if (b.form === 'choir') {
    const heights = [.47,.70,.83,.617,.43]
    for (let i = -2; i <= 2; i++) {
      const h = heights[i+2], z = i * .186, curl = Math.sin(1.8 * i)
      pipe(ctx, b, [
        [-.048,.094,z*.26,.078],[-.073,.153,z*.36,.071],[-.117,.22,z*.63,.061],
        [-.141+.033*curl,h*.59+.034,z*.82,.049],[-.127+.02*curl,h-.094,z*.97,.053],
        [-.072,h-.024,z+.018*curl,.066],[.013,h,z,.081],
      ], 12)
    }
  } else {
    // The ring sits in a diagonal plane. Sky shows through it from both the side and the front.
    const arc = [[-.015,.105,-.066,.111],[-.076,.225,-.132,.091]]
    for (let i = 0; i <= 14; i++) {
      const a = i * Math.PI / 7
      const v = .42 - .375 * Math.cos(a)
      arc.push([-.097 - .66*v, .576 + .38*Math.sin(a), -.115 - .75*v, .072 + .013 * Math.sin(a)])
    }
    // Carry the return past the cheek to a single bell above the shoulder.
    arc.push([-.073,.403,-.153,.081],[.004,.31,-.21,.09],[.124,.273,-.244,.121])
    pipe(ctx, b, arc, 14)
  }
}

function face(ctx: Coat, b: ChimeBones) {
  const { head, root, cheeks, eyes, jaw } = b
  const face = new Sculpt(ctx, head, 'Face', false, fixed(root, head))
  face.loft([[.079,-.165,0,.036,.06],[.069,-.133,0,.107,.139],
    [.026,-.067,0,.164,.208],[0,.029,0,.187,.224],[-.012,.125,0,.163,.197],
    [-.026,.19,0,.118,.14],[-.042,.214,0,.054,.07]],
    (p,_,flank) => mix(light, clay, smooth(.156 - p.x + .05*Math.abs(flank), 0,.25)), { rings:22, steps:3 })
  const gaze = new Sculpt(ctx, eyes, 'Gaze', true, fixed(root, eyes))
  const breath = new Sculpt(ctx, cheeks, 'Cheeks', false, fixed(root, cheeks))
  const lip = new Sculpt(ctx, jaw, 'Lip', false, fixed(root, jaw))
  for (const s of [-1,1]) {
    breath.oval([.011,.002,s*.112],[.068,.056,.077],0xe6975c,.14,10)
    const z = .094 * s
    face.oval([.153,.027,z],[.046,.069,.068],0xb25f39,0,12)
    face.oval([.165,.025,z],[.044,.058,.062],0xffe0a2,0,12)
    gaze.oval([.192,.026,z],[.029,.050,.048],0x472126,0,12)
    gaze.oval([.202,.031,z],[.023,.042,.039],0x190f1c,0,11)
    gaze.oval([.224,.05,z+.011],[.006,.011,.012],0xfff6cf,0,7)
    face.tube([[.175,.104,s*.036,.009],[.166,.125+(s>0?.017:0),z,.014],[.119,.113,s*.161,.006]],umber,8)
    face.oval([.155,-.071,s*.051],[.037,.027,.043],0xf9b772,.21,8)
  }
  face.oval([.173,-.1,0],[.025,.037,.061],0x632e2b,0,10)
  face.tube([[.166,-.078,-.076,.007],[.194,-.084,-.04,.013],[.196,-.083,0,.011],
    [.194,-.084,.04,.013],[.166,-.078,.076,.007]],0xbf5935,8)
  lip.tube([[.052,.015,-.07,.006],[.075,-.014,-.039,.014],[.078,-.018,0,.016],
    [.075,-.014,.039,.014],[.052,.015,.07,.006]],0xe07c47,8)
  face.finish(true)
  gaze.finish(true)
  breath.finish(true)
  lip.finish(true)
  crest(ctx,b)
}

export function chimeBody(ctx: Coat, b: ChimeBones) {
  const { root, f, hip, ribs, neck, head } = b
  const h = f.hip, y = h + f.ribs, w = f.span, a = f.arm
  const back = strand(root, hip, [link(ribs, h + f.ribs * .48, .33, true),
    link(neck, y, .115, true), link(head, y + f.throat - .08, .082, true)])
  const body = new Sculpt(ctx, root, 'Body', false, back)
  body.loft([[0,h-.126,0,.066,.098],[0,h-.072,0,.127,.84*f.seat],
    [-.024,h+.021,0,.139,f.seat],[-.029,h+.161,0,.123,.88*f.seat],
    [-.016,h+.38*f.ribs,0,.116,f.waist],[.008,h+.58*f.ribs,0,.135,w*.649],
    [.026,y-.194,0,.151,w*.832],[.011,y-.097,0,.139,w*.973],
    [0,y-.048,0,.125,w*1.088],[0,y,0,.108,w*.81],[.004,y+.064,0,.095,.106],
    [f.reach*.4,y+.14,0,.077,.079],[f.reach*.87,y+f.throat-.096,0,.079,.085],
    [f.reach,y+f.throat,0,.104,.127]],
    (p,_,z) => mix(clay, light, smooth(p.x,-.018,.155) * (1 - .55*Math.abs(z))),
    { rings:20, steps:2 })
  for (const { s, upper, lower, foot } of b.legs) {
    const z = .58 * s * f.seat, k = h/2
    body.over(strand(root, hip, [link(upper,h-.015,.13),link(lower,k,.14),link(foot,.112,.078)]))
    body.loft([[-.009,h+.095,z,.064,.053],[-.015,h-.013,z,.119,.096],
      [.002,h-.173,z,.124,.091],[.013,k+.208,z,.08,.073],[.012,k+.056,z,.066,.067],
      [.009,k,z,.067,.059],[-.005,k-.093,z,.065,.056],[-.027,k-.196,z,.071,.06],
      [-.019,.289,z,.047,.042],[0,.154,z,.046,.043],[.005,.077,z,.068,.06]],
      (p,top) => mix(umber,clay,smooth(p.y,.13,h-.09)+.15*top), { rings: 14 })
    body.over(fixed(root,foot))
    body.loft([[-.104,.063,z,.019,.023],[-.067,.067,z,.061,.069],[.01,.069,z,.068,.083],
      [.125,.052,z,.05,.104],[.216,.04,z,.036,.093],[.25,.04,z,.018,.044]],umber,{ rings:14 })
    for (const d of [-1,0,1]) body.oval([.216,.035,z+.064*d],[.088-.017*Math.abs(d),.034,.039],0x9e4e32,0,9)
  }
  for (const { s, upper, lower, foot, fingers } of b.hands) {
    const z = s*w, u = y-.055, wrist = u-2*a
    body.over(strand(root, ribs, [link(upper,u+.04,.078),link(lower,u-a,.095),link(foot,wrist,.066)]))
    body.loft([[0,u+.065,z*.87,.05,.048],[0,u,z,.093,.084],
      [.001,u-.092,z,.082,.075],[.005,u-.22,z,.066,.058],
      [-.004,u-a+.066,z,.046,.047],[0,u-a,z,.051,.047],
      [.002,u-a-.117,z,.057,.053],[0,wrist+.067,z,.038,.034],[0,wrist-.058,z,.042,.027]],
      (p,top) => mix(umber,clay,smooth(p.y,wrist,wrist+.53)+.14*top),{rings:12})
    body.over(fixed(root,foot))
    body.oval([0,wrist-.082,z],[.071,.077,.034],0xb86537,0,10)
    body.tube([[.024,wrist-.05,z,.036],[.062,wrist-.085,z-s*.023,.026],
      [.083,wrist-.114,z-s*.048,.021],[.077,wrist-.126,z-s*.072,.017]],light,8)
    body.over(strand(root,foot,[link(fingers,wrist-.127,.035)]))
    for (const d of [-1,0,1]) {
      const dy = wrist-.251+.016*Math.abs(d)
      body.tube([[.037*d,wrist-.114,z,.025],[.043*d,wrist-.164,z,.019],
        [.055*d,dy+.037,z-s*.011,.014],[.058*d,dy+.009,z-s*.029,.018],
        [.057*d,dy,z-s*.041,.011]],(_, _top, _side, t) => mix(clay,light,t),8)
    }
  }
  body.finish(true)
  face(ctx,b)
}
