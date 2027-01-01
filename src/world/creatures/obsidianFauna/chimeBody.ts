/** Fire glassworkers. One skin from the tip of the tail to the muzzle. */
import * as THREE from 'three/webgpu'
import type { SliceStep } from '../../../core/sliced'
import { instrument, plain, scales, throat, weave } from './chimeSurface'
import { Sculpt, color, mix, smooth, type Coat } from '../worldFauna/sculpt'
import { fixed, restOf, strand, type Hold, type Link } from '../worldFauna/skin'
import type { ChimeBones } from './chime'

const V = THREE.Vector3
const basalt = color(0x312c3d), plum = color(0x623a58), ash = color(0xb3a6b2), soot = color(0x201b2b)
const link = (bone: THREE.Group, y: number, soft: number, up = false): Link =>
  ({ bone, at: new V(0, y, 0), way: new V(0, up ? 1 : -1, 0), soft })

function* skull(ctx: Coat, { head, root, crest, f }: ChimeBones): Generator<SliceStep, void> {
  const shape = new Sculpt(ctx, head, 'Muzzle', false, fixed(root, head))
  const eyes = new Sculpt(ctx, head, 'Eyes', true, fixed(root, head))
  const glint = new V(.083,.048,.157), radius = .008
  for (const s of [-1,1]) {
    // The iris wraps the pupil. The outer ring sinks into the socket and
    // the upper lid folds over it, leaving a sliver of amber below.
    const iris = color(0xbc7139), limbus = color(0x49273a), pupil = color(0x130e1a)
    const rings = [[.119,.066],[.136,.062],[.145,.052],[.151,.047],
      [.155,.037],[.156,.034],[.16,.028],[.162,.013],[.163,.001]]
    eyes.loft(rings.map(([z,r]) => [.065,.026,s*z,r*f.eye,r*.91*f.eye]), (p, _top, _side, t) => {
      p.z -= s*(p.x-.065)*.135
      if (t >= .75) return pupil
      return mix(limbus, iris, smooth(t,.25,.51) * (.82 - 6*(p.y-.026)))
    }, {axis:[0,1,0], rings:16, steps:1})
    eyes.oval([glint.x,glint.y,s*glint.z],[radius,radius,.005],0xfff5eb,0,7)
    for (const lid of [-1,1]) {
      const rim = Array.from({ length: 11 }, (_, i) => {
        const a = Math.PI*i/10, high = Math.sin(a), upper = lid > 0
        return [.065-.064*f.eye*Math.cos(a), .024 + (upper ? .056 : -.051)*high*f.eye,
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
  yield
  yield* shape.finishSteps(true, scales)
  yield
  yield* eyes.finishSteps(true, (g, level) => {
    plain(g)
    // The far mesh omits the white oval. Mark the same spot on the
    // underlying iris in the unused top edge of the plain strip.
    const { position, uv } = g.attributes
    // Allow three millimetres for the five-sided iris at road distance.
    const reach = level === 2 ? radius+.003 : radius+.00001
    const p = new V()
    for (let i = 0; i < position.count; i++) {
      p.fromBufferAttribute(position,i)
      p.z = Math.abs(p.z)
      if (p.distanceTo(glint) <= reach) uv.setY(i,.995)
    }
  })

  yield
  // Roll the last rings back down the bore after lofting, so the tangent stays continuous at the rim.
  const seat = restOf(head, root)
  const bell = new Sculpt(ctx, head, 'Hollow crest', true, strand(root, head, [{
    bone:crest, at:new V(.054,.115,0).applyMatrix4(seat), way:new V(-1,.55,0), soft:.136,
  }]))
  const sweep = new THREE.CubicBezierCurve3(new V(.293,-.004,0), new V(-.072,.088,0),
    new V(-.41 + (f.bellX+.885)*.49,f.arch,0), new V(f.bellX,f.bellY,0))
  const lip = f.rim
  const pearl = mix(color(0xbf99b9), color(0xffe2c7), .81*f.silver)
  // Spend six of the shaft's intervals on twice as many sides around
  // the bright rim. The far loft keeps the widest part and the return.
  const shaft = 14
  const rows = sweep.getPoints(shaft).map((p,i) => {
    const t = i/shaft
    const r = .047 + .049*smooth(t,0,.24) - .032*smooth(t,.26,.66)
      + (lip-.064)*smooth(t,.71,1) + .022*smooth(t,.88,1)**2
    return [p.x,p.y,p.z,r]
  })
  const end = new V().fromArray(rows.at(-1)!)
  const axis = end.clone().sub(new V().fromArray(rows.at(-2)!)).normalize()
  const rim = .04
  for (const [d, r] of [[.012,lip+.032],[.025,lip+.033],[.036,lip+.025],
    [rim,lip+.012],[.058,lip-.009],[.13,lip-.026]]) {
    const p = end.clone().addScaledVector(axis, d)
    rows.push([p.x,p.y,p.z,r])
  }
  bell.loft(rows, (_, top, _side, t) =>
    t > .94 ? soot : mix(plum, pearl, smooth(t,.21,.84) * (.66 - .28*top + .2*f.silver)),
    { rings:26, nearRings:28, farRings:10, steps:1 })
  yield
  yield* bell.finishSteps(true, (g, level) => {
    const { position } = g.attributes
    const rings = level === 2 ? (rows.length + 1) / 2 : rows.length
    const count = position.count / rings, sides = count - 1
    const flare = level === 2 ? shaft / 2 : shaft
    // Each pair of sides starts as one on the stem. Three triangles
    // join it to the finer ring, without a gap or a hanging vertex.
    const faces: number[] = []
    for (let i = 0; i < rings-1; i++) {
      const step = i <= flare ? 2 : 1
      for (let j = 0; j < sides; j += step) {
        const a = i*count + j, b = a + count
        if (i === flare) faces.push(a,a+2,b+1, a,b+1,b, a+2,b+2,b+1)
        else faces.push(a,a+step,b+step, a,b+step,b)
      }
    }
    const last = position.count - count
    for (let i = 2; i < sides-2; i += 2) faces.push(0,i+2,i)
    for (let i = 1; i < sides-1; i++) faces.push(last,last+i,last+i+1)
    g.setIndex(faces)
    const p = new V()
    for (let i = position.count - count * (level === 2 ? 1 : 2); i < position.count; i++) {
      const d = p.fromBufferAttribute(position, i).sub(end).dot(axis)
      p.add(end).addScaledVector(axis, -2 * (d - rim))
      position.setXYZ(i, p.x, p.y, p.z)
    }
    g.computeVertexNormals()
    instrument(g)
    if (level === 2) {
      // Sculpt turns a far loft half a side. Follow that turn with the
      // two light lines, keeping the seam inside the crest's atlas strip.
      const { uv } = g.attributes
      const half = (uv.getY(1) - uv.getY(0)) / 2
      for (let i = 0; i < uv.count; i++) {
        if (i % count !== sides) uv.setY(i, uv.getY(i) + half)
      }
    }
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
    // Narrow with the actual tail instead of carrying the full width
    // of the hips out over empty air.
    const span = .087 + .9*w*smooth(t,0,.39) - (.9*w+.042)*smooth(t,.53,1)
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
  function* drape(mantle: Sculpt): Generator<SliceStep, void> {
    const dust = color(0xd5ccd1)
    const profile = lift.map((v,i) => {
      if (!Number.isFinite(v)) throw Error('Missing section under the ash cloth')
      const mean = ((lift[i-1] ?? v) + 2*v + (lift[i+1] ?? v))*.25
      return Math.max(v-.006, mean)
    })
    mantle.loft(rows, (p, top, side, t) => {
      const i = Math.round(t*(sections-1))
      const hem = smooth(t,.78,1)
      const d = p.x + .024*hem*side*side
      const pleat = Math.cos(11*side + .53*Math.sin(5*t)) * (1-hem) * (1-smooth(Math.abs(side),.68,1))
      const thickness = .004 * (1-hem) * smooth(t,0,.06)
      // The cloth shares the tail's skin weights. Let the hem settle
      // just into the tail so it cannot lift away on the return swing.
      const free = smooth(t,0,.18) * (1-hem)
      const height = lift[i] + .001 + free*(profile[i]-lift[i] + .038 + .01*pleat)
        - bend(p.z) - thickness*top - hem*(.009 + .024*side*side)
      p.set((d-height)*.5, h+(d+height)*.5, p.z)
      const shade = mix(basalt, ash, .74 + .1*pleat - .055*top)
      return mix(shade, dust, .46*hem + .16*smooth(-pleat,.47,1))
    }, { rings:24, steps:1 })
    yield
    yield* mantle.finishSteps(true, (g, level) => {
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

// Use the same load-bearing spine for scales, cloth and glass. The keel
// and throat can fill independently without moving the nape or stretching
// the bones that carry the hands and the instrument.
function spine(b: ChimeBones): Hold {
  const { root, f, hip, tail, tailTip, ribs, neck, bend, nape, head, jaw, breast, throat } = b
  const y = f.hip + f.ribs, top = y + f.throat, x = f.chest + f.reach
  const curve = strand(root, tailTip, [
    { bone:tail, at:new V(-.5, f.hip-.127, 0), way:new V(1,.38,0), soft:.21 },
    { bone:hip, at:new V(-.17, f.hip, 0), way:new V(1,0,0), soft:.125 },
    link(ribs, f.hip + f.ribs * .48, .29, true),
    link(neck, y, .16, true), link(bend, y + .31*f.throat, .161, true),
    link(nape, y + .66*f.throat, .181, true),
    { bone:head, at:new V(x-.176,top-.107,0), way:new V(1,.52,0), soft:.13 },
  ])
  return {
    root, bones:[...curve.bones, breast, throat, jaw],
    weigh(p, amount, shares) {
      const low = p.y < y+.24
      const muzzle = p.x > x+.09 && p.y > top-.21
      const extra = muzzle ? jaw : low ? breast : throat
      const part = muzzle ? smooth(p.x-x,.09,.26)*smooth(top-p.y,.072,.107)
        : low ? smooth(p.x,.299,.505)*smooth(y-p.y,.045,.29)
        : smooth(p.x,.325,.414)*smooth(p.y-y,.24,.46)*smooth(top-p.y,.135,.36)
      if (part) shares.set(extra, amount*part)
      if (part < 1) curve.weigh(p, amount*(1-part), shares)
    },
  }
}

/** The whole singer, a part at a time (#866). */
export function* chimeBodySteps(ctx: Coat, b: ChimeBones): Generator<SliceStep, void> {
  const { root, f, hip, ribs, thigh, sole } = b
  const heel = b.heel + sole
  const h = f.hip, y = h + f.ribs, w = .214, span = f.span, a = f.arm, x = f.chest
  const skullX = x + f.reach, top = y + f.throat
  const back = spine(b)
  const body = new Sculpt(ctx, root, 'Tail to muzzle', false, back)
  const hips = b.legs.map(({s}) => ({ at:new V(.004,h-.021,s*span*.69), way:new V(0,-1,s*.67), along:.128, across:.105 }))
  const shoulders = b.hands.map(({s}) => ({ at:new V(x-.012,y-.099,s*span*.79), way:new V(0,-.44,s), along:.089, across:.082 }))
  body.loft([[-f.tail,h-.244,0,.011,.01],[-.96*f.tail,h-.247,0,.028,.025],
    [-.78*f.tail,h-.21,0,w*.265,w*.22],[-.57*f.tail,h-.127,0,w*.442,w*.34],
    [-.32,h-.031,0,w*.65,w*.54],[-.134,h+.045,0,w*.93,span*.78],
    [.026,h+.072,0,w*1.18,span],[x*.52,h+.22,0,w*1.27,span*1.055],
    [x*.86,y-.145,0,w*1.19,span*.99],[x,y-.034,0,w*.88,span*.82],
    [x+.013,y+.088,0,.094+w*.17,.065+w*.23],[x-.028,y+.214,0,.073+w*.16,.054+w*.19],
    [x-.088,y+f.throat*.48,0,.073+w*.11,.064+w*.1],
    [x-.079,y+f.throat*.69,0,.087,.078],
    [skullX-.234,top-.182,0,.092,.082],
    [skullX-.16,top-.096,0,.106,.096],[skullX-.09,top-.027,0,.139,.121],
    [skullX-.018,top+.005,0,.162,.142],[skullX+.071,top+.004,0,.153,.137],
    [skullX+.165,top-.016,0,.112,.104],[skullX+.284,top-.037,0,.083,.078],
    [skullX+.376,top-.048,0,.077,.076],[skullX+.424,top-.056,0,.06,.064],
    [skullX+.439,top-.06,0,.028,.035]],
    (p, rise, flank) => {
      const face = smooth(p.x, skullX-.21, skullX+.02) * smooth(p.y, top-.34, top-.11)
      const under = smooth(-rise,.24,.96) * smooth(p.x,-.38,-.062)
      const fade = smooth(top-p.y,.065,.29)
      // The older singer has a pale dusting of scales along the jaw and
      // the two sides of the throat. Keep the dark surround at the eye.
      const silver = f.silver * smooth(p.y,y+.04,top-.13) * (1-smooth(p.x,skullX,skullX+.19))
        * smooth(Math.abs(flank),.42,.94) * (.44 + .09*Math.sin(91*p.y+42*p.x))
      return mix(mix(basalt, plum, Math.abs(flank)**2 + face*.6*rise), ash, silver +
        under * (1 - .52*face) * (.62 + .38*fade))
    }, { rings:18, steps:3, sockets:[...hips, ...shoulders] })
  const cloth = ashCloth(h, span, x+f.ribs-.07)
  const necklace: THREE.Vector3[] = []

  for (const [i,{ s, upper, lower, foot, toes }] of b.legs.entries()) {
    yield
    const z = s*span*.66, k = h - thigh
    // At full flexion a narrow blend reverses the inside rows of the
    // knee and hock. Carry the turn out over the tapered shafts.
    body.over(strand(root,hip,[link(upper,h,.099),link(lower,k,.21),link(foot,heel,.178),link(toes,sole+.071,.066)]))
    body.limb(hips[i], [[0,h-.049,z,w*.703,w*.512],
      [.003,h-.137,z,w*.697,w*.464],[.013,k+.124,z,.04+w*.18,.032+w*.15],
      [.015,k+.057,z,.073,.06],[.014,k,z,.081,.066],[.004,k-.06,z,.072,.06],
      [-.013,k-.139,z,.068,.059],[-.02,heel+.14,z,.042,.036],
      [-.018,heel+.056,z,.053,.044],[-.014,heel,z,.064,.052],
      [0,heel-.075,z,.04,.035],[0,sole+.19,z,.033,.03],[.003,sole+.072,z,.052,.063]],
      (_, top, _side, t) => mix(plum, basalt, .49 + .42 * top + .5 * t), { rings:11 })
    body.over(fixed(root,toes))
    body.oval([.005,sole+.055,z],[.082,.055,.075],basalt,0,8)
    // A counter-toe and three splayed toes rise at the joint and curl
    // down to separate pads. Nothing projects below the contact plane.
    body.tube([[.01,sole+.063,z,.037],[-.054,sole+.064,z,.031],[-.108,sole+.033,z,.027],
      [-.135,sole+.022,z,.022],[-.148,sole+.017,z,.011]],
      p => { p.y = Math.max(sole, p.y); return basalt },7,1)
    for (const d of [-1,0,1]) {
      const x = .289-.073*Math.abs(d)
      body.tube([[.002,sole+.058,z+d*.034,.034],[.067,sole+.07,z+d*.072,.033],
        [x*.62,sole+.076,z+d*.116,.031],[x*.78,sole+.049,z+d*.136,.03],
        [x*.92,sole+.028,z+d*.144,.027],[x,sole+.021,z+d*.144,.013]],
        (_, top) => mix(soot, plum, .39+.26*top),8,1)
    }
  }
  for (const [i,{ s, upper, lower, fold, foot, fingers, thumb }] of b.hands.entries()) {
    yield
    const z = s*span, u = y-.085, wrist = u-2*a
    // A fan of skin on the inside covers the moving crease. The sloping
    // cuts keep the outer point short while taking in both inner ridges.
    const elbow = u-a
    body.over(strand(root, ribs, [
      link(upper,u-.018,.113),
      { bone:fold, at:new V(x,elbow+.101,z), way:new V(.96,-1,0), soft:.084 },
      { bone:lower, at:new V(x,elbow-.101,z), way:new V(-.96,-1,0), soft:.084 },
      link(foot,wrist,.066),
    ]))
    // A bowed outer ridge carries the weight of the gather. It tapers
    // into a narrow, flexible wrist above the broad thumb pad.
    body.limb(shoulders[i], [[x-.009,u+.01,s*(span-.016),.064,.045],
      [x-.003,u-.038,s*(span-.003),.08,.068],[x-.009,u-.078,z,.081,.073],
      [x-.023,u-.139,z,.074,.066],[x-.036,u-.29,z,.061,.053],
      [x-.012,elbow+.207,z,.055,.046],[x-.004,elbow+.114,z,.053,.047],
      // Round the outside of the bend without filling the inner crook.
      [x,elbow+.058,z,.06,.055],[x-.006,elbow,z,.068,.058],
      [x,elbow-.058,z,.061,.055],[x+.002,elbow-.114,z,.061,.05],
      [x+.003,elbow-.226,z,.064,.047],[x+.004,wrist+.133,z,.033,.029],
      [x,wrist,z,.039,.033],[x,wrist-.054,z,.056,.031]],
      (_, top, _side, t) => mix(basalt, plum, .4 + .38*top + .19*Math.sin(t*12)), {rings:10})
    body.over(fixed(root,foot))
    body.oval([x,wrist-.082,z],[.071,.077,.034],basalt,0,10)
    body.over(strand(root,foot,[link(thumb,wrist-.061,.027)]))
    body.tube([[x+.024,wrist-.05,z,.036],[x+.062,wrist-.085,z-s*.023,.026],
      [x+.083,wrist-.114,z-s*.048,.021],[x+.077,wrist-.126,z-s*.072,.017]],(_, _top, _side, t) => mix(basalt,soot,t),8)
    body.over(strand(root,foot,[link(fingers,wrist-.127,.035)]))
    for (const d of [-1,0,1]) {
      const dy = wrist-.251+.016*Math.abs(d)
      body.tube([[x+.037*d,wrist-.114,z,.025],[x+.043*d,wrist-.164,z,.019],
        [x+.055*d,dy+.037,z-s*.011,.014],[x+.058*d,dy+.009,z-s*.029,.018],
        [x+.056*d,dy-.002,z-s*.038,.014],[x+.055*d,dy-.006,z-s*.043,.006]],(_, _top, _side, t) => mix(plum,soot,smooth(t, .06, .77)),7,1)
    }
  }

  yield
  yield* body.finishSteps(true, (g,level) => {
    throat(g)
    if (!level) {
      fitBeads(g, new V(x, y+.155, 0), necklace)
      cloth.fit(g)
    }
  })

  yield
  // The large drops settle on the breast. Smaller ones follow the neck over the nape.
  const collar = new Sculpt(ctx, root, 'Blown beads', true, back)
  const glass = [0x93c8cc,0x835883,0x689397,0xb286a0]
  const loop = necklace.map((p, i) => {
    const r = beadRadius(i)
    collar.oval(p.toArray(), [r, r, r], glass[Math.min(i,necklace.length-i)%4], 0, 10)
    return [...p.toArray(), .007]
  })
  collar.tube([...loop, loop[0]], basalt, 5, 1)
  yield* collar.finishSteps(true, plain)

  yield
  yield* cloth.drape(new Sculpt(ctx, root, 'Pleated ash cloth', true, back))
  yield
  yield* skull(ctx,b)
}
