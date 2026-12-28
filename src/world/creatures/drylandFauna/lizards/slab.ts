import * as T from 'three/webgpu'
import { GROUP_ALL, GROUP_TERRAIN, groups, RAPIER } from '../../../../core/physics'
import type { TerrainStaticObstacle } from '../../../Terrain'
import type { TerrainData } from '../../../terrain/generate'
import { paletteFor } from '../../../terrain/palettes'
import { paddleClearings } from '../../../terrain/sceneryFootprints'
import type { WorldFaunaContext } from '../../worldFauna'
import type { Ground } from '../../worldFauna/sculpt'
import { world, type Site } from './habitat'
import { slabPlan, type SlabPlan } from './slabPlan'

const obstacles = new WeakMap<TerrainData, TerrainStaticObstacle[]>()
export const slabObstacles = (data: TerrainData) => obstacles.get(data)

/** Install during the site survey, before a camera or lizard comes near.
 * Each site is well inside the tile. Both obstacle caches track this list
 * by identity so that rebuilding the same terrain retires the old sites. */
export function slabSolids(ctx: Pick<WorldFaunaContext,'game'|'data'>, sites: readonly Site[]) {
  const {data,game:{world:physics}} = ctx
  const rocks: TerrainStaticObstacle[] = []
  const pieces: RAPIER.Collider[] = []
  const clear = paddleClearings(data)
  for (const site of sites) {
    const { solids, deck, ramp, wall } = slabPlan(site)
    clear?.register({x:site.x,z:site.z,radius:4,clearance:0,category:'rock'})
    rocks.push({x:site.x,z:site.z,radius:3.79,topY:site.y+deck})
    for (const v of [-1.6,0,1.6])
      rocks.push({...world(site,-2.57,v),radius:1.06,topY:site.y+deck+wall.height})
    if (!physics) continue // The drawing stand has no physics world.
    const yaw = -Math.atan2(site.dz,site.dx) * .5
    function hull(points: number[]) {
      const shape = RAPIER.ColliderDesc.convexHull(new Float32Array(points))
      if (!shape) throw new Error('Invalid sandstone hull')
      pieces.push(physics.createCollider(shape.setTranslation(site.x,site.y,site.z)
        .setRotation({x:0,y:Math.sin(yaw),z:0,w:Math.cos(yaw)})
        .setCollisionGroups(groups(GROUP_TERRAIN,GROUP_ALL)).setFriction(.85).setRestitution(.15)))
    }
    // Leave the channel open between the two toes. A ray through the
    // channel must hit the inclined bed, not an invisible continuation.
    for (const {rim,low,high} of solids) {
      const prism = (points: {u:number;v:number}[]) =>
        hull(points.flatMap(({u,v}) => [u,low,v,u,high,v]))
      if (high !== deck) prism(rim)
      else {
        const shoulders = [-1,1].map(s => ({u:ramp.head.u,v:s*ramp.width/2}))
        prism([...rim.filter(p => p.u <= ramp.head.u),...shoulders])
        for (const s of [-1,1]) prism([{u:ramp.head.u,v:s*ramp.width/2},
          ...rim.filter(p => p.u >= 1 && p.v*s >= ramp.width/2)])
      }
    }
    hull([ramp.head,ramp.foot].flatMap(({u,h}) =>
      [-1,1].flatMap(s => [u,h,s*ramp.width/2,u,-.52,s*ramp.width/2])))
  }
  obstacles.set(data,rocks)
  return () => {
    if (obstacles.get(data) === rocks) obstacles.delete(data)
    for (const c of pieces) if (c.isValid()) physics.removeCollider(c,true)
  }
}

const tau = Math.PI*2
const {sin,cos} = Math
const blend = T.MathUtils.lerp
const clamp = (x: number) => Math.max(0,Math.min(1,x))

/** A single skin across the broken beds. Each station carries a stack
 * of ledges. The partings dip, die out and resume across a joint. */
