import * as THREE from 'three/webgpu'
import { Sculpt, color, joint, mix, sides, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'

const links = ['a','b','c','d','e'] as const
const reach = .08
const radii = [.044,.034,.027,.021,.015,.009]
type Link = typeof links[number]
type Arm = `arm${0|1|2|3|4|5|6|7}${Link}`
const arm = (k: number, part: Link) => `arm${k}${part}` as Arm

export function octopusJoints(root: THREE.Group, scale = 1) {
  root.scale.setScalar(scale)
  const head = joint(root, 'head')
  const mantle = joint(head, 'mantle', -.03, .03)
  const arms = {} as Record<Arm, THREE.Group>
  for (let k = 0; k < 8; k++) {
    const theta = (k + .5) * Math.PI / 4
    const a = joint(head, arm(k,'a'), .05 * Math.cos(theta), -.03, .05 * Math.sin(theta))
    a.rotation.y = -theta
    arms[arm(k,'a')] = a
    let previous = a
    for (const link of links.slice(1)) {
      previous = joint(previous, arm(k,link), reach)
      arms[arm(k,link)] = previous
    }
  }
  return { head, mantle, ...arms }
}

export type OctopusJoints = ReturnType<typeof octopusJoints>
export type OctopusSkin = ReturnType<typeof octopusSkin>

const rust = color(0xb64c27), cream = color(0xffdeb3), sand = color(0xe6b77e)
const red = color(0x7c2924), chocolate = color(0x49232b), iris = color(0xffbb4c), pupil = color(0x180e22)

type Skin = (x: number, y: number, z: number, top: number) => THREE.Color

// A smooth tapered sleeve, with a hemisphere centred on each pivot. The
// angular seam uses the same vertices. Analytic radial normals keep a crease
// from appearing where the sleeve meets a cap or a neighbouring bone.
function sleeve(n: number, k: number, level: number, mobile: boolean, paint: Skin) {
  const count = [mobile ? 10 : 12, 8, 4][level]
  const steps = [4, 2, 1][level]
  const r = radii[n], end = radii[n+1]
  const positions: number[] = [], normals: number[] = [], colors: number[] = [], indices: number[] = []
  const last = n === links.length-1
  const d = last ? reach-end : reach
  const angle = (k+.5)*Math.PI/4
  const cos = Math.cos(angle), sin = Math.sin(angle)
  function point(x: number, y: number, z: number, nx: number, ny: number, nz: number, cup: number) {
    const along = .05 + n*reach + x
    const shade = paint(along*cos-z*sin, y-.03, along*sin+z*cos, ny)
    shade.lerp(cream, cup)
    positions.push(x,y,z)
    normals.push(nx,ny,nz)
    shade.multiplyScalar(1.34).toArray(colors,colors.length)
  }
  function ring(x: number, radius: number, slope: number, suction: number) {
    const first = positions.length/3
    const inv = 1/Math.hypot(slope,1)
    for (let i=0;i<count;i++) {
      const a = 2*Math.PI*i/count
      const y = Math.cos(a), z = Math.sin(a)
      const cup = y < -.52 && y > -.97 ? suction : 0
      point(x,radius*y,radius*z,slope*inv,y*inv,z*inv,cup)
      const u = first+i, v = first+(i+1)%count
      if (first === 1) indices.push(0,v,u)
      else indices.push(u-count,v-count,v,u-count,v,u)
    }
  }
  point(-r,0,0,-1,0,0,0)
  if (level < 2) ring(-r*Math.SQRT1_2,r*Math.SQRT1_2,-1,0)
  for (let i=0;i<=steps;i++) {
    const t = i/steps
    ring(d*t,r+(end-r)*t,(r-end)/d,i%2 ? .92 : .07)
  }
  if (level < 2) ring(d+end*Math.SQRT1_2,end*Math.SQRT1_2,1,0)
  const tip = positions.length/3
  point(d+end,0,0,1,0,0,0)
  for (let i=0;i<count;i++) indices.push(tip,tip-count+i,tip-count+(i+1)%count)
  const g = new THREE.BufferGeometry()
  g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3))
  g.setAttribute('normal',new THREE.Float32BufferAttribute(normals,3))
  g.setAttribute('color',new THREE.Float32BufferAttribute(colors,3))
  // A constant sample avoids stretching the shared hair map along the arms.
  g.setAttribute('uv',new THREE.BufferAttribute(new Float32Array((tip+1)*2),2))
  g.setIndex(indices)
  return g
}

