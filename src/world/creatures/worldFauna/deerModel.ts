/** Mule deer. The haunch, brisket, neck, skull and four legs share one skin. */
import * as THREE from 'three/webgpu'
import { placeOf } from '../chain'
import type { LegSpec } from '../plan'
import type { CreatureRig } from '../rig'
import { deerLip, deerMotion, deerSkeleton, lidArc, pollX, pollY, type DeerSkeleton } from './deerSkeleton'
import { fixed, grip, growFrom, restOf, strand, type Hold } from './skin'
import { color, mix, randomStream, Sculpt, sides, smooth, type Coat, type Ground, type Paint, type Socket } from './sculpt'

const V = (x: number, y: number, z = 0) => new THREE.Vector3(x, y, z)
const cream = color(0xe6d4b7), ivory = color(0xf8ebd1), chocolate = color(0x493126)
const ash = color(0x776250), dark = color(0x271c19), black = color(0x110f10)

// The same field covers both sides of a socket. The back keeps the midline,
// while the outer skin follows the blade and arm or the sweep of the thigh.
function pelt(back: Hold, legs: readonly LegSpec[], limbs: DeerSkeleton['limbs'], buck: boolean): Hold {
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
      // The buck's wider brisket spans a full phone facet between the
      // midline and each arm. Blend across it, leaving the elbow free.
      const span = buck && fore ? .085 + .055*smooth(p.y, .4, .51) : .085
      const leg = (1 - smooth(p.y, .52, .786)) * smooth(Math.abs(p.z), 0, span)
      // Keep the strip between the two sockets with the ribs. Across x=0
      // the nearest leg changes ends, and the two knees can pull opposite ways.
      const barrel = smooth(p.y, .45, .56) * (1 - smooth(Math.abs(p.x), .043, .177))
      const share = (leg + (1-leg)*flank) * (1-barrel)
      if (share < 1) back.weigh(p,amount*(1-share),shares)
      if (share > 0) holds[i].weigh(p,amount*share,shares)
    },
  }
}

function deerLeg(ctx: Coat, body: Sculpt, socket: Socket, root: THREE.Group, spec: LegSpec,
  limb: DeerSkeleton['limbs'][number], coat: THREE.Color, build: number) {
  const { lower, cannon, foot } = limb
  const { fore, footX: x, footZ: z, ankle } = spec
  const elbow = V(0,0), wrist = V(0,0)
  placeOf(lower, root, elbow)
  placeOf(cannon, root, wrist)
  // Taper through the elbow or stifle. Level rings and a broad transfer to
  // the lower bone keep the leading edge from folding over like a cuff.
  const e = elbow.y, w = wrist.y, dx = x - elbow.x, k = fore ? 1 : 1.14
  // Keep the forearm and gaskin full above the long tendon. The point of
  // the hock faces back, while the carpus breaks the front outline.
  const point = fore ? .009 : -.017
  body.limb(socket, [
    [elbow.x + .56*dx,e+.094,.85*z,.111*k,.066],
    [elbow.x + .39*dx,e+.057,.84*z,.104*k,.068],
    [elbow.x + .29*dx,e+.026,.82*z,.094*k,.07],
    [elbow.x + .24*dx,e-.008,.85*z,.083*k,.064],
    [elbow.x + .24*dx,e-.046,.87*z,.081*k,.063],
    [elbow.x + .36*dx,e-.094,.9*z,.069*k,.052],
    [elbow.x + .72*dx,w+.081,.94*z,.037*k,.028],
    [wrist.x + .68*point,w+.025,wrist.z,.04*k,.032],
    [wrist.x + point,w,wrist.z,.042*k,.036],
    [wrist.x + .44*point,w-.034,wrist.z,.033,.026],
    [x-.002,.19,z,.021,.016], [x-.006,.121,z,.021,.016], [x-.012,.082,z,.031,.026],
    [x-.005,ankle,z,.026,.022], [x+.007,.033,z,.021,.018],
  ].map(([x,y,z,h,w]) => {
    const scale = 1 + build * smooth(y,.052,.29)
    return [x,y,z,h*scale,w*scale]
  }), (p,h,f) => {
    const inside = smooth(-Math.sign(z)*f, .1, .96)
    // The outside rises onto the haunch. The inside meets the lower rim
    // beneath the belly instead of doubling back through it.
    p.y += (.044 - .115*inside - (fore ? .052*h : 0)) * smooth(p.y, e-.081, e+.109)
    const tendon = smooth(-h,.11,.75) * smooth(p.y,.082,.14) * (1-smooth(p.y,w-.036,w))
    p.x -= .007*tendon
    const sock = mix(ash, dark, .25 + .29*h + .49*tendon)
    const wool = mix(coat, cream, .42*inside)
    const joint = 1-smooth(Math.abs(p.y-w),.01,.074)
    return mix(mix(sock,wool,smooth(p.y,.11,.585)),chocolate,.42*joint)
  }, {
    // During a long step the rear leg turns diagonally just above the
    // hock. Carry the stroke up to the stifle and keep a fifth side there.
    rings: 10, nearRings: ctx.mobile ? 10 : 12, farRings: ctx.mobile && !fore ? 5 : undefined,
    steps: 2, fixedUp: [1,0,0], thin: center => center.y <= e,
  })

  const hoof = new Sculpt(ctx, foot, 'Cloven hoof', false, fixed(root, foot))
  for (const s of sides) {
    hoof.loft([[-.023,.021,.009*s,.016,.01], [.002,.028,.012*s,.028,.014],
      [.035,.021,.014*s,.021,.012], [.064,.009,.017*s,.009,.006]],
    (p,h) => mix(dark, ash, .33 * smooth(h, -.45, .9)), { rings: 7, steps: 1, fixedUp: [0,1,0] })
  }
  hoof.finish(true)
}

