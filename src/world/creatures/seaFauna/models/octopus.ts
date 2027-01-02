import * as THREE from 'three/webgpu'
import { perlin } from '../../../terrain/noise'
import { LOOK_NAMES, paletteFor } from '../../../terrain/palettes'
import { reefPaletteFor } from '../../../terrain/reefConstants'
import { Sculpt, color, joint, mix, sides, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'
import { fixed, grip, restOf, type Shares } from '../../worldFauna/skin'
import { octopusPupil } from './reefPaint'

const V = THREE.Vector3
const links = ['a','b','c','d','e'] as const
const stations = [0,.118,.214,.290,.351,.400]
const radii = [.044,.033,.024,.0165,.0095,.0026]
const sector = Math.PI / 4
type Link = typeof links[number]
type Arm = `arm${0|1|2|3|4|5|6|7}${Link}`
const arm = (k: number, part: Link) => `arm${k}${part}` as Arm
const centres = links.map((_,i) => (stations[i]+stations[i+1])*.5)
export const OCTOPUS_ARM = {
  drop: .03,
  length: stations.slice(1).map((s, i) => s - stations[i]),
  radius: radii.slice(1),
  joints: Array.from({ length: 8 }, (_, k) => links.map(link => arm(k,link))),
} as const

export function octopusJoints(root: THREE.Group, scale = 1) {
  root.scale.setScalar(scale)
  const head = joint(root, 'head')
  const mantle = joint(head, 'mantle', -.03, .03)
  const arms = {} as Record<Arm, THREE.Group>
  // Bind straight. Each cut across the skin is then perpendicular to its arm.
  for (let k = 0; k < 8; k++) {
    const theta = (k + .5) * sector
    let part = joint(head, arm(k,'a'), .05 * Math.cos(theta), -OCTOPUS_ARM.drop, .05 * Math.sin(theta))
    part.rotation.y = -theta
    arms[arm(k,'a')] = part
    for (const [i,link] of links.slice(1).entries()) {
      part = joint(part, arm(k,link), OCTOPUS_ARM.length[i])
      arms[arm(k,link)] = part
    }
  }
  const gaze = joint(head, 'gaze', .009, .054)
  return { head, mantle, gaze, ...arms }
}

export type OctopusJoints = ReturnType<typeof octopusJoints>
export type OctopusSkin = ReturnType<typeof octopusSkin>

const tropic = LOOK_NAMES.indexOf('archipelago')
const floor = paletteFor(tropic), coral = reefPaletteFor(tropic).table
const wine = new THREE.Color(...coral[0]), copper = mix(wine, new THREE.Color(...coral[1]), .56)
const sand = color(floor.shore), rock = color(floor.rockDark), pearl = color(0xffefda)
const pale = mix(new THREE.Color(...coral[2]), sand, .48)
const ink = color(0x201325), iris = color(0xf9b342), rim = color(0xbb704f)

// The long axis runs up the hood. Warp the smaller flecks across it so the
// same soft spots wrap around both sides, even where the skin folds.
function dapple(p: THREE.Vector3, coat: number) {
  const { x, y, z } = p
  const along = 9*x - 5*y, across = 17*z + 6*y
  const tide = perlin(along, across, 83)
  const spots = perlin(25*x + 8*z + .48*tide, 29*z - 19*y, 211)
  const patch = .72*tide + .46*spots + .33*perlin(15*y + 4*z, 14*x - 9*z, 51)
  const base = coat ? mix(rock, sand, smooth(patch, -.61, .55))
    : mix(wine, copper, smooth(patch, -.5, .21))
  return base.lerp(coat ? pearl : pale, .86*smooth(patch + .19*spots, .24, .81))
}

function radius(distance: number) {
  let i = 0
  while (i < links.length - 1 && distance > stations[i+1]) i++
  return THREE.MathUtils.lerp(radii[i], radii[i+1], (distance - stations[i]) / OCTOPUS_ARM.length[i])
}

// The upper and lower halves of eight cross sections make two scalloped
// rims. Close one over the mantle and the other under the mouth. The saddle
// between each pair of arms is a single vertex shared by all four surfaces.
function crown(j: OctopusJoints, coat: number, level: number, mobile: boolean) {
  const bones = Object.values(j)
  const count = [mobile ? 8 : 12, 8, 4][level], half = count / 2
  const positions: number[] = [], colors: number[] = [], slots: number[] = [], weights: number[] = [], indices: number[] = []
  const uv: number[] = []
  const shares: Shares = new Map()
  function vertex(p: THREE.Vector3, tint: THREE.Color) {
    const n = positions.length / 3
    p.toArray(positions, positions.length)
    uv.push(0, 0)
    tint.multiplyScalar(1.34).toArray(colors, colors.length)
    grip(shares, bones, slots, weights)
    shares.clear()
    return n
  }
  function bridge(inner: number[], outer: number[]) {
    for (let i = 0; i < inner.length; i++) {
      const n = (i + 1) % inner.length
      indices.push(inner[i], inner[n], outer[n], inner[i], outer[n], outer[i])
    }
  }
  function cap(ring: number[], pole: number) {
    for (let i = 0; i < ring.length; i++) indices.push(ring[i], ring[(i+1)%ring.length], pole)
  }
  const web = Array.from({length:8}, (_, k) => {
    const a = sector*k, r = .138 + .009*Math.sin(3*a + .4)
    const p = new V(r*Math.cos(a), -.029, r*Math.sin(a))
    shares.set(j.head, .12)
    shares.set(j[arm((k+7)%8,'a')], .44)
    shares.set(j[arm(k,'a')], .44)
    return vertex(p, dapple(p, coat).lerp(pale, .35))
  })
  const above: number[] = [], below: number[] = []
  for (let k = 0; k < 8; k++) {
    const angle = sector*(k+.5), c = Math.cos(angle), s = Math.sin(angle)
    const point = (d: number, h: number, w: number) => new V((d+.05)*c - w*s, h-.03, (d+.05)*s + w*c)
    function onArm(p: THREE.Vector3, shade: THREE.Color) {
      // Blend between segment centres. Each bone draws the point halfway
      // towards its own centre, so their weights trace a quadratic bend
      // through the turn instead of pinning a ring at the hinge.
      const d = p.x*c + p.z*s - .05
      let i = 0
      while (i < links.length-2 && d > centres[i+1]) i++
      const a = centres[i], b = centres[i+1]
      const t = THREE.MathUtils.clamp((d-a)/(b-a),0,1)
      shares.set(j[arm(k,links[i])],1-t)
      shares.set(j[arm(k,links[i+1])],t)
      // Outside the two end centres just one bone acts. Restore the
      // full length at the tip and the original radius of the web.
      const extra = d - (a + t*(b-a))
      p.x += extra*c
      p.z += extra*s
      return vertex(p, shade)
    }
    function pigment(d: number, p: THREE.Vector3, top: number, side: number) {
      const offset = .006*Math.sin(3*k + 17*d + side)
      const gap = Math.min(Math.abs(d - stations[1]), Math.abs(d - stations[2]),
        Math.abs(d - stations[3]), Math.abs(d - stations[4]))
      const band = (1 - smooth(gap, .003, .026 + offset)) * (.54 + .15*Math.sin(9*k + 61*d + side))
      return dapple(p, coat).lerp(pale, band).lerp(pearl, .86*smooth(-top,.06,.83))
    }
    // Far cuts fall on the palest part of every band. Integrate the same
    // paint over the half intervals on either side, weighted by girth.
    function patch(row: number, angle: number) {
      const from = row ? (stations[row] + (row === 1 ? .055 : stations[row-1]))/2 : .055
      const to = row === links.length ? .4 : ((row ? stations[row] : .055) + stations[row+1])/2
      const mean = new THREE.Color(0,0,0)
      let sum = 0
      for (let m = 0; m < 6; m++) {
        const d = THREE.MathUtils.lerp(from,to,(m+.5)/6), r = radius(d)
        for (let q = -1; q <= 1; q++) {
          const a = angle + q*Math.PI/6, top = Math.cos(a), side = Math.sin(a)
          const p = point(d,r*top*(top < 0 ? .87 : 1),r*side)
          mean.add(pigment(d,p,top,side).multiplyScalar(r))
          sum += r
        }
      }
      return mean.multiplyScalar(1/sum)
    }
    // The two rows follow the outer rims of the suckers. Use the same
    // resting coordinates even where the small cups lose their geometry.
    function rimAt(index: number, d: number, side: number, across: number) {
      // Invert the distribution of the five cups below, staggered on one side.
      const f = (1.4 - Math.sqrt(1.96 - 1.6*(d-.092)/.26)) / .8
      uv[2*index] = -(1 + 5*f - .43*Math.max(0, side)) / 10
      uv[2*index+1] = across
      return index
    }
    const ring = (d: number, row: number) => Array.from({length:count}, (_, i) => {
      const base = row === 0
      if (base && (i === 0 || i === half)) return rimAt(web[(k + (i === half ? 1 : 0)) % 8], d, 0, 0)
      const a = Math.PI * (i/half - .5), top = Math.cos(a), side = Math.sin(a)
      const r = radius(d)
      const p = point(d, r*top*(top < 0 ? .87 : 1), r*side*(base ? 1.12 : 1))
      const index = onArm(p, level === 2 ? patch(row,a) : pigment(d,p,top,side))
      return rimAt(index, d, side, (top-.12)*r)
    })
    let prev = ring(.055,0)
    above.push(...prev.slice(0, half))
    below.push(prev[0], ...prev.slice(half+1).reverse())
    // Retain the cuts as well as the lengths at all three distances.
    const steps = [mobile ? 3 : 4, 2, 1][level]
    for (let i = 0; i < links.length; i++) {
      const start = i ? stations[i] : .055
      const end = i === links.length-1 ? .397 : stations[i+1]
      for (let n = 1; n <= steps; n++) {
        const next = ring(THREE.MathUtils.lerp(start, end, n/steps),i+1)
        bridge(prev, next)
        prev = next
      }
    }
    const end = point(.4,0,0)
    cap(prev, rimAt(onArm(end, dapple(end,coat)), .4, 0, 0))

    // Trade every other small sucker for a round rim. Seat the lip just
    // above the underside, following its curve across the width of the cup.
    if (level === 2) continue
    const cups = level ? 2 : mobile ? 4 : 5, facets = 8
    for (const side of sides) for (let i = 0; i < cups; i++) {
      const f = (i + (side > 0 ? .43 : 0))/cups
      const d = .092 + .26*f*(1.4-.4*f), r = radius(d), size = .33*r
      const disk = (rise: number, width: number, shade: THREE.Color) => {
        const row: number[] = []
        for (let n = 0; n < facets; n++) {
          const a = 2*Math.PI*n/facets
          const u = width*size*Math.sin(a), v = width*size*Math.cos(a)
          const w = side*.43*r + u*.9, local = radius(d+v)
          const skin = .87 * Math.sqrt(Math.max(0, local*local - w*w))
          const index = onArm(point(d+v, -skin-rise*r, w), shade.clone())
          row.push(rimAt(index, d+v, side, .76*r - side*w))
        }
        return row
      }
      const foot = disk(-.13, 1.04, rim)
      const lip = disk(.13, .95, pearl)
      bridge(foot, lip)
      cap(lip, rimAt(onArm(point(d, -.825*r, side*.43*r), rim.clone()), d, side, .33*r))
    }
  }

  // Rows lean back over the rear arms. Only the upper bulb expands on a breath.
  // Centre x, y, radius along the slope, width, tilt, mantle share.
  const hood = [
    [.000,.010,.095,.093,0,0],[-.004,.035,.082,.084,.08,0],
    [-.019,.052,.078,.076,.24,.01],[-.039,.061,.080,.073,.49,.09],
    [-.061,.067,.086,.079,.73,.28],[-.086,.082,.098,.093,.87,.63],
    [-.111,.096,.107,.102,.94,.91],[-.14,.106,.104,.1,.96,1],
    [-.166,.116,.093,.09,.99,1],[-.189,.13,.075,.073,1,1],
    [-.206,.14,.051,.048,1,1],[-.216,.147,.026,.024,1,1],
  ]
  function close(outer: number[], rows: number[][], end: THREE.Vector3, under: boolean) {
    const n = outer.length
    for (const [i,[x,y,r,w,tilt,share]] of rows.entries()) {
      if (level === 2 && i%2) continue
      const inner = Array.from({length:n}, (_, a) => {
        const phi = a * 2*Math.PI/n, f = r*Math.cos(phi)
        const valley = i === 0 ? Math.pow(Math.cos(phi*4), 4) : 0
        const p = new V(x + f*Math.cos(tilt), y + f*Math.sin(tilt) + (under ? .01 : -.017)*valley, w*Math.sin(phi))
        shares.set(j.head, 1-share)
        shares.set(j.mantle, share)
        return vertex(p, dapple(p,coat).lerp(pearl, under ? .74 : 0))
      })
      if (under) bridge(outer, inner)
      else bridge(inner, outer)
      outer = inner
    }
    shares.set(under ? j.head : j.mantle, 1)
    cap(under ? outer : outer.reverse(), vertex(end, under ? pearl.clone() : dapple(end,coat)))
  }
  // Spend the small suckers' triangles on the outline across the top.
  const bulb = level === 2 ? hood : hood.flatMap((row, i) => {
    if (i < (level === 1 ? 7 : 4) || i === hood.length-1) return [row]
    const next = hood[i+1]
    const half = row.map((v,k) => (9*(v+next[k])-hood[i-1][k]-(hood[i+2] ?? next)[k])/16)
    half[5] = .5*(row[5]+next[5])
    return [row,half]
  })
  close(above, bulb, new V(-.22,.15,0), false)
  close(below, [[0,-.062,.084,.084,0,0],[0,-.066,.047,.047,0,0]], new V(0,-.064,0), true)
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions,3))
  g.setAttribute('color', new THREE.Float32BufferAttribute(colors,3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv,2))
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(slots,4))
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights,4))
  g.setIndex(indices)
  g.computeVertexNormals()
  return g
}