export function octopusSkin(ctx: Coat, j: OctopusJoints, coat: 0 | 1) {
  const head = new Sculpt(ctx, j.head, 'Octopus hood')
  const mantle = new Sculpt(ctx, j.mantle, 'Mantle')
  const skin = { grain: .63, rings: 20, steps: 3 }
  // Sample the same chromatophore field on each coat. No randomness or
  // coat-dependent geometry, so a pose can interpolate the colours in place.
  function spots(x: number, y: number, z: number, top: number) {
    const ripple = Math.sin(31*x+9*z) * Math.cos(37*z-12*y)
    const pattern = ripple + .28*Math.cos(57*y+53*x+17*z)
    const base = coat ? mix(sand, chocolate, .61*smooth(pattern,-.12,1.16))
      : mix(mix(red,rust,.7+.23*ripple),cream,.29*smooth(pattern,.11,1.18))
    return mix(base,cream,.48*smooth(-top,.23,.99))
  }
  const hood: Paint = (p, top) => {
    const bar = 1 - smooth(Math.abs(p.y - .034 - .14 * p.x), .011, .026)
    return mix(spots(p.x,p.y,p.z,top), chocolate, coat * bar)
  }
  mantle.loft([
    [-.22,.059,0,.009],[-.207,.059,0,.052,.052],[-.169,.057,0,.092,.093],[-.11,.05,0,.111,.108],
    [-.055,.033,0,.102,.099],[-.015,.014,0,.079,.08],[.017,0,0,.059,.059],[.042,-.003,0,.012],
  ], (p, top) => spots(p.x-.03,p.y+.03,p.z,top), { ...skin, rings: 24 })
  head.loft([
    [-.09,.018,0,.019],[-.059,.008,0,.06,.068],[-.01,0,0,.068,.088],
    [.038,-.002,0,.075,.095],[.079,-.012,0,.055,.073],[.099,-.019,0,.015,.031],
  ], hood, skin)
  head.loft([
    [-.05,-.016,.057,.023],[-.009,-.024,.078,.018],[.024,-.031,.087,.011],[.036,-.033,.09,.014],
  ], (_, top, _side, t) => mix(sand, chocolate, smooth(t, .93, 1)), { ...skin, rings: 9 })
  const eyes = coat === 0 ? new Sculpt(ctx, j.head, 'Octopus eyes', true) : undefined
  for (const s of sides) {
    head.loft([[-.023,.023,s*.049,.012],[.007,.041,s*.058,.044,.038],
      [.036,.043,s*.06,.039,.037],[.062,.026,s*.055,.012]], hood, { ...skin, rings: 12 })
    eyes?.loft([[-.006,.044,s*.088,.003],[.005,.044,s*.089,.016,.011],
      [.022,.044,s*.09,.022,.016],[.039,.044,s*.089,.016,.011],[.05,.044,s*.088,.003]],
    (p, top) => mix(iris, pupil, 1 - smooth(Math.abs(p.y-.044), .003, .006) + smooth(Math.abs(top), .84, 1)),
    { ...skin, rings: 16, steps: 2 })
  }

  const arms = {} as Record<Arm, THREE.Object3D>
  for (let k = 0; k < 8; k++) {
    for (const [n,link] of links.entries()) {
      const key = arm(k,link)
      const near = sleeve(n,k,0,ctx.mobile,spots)
      const anchor = ctx.batch ? new THREE.Object3D() : new THREE.Mesh(near,ctx.palette.fur)
      anchor.name = 'Sucker arm ' + key
      j[key].add(anchor)
      ctx.batch?.add(anchor,false,[near,sleeve(n,k,1,ctx.mobile,spots),sleeve(n,k,2,ctx.mobile,spots)])
      arms[key] = anchor
    }
  }
  return { head: head.finish(), mantle: mantle.finish(), ...arms, ...(eyes && { eyes: eyes.finish() }) }
}