// Weld only for smoothing. The leg needs its own coat coordinates, but
// the two copies of a socket vertex must stay together when the limb bends.
function* roundSockets(surface: THREE.BufferGeometry, hold: Hold, rim?: Set<number>) {
  const { position, normal, skinIndex, skinWeight } = surface.attributes
  const triangles = surface.index!.array
  const seam = new Map<number, number>()
  const same = new Int32Array(position.count).fill(-1)
  const amount = new Float32Array(position.count)
  const joints: number[] = []
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i), y = position.getY(i), z = position.getZ(i)
    const edge = Math.abs(x - (x > 0 ? .29 : -.315))
    const blend = smooth(y,.505,.646)*(1-smooth(y,.772,.95))*(1-smooth(edge,.125,.25))
    // The spots extend above the part that needs smoothing.
    // Keep both copies of every seam out of the pattern.
    if (!blend && !(rim && y > .74 && y < 1.16 && x < .46)) continue
    const key = (Math.round(x*1e5)*1e5+Math.round(y*1e5))*1e5 + Math.round(z*1e5)
    const joint = seam.get(key) ?? i
    if (rim && joint !== i) { rim.add(i); rim.add(joint) }
    seam.set(key,joint)
    if (!blend) continue
    same[i] = joint
    amount[i] = blend
    joints.push(i)
  }

  // A ring grafted to a curved belly has an inside edge far below its
  // outside edge. Spread this change of direction across the neighbouring rings.
  const sums = new Float32Array(4*position.count)
  for (let pass = 0; pass < 3; pass++) {
    yield
    sums.fill(0)
    for (let k = 0; k < triangles.length; k++) {
      const v = same[triangles[k]]
      if (v < 0) continue
      const j = k-k%3, a = triangles[j+(k+1)%3], b = triangles[j+(k+2)%3]
      sums[4*v] += position.getX(a)+position.getX(b)
      sums[4*v+1] += position.getY(a)+position.getY(b)
      sums[4*v+2] += position.getZ(a)+position.getZ(b)
      sums[4*v+3] += 2
    }
    for (const i of joints) {
      const j = 4*same[i], count = sums[j+3]
      if (!count) continue
      for (let k = 0; k < 3; k++) {
        const from = position.getComponent(i,k)
        position.setComponent(i,k,from + .54*amount[i]*(sums[j+k]/count-from))
      }
    }
  }
  const p = V(0,0), slots: number[] = [], weights: number[] = []
  const shares = new Map<THREE.Object3D,number>()
  const saved = normal.array.slice()
  surface.computeVertexNormals()
  sums.fill(0)
  for (const i of joints) {
    const j = 4*same[i]
    sums[j] += normal.getX(i)
    sums[j+1] += normal.getY(i)
    sums[j+2] += normal.getZ(i)
  }
  normal.array.set(saved)
  yield
  for (const i of joints) {
    p.fromArray(sums,4*same[i]).normalize()
    normal.setXYZ(i,p.x,p.y,p.z)
    shares.clear()
    slots.length = weights.length = 0
    hold.weigh(p.fromBufferAttribute(position,i),1,shares)
    grip(shares,hold.bones,slots,weights)
    for (let j = 0; j < 4; j++) {
      skinIndex.setComponent(i,j,slots[j])
      skinWeight.setComponent(i,j,weights[j])
    }
  }
}