// The funnel sits under one eye, open at its forward end. The dark horizontal
// slit and rolled upper lid stay distinct even when the coat goes pale.
export function octopusSkin(ctx: Coat, j: OctopusJoints, coat: 0 | 1) {
  if (!ctx.batch) throw new Error('The octopus needs a batch for its bending arms')
  const root = j.head.parent!, bones = Object.values(j)
  const body = new THREE.Object3D()
  body.name = 'Web and mantle'
  j.head.add(body)
  const rests = bones.map(b => restOf(b,root))
  // Inverting this bind puts x at (x + centre) / 2 in the segment's
  // frame. The transverse axes stay full size, including the suckers.
  for (const arm of OCTOPUS_ARM.joints) for (const [i,name] of arm.entries()) {
    const offset = centres[i] - stations[i]
    rests[bones.indexOf(j[name])].multiply(new THREE.Matrix4().makeScale(2,1,1).setPosition(-offset,0,0))
  }
  ctx.batch.add(body, false, [0,1,2].map(level => crown(j,coat,level,ctx.mobile)), {
    root, bones, frame: restOf(j.head,root), rests,
  })

  const brow = new Sculpt(ctx, j.head, 'Brows and funnel', false, fixed(root,j.head))
  const eyes = coat ? undefined : new Sculpt(ctx, j.gaze, 'Octopus eyes', true)
  const skin: Paint = p => dapple(p, coat)
  brow.loft([[-.079,.038,.045,.014],[-.057,.021,.075,.020],[-.031,.012,.09,.015],
    [-.013,.009,.093,.011],[-.005,.009,.094,.013],[-.004,.009,.094,.008]],
    (p,_h,_z,t) => mix(dapple(p,coat), t > .94 ? ink : pale, smooth(t,.63,1)),
    { rings: 10, steps: 2 })
  for (const s of sides) {
    brow.loft([[-.052,.031,s*.047,.012],[-.031,.047,s*.057,.034,.036],
      [-.003,.054,s*.061,.043,.04],[.024,.049,s*.061,.038,.036],
      [.048,.032,s*.052,.026,.025],[.068,.011,s*.043,.009]],
    skin, { rings: 12, steps: 2 })
    brow.loft([[-.019,.076,s*.061,.018],[-.009,.092,s*.063,.012],
      [-.013,.104,s*.067,.006],[-.018,.111,s*.068,.001]],
    skin, { rings: 7, steps: 2 })
    brow.loft([[-.015,.055,s*.092,.004],[-.006,.071,s*.093,.007],
      [.011,.075,s*.094,.008],[.029,.068,s*.091,.007],[.037,.052,s*.086,.003]],
    (p,top) => mix(skin(p,top,0,0), wine, .48*smooth(-top,0,1)), { rings: 8, steps: 2, near: true })
    eyes?.loft([[-.025,0,s*.090,.003],[-.018,0,s*.093,.014,.01],
      [-.001,0,s*.094,.021,.016],[.016,0,s*.092,.015,.013],[.026,0,s*.088,.003]],
    (_p,top) => mix(iris, wine, smooth(Math.abs(top),.42,.93)), { rings: 14, steps: 2 })
    eyes?.loft([[-.020,0,s*.099,.001],[-.009,0,s*.104,.0045,.006],
      [.002,0,s*.106,.005,.006],[.015,0,s*.101,.004,.005],[.021,0,s*.096,.001]],
    ink, { rings: 8, steps: 1, near: true })
  }
  return { body, brow: brow.finish(), ...(eyes && { eyes: eyes.finish(false,octopusPupil) }) }
}
