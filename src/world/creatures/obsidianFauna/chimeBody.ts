/** Fire glassworkers. The skull, crest and muzzle move as one. */
import * as THREE from 'three/webgpu'
import { instrument, plain, scales, throat, weave } from './chimeSurface'
import { Sculpt, color, mix, smooth, type Coat } from '../worldFauna/sculpt'
import { fixed, strand, type Link } from '../worldFauna/skin'
import type { ChimeBones } from './chime'

const V = THREE.Vector3
const basalt = color(0x312c3d), plum = color(0x623a58), ash = color(0xb3a6b2), soot = color(0x201b2b)
const link = (bone: THREE.Group, y: number, soft: number, up = false): Link =>
  ({ bone, at: new V(0, y, 0), way: new V(0, up ? 1 : -1, 0), soft })

function skull(ctx: Coat, { head, root, form }: ChimeBones) {
  const shape = new Sculpt(ctx, head, 'Muzzle', false, fixed(root, head))
  shape.loft([[-.178,.022,0,.064,.063],[-.115,.017,0,.136,.121],[-.024,.01,0,.166,.142],
    [.071,.004,0,.153,.137],[.165,-.016,0,.112,.104],[.284,-.037,0,.083,.078],
    [.376,-.048,0,.077,.076],[.424,-.056,0,.06,.064],[.439,-.06,0,.028,.035]],
    (_, top) => mix(mix(basalt, plum, .7 + .55*top), ash, .7*smooth(-top, .35, .94)), { rings: 18, steps: 2 })
  const eyes = new Sculpt(ctx, head, 'Eyes', true, fixed(root, head))
  for (const s of [-1,1]) {
    // The eye sits inside the taper of the skull. Only a small curved cap clears the lid.
    eyes.oval([.065,.026,s*.128],[.062,.056,.028],0x151323,0,14)
    eyes.oval([.086,.048,s*.152],[.008,.008,.005],0xfff5eb,0,7)
    for (const lid of [-1,1]) {
      const rim = Array.from({ length: 9 }, (_, i) => {
        const a = Math.PI*i/8, high = Math.sin(a)
        return [.065-.06*Math.cos(a), .026 + (lid > 0 ? .058 : -.052)*high,
          s*(.131 + .009*Math.cos(a) + .002*high), .006+.002*high]
      })
      shape.tube(rim, lid > 0 ? plum : 0x775670, 6, 1)
    }
    shape.oval([.376,-.014,s*.068],[.017,.008,.005],soot,-.1,7)
    // The seam dives back inside the rounded nose before the glass stem begins.
    shape.tube([[.167,-.068,s*.089,.001],[.219,-.084,s*.077,.003],
      [.294,-.089,s*.062,.003],[.377,-.091,s*.063,.003],[.411,-.09,s*.052,.003],
      [.422,-.088,s*.029,.002],[.425,-.087,0,.001]],soot,6,1)
  }
  shape.finish(true, scales)
  eyes.finish(true, plain)

  // Roll the last rings back down the bore after lofting, so the tangent stays continuous at the rim.
  const bell = new Sculpt(ctx, head, 'Hollow crest', true, fixed(root, head))
  // The long-backed worker balances a deep, returning arch. The light
  // walker carries the bell high and the middle one has a shallow sweep.
  const broad = form === 'broad', high = form === 'crane'
  const sweep = new THREE.CubicBezierCurve3(new V(.293,-.004,0), new V(-.072,.088,0),
    new V(-.41, broad ? .773 : high ? .42 : .437, 0),
    new V(broad ? -1.002 : -.885, broad ? .108 : high ? .589 : .339, 0))
  const lip = broad ? .107 : high ? .064 : .078
  const rows = sweep.getPoints(22).map((p,i) => {
    const t = i/22
    const r = .047 + .049*smooth(t,0,.24) - .032*smooth(t,.26,.66) + (lip-.064)*smooth(t,.83,1)
    return [p.x,p.y,p.z,r]
  })
  const end = new V().fromArray(rows.at(-1)!)
  const axis = end.clone().sub(new V().fromArray(rows.at(-2)!)).normalize()
  for (const [d, r] of [[.006,lip+.001],[.011,lip-.009],[.052,lip-.017],[.131,lip-.025]]) {
    const p = end.clone().addScaledVector(axis, d)
    rows.push([p.x,p.y,p.z,r])
  }
  bell.tube(rows, (_, top, _side, t) => t > .94 ? soot :
    mix(plum, color(0xbf99b9), smooth(t,.21,.84) * (.66 - .28*top)), 14, 1)
  bell.finish(true, (g, level) => {
    const { position } = g.attributes
    const count = position.count / (level === 2 ? (rows.length + 1) / 2 : rows.length)
    const p = new V()
    for (let i = position.count - count * (level === 2 ? 1 : 2); i < position.count; i++) {
      const d = p.fromBufferAttribute(position, i).sub(end).dot(axis)
      p.add(end).addScaledVector(axis, -2 * (d - .011))
      position.setXYZ(i, p.x, p.y, p.z)
    }
    g.computeVertexNormals()
    instrument(g)
  })
}