// A few short guard hairs along the outline. Sample the finished skin by area
// so extra rings in the cheek or a spotted coat don't multiply the hair count.
function coatDetail(seed: number, mobile: boolean, skin: Hold, spottedTrunk?: number[][]) {
  const placement = randomStream(seed)
  const spots: { x: number; y: number; side: number; dx: number; dy: number }[] = []
  if (spottedTrunk) {
    // A point every second vertex on the desktop coat is also on the
    // middle coat. The phone samples the same rows at its closest vertices.
    const bands = [1,2,3,4].map(i => Math.cos(i*Math.PI/7))
    for (const side of sides) {
      for (const [x,y,,h] of spottedTrunk) {
        if (x < -.42 || x > .31) continue
        const mark = (row: number) => spots.push({
          x, y: y+h*bands[row], side, dx: .022*(placement()-.5), dy: .02*(placement()-.5),
        })
        const high = placement() < .36 && x < .26
        mark(high ? 0 : 1)
        if (placement() > .13) mark(high && placement() < .55 ? 1 : 2)
        if (Math.abs(x) < .2) mark(3)
      }
    }
  }
  // Each level starts fresh. Draw one radius per spot in placement order,
  // even if two spots share a vertex or the coarser skin misses one.
  const fawn = !!spottedTrunk
  const detailSeed = fawn ? Math.floor(placement()*0x7fffffff) : seed
  return function* (surface: THREE.BufferGeometry, level: number) {
    const random = randomStream(detailSeed)
    const seams = fawn && level !== 2 ? new Set<number>() : undefined
    yield* roundSockets(surface,skin,seams)
    yield
    const attrs = surface.attributes as Record<string,THREE.BufferAttribute>
    const { position, normal, color, skinIndex } = attrs
    const tri = surface.index!.array
    const centres = new Map<number,number>()
    const shift = V(0,0), outward = V(0,0)
    for (const [index, spot] of spots.entries()) {
      if (index % 8 === 0) yield
      let nearest = -1, best = (level ? .08 : .044)**2
      for (let i = 0; i < position.count; i++) {
        if (position.getZ(i)*spot.side < .051 || seams?.has(i)) continue
        const d = (position.getX(i)-spot.x)**2 + (position.getY(i)-spot.y)**2
        if (d < best) { nearest = i; best = d }
      }
      const radius = .016 + .007*random()
      if (nearest < 0 || centres.has(nearest)) continue
      centres.set(nearest,radius)
      if (level !== 2) {
        // Stay tangent to the hide, clear of the paired socket vertices.
        outward.fromBufferAttribute(normal,nearest).normalize()
        shift.set(spot.dx,spot.dy,0).projectOnPlane(outward)
        position.setXYZ(nearest,position.getX(nearest)+shift.x,position.getY(nearest)+shift.y,position.getZ(nearest)+shift.z)
      }
    }
    // At distance the pattern fades into the colour of the flanks.
    const mark = (i: number, t: number) => {
      color.setXYZ(i, color.getX(i)*(1-t)+ivory.r*t, color.getY(i)*(1-t)+ivory.g*t, color.getZ(i)*(1-t)+ivory.b*t)
    }
    if (level === 2) {
      // A few pools of cream with chestnut between them. Lighting every
      // coarse vertex on a row would draw a solid racing stripe.
      for (const [i,radius] of centres) {
        const x = position.getX(i)
        const patch = 1 - smooth(Math.min(Math.abs(x+.30),Math.abs(x-.14)),.03,.19)
        mark(i, .03 + patch*(.08 + 18*(radius-.020)))
      }
      return
    }
    if (level && !fawn) return

    // Trim a separate corner for each spot. The unpainted polygon between
    // them keeps two bright centres from colouring an entire edge or face.
    const points: number[][] = [], faces: number[] = []
    const rim = new Map<number,number>()
    const edge = (i: number, j: number) => {
      const key = i*position.count+j
      const known = rim.get(key)
      if (known !== undefined) return known
      // Most of the curve over the shoulder goes into the depth of the
      // flank. Split the difference between a round print and a round profile.
      const d = Math.hypot(position.getX(i)-position.getX(j),position.getY(i)-position.getY(j),
        .53*(position.getZ(i)-position.getZ(j)))
      const k = position.count+points.length
      points.push([i,j,Math.min(centres.has(j) ? .46 : .92,centres.get(i)!/d)])
      rim.set(key,k)
      return k
    }
    const flank: number[] = []
    const centre = V(0,0), toNext = V(0,0), toPrev = V(0,0)
    if (fawn) for (let k = 0; k < tri.length; k += 3) {
      flank.length = 0
      let arc = -1
      for (let a = 0; a < 3; a++) {
        const i = tri[k+a]
        if (centres.has(i)) {
          const j = tri[k+(a+1)%3], l = tri[k+(a+2)%3]
          const next = edge(i,j), prev = edge(i,l)
          // A broad corner leaves a flat side on a freckle. Carry its rim
          // round the angle bisector, inside the space left by its neighbours.
          centre.fromBufferAttribute(position,i)
          toNext.fromBufferAttribute(position,j).sub(centre)
          toPrev.fromBufferAttribute(position,l).sub(centre)
          const t = points[next-position.count][2], u = points[prev-position.count][2]
          toNext.multiplyScalar(t).addScaledVector(toPrev,u)
          toNext.z *= .53
          const reach = Math.min(centres.get(i)!/toNext.length(), .96/(t+u),
            centres.has(j) ? .51/t : 1, centres.has(l) ? .51/u : 1)
          if (arc < 0 && reach > .56) {
            arc = flank.length+1
            const v = position.count + points.length
            points.push([i,j,t*reach,l,u*reach])
            faces.push(i,next,v,i,v,prev)
            flank.push(prev,v,next)
          } else {
            faces.push(i,next,prev)
            flank.push(prev,next)
          }
        } else flank.push(i)
      }
      // The rim midpoint can see the entire unpainted part of this face.
      const start = Math.max(arc,0), n = flank.length
      for (let a = 1; a+1 < n; a++) faces.push(flank[start],flank[(start+a)%n],flank[(start+a+1)%n])
    }

    yield
    const hairs = level ? 0 : mobile ? 32 : 524
    let start = position.count + points.length
    const size = start + 3*hairs
    for (const [name,attr] of Object.entries(attrs)) {
      const array = attr === skinIndex ? new Uint16Array(size*4) : new Float32Array(size*attr.itemSize)
      array.set(attr.array)
      surface.setAttribute(name,new THREE.BufferAttribute(array,attr.itemSize))
    }
    const {position: pos, normal: normals, color: tint, uv: coords, skinIndex: slots, skinWeight: weights} = attrs
    for (let k = 0; k < points.length; k++) {
      const [i,j,t,l=i,u=0] = points[k], v = position.count+k
      for (const attr of [pos,normals,tint,coords]) for (let c = 0; c < attr.itemSize; c++) {
        attr.setComponent(v,c,attr.getComponent(i,c)*(1-t-u)+attr.getComponent(j,c)*t+attr.getComponent(l,c)*u)
      }
      growFrom(slots,weights,[i,j,l],[1-t-u,t,u],v,1)
    }
    for (const i of centres.keys()) tint.setXYZ(i,ivory.r,ivory.g,ivory.b)
    if (!hairs) {
      surface.setIndex(faces)
      return
    }
    const a = V(0,0), b = V(0,0), c = V(0,0), n = V(0,0), side = V(0,0)
    const areas = new Float32Array(tri.length/3)
    let area = 0
    for (let j = 0; j < tri.length; j+=3) {
      a.fromBufferAttribute(pos,tri[j])
      if (a.y > .68 && a.x < .64) {
        b.fromBufferAttribute(pos,tri[j+1])
        c.fromBufferAttribute(pos,tri[j+2])
        area += b.sub(a).cross(c.sub(a)).length() * (.17 + Math.abs(normal.getY(tri[j])))
      }
      areas[j/3] = area
    }
    const indices = new Uint16Array((fawn ? faces.length : tri.length)+3*hairs)
    indices.set(fawn ? faces : tri)
    for (let j = 0, k = 0; j < hairs; j++, start += 3) {
      if (j % 128 === 0) yield
      const sample = (j+random())*area/hairs
      while (k+1 < areas.length && areas[k] < sample) k++
      const corners = [tri[3*k],tri[3*k+1],tri[3*k+2]]
      const t = Math.sqrt(random()), u = t*random(), by = [1-t,t-u,u]
      a.set(0,0,0); n.set(0,0,0); b.set(0,0,0)
      for (let i = 0; i < 3; i++) {
        a.addScaledVector(c.fromBufferAttribute(pos,corners[i]),by[i])
        n.addScaledVector(c.fromBufferAttribute(normals,corners[i]),by[i])
        b.addScaledVector(c.fromBufferAttribute(tint,corners[i]),by[i])
      }
      growFrom(slots,weights,corners,by,start,3)
      n.normalize()
      c.set(-.66,-.65,random()*.34-.17)
      side.crossVectors(n,c).normalize().multiplyScalar(.003)
      c.addScaledVector(n,.44-c.dot(n)).multiplyScalar(.01+random()*.016)
      a.addScaledVector(n,-.001)
      for (let i = 0; i < 3; i++) {
        const v = start+i, d = i === 2 ? c : side, m = i === 0 ? -1 : 1
        pos.setXYZ(v,a.x+d.x*m,a.y+d.y*m,a.z+d.z*m)
        normals.setXYZ(v,n.x,n.y,n.z)
        const shade = i === 2 ? 1.18 : .82
        tint.setXYZ(v,b.x*shade,b.y*shade,b.z*shade)
        coords.setXY(v,t+.012*i,u)
        indices[indices.length-3*hairs+3*j+i] = v
      }
    }
    surface.setIndex(new THREE.BufferAttribute(indices,1))
  }
}