export function sandstone(site: Site, plan: SlabPlan, ground: Ground, fine: boolean, mobile: boolean) {
  const {outline,deck,ramp,wall,lip,sand} = plan
  const p: number[] = [], c: number[] = [], faces: number[] = []
  const palette = paletteFor(1)
  const dust = new T.Color(palette.groundDark).lerp(new T.Color(palette.groundLight),.52)
  const oxide = new T.Color(palette.rockDark), calcite = new T.Color(palette.rockLight)
  const tint = new T.Color()
  const seed = (site.seed & 1023) * .023
  function point(u:number,h:number,v:number, pale:number, light:number, sand=0) {
    tint.copy(oxide).lerp(calcite,clamp(pale)).lerp(dust,clamp(sand)).multiplyScalar(light)
    p.push(u,h,v)
    c.push(tint.r,tint.g,tint.b)
    return p.length/3-1
  }
  function strip(a:number[], b:number[], closed=true) {
    for (let i=closed ? 0 : 1;i<a.length;i++) {
      const j = i ? i-1 : a.length-1
      faces.push(a[j],b[j],a[i],a[i],b[j],b[i])
    }
  }
  function cap(ring:number[], centre:number, underside=false) {
    for (let i=0;i<ring.length;i++) {
      const j=(i+1)%ring.length
      if (underside) faces.push(centre,ring[i],ring[j])
      else faces.push(centre,ring[j],ring[i])
    }
  }
  // Start just above the gully and go the long way round to its
  // opposite bank. Keep those two banks parallel back to the saddle.
  const count = fine ? mobile ? 2 : 3 : 1
  const edge:{u:number;v:number;s:number;j:number;wash:number;du:number;dv:number}[] = []
  const n = outline.length, half = ramp.width/2
  for (let k=0;k<=(n-1)*count;k++) {
    const i = 1+Math.floor(k/count), t=k%count/count
    const a=outline[i%n], b=outline[(i+1)%n]
    const end = k===0 || k===(n-1)*count
    const u=blend(a.u,b.u,t), v=blend(a.v,b.v,t)
    const d = Math.hypot(u,v), s=Math.atan2(v,u)
    const j = Math.pow(.5+.5*sin(13*s+.64*cos(11*s)+seed),12)
    const shift = end ? 0 : .036*sin(9*s+seed)+.038*sin(21*s)-.076*j
    const x=u+shift*u/d, z=v+shift*v/d
    const foot = world(site,x,z)
    const wash = ground(foot.x,foot.z)-site.y
    edge.push({u:x,v:z,s,j,wash,du:end?0:u/d,dv:end?0:v/d})
  }
  // Heights, undercut in metres, pale mineral content, ambient light.
  const beds = [
    [-.57,.04,.18,.51],[-.04,.07,.36,.74],[.06,.105,.72,1],
    [.12,.023,.17,.68],[.18,.009,.37,.9],[.25,.052,.71,1.07],
    [.265,-.048,.13,.58],[.30,-.061,.16,.67],[.34,.033,.67,.99],
    [.375,.049,.88,1.04],[.413,-.012,.36,.8],[.49,.021,.52,.99],
    [.513,-.051,.27,.6],[.536,-.029,.18,.71],[.553,.036,.78,1],
    [.58,.05,.69,1],[.606,.004,.29,.69],[.635,.038,.74,.98],
    [.692,.026,.81,1.06],[.722,-.012,.93,1.04],
  ]
  let last:number[] = []
  const skirts:number[][] = []
  for (const [i,[height,step,pale,ao]] of beds.entries()) {
    if (!fine && ![0,2,6,9,12,15,18,19].includes(i)) continue
    const ring = edge.map(({u,v,du,dv,s,j,wash}) => {
      const part = .52+.48*sin(4*s+height*16+seed+sin(7*s))
      const ripple = sin(7*s+height*3+seed)
      const scale = Math.max(0,sin(Math.PI*(height+.06)/.79))
      const dip = scale*(.052*ripple+.025*cos(3*s+height*5)-.022*j)
      const exposed = .063 + .071*part
      const drift = wash-.047
      const cut = Math.min(.4,wash+exposed)
      const h = i===0 ? Math.min(height,wash-.12) : i===1 ? Math.min(cut-.05,drift) : i===2 ? cut
        : height+dip*(1-clamp(wash)) + Math.max(0,cut-.06)*(deck-height)/(deck-.06)
      const swell = step*(.37+.85*part)+.04*ripple*scale-.078*scale*j
      const sand = 1-clamp((h-wash-exposed)*8)
      return point(u+du*swell,h,v+dv*swell,pale+.14*ripple,blend(ao,1,.44*(1-part))*(1-.32*j),sand)
    })
    if (last.length) strip(last,ring,false)
    skirts.push(ring)
    last=ring
  }
  // Raised toes frame a bed dipping continuously from the crown to the
  // bank. Fill the two short end faces below the sloping floor.
  const ends = [0,edge.length-1]
  const saddle = ramp.head.u/outline[0].u
  const crown = fine ? [1,.97,.9,.79,saddle,.58,.49,.4,.31,.23,.15,.08] : [1,saddle,.46,.2]
  const inner:number[][] = [], banks:number[][] = [[],[]]
  for (const r of crown) {
    const row = edge.map(({u,v,s,j}) => {
      const x = u*r, z=blend(half*clamp(Math.abs(v)/half)*Math.sign(v)*clamp(u),v,r)
      const grain = .5*sin(8*x+6*z+seed)+.29*cos(11*z-3*x)+.21*sin(17*x+9*z)
      const radius = Math.hypot(x,z)
      const grit = clamp((sand.radius-radius+.12+.09*grain)*4)
      const recess = clamp((-x-1.51)*1.4)*clamp(1.45-Math.abs(z))
      const joint = j*clamp((r-.56+sin(5*s)*.13)*5)
      return point(x,deck+.007*grain-.013*joint,z,.69+.21*grain,
        (1-.39*joint-.36*recess)*(1+.059*grain),.18+grit*.8)
    })
    strip(last,row,false)
    if (r<=saddle) inner.push([row[ends[1]],row[ends[0]]])
    if (r>=saddle) ends.forEach((end,i)=>banks[i].push(row[end]))
    last=row
  }
  cap(last,point(0,deck,0,.75,1,1))
  for (let i=1;i<inner.length;i++) strip(inner[i-1],inner[i],false)
  const slope = (u:number) => deck+(ramp.foot.h-deck)*(u-ramp.head.u)/(ramp.foot.u-ramp.head.u)
  const toe = ramp.foot.u
  const line = (x:number) => [-1,1].map(s=>point(x,slope(x),s*half,.78,.96,clamp((x-2.5)*.65)))
  const mouth = line(outline[0].u), foot=line(toe)
  strip(foot,mouth,false)
  strip(mouth,inner[0],false)
  for (const [i,end] of ends.entries()) {
    const side = skirts.map(row=>row[end])
    // Bridge the gully floor to the parallel cut banks.
    const corner = mouth[1-i]
    const rim = [side.at(-1)!,...banks[i]]
    for (let j=1;j<rim.length;j++) {
      if (i) faces.push(corner,rim[j-1],rim[j])
      else faces.push(corner,rim[j],rim[j-1])
    }
    const toeBase = point(toe-.03,ramp.foot.h-.22,i ? -half : half,.67,.85,1)
    if (i) faces.push(foot[0],corner,toeBase,corner,side[0],toeBase)
    else faces.push(foot[1],toeBase,corner,corner,toeBase,side[0])
  }

  // Debris and a sinuous apron of wind-blown sand. Let the foot of
  // the apron run under the terrain instead of leaving a hard joint.
  let previous:number[] = []
  for (const t of [0,.23,.68,1]) {
    const line = edge.map(({u,v,du,dv,s,wash})=>{
      const lee = .5+.5*sin(s*5+.7*sin(8*s)+seed)
      const run = -.04+t*(.11+.31*lee)
      const x=u+run*du, z=v+run*dv
      const base = world(site,x,z)
      const h = blend(wash,ground(base.x,base.z),t)+(.045+.18*lee)*(1-t)**2-.059*t
      return point(x,h,z,.72,.75+.25*t,.78+.22*t)
    })
    if (previous.length) strip(line,previous,false)
    previous=line
  }

  // Worn outcrops. The flat beds open and pinch out across the face.
  // The middle keeps its height, the shoulders weather down at the ends.
  const round = (v:number) => Math.sign(v)*Math.pow(Math.abs(v),.63)
  function outcrop(u:number,v:number,rx:number,rz:number,bottom:number,high:number,
    lean:number,kind:'wall'|'ledge'|'spur'|'flake') {
    const flake = kind==='flake', upright=kind==='wall'
    const steps = fine ? flake ? 9 : (upright ? 44 : 20) : flake ? 6 : upright ? 24 : 10
    const key=seed+u*4+v*11
    const rows = flake ? [[.03,.69,.28],[.29,1,.49],[.79,.91,.71],[.97,.61,.86]]
      : [[0,.7,.31],[.08,.91,.51],[.26,1,.6],[.3,.87,.23],[.34,.91,.35],[.46,.98,.73],
         [.58,.84,.37],[.62,.94,.62],[.7,1,.87],[.73,.93,.47],[.79,.95,.66],[.92,.94,.87],[.98,.74,.95],[1,.43,.82]]
    let ring:number[]=[]
    for (const [i,[f,r,tone]] of rows.entries()) {
      if (!fine && !flake && ![0,2,6,8,11,13].includes(i)) continue
      const row:number[]=[]
      for (let j=0;j<steps;j++) {
        const a=j/steps*tau, x=round(cos(a)), z=round(sin(a))
        const joint = Math.pow(.5+.5*sin(7*a+key+.8*cos(3*a)),8)
        const fold = sin(a*3+key+.6*f)+.48*sin(5*a+key*2-f)
        const t = r+.057*fold-.12*joint
        const lowEnd = upright ? .26*Math.pow(Math.abs(z),4)+.06*z : 0
        const dip = .038*fold-.049*joint-lowEnd
        const h=blend(bottom,high,f)+(high-bottom)*f*dip
        row.push(point(u+rx*x*t+lean*(f-.5),h,v+rz*z*t,tone+.091*fold,
          (.72+.33*tone-.22*joint)*(i<2 ? .76 : 1),flake ? .15 : .075))
      }
      if (ring.length) strip(ring,row)
      else cap(row,point(u-lean*.5,bottom,v,.28,.55),true)
      ring=row
    }
    cap(ring,point(u+lean*.5,high+.011,v,.87,1,.18))
  }
  const summit = deck+wall.height
  outcrop(-2.99,0,.25,2.31,deck-.12,summit,-.035,'wall')
  outcrop(-2.46,.02,.85,lip.half,deck+lip.low,deck+lip.high,-.18,'ledge')
  // The sling hangs from a narrow boss on each of two projecting
  // ribs. The low brow leaves the bowler's tail clear below it.
  for (const bed of plan.beds) for (const end of bed.anchors) {
    outcrop(-2.57,end.v,.55,.155,end.h-.19,end.h+.016,.12,'spur')
    outcrop(end.u,end.v,.09,.096,end.h-.109,end.h+.115,.033,'flake')
  }
  for (const s of [-1,1]) {
    outcrop(-2.88,s*2.06,.22,.35,deck-.065,deck+.91,.02,'wall')
    outcrop(3.21,s*.53,.28,.204,-.25,deck-.13,.09,'spur')
    outcrop(3.49,s*.52,.21,.17,-.29,slope(3.49)+.103,.08,'flake')
    for (let k=0;k<(fine?9:4);k++) {
      const q=edge[(k*7+3+(s+1)*8)*count%edge.length]
      const r=.081+.076*sin(seed+k*2.3+s)
      outcrop(q.u+.125*q.du,q.v+.125*q.dv,r,r*.85,q.wash-.06,q.wash+r*.92,.018,'flake')
    }
  }
  const mesh = new T.BufferGeometry()
  mesh.setAttribute('position',new T.Float32BufferAttribute(p,3))
  mesh.setAttribute('color',new T.Float32BufferAttribute(c,3))
  mesh.setIndex(faces)
  mesh.computeVertexNormals()
  return mesh
}