export function chimeBody(ctx: Coat, b: ChimeBones) {
  const { root, f, hip, ribs, neck, head, tail, heel, thigh } = b
  const h = f.hip, y = h + f.ribs, w = f.span, a = f.arm, x = f.chest
  const back = strand(root, hip, [link(ribs, h + f.ribs * .48, .29, true),
    link(neck, y, .16, true), link(head, y + f.throat - .1, .082, true)])
  const body = new Sculpt(ctx, root, 'Keel and neck', false, back)
  const skullX = x + f.reach, top = y + f.throat
  body.loft([[-.231,h-.009,0,w*.42,w*.44],[-.109,h+.014,0,w*.92,w*.8],
    [.026,h+.072,0,w*1.18,w],[x*.52,h+.22,0,w*1.27,w*1.055],
    [x*.86,y-.145,0,w*1.19,w*.99],[x,y-.034,0,w*.88,w*.82],
    [x+.013,y+.088,0,.094+w*.17,.065+w*.23],[x-.028,y+.214,0,.073+w*.16,.054+w*.19],
    [x-.088,y+f.throat*.48,0,.073+w*.11,.064+w*.1],
    [x-.079,y+f.throat*.69,0,.087,.078],[x-.021,top-.157,0,.093,.082],
    [skullX-.122,top-.074,0,.098,.092],[skullX-.015,top-.022,0,.092,.092]],
    (_, top, flank) => mix(mix(basalt, plum, Math.abs(flank)**2), ash, smooth(-top, .35, .93)),
    { rings:16, steps:4 })
  body.finish(true, throat)
  const limbs = new Sculpt(ctx, root, 'Tail and limbs', false, back)
  limbs.over(strand(root,hip,[{ bone:tail, at:new V(-.17, h, 0), way:new V(-1,0,0), soft:.125 }]))
  limbs.loft([[.027,h+.061,0,.82*w,.84*w],[-.134,h+.045,0,w*.93,w*.78],
    [-.32,h-.031,0,w*.65,w*.54],[-.57*f.tail,h-.127,0,w*.442,w*.34],
    [-.78*f.tail,h-.21,0,w*.265,w*.22],[-.96*f.tail,h-.247,0,.028,.025],
    [-f.tail,h-.244,0,.011,.01]],(_, top) => mix(basalt, plum, .55 + .5*top),{ rings:12 })

  for (const { s, upper, lower, foot, toes } of b.legs) {
    const z = s*w*.66, k = h - thigh
    limbs.over(strand(root,hip,[link(upper,h,.099),link(lower,k,.103),link(foot,heel,.076),link(toes,.071,.049)]))
    limbs.loft([[0,h+.121,z,w*.41,w*.43],[0,h,z,w*.719,w*.551],
      [.003,h-.137,z,w*.697,w*.464],[.013,k+.12,z,w*.384,w*.31],
      [.012,k,z,.066,.056],[-.016,k-.121,z,.066,.056],
      [-.02,heel+.14,z,.045,.04],[-.01,heel+.01,z,.053,.047],
      [0,heel-.075,z,.039,.035],[0,.19,z,.036,.032],[.003,.072,z,.052,.063]],
      (_, top, _side, t) => mix(plum, basalt, .49 + .42 * top + .5 * t), { rings:11 })
    limbs.over(fixed(root,toes))
    limbs.oval([.005,.055,z],[.082,.055,.075],basalt,0,8)
    // A counter-toe and three splayed toes rise at the joint and curl
    // down to separate pads. Nothing projects below the contact plane.
    limbs.tube([[.01,.063,z,.037],[-.054,.064,z,.031],[-.112,.032,z,.026],
      [-.148,.024,z,.016]], basalt,7,1)
    for (const d of [-1,0,1]) {
      const x = .289-.073*Math.abs(d)
      limbs.tube([[.002,.058,z+d*.034,.034],[.067,.07,z+d*.072,.033],
        [x*.62,.076,z+d*.116,.031],[x*.78,.049,z+d*.136,.03],
        [x*.92,.028,z+d*.144,.027],[x,.021,z+d*.144,.013]],
        (_, top) => mix(soot, plum, .39+.26*top),8,1)
    }
  }
  for (const { s, upper, lower, foot, fingers } of b.hands) {
    const z = s*w, u = y-.085, wrist = u-2*a
    limbs.over(strand(root, ribs, [link(upper,u+.04,.078),link(lower,u-a,.095),link(foot,wrist,.066)]))
    // A bowed outer ridge carries the weight of the gather. It tapers
    // into a narrow, flexible wrist above the broad thumb pad.
    limbs.loft([[x,u+.064,z*.81,.053,.048],[x,u,z,.092,.078],
      [x-.023,u-.113,z,.088,.062],[x-.038,u-.271,z,.064,.044],
      [x-.023,u-a+.122,z,.053,.04],[x-.003,u-a,z,.057,.052],
      [x+.022,u-a-.113,z,.091,.068],[x+.049,u-a-.226,z,.098,.06],
      [x+.036,wrist+.218,z,.061,.044],[x,wrist+.073,z,.032,.028],
      [x,wrist,z,.039,.033],[x,wrist-.054,z,.056,.031]],
      (_, top, _side, t) => mix(basalt, plum, .4 + .38*top + .19*Math.sin(t*12)), {rings:10})
    limbs.over(fixed(root,foot))
    limbs.oval([x,wrist-.082,z],[.071,.077,.034],basalt,0,10)
    limbs.tube([[x+.024,wrist-.05,z,.036],[x+.062,wrist-.085,z-s*.023,.026],
      [x+.083,wrist-.114,z-s*.048,.021],[x+.077,wrist-.126,z-s*.072,.017]],(_, _top, _side, t) => mix(basalt,soot,t),8)
    limbs.over(strand(root,foot,[link(fingers,wrist-.127,.035)]))
    for (const d of [-1,0,1]) {
      const dy = wrist-.251+.016*Math.abs(d)
      limbs.tube([[x+.037*d,wrist-.114,z,.025],[x+.043*d,wrist-.164,z,.019],
        [x+.055*d,dy+.037,z-s*.011,.014],[x+.058*d,dy+.009,z-s*.029,.018],
        [x+.057*d,dy,z-s*.041,.011]],(_, _top, _side, t) => mix(plum,soot,smooth(t, .06, .77)),7,1)
    }
  }

  limbs.finish(true, scales)

  // The large drops settle on the breast. Smaller ones follow the neck over
  // the nape. The centres trace a continuous loop even on the broad build.
  const collar = new Sculpt(ctx, root, 'Blown beads', true, back)
  const glass = [0x93c8cc,0x835883,0x689397,0xb286a0]
  const loop = []
  const beads = 9
  for (let i = 0; i <= beads; i++) {
    const phi = Math.PI * 2 * i / beads, depth = Math.cos(phi)
    const r = .042 + .009 * depth
    const center = [x-.009+(.125+.218*w)*depth,y+.124-.087*depth,(.096+.18*w)*Math.sin(phi)]
    loop.push([...center, .009])
    if (i < beads) collar.oval(center, [r, r*(i ? 1.1 : 1.45), r], glass[Math.min(i,beads-i)%4], 0, 10)
  }
  collar.tube(loop, basalt, 5, 1)
  collar.finish(true, plain)
  const mantle = new Sculpt(ctx, root, 'Folded ash mantle', false, back)
  for (const s of [-1,1]) {
    mantle.loft([[x-.083,y+.048,s*w*.261,.058,.058],[x*.58,y-.008,s*w*.5,.097,w*.516],
      [x*.14,h+.315,s*w*.62,.118,w*.557],[-.16,h+.186,s*w*.737,.138,w*.467],
      [-.327,h+.058,s*w*.72,.116,w*.412],[-.421,h-.081,s*w*.584,.04,w*.301],
      [-.44,h-.12,s*w*.52,.02,.026]],(_, top, side, t) => {
      const fold = Math.cos(5 * Math.atan2(side, top) + s * t)
      return mix(basalt, ash, .59 + .26 * fold + .1*t)
    }, {rings:11})
  }
  mantle.finish(true, weave)
  skull(ctx,b)
}