function* hide(ctx: Coat, root: THREE.Group, b: DeerSkeleton, legs: readonly LegSpec[], coat: THREE.Color, bulk: number, kind: string) {
  const { pelvis, chest, base, middle, upper, head, tail } = b
  const buck = kind === 'buck', fawn = kind === 'fawn'
  const forward = V(1,0)
  const back = strand(root, pelvis, [
    // The loin still steers the chest. Blending the barrel straight from
    // pelvis to chest frees a skin slot for the paired eyelids.
    { bone: chest, at: V(-.071,.88), way: forward, soft: .35 },
    { bone: base, at: V(.334,.941), way: V(.9,.71), soft: .219 },
    { bone: middle, at: V(.472,1.075), way: V(.81,.93), soft: .176 },
    { bone: upper, at: V(.61,1.225), way: V(.85,.75), soft: .177 },
    { bone: head, at: V(pollX-.071,pollY-.05), way: V(1,.34), soft: .146 },
  ])
  const skin = pelt(back,legs,b.limbs,buck)
  const body = new Sculpt(ctx, root, 'Mule deer', false, skin)
  const sockets = legs.map(({ fore, hipX, hipZ }) => {
    const s = Math.sign(hipZ)
    return { at: V(hipX + (fore ? -.052 : .064), fore ? .726 : .799, .137*s),
      way: V(fore ? .16 : 0, -.79, .61*s), along: fore ? .139 : .152, across: .115 }
  })
  const trunk = [
    [-.553,.864,0,.04,.044],[-.533,.871,0,.120,.108],[-.481,.868,0,.181,.147],
    [-.386,.863,0,.210,.184],[-.298,.865,0,.211,.173],[-.191,.862,0,.215,.165],
    [-.095,.849,0,.232,.177],[.025,.837,0,.255,.191],[.137,.830,0,.276,.201],
    [.224,.843,0,.284,.202],[.285,.855,0,.291,.192],[.337,.879,0,.293,.185],
    [.382,.921,0,.289,.168],[.422,.989,0,.276,.153],[.462,1.071,0,.251,.136],
    [.503,1.155,0,.207,.112],[.545,1.232,0,.158,.094],[.583,1.291,0,.128,.09],
  ].map(([x,y,z,h,w]) => {
    // Hold the back level while the belly draws up behind the ribs.
    // The buck carries more weight between the forelegs and up the throat.
    const flank = smooth(x,-.41,-.19) * (1-smooth(x,-.19,.106))
    const rib = 1 - smooth(x,.20,.46)
    const brisket = smooth(x,-.174,.093) * (1-smooth(x,.259,.46))
    const withers = smooth(x,-.066,.224) * (1-smooth(x,.224,.482))
    const throat = smooth(x,.28,.49) * (1-smooth(x,.51,.61))
    // Meet the withers with the crown of the haunch. The belly rises
    // with the hip only at the rear, leaving the brisket low between the arms.
    const croup = 1-smooth(x,-.37,.343)
    const rise = (buck ? .039 : fawn ? .013 : .022)*withers
    const tuck = (buck ? .055 : .041)*flank
    const top = y + h*bulk + rise + (buck ? .113 : fawn ? .085 : .099)*croup
    const bottom = y - h*bulk + tuck + .079*(1-smooth(x,-.4,-.026)) + (buck ? -.049*brisket - .094*throat
      : (fawn ? .47 : .17)*h*rib + (fawn ? .119 : .101)*throat)
    const width = buck ? 1 + .147*brisket + .33*throat : 1 - (fawn ? .19 : .115)*rib - .25*throat
    const reach = smooth(x,.301,.61)
    return [x+(pollX-.666)*reach,(top+bottom)*.5+(pollY-1.35)*reach,z,(top-bottom)*.5,w*bulk*(width-.135*flank)]
  })
  // The mature bridge runs almost straight to the pad. Keep a shorter
  // bridge and a rounder cranium on the fawn, with the same sealed lips.
  const skull = (fawn ? [
    [-.046,-.018,.137,.106],[.001,.001,.153,.112],[.053,-.005,.143,.113],
    [.097,-.02,.116,.103],[.134,-.04,.091,.084],[.17,-.062,.072,.068],
    [.195,-.079,.061,.057],[.219,-.091,.05,.053],[.241,-.107,.028,.04],
  ] : [
    [-.046,-.018,.135,.105],[.001,-.01,.144,.112],[.04,-.02,.139,.112],
    [.081,-.032,.126,.105],[.127,-.045,.109,.092],[.176,-.063,.095,.078],
    [.218,-.083,.082,.068],[.254,-.098,.07,.061],[.277,-.109,.058,.056],
    [.297,-.127,.034,.041],
  ]).map(([x,y,h,w]) => [pollX+x,pollY+y,0,h,w*(buck ? 1+.075*(1-smooth(x,.092,.214)) : 1)])
  const pad = pollX + deerLip(kind).x - .015
  const nearRings = fawn ? (ctx.mobile ? 26 : 28) : (ctx.mobile ? 27 : 28)
  body.loft([...trunk,...skull], (p,h,f) => {
    // Carry the cheek up to the orbit and let it turn with the eye
    // towards the muzzle. A shallow hollow leaves the cornea clear.
    const x = p.x, dx = x - pollX - b.gaze.position.x, dy = p.y - pollY - b.gaze.position.y
    const eye = (dx/.067)**2 + (dy/.047)**2
    const socket = .101 + .007*smooth(eye,.08,.61) - .18*dx
    const side = smooth(Math.abs(f),.22,.74)
    const orbit = (1-smooth(eye,.49,2.2))*(1-smooth(dx,.035,.068))
    p.z += (Math.sign(p.z)*socket - p.z)*side*orbit
    // The blade runs down and forward. The brisket projects beyond its
    // lower end, but the nape still rises from just behind the forefeet.
    const arm = x - .303 + (p.y-.87)*.41
    const blade = (1-smooth(Math.abs(arm),.035,.155))*smooth(p.y,.65,.78)*(1-smooth(p.y,1,1.18))
    const breast = smooth(x,.19,.39)*(1-smooth(x,.438,.572))*smooth(-h,-.05,.92)
    p.x += (buck ? .068 : .022)*breast
    p.z *= 1 + (buck ? .085 : .064)*blade
    const mantle = smooth(x+.092*h,.12,.49)*(1-smooth(x,.59,pollX+.04))
    const ridge = smooth(h,.18,1)
    const shade = .31*ridge + (buck ? .5 : .16)*mantle + .16*blade
    const chestnut = mix(coat,chocolate,shade)
    const rump = (1-smooth(x,-.505,-.37)) * (1-smooth(h,.28,.89))
    const pale = (1-smooth(h,-1,-.62)) * (.47+.43*smooth(x,.47,pollX)) * (1-.62*mantle)
    const hide = mix(chestnut,ivory, Math.max(pale,.97*rump))
    const brow = mix(hide, cream, side * (.21 + .12*smooth(dy,-.034,.013)) * (1-smooth(eye,.33,1.91)))
    const mask = smooth(dx,-.12,-.016)*(1-smooth(dx,.032,.145))*smooth(h,-.02,.6)
    const face = mix(mix(brow,chocolate,.87*mask), dark, .87*(1-smooth(eye,.27,.68)))
    const muzzle = smooth(x,pad-.172,pad-.041)*(1-smooth(h,.03,.81))
    return mix(mix(face,cream,.73*muzzle),dark,smooth(x,pad-.041,pad))
  }, { rings: fawn ? 23 : 21, nearRings, steps: 3, fixedUp: [0,1,0], sockets })
  const build = buck ? .087 : fawn ? -.18 : -.085
  for (const [i, spec] of legs.entries()) {
    yield
    deerLeg(ctx, body, sockets[i], root, spec, b.limbs[i], coat, build)
  }
  yield
  yield* body.finishSteps(true,coatDetail(Math.floor(ctx.random()*0x7fffffff),ctx.mobile,skin,fawn ? trunk : undefined))
  const flag = new Sculpt(ctx, tail, 'Black-tipped flag', false, strand(root,pelvis,[
    { bone: tail, at: V(-.514,legs[2].hipY+.079), way: V(-1,-.28), soft: .086 },
  ]))
  flag.loft([[.027,-.007,0,.021],[-.026,-.019,0,.033],[-.05,-.077,0,.031],
    [-.053,-.134,0,.024],[-.047,-.18,0,.005]],
  (p,h,f,t) => mix(ivory,black,smooth(t,.52,.69)),{rings:8, steps:2})
  yield* flag.finishSteps(true)
}

