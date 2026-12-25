import { Euler, Vector3, type Group } from 'three/webgpu'
import { paletteFor } from '../../../terrain/palettes'
import { Sculpt, color, joint, mix, sides, smooth, type Coat } from '../../worldFauna/sculpt'
import { fixed, strand } from '../../worldFauna/skin'

export function sandRayJoints(root: Group, scale = 1) {
  root.scale.setScalar(scale)
  const body = joint(root, 'body')
  const nose = joint(body, 'Rostrum', .145)
  const wings = sides.map(s => {
    const base = joint(body, 'Pectoral base', 0, 0, .088*s)
    const mid = joint(base, 'Fin rays', -.02, 0, .122*s)
    const tip = joint(mid, 'Wing tip', -.04, 0, .12*s)
    return { s, base, mid, tip, lid:joint(body, 'Upper lid', .149, .079, .059*s) }
  })
  const tail = joint(body, 'Tail base', -.186)
  const stem = joint(tail, 'Tail', -.166)
  const end = joint(stem, 'Streamer', -.183)
  const sand = [0,1,2].map(() => joint(body, 'Sand grains'))
  return { body, nose, wings, tail, stem, end, sand }
}
export type SandRayJoints = ReturnType<typeof sandRayJoints>
export type SandRaySkin = ReturnType<typeof sandRaySkin>

const pearl = color(0xf6e6cc), loam = color(0x895539)
const amber = color(0xd5ab57), pupil = color(0x18202a)
const tau = 2 * Math.PI
const toBed = new Euler()

/** The submerged strand in groundBedColour, averaging the two soils.
 * The bed keeps its fine noise and the ray has its own brown spots. */
export function raySand(look: number) {
  const p = paletteFor(Math.round(look))
  return color(p.groundDark).lerp(color(p.groundLight), .5).lerp(color(p.shore), .9)
}

export function sandRaySkin(ctx: Coat, j: SandRayJoints, look = 1) {
  // Cancel Sculpt's coat gain so a buried lid matches the sand beside it.
  const dune = raySand(look).multiplyScalar(1 / 1.34)
  const { body } = j
  // The disc, both wings and the tail are successive sections of one surface.
  // Oblique cuts carry the leading edge a little ahead of the trailing edge.
  const longitudinal = (bone: Group, x: number, soft: number) =>
    ({ bone, at:new Vector3(x,0,0), way:new Vector3(1,0,0), soft })
  const centre = strand(body, j.end, [
    longitudinal(j.stem,-.535,.12), longitudinal(j.tail,-.352,.1),
    longitudinal(body,-.186,.079), longitudinal(j.nose,.201,.052),
  ])
  const wing = j.wings.map(({s,base,mid,tip}) => {
    const cut = (bone: Group, z: number, soft: number) =>
      ({ bone, at:new Vector3(0,0,s*z), way:new Vector3(.14,0,s), soft })
    return strand(body, centre, [cut(base,.088,.079),cut(mid,.21,.085),cut(tip,.33,.082)])
  })
  const disc = new Sculpt(ctx,body,'Sand ray',false,{
    root:body, bones:[...new Set(wing.flatMap(w => w.bones))],
    weigh(p,amount,shares) { wing[p.z < 0 ? 0 : 1].weigh(p,amount,shares) },
  })
  disc.loft([
    [-.73,.016,0,.001,.002],[-.695,.014,0,.005,.006],[-.596,.006,0,.008,.009],
    [-.47,0,0,.012,.014],[-.355,0,0,.016,.022],[-.276,0,0,.023,.035],
    [-.229,0,0,.031,.06],[-.209,0,0,.036,.095],[-.196,0,0,.041,.167],
    [-.178,0,0,.046,.24],[-.15,0,0,.052,.323],[-.111,0,0,.058,.409],
    [-.083,0,0,.06,.442],[-.054,0,0,.062,.45],[-.01,0,0,.065,.44],
    [.044,0,0,.065,.407],[.104,0,0,.063,.352],[.159,0,0,.055,.289],
    [.207,0,0,.041,.219],[.245,0,0,.027,.153],[.273,0,0,.017,.09],
    [.294,0,0,.008,.042],[.302,0,0,.002,.013],
  ],(p,top) => {
    const d = Math.abs(p.z)
    const thin = smooth(d,.02,.28)
    // Keep the keel fleshy and thin each fin continuously to a turned-up lip.
    p.y *= 1 - .83*thin
    p.y += .009*smooth(d,.27,.45) - .006*thin*Math.cos(19*p.x)
    const mottle = Math.sin(57*p.x + 3*Math.cos(34*d))*Math.sin(71*d + 1.8*Math.cos(27*p.x))
    const rays = .055*Math.cos(89*Math.atan2(d,p.x+.25)) * thin
    const spots = smooth(mottle,.48,.94)
    const back = mix(dune,loam,.07 + .07*Math.cos(20*d-7*p.x) + .68*spots + rays)
    const ventral = smooth(top,-.29,.14)
    return mix(pearl,back,ventral*(1-.73*smooth(d,.407,.45)))
  },{rings:36,nearRings:46,steps:2,grain:.08,fixedUp:[0,1,0]})

  const eyes = new Sculpt(ctx,body,'Sand ray eyes',true,fixed(body,body))
  for (const {s,lid} of j.wings) {
    disc.over(fixed(body,body))
    disc.loft([[.064,.054,.056*s,.005,.01],[.107,.062,.059*s,.012,.021],
      [.139,.063,.059*s,.019,.027],[.163,.057,.059*s,.019,.025],
      [.19,.046,.058*s,.007,.016]],dune,{rings:12,steps:2})
    disc.oval([.097,.073,.06*s],[.013,.002,.009],0x543a2d,.14,8,true)
    eyes.oval([.149,.079,.059*s],[.018,.014,.017],amber,0,12)
    eyes.oval([.155,.082,.072*s],[.012,.008,.005],pupil,-.12,10,true)
    eyes.oval([.161,.086,.075*s],[.003,.0027,.0023],pearl,0,6,'only')
    disc.over(fixed(body,lid))
    disc.loft([[.13,.081,.059*s,.002,.003],[.137,.084,.059*s,.01,.015],
      [.149,.085,.059*s,.011,.019],[.162,.083,.059*s,.009,.015],
      [.168,.08,.059*s,.002,.003]],(_p,h) => mix(loam,dune,smooth(h,-.8,.4)),
    {rings:12,steps:2,near:true})
  }

  // Three little clouds share the opaque draw. Their grains are below a
  // pixel at the second distance and never need a transparent billboard.
  for (const [i,bone] of j.sand.entries()) {
    disc.over(fixed(body,bone))
    for (let k=0;k<6;k++) {
      const a = i*11 + k*2.4, r = .0016 + .0012*Math.sin(a)**2
      disc.oval([.095*Math.sin(a),.056*Math.cos(2.7*a),.087*Math.cos(a)],
        [r,r*.83,r],mix(dune,pearl,.24+.22*Math.cos(a)),0,5,'only')
    }
  }
  return { body:disc.finish(), eyes:eyes.finish() }
}

