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
  const eyes = new Sculpt(ctx, head, 'Eyes', true, fixed(root, head))
  for (const s of [-1,1]) {
    // The iris wraps the pupil. The outer ring sinks into the socket and
    // the upper lid folds over it, leaving a sliver of amber below.
    const iris = color(0xbc7139), limbus = color(0x49273a), pupil = color(0x130e1a)
    const rings = [[.119,.066],[.136,.062],[.145,.052],[.151,.047],
      [.155,.037],[.156,.034],[.16,.028],[.162,.013],[.163,.001]]
    eyes.loft(rings.map(([z,r]) => [.065,.026,s*z,r,r*.91]), (p, _top, _side, t) => {
      p.z -= s*(p.x-.065)*.135
      if (t >= .75) return pupil
      return mix(limbus, iris, smooth(t,.25,.51) * (.82 - 6*(p.y-.026)))
    }, {axis:[0,1,0], rings:16, steps:1})
    eyes.oval([.083,.048,s*.157],[.008,.008,.005],0xfff5eb,0,7)
    for (const lid of [-1,1]) {
      const rim = Array.from({ length: 11 }, (_, i) => {
        const a = Math.PI*i/10, high = Math.sin(a), upper = lid > 0
        return [.065-.064*Math.cos(a), .024 + (upper ? .056 : -.051)*high,
          s*(.131 + .01*Math.cos(a) + .011*high), .006+(upper ? .008 : .002)*high]
      })
      shape.tube(rim, (_, top) => mix(plum, color(0xae7c8d), .39 + .34*top), 7, 1)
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

// Intersect the sloping thread with the actual neck at rest. A bead sits
// one radius along the skin normal, even where the neck flares into the keel.
function fitBeads(g: THREE.BufferGeometry, center: THREE.Vector3, beads: THREE.Vector3[]) {
  const pos = g.attributes.position, indices = g.index!
  const ray = new THREE.Ray(center), tri = new THREE.Triangle(), point = new V(), normal = new V()
  for (let i = 0; i < 9; i++) {
    const phi = Math.PI * 2 * i / 9, front = Math.cos(phi)
    ray.direction.set(front,-.46*front,Math.sin(phi)).normalize()
    let distance = Infinity
    for (let j = 0; j < indices.count; j += 3) {
      tri.a.fromBufferAttribute(pos, indices.getX(j))
      tri.b.fromBufferAttribute(pos, indices.getX(j+1))
      tri.c.fromBufferAttribute(pos, indices.getX(j+2))
      if (!ray.intersectTriangle(tri.a, tri.b, tri.c, false, point)) continue
      const d = point.distanceTo(center)
      if (d < distance) {
        distance = d
        tri.getNormal(normal)
      }
    }
    if (!Number.isFinite(distance)) throw Error('The Chime bead thread missed the neck')
    beads.push(ray.at(distance, new V()).addScaledVector(normal, beadRadius(i) * .9))
  }
}

function beadRadius(i: number) { return .036 + .005 * Math.cos(Math.PI * 2 * i / 9) }

// Cut the back diagonally from nape to tail. On each section find the
// lowest arch that clears every triangle, including the outside of the
// thighs. The same pattern is fitted once for all three detail levels.
function ashCloth(h: number, w: number, start: number) {
  const sections = 19
  const rows = Array.from({ length: sections }, (_, i) => {
    const t = i / (sections - 1)
    const span = .087 + w * (.9*smooth(t,0,.39) - .39*smooth(t,.64,1))
    // Sample the hollow behind the neck before the cloth rises over the back.
    const along = t * (.62 + .38*t)
    return [start - (start + .52)*along, 0, 0, .003, span]
  })
  const lift = rows.map(() => -Infinity)
  const bend = (z: number) => .55*z*z/w
  function fit(g: THREE.BufferGeometry) {
    const { position } = g.attributes, index = g.index!
    // Every edge occurs in both directions. Use the descending one.
    for (let i = 0; i < index.count; ++i) {
      const a = index.getX(i), b = index.getX(i%3 === 2 ? i-2 : i+1)
      const x = position.getX(a), z = position.getZ(a)
      const dx = position.getX(b)-x, dz = position.getZ(b)-z
      const from = x + position.getY(a)-h, to = x + dx + position.getY(b)-h
      if (to >= from || to > start || from < -.52) continue
      for (let k = 0; k < sections; k++) {
        const d = rows[k][0], span = rows[k][4]
        if (d > from || d < to) continue
        const t = (from-d)/(from-to), side = z + t*dz
        if (Math.abs(side) <= span+.015) lift[k] = Math.max(lift[k], d - 2*(x+t*dx) + bend(side))
      }
    }
  }
  function drape(mantle: Sculpt) {
    const dust = color(0xd5ccd1)
    const profile = lift.map((v,i) => {
      if (!Number.isFinite(v)) throw Error('Missing section under the ash cloth')
      const mean = ((lift[i-1] ?? v) + 2*v + (lift[i+1] ?? v))*.25
      return Math.max(v-.006, mean)
    })
    mantle.loft(rows, (p, top, side, t) => {
      const i = Math.round(t*(sections-1))
      const d = p.x, pleat = Math.cos(11*side + .53*Math.sin(5*t))
      const hem = smooth(t,.924,1)
      const thickness = .004 * (1-hem) * smooth(t,0,.06)
      // Seat the first fold on the nape. The pleats gain depth as they hang free.
      const free = smooth(t,0,.18)
      const height = lift[i] + .001 + free*(profile[i]-lift[i] + .038 + .01*pleat) - bend(p.z) - thickness*top
      p.set((d-height)*.5, h+(d+height)*.5, p.z)
      const shade = mix(basalt, ash, .74 + .1*pleat - .055*top)
      return mix(shade, dust, .46*hem + .16*smooth(-pleat,.47,1))
    }, { rings:30, steps:1 })
    mantle.finish(true, (g, level) => {
      // Both faces meet at the hem. A fan across the folded edge would
      // fill the pleats. Keep just the strips between consecutive rows.
      const count = level === 2 ? (sections+1)/2 : sections
      const sides = g.attributes.position.count / count - 1
      g.setIndex(new THREE.BufferAttribute(g.index!.array.slice(0, 6*sides*(count-1)), 1))
      weave(g)
    })
  }
  return { fit, drape }
}

export function chimeBody(ctx: Coat, b: ChimeBones) {
  const { root, f, hip, ribs, neck, head, tail, heel, thigh } = b
  const h = f.hip, y = h + f.ribs, w = f.span, a = f.arm, x = f.chest
  const skullX = x + f.reach, top = y + f.throat
  const broad = b.form === 'broad'
  // The jaw and the crest turn as one. Place the bend diagonally behind
  // the jaw so that the throat can lengthen without pulling on the muzzle.
  const back = strand(root, hip, [link(ribs, h + f.ribs * .48, .29, true),
    link(neck, y, .16, true), { bone:head, at:new V(skullX-.176,top-.107,0), way:new V(1,.52,0), soft:broad ? .175 : .13 }])
  const body = new Sculpt(ctx, root, 'Keel to muzzle', false, back)
  body.loft([[-.231,h-.009,0,w*.42,w*.44],[-.109,h+.014,0,w*.92,w*.8],
    [.026,h+.072,0,w*1.18,w],[x*.52,h+.22,0,w*1.27,w*1.055],
    [x*.86,y-.145,0,w*1.19,w*.99],[x,y-.034,0,w*.88,w*.82],
    [x+.013,y+.088,0,.094+w*.17,.065+w*.23],[x-.028,y+.214,0,.073+w*.16,.054+w*.19],
    // The short throat needs to turn toward the muzzle earlier in the arch.
    [x-(broad ? .057 : .088),y+f.throat*(broad ? .46 : .48),0,.073+w*.11,.064+w*.1],
    [x-(broad ? .029 : .079),y+f.throat*(broad ? .62 : .69),0,broad ? .096 : .087,.078],
    [skullX-.234,top-.182,0,.092,.082],
    [skullX-.16,top-.096,0,.106,.096],[skullX-.09,top-.027,0,.139,.121],
    [skullX-.018,top+.005,0,.162,.142],[skullX+.071,top+.004,0,.153,.137],
    [skullX+.165,top-.016,0,.112,.104],[skullX+.284,top-.037,0,.083,.078],
    [skullX+.376,top-.048,0,.077,.076],[skullX+.424,top-.056,0,.06,.064],
    [skullX+.439,top-.06,0,.028,.035]],
    (p, rise, flank) => {
      const face = smooth(p.x, skullX-.21, skullX+.02) * smooth(p.y, top-.34, top-.11)
      return mix(mix(basalt, plum, Math.abs(flank)**2 + face*.6*rise),
        ash, (1-.27*face)*smooth(-rise, .35, .93))
    }, { rings:18, steps:3 })
  const cloth = ashCloth(h, w, x+f.ribs-.07)
  const necklace: THREE.Vector3[] = []
  body.finish(true, (g, level) => {
    throat(g)
    if (!level) {
      fitBeads(g, new V(x, y+.155, 0), necklace)
      cloth.fit(g)
    }
  })
  const limbs = new Sculpt(ctx, root, 'Tail and limbs', false, back)
  limbs.over(strand(root,hip,[{ bone:tail, at:new V(-.17, h, 0), way:new V(-1,0,0), soft:.125 }]))
  limbs.loft([[.027,h+.061,0,.82*w,.84*w],[-.134,h+.045,0,w*.93,w*.78],
    [-.32,h-.031,0,w*.65,w*.54],[-.57*f.tail,h-.127,0,w*.442,w*.34],
    [-.78*f.tail,h-.21,0,w*.265,w*.22],[-.96*f.tail,h-.247,0,.028,.025],
    [-f.tail,h-.244,0,.011,.01]],(_, top) => mix(basalt, plum, .55 + .5*top),{ rings:12 })

  for (const { s, upper, lower, foot, toes } of b.legs) {
    const z = s*w*.66, k = h - thigh
    limbs.over(strand(root,hip,[link(upper,h,.099),link(lower,k,.134),link(foot,heel,.106),link(toes,.071,.049)]))
    limbs.loft([[0,h+.121,z,w*.41,w*.43],[0,h,z,w*.719,w*.551],
      [.003,h-.137,z,w*.697,w*.464],[.013,k+.124,z,.04+w*.18,.032+w*.15],
      [.015,k+.057,z,.066,.058],[.014,k,z,.082,.064],[.004,k-.06,z,.068,.057],
      [-.016,k-.139,z,.071,.061],[-.02,heel+.14,z,.042,.036],
      [-.018,heel+.056,z,.045,.04],[-.012,heel,z,.066,.052],
      [0,heel-.075,z,.04,.035],[0,.19,z,.033,.03],[.003,.072,z,.052,.063]],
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
        [x+.056*d,dy-.002,z-s*.038,.014],[x+.055*d,dy-.006,z-s*.043,.006]],(_, _top, _side, t) => mix(plum,soot,smooth(t, .06, .77)),7,1)
    }
  }

  limbs.finish(true, (g,level) => {
    scales(g)
    if (!level) cloth.fit(g)
  })

  // The large drops settle on the breast. Smaller ones follow the neck over
  // the nape. The centres trace a continuous loop even on the broad build.
  const collar = new Sculpt(ctx, root, 'Blown beads', true, back)
  const glass = [0x93c8cc,0x835883,0x689397,0xb286a0]
  const loop = necklace.map((p, i) => {
    const r = beadRadius(i)
    collar.oval(p.toArray(), [r, r, r], glass[Math.min(i,necklace.length-i)%4], 0, 11)
    return [...p.toArray(), .007]
  })
  collar.tube([...loop, loop[0]], basalt, 5, 1)
  collar.finish(true, plain)

  cloth.drape(new Sculpt(ctx, root, 'Pleated ash cloth', true, back))
  skull(ctx,b)
}