function forkedAntler(head: Sculpt, side: number, variation: number) {
  // The main beam divides and both branches fork again. Tips are rubbed pale.
  const bone: Paint = (p, h, f, t) => mix(chocolate, cream, .13 + .15*h + .56*t*t)
  function branch(rows: number[][]) {
    head.loft(rows.map(([x,y,z,r]) => [x,y*variation,side*z,r]), bone,
      { rings: head.mobile ? 10 : 7, nearRings: head.mobile ? 9 : 7, thin: true })
  }
  // Rise above the ear before sweeping back into the fork.
  branch([[-.035,.078,.052,.023],[-.039,.139,.067,.025],[-.079,.218,.12,.018],
    [-.128,.264,.19,.016],[-.15,.318,.244,.014],[-.114,.419,.254,.009],[-.08,.50,.24,.0005]])
  branch([[-.105,.244,.159,.016],[-.043,.257,.215,.015],[.039,.285,.245,.012],
    [.122,.346,.237,.008],[.176,.428,.196,.0005]])
  branch([[-.144,.302,.229,.012],[-.193,.335,.22,.011],[-.214,.39,.203,.006],[-.209,.454,.189,.0004]])
  branch([[.036,.285,.244,.011],[.038,.349,.253,.009],[.063,.434,.246,.005],[.091,.479,.212,.0004]])
  branch([[-.053,.171,.089,.011],[-.006,.194,.097,.008],[.032,.242,.08,.0006]])
  head.oval([-.04,.139,side*.067],[.031,.017,.028],0x795b3f,.13,7,true)
}