/** The same fraction of lift drives the sweep on departure and the reverse
 * sweep on settling. A change of speed affects amplitude, never the clock. */
export function flexRay(j: SandRayJoints, t: number, seed: number, speed: number, lift: number,
  bed: number, pitch: number, roll: number) {
  const w = t*2.8 + (seed & 1023)
  const beat = smooth(lift,.35,1) * (.52 + .48*Math.min(1,speed/.7))
  const curl = (a: number) => Math.sin(Math.PI*smooth(lift,a,a+.49))
  j.nose.rotation.z = .26*curl(0) + .036*beat*Math.sin(w+.55)
  const blink = smooth(Math.cos(t*1.06+seed%17),.98,.999)
  for (const {s,base,mid,tip,lid} of j.wings) {
    base.rotation.x = -s*(.19*curl(.11)+.15*beat*Math.sin(w))
    mid.rotation.x = -s*(.26*curl(.26)+.23*beat*Math.sin(w-.83))
    tip.rotation.x = -s*(.3*curl(.48)+.26*beat*Math.sin(w-1.7))
    lid.rotation.x = s*(-.2 + 1.11*blink)
  }
  j.tail.rotation.y = .105*lift*Math.sin(.51*w)
  j.stem.rotation.y = .15*lift*Math.sin(.51*w-.76)
  j.end.rotation.y = .18*lift*Math.sin(.51*w-1.52)
  j.tail.rotation.z = .1*curl(.23)
  toBed.set(-roll,0,-pitch)
  for (let i=0;i<j.sand.length;i++) {
    const bone = j.sand[i]
    const cycle = t*.84 + i/3 + (seed & 63)*.017
    const u = cycle - Math.floor(cycle)
    const fade = smooth(lift,.03,.25)*Math.sin(Math.PI*u)
    const x = .085 - .53*u, z = .24*Math.sin(cycle*tau*.5 + i)
    const y = bed + .085*fade
    // Keep the grains at the bed while the ray banks above them.
    bone.position.set(x,y,z).applyEuler(toBed)
    bone.scale.setScalar(Math.max(.0001,fade))
  }
}
