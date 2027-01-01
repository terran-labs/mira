import type { Vector3 } from 'three/webgpu'
import { type Tissue, v, voice, type Floor, type Surface } from './tidalShapes'

const { sin, cos, max, min } = Math

/** An eroded joint in the back wall feeds the top pool. The outer beds
 * tuck behind the rock. Inside the lip the wet stone darkens into a slit. */
export function springMouth(out:Tissue, {point,normal}:Surface) {
  const across=v(normal.z,0,-normal.x).normalize()
  const up=normal.clone().cross(across)
  const p=point.clone()
  const beds=[
    [1.3,1.6,-.31,0x39463d],[1.17,1.27,.012,0x446046],[1.04,1,.13,0x739553],
    [1,.91,.205,0xa4a273],[.97,.76,.16,0x79624b],[.88,.69,.22,0xbca47a],
    [.8,.61,.14,0x475b49],[.74,.49,.073,0x17403b],[.53,.35,.048,0x0a2829],
    [.003,.001,.042,0x041619],
  ]
  out.rings(out.sample(36,20),beds.length,(j,a)=>{
    const [width,height,d,tint]=beds[j]
    const fold=.71*sin(4*a)+.38*cos(7*a)+.18*sin(13*a)
    const x=.84*width*cos(a)*(1+.074*fold)
    const y=height*(.46+.105*fold)*sin(a)
    const apron=max(0,sin(a))**4
    const z=d+.041*width*fold+(j<7 ? .17*apron : 0)
    p.copy(point).addScaledVector(across,x).addScaledVector(up,-y+.085*x)
      .addScaledVector(normal,z)
    out.vertex(p,tint,j<7 ? .06+.054*fold+.14*apron : 0,voice.moss)
  })
}

// Distance from the centre, height relative to standing water, calcite and glow.
// Each ledge rolls back under itself to leave a shadow below the next seam.
const strata = [
  [1.42,-.72,0x564e40,.04], [1.28,-.38,0x68513b,.06],
  [1.29,-.29,0xbfa875,.13], [1.22,-.25,0x998955,.08],
  [1.10,-.23,0x534733,.04], [1.14,-.16,0xb59061,.12],
  [1.10,-.12,0xebcd90,.19], [1.02,-.09,0x8a714e,.08],
  [1.04, .01,0xc8a975,.15], [1.00, .085,0xffe7b2,.32],
  [ .95, .11,0xffefc5,.39], [ .89, .074,0xe3d199,.24],
  [ .85,-.09,0x82ab83,.12], [ .74,-.18,0x396f60,.10],
  [.001,-.22,0x1a5353,.09],
]

/** Lay the growth rings across the slope. The limestone follows the floor at
 * the skirt and the water level at the crest. The weir faces the next pool. */
export function* basin(out: Tissue, glass: Tissue, ground: Floor,
  p: Vector3, axis: Vector3, i: number, reach: number) {
  const sides = 4*out.sample(10,5)
  const width = [1.54,1.95,1.79][i]
  const contour = Array.from({length:sides},(_,k)=>{
    const a = k*2*Math.PI/sides
    const fold = .11*sin(3*a+2*i)+.067*cos(5*a-i)+.035*sin(9*a+.7*i)
    const spill = min(1,1.27*max(0,sin(a))**(6*width*width))
    const d = 1+fold*(1-.9*spill)
    const across = width*d*cos(a), along = reach*d*sin(a)*(sin(a)<0 ? .84 : 1)
    const dx = axis.z*across+axis.x*along, dz = axis.z*along-axis.x*across
    const root = ground(p.x+1.42*dx,p.z+1.42*dz)-.24
    return {a,dx,dz,root,fold,spill}
  })
  let index = 0
  out.rings(sides,strata.length,(j)=>{
    const {a,dx,dz,root,fold,spill} = contour[index++%sides]
    const [radius,h,colour,glow] = strata[j]
    const shelf = j>0 && j<8 ? (8-j)/8 : 0
    const r = radius+shelf*.085*sin(4*a+i)
    const ripple = .025*sin(6*a-i)+.013*cos(11*a)+fold*.18
    const y = p.y+h+ripple*(1-spill)-.22*spill
    const moss = sin(4*a+i+.26*j)+.65*sin(9*a-.41*j)+2*fold
    const green = j<12 && moss>(j<9 ? .24 : 1.15) && spill<.7
    const tint = green ? (moss>1.14 ? 0x9ccc57 : 0x428052) : colour
    out.vertex(v(p.x+r*dx,j===0 ? min(root,y) : y,p.z+r*dz),tint,
      green ? .12+.15*moss : glow,voice.moss)
  })
  yield
  const rings = [.94,.85,.71,.47,.001]
  glass.rings(sides,rings.length,(j)=>{
    const {a,dx,dz,spill} = contour[index++%sides]
    const r = rings[j]
    const y = p.y-(j===0 ? .05*(1-spill) : 0)
    glass.vertex(v(p.x+r*dx,y,p.z+r*dz),j<2 ? 0x61d7ba : 0x239aa8,
      .19+r*(.1+.08*sin(a*5+i)),voice.water,0,.75)
  })
  yield
}

export type Section = { p: Vector3; across: Vector3; width: number }

/** The banks share every bend with the current. Sink both feet into the
 * actual slope, then lose the crest under the tide before the outlet. */
export function bank(out: Tissue, ground: Floor, rows: Section[], side: number, sea:number) {
  out.rings(out.sample(8,6),rows.length,(j,a)=>{
    const {p,across,width} = rows[j]
    const t = p.z+.85*side
    const mound = .5+.32*sin(2.6*t)+.18*cos(5*t)
    const r = .24+.25*mound
    const x = side*(width+.47*r)-r*cos(a)
    const q = p.clone().addScaledVector(across,x)
    const h = ground(q.x,q.z)-.11
    const up = max(0,sin(a))
    // Keep the flank up against the water even if the shoreline moves.
    // The sheet fades in its last three rows. Sink the bank only at the tide.
    const y = p.y+.025+.16*mound-.28*max(0,1-(p.y-sea)/.09)
    q.y = h+(y-h)*up**.58
    const moss = sin(1.9*t+cos(a))+cos(3*t-.4)
    const tint = moss>.52 ? 0x6a9e45 : up>.78 ? 0xe5c589 : 0x947b58
    out.vertex(q,tint,.06+up*.16,voice.moss)
  })
}