// A strip on the same sphere as the eye. Its far edge is buried in the
// socket. Only the narrow leading margin is dark. Keep the open shell thin,
// with the same fur shader and a colour sampled from the pale eye surround.
function eyelid(ctx: Coat, root: THREE.Group, pivot: THREE.Group, s: number, upper: boolean, coat: THREE.Color) {
  const columns = ctx.mobile ? 5 : 9
  const angles = ctx.mobile ? [0,.065,.54,1.04,1.65] : [0,.045,.30,.61,.93,1.26,1.65]
  const count = (columns+1)*angles.length
  const position: number[] = [], normals: number[] = [], colours: number[] = [], uv: number[] = []
  const triangles: number[] = [], weights = new Float32Array(4*count)
  const margin = upper ? lidArc.top : lidArc.bottom, sign = upper ? 1 : -1
  const shade = mix(coat,cream,upper ? .47 : .28)
  for (let j = 0; j < angles.length; j++) {
    // Overlap the margins by less than a millimetre when closed so there
    // is no line of polished cornea between the two runs of eyelashes.
    const a = margin + angles[j] - .014
    for (let i = 0; i <= columns; i++) {
      const t = Math.PI * (i/columns - .5)
      const x = Math.sin(t), r = Math.cos(t)
      const y = sign*r*Math.sin(a), z = s*r*Math.cos(a)
      const radius = upper ? .033 : .0325
      position.push(.039*x,radius*y,radius*z)
      normals.push(x,y,z)
      colours.push(...(j ? shade : dark).toArray())
      uv.push(x*.15,angles[j]*.1)
      const k = j*(columns+1)+i
      weights[4*k] = 1
      if (i && j) {
        const l = k-1, b = k-columns-1
        if (sign === s) triangles.push(b-1,b,k,b-1,k,l)
        else triangles.push(b-1,k,b,b-1,l,k)
      }
    }
  }
  const shell = new THREE.BufferGeometry()
  shell.setAttribute('position',new THREE.Float32BufferAttribute(position,3))
  shell.setAttribute('normal',new THREE.Float32BufferAttribute(normals,3))
  shell.setAttribute('color',new THREE.Float32BufferAttribute(colours,3))
  shell.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2))
  shell.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(new Uint16Array(4*count),4))
  shell.setAttribute('skinWeight',new THREE.BufferAttribute(weights,4))
  shell.setIndex(triangles)
  const frame = restOf(pivot,root)
  ctx.batch!.add(pivot,false,[shell,undefined,undefined],{root,frame,bones:[pivot],rests:[frame]})
}

function* face(ctx: Coat, root: THREE.Group, b: DeerSkeleton, coat: THREE.Color, kind: string) {
  const { head, ears, jaw, lids } = b
  const fawn = kind === 'fawn'
  const lip = deerLip(kind)
  const bone = fixed(root, head)
  const rack = kind === 'buck' ? new Sculpt(ctx, head, 'Forked rack', false, bone) : undefined
  const snout = new Sculpt(ctx, head, 'Muzzle', true, bone)
  // At distance the first spans bridge the hinge and the ear root in one
  // edge. Keep some skull weight on the next section in both places.
  const lower = new Sculpt(ctx, head, 'Jaw', false, strand(root,head,[
    { bone: jaw, at: V(pollX+.082,pollY-.089), way: V(.46,-1), soft: .136 },
  ]))
  lower.loft(fawn ? [
    [.015,-.08,0,.032,.047],[.076,-.097,0,.049,.066],[.14,-.117,0,.035,.056],
    [.199,-.129,0,.024,.046],[.23,-.13,0,.015,.032],
  ] : [
    [.01,-.081,0,.042,.051],[.071,-.099,0,.064,.071],[.149,-.125,0,.055,.067],
    [.211,-.141,0,.04,.056],[.265,-.148,0,.028,.047],[.288,-.145,0,.017,.035],
  ], (p,h,f,t) => mix(mix(cream,chocolate,.31*(1-h)),dark,smooth(t,.48,.92)*smooth(h,-.64,.01)),
  { rings: 10, steps: 2, fixedUp:[0,1,0] })
  const pad = (x: number, y: number, z: number, h: number, w = h) => [lip.x+x,lip.y+y,z,h,w]
  snout.loft([pad(-.054,.03,0,.028,.043),pad(-.031,.029,0,.038,.056),
    pad(-.012,.026,0,.037,.058),pad(.001,.023,0,.029,.052),pad(.008,.02,0,.014,.032)],
  (p,h) => mix(black,ash,.105*(1+h)), {rings: 13, steps: 2, fixedUp:[0,1,0]})
  for (const [i,s] of sides.entries()) {
    if (rack) forkedAntler(rack,s,.955+.09*ctx.random())
    snout.tube([pad(-.043,.029,s*.047,.002),pad(-.028,.035,s*.055,.005),
      pad(-.012,.034,s*.055,.006),pad(.001,.022,s*.049,.002)],black,5,1)
    const pair = lids[i]
    const eyes = new Sculpt(ctx,pair.lower,'Cinnamon eye',true,fixed(root,pair.lower))
    eyes.loft([[-.036,0,0,.002],[-.024,0,0,.021],[0,0,0,.029],[.024,0,0,.021],[.036,0,0,.002]],
      p => mix(black,chocolate,.78*smooth(Math.abs(p.y),.006,.021)),{rings:10,steps:2})
    // The reflection rides the globe as it rolls up. Keep it thin enough
    // to pass beneath even the flatter facets of the phone's upper lid.
    eyes.loft([[0,.007,s*.027,.0007,.0004],[.0045,.007,s*.0277,.003,.00085],[.009,.007,s*.026,.0007,.0004]],
      0xfff4d9,{rings:5,steps:1,near:'only',fixedUp:[0,1,0]})
    yield* eyes.finishSteps()
    eyelid(ctx,root,pair.upper,s,true,coat)
    eyelid(ctx,root,pair.lower,s,false,coat)
    const pivot = ears[i]
    const ear = new Sculpt(ctx,pivot,'Listening ear',false,strand(root, head, [
      { bone: pivot, at: V(pollX-.078,pollY+.067,s*.091), way: V(-.36,.66,s), soft: .164 },
    ]))
    ear.loft([[.019,-.011,-s*.012,.022,.023],[-.035,.033,s*.052,.027,.036],
      [-.069,.068,s*.119,.039,.071],[-.096,.109,s*.188,.038,.074],
      [-.115,.145,s*.249,.022,.052],[-.135,.176,s*.296,.003,.005]],
    (p,h,f,t) => {
      const cup = smooth(s*h,.35,.96)*smooth(t,0,.31)*(1-smooth(t,.74,1))
      p.x -= .059*cup*cup
      const rim = mix(coat,dark,smooth(t,.53,.94))
      const inner = mix(chocolate,color(0xc38f78),smooth(t,.12,.81))
      return mix(rim,mix(cream,inner,cup),smooth(s*h,-.02,.36)*(1-smooth(t,.78,.978)))
    }, { rings: 11, nearRings: 16, steps: 3, axis: [0,1,0] })
    yield* ear.finishSteps()
  }
  if (rack) yield* rack.finishSteps()
  yield* snout.finishSteps()
  yield* lower.finishSteps()
  return lip
}

export function* muleDeerSteps(ctx: Coat, root: THREE.Group, kind: string, legs: readonly LegSpec[], height: number, land: Ground) {
  const bones = deerSkeleton(root,legs,height,kind)
  const coat = kind === 'buck' ? mix(color(0x88644a), ash, .14+.4*ctx.random())
    : kind === 'fawn' ? mix(color(0xc3793e),chocolate,.07+.23*ctx.random())
      : mix(color(0xad7850),ash,.08+.32*ctx.random())
  yield
  yield* hide(ctx,root,bones,legs,coat,.986+.028*ctx.random(),kind)
  yield
  const lip = yield* face(ctx,root,bones,coat,kind)
  const rig: CreatureRig = { root, trunk:bones.trunk, legs:bones.limbs, fold:[.95,.45], tread:land }
  return { rig, animate:deerMotion(root,bones,lip,land,kind,ctx.random()*2*Math.PI) }
}
