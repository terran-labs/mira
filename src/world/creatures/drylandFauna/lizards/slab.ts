import * as T from 'three/webgpu'
import { GROUP_ALL, GROUP_TERRAIN, groups, RAPIER } from '../../../../core/physics'
import type { TerrainStaticObstacle } from '../../../Terrain'
import type { TerrainData } from '../../../terrain/generate'
import { paletteFor } from '../../../terrain/palettes'
import type { WorldFaunaContext } from '../../worldFauna'
import type { Ground } from '../../worldFauna/sculpt'
import { world, type Site } from './habitat'
import { hornSides, insideRim, slabPlan, type SlabPlan } from './slabPlan'

// The meeting lens can see over the deck before it clears the back wall.
type SlabObstacle = TerrainStaticObstacle & { deck?: true }
const obstacles = new WeakMap<TerrainData, SlabObstacle[]>()
export const slabObstacles = (data: TerrainData) => obstacles.get(data)

/** Install with the visible rock. The survey reserves its footprint earlier.
 * Each site is well inside the tile. Both obstacle caches track this list
 * by identity so that rebuilding the same terrain retires the old sites.
 * `follow`: the same rock on the ground a brush has made anew. `add` and `remove`: a court that comes or goes (#542). */
export function slabSolids(ctx: Pick<WorldFaunaContext,'game'|'data'>, sites: readonly Site[]) {
  const {data,game:{world:physics}} = ctx
  const courts = new Map<Site, { rocks: SlabObstacle[]; pieces: RAPIER.Collider[] }>()
  function place(site: Site) {
    const rocks: SlabObstacle[] = [], pieces: RAPIER.Collider[] = []
    courts.set(site, { rocks, pieces })
    const { solids, deck, ramp, wall } = slabPlan(site)
    rocks.push({x:site.x,z:site.z,radius:3.79,topY:site.y+deck,deck:true})
    for (const v of [-1.6,0,1.6])
      rocks.push({...world(site,-2.57,v),radius:1.06,topY:site.y+deck+wall.height})
    if (!physics) return // The drawing stand has no physics world.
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
    // The wind-cut uprights run into the cliff. Keep their leading
    // faces vertical, clear of the gully and below the worn caps.
    const flank=[
      [2.94,.44],[3.29,.48],[3.39,.55],[3.39,.70],
      [3.28,.78],[3.18,.88],[2.94,.94],
    ]
    const high=Math.min(.28,deck+(ramp.foot.h-deck)*(3.41-ramp.head.u)/(ramp.foot.u-ramp.head.u)+.08)
    for (const s of [-1,1]) {
      hull([
        ...flank.flatMap(([u,v])=>[u,-.52,s*v,u,high,s*v]),
        2.96,.44,s*.58, 3.14,.36,s*.64, 3.23,.36,s*.74, 3.14,.36,s*.84,
      ])
    }
  }
  function take({ pieces }: { pieces: RAPIER.Collider[] }) {
    for (const c of pieces) if (c.isValid()) physics.removeCollider(c,true)
  }
  for (const site of sites) place(site)
  let on = data, rocks: SlabObstacle[]
  const clear = () => { if (obstacles.get(on) === rocks) obstacles.delete(on) }
  // A new list each time: whoever caches the obstacles goes by its identity.
  const list = () => obstacles.set(on,rocks = [...courts.values()].flatMap(court => court.rocks))
  list()
  return {
    follow(next: TerrainData) {
      clear()
      obstacles.set(on = next,rocks)
    },
    add(site: Site) {
      place(site)
      list()
    },
    remove(site: Site) {
      const court = courts.get(site)
      if (!court) return
      take(court)
      courts.delete(site)
      list()
    },
    dispose() {
      clear()
      for (const court of courts.values()) take(court)
    },
  }
}

const tau = Math.PI*2
const {sin,cos} = Math
const blend = T.MathUtils.lerp
const clamp = (x: number) => Math.max(0,Math.min(1,x))

/** Drifts at the foot and scratches on the deck share one transparent draw. */
export function sandSheet() {
  return {positions:[] as number[],colors:[] as number[],indices:[] as number[],soil:[] as number[]}
}

/** A single skin across the broken beds. Each station carries a stack
 * of ledges. The partings dip, die out and resume across a joint. */
export function* sandstoneSteps(site: Site, plan: SlabPlan, ground: Ground, fine: boolean, mobile: boolean,
  sheet?: ReturnType<typeof sandSheet>, data?: TerrainData) {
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
  // Quarries of soft silt retreat between the harder beds. Three
  // vertical joints take bites out of the highest beds only. Keep the
  // ramp mouth and the two bed supports on their survey marks.
  const half=ramp.width/2, mouth=outline[0].u, toe=ramp.foot.u, head=ramp.head.u
  const mirror=site.seed & 0x10000 ? -1 : 1
  const count=fine ? mobile ? 3 : 4 : 1
  const breaks=[
    {angle:.46, span:.163, loss:.49, height:.52},
    {angle:-.61, span:.14, loss:.37, height:.38},
    {angle:1.61, span:.22, loss:.39, height:.59},
  ]
  function station(k:number) {
    const i=1+Math.floor(k/count), t=k%count/count
    const a=outline[i%outline.length], b=outline[(i+1)%outline.length]
    const end=k===0 || k===(outline.length-1)*count
    const u=blend(a.u,b.u,t), v=blend(a.v,b.v,t)
    const d=Math.hypot(u,v), s=Math.atan2(v,u)
    const du=end?0:u/d, dv=end?0:v/d
    const cut=breaks.find(j=>Math.abs(s*mirror-j.angle)<j.span+.07)
    const shoulder=cut ? (cut.span-Math.abs(s*mirror-cut.angle))*d : -1
    const split=clamp(1-Math.abs(shoulder)/.105)
    const loss=cut ? clamp(shoulder*14+.55)*cut.loss : 0
    const fault=Math.pow(.5+.5*sin(13*s+.64*cos(11*s)+seed),13)
    const j=Math.max(fault,split)
    const shift=.037*sin(9*s+seed)+.046*sin(21*s)-.07*j+.11*sin(s*3-1.4)
    const x=u+shift*du, z=v+shift*dv
    const foot=world(site,x,z)
    const wash=ground(foot.x,foot.z)-site.y
    const lee=.5+.5*sin(s*5+.7*sin(8*s)+seed)
    return {u:x,v:z,s,j,wash,du,dv,loss,cut:cut?.height??0,
      depth:.074+.044*lee+.025*j,contact:0}
  }
  const edge=Array.from({length:(outline.length-1)*count+1},(_,k)=>station(k))
  // Height, projection, mineral content, contact shading. The two
  // thickest sandstone beds sit on thin, much softer partings.
  const beds=[
    [-.57,-.05,.19,.6],[-.08,.07,.35,.78],[.046,.09,.72,.99],
    [.11,.06,.45,.88],[.135,-.066,.17,.56],[.17,-.06,.28,.59],
    [.20,.04,.59,.86],[.34,.082,.72,1],[.371,.043,.83,1],
    [.395,-.051,.28,.67],[.455,-.048,.33,.77],[.499,.057,.7,1],
    [.514,.034,.87,1],[.531,-.054,.29,.62],[.568,-.008,.5,.84],
    [.593,.022,.79,1],[.612,-.027,.38,.76],[.684,.024,.72,1],
    [.713,.006,.78,1],[.723,-.048,.79,1],
  ]
  const cheeks:number[][]=[[],[]]
  let last:number[]=[], shoulder:number[]=[]
  for (const [i,[height,step,pale,ao]] of beds.entries()) {
    if (!fine && ![0,2,5,8,9,12,13,15,16,18,19].includes(i)) continue
    const ring=edge.map((station,k)=>{
      const {u,v,du,dv,s,j,wash,loss,cut,depth}=station
      const ripple=sin(2.4*u-.76*v+1.1*height+seed)
      const taper=clamp(1-(height-.5)*4.4)
      const dip=taper*(.043*ripple+.047*cos(3*s+2*height)-.028*j)
      const lift=clamp((height-.04)/.67)
      const roll=.5+.5*sin(4*s+3.2*height+seed+.87*sin(7*s))
      const h=i===0 ? Math.min(height,wash-.18)
        : height+dip+(.74*wash+.023*cos(8*s))*(1-lift)
      const part=.5+.5*sin(u*2.1+v*3.9+height*12+sin(6*s+seed))
      const ledge=step*(.13+.94*part)
      const w=clamp((height-cut)*40+.18)
      const retreat=loss*w
      const swell=ledge+(.16*roll-.07-.1*j+.017*sin(34*s+height*9))*(1-.68*lift)-retreat
      // Follow the exposed toe of this bed, including undercut sections.
      // Measure from the actual ledge instead of the survey outline.
      if (last.length && h>=wash+depth && p[last[k]*3+1]<wash+depth) {
        const a=last[k]*3
        const from=(p[a]-u)*du+(p[a+2]-v)*dv
        station.contact=blend(from,swell,(wash+depth-p[a+1])/(h-p[a+1]))
      }
      const foot=1-clamp((h-wash)*7)
      if (fine && (k===0 || k===edge.length-1)) {
        // The exposed ends of the beds turn the corner into the cut.
        // Hard beds stand proud of the narrow, scoured seams.
        const end=.027+.34*ledge+.012*sin(18*h+seed)
        return point(u+end,h,v+Math.sign(v)*(.064+.013*cos(17*h)),pale,ao)
      }
      return point(u+du*swell,h,v+dv*swell,pale+.13*ripple,
        (1-(1-ao)*(.32+.68*part))*(1-.44*j)*(1-.16*foot),.16*foot)
    })
    cheeks[0].push(ring[0])
    cheeks[1].push(ring[ring.length-1])
    if (i===beds.length-2) shoulder=ring
    if (last.length) strip(last,ring,false)
    last=ring
    if (i%5===3) yield
  }

  // On top, weathering follows the bedding across the rock, including
  // the curtains of sand trapped in two shallow hollows. Keep the
  // middle low enough that the raised sand around the grid shows.
  function surface(x:number,z:number) {
    const ripple=.0026*sin(8*z-2*x+sin(3*x+seed))+.0014*cos(19*z+4*x+seed)
    const table=clamp((sand.radius+.12-Math.hypot(x,z))*5)
    const sink=clamp(1-Math.min((x-1.58)**2*1.24+(z+.32)**2*4,(x+.6)**2*2+(z-1.78)**2*5))
    return { h:deck+blend(ripple-.016*sink,-.006+ripple*.35,table), grit:Math.max(table,sink) }
  }
  const ends=[0,edge.length-1]
  const saddle=head/mouth
  const cuts=fine ? [1,.948,.854,.81,.747,saddle] : [1,.85,saddle]
  const crown=[...cuts,...(fine ? [.575,.46,.356,.26,.154,.077] : [.49,.28,.11])]
  const inner:number[][]=[], banks:number[][]=[[],[]]
  const topFirst=p.length/3
  for (const r of crown) {
    const row=edge.map(({u,v,du,dv,s,j,loss})=>{
      const d=Math.hypot(u,v)
      const turn=clamp((r-.54)/.46)
      const scale=r-turn*(loss+.071)/d
      const x=du===0 ? r*u : scale*u
      const v0=scale*v
      const z=dv===0 ? Math.sign(v)*half*Math.min(1,r/saddle)
        : v0+Math.sign(v)*half*Math.max(0,Math.min(r/saddle,1)-scale)*clamp((u-1)*.8)
      const {h,grit}=surface(x,z)
      const shade=clamp((-x-1.55)*1.8)*clamp(1.53-Math.abs(z))
      const joint=j*clamp((r-.87+sin(5*s)*.06)*8)
      return point(x,h-.013*joint,z,.74+.087*sin(3*z+x+seed),
        (1-.3*joint-.32*shade),.18+grit*.79)
    })
    // Round the lip towards the deck. A thin bed that recedes beyond
    // the top edge folds the rim back on itself in grazing light.
    if (r===1) for (let i=0;i<row.length;i++) {
      const a=shoulder[i]*3,b=last[i]*3,d=row[i]*3
      p[a+1]=Math.min(p[a+1],p[d+1]-.011)
      for (let j=0;j<3;j++) p[b+j]=blend(p[a+j],p[d+j],j===1 ? .7 : .4)
    }
    strip(last,row,false)
    if (r<=saddle) inner.push([row[ends[1]],row[ends[0]]])
    if (r>=saddle) ends.forEach((end,i)=>banks[i].push(row[end]))
    last=row
  }
  cap(last,point(0,surface(0,0).h,0,.75,1,1))
  for (let i=1;i<inner.length;i++) strip(inner[i-1],inner[i],false)
  const topLast=p.length/3
  yield

  // A pair of narrow fissures across the grain. The soft sides taper
  // away in the sand, leaving the walking surface intact.
  // The upper beds can be missing on either side of the ramp.
  const rim=edge.map((_,i)=>({u:p[(topFirst+i)*3],v:p[(topFirst+i)*3+2]}))
  if (fine) for (const [x,z,du,dv] of [[2.93,1.01,-1.31,.38],[-.77,-2.97,.57,1.43]]) {
    let prev:number[]=[]
    for (let k=0;k<=19;k++) {
      const t=k/19
      const u=x+t*du, v=z+t*dv+.026*sin(18*t)+.048*sin(8*t+seed)+.011*sin(41*t)
      const width=.019*(1.04-t)
      if (!insideRim(rim,u*1.09,v*1.09)) { prev=[]; continue }
      const row=[-1,0,1].map(q=>{
        const a=u+q*dv*width,b=v-q*du*width
        return point(a,surface(a,b).h+(q ? .004 : .0015),b,.61,q ? .99 : .41,.1)
      })
      if (prev.length) strip(prev,row,false)
      prev=row
    }
  }
  // A short flight along a split in the bedding. Sand fills the
  // centres of the steps. Their worn noses stand proud at the sides.
  const slope=(x:number)=>deck+(ramp.foot.h-deck)*(x-head)/(toe-head)
  const stations=[...cuts.map(r=>mouth*r).reverse(),...(fine ? [3.29,3.42,3.49,3.61,3.77,toe] : [3.49,toe])]
  const across=fine ? 6 : 4
  // Fraction up the cut, setback into the stone, weathering in the seam.
  const courses=[
    [.06,.006,.82],[.16,.001,.96],[.20,.025,.77],[.24,.028,.72],
    [.29,.005,.94],[.48,.003,1],[.52,.034,.71],[.57,.03,.76],
    [.62,.005,.95],[.79,.012,.98],[.86,-.018,.94],[.95,-.016,1],[.99,-.008,1],
  ]
  // The inclined path and the bed ends meet at different heights.
  // Stitch their existing edges all the way down into the sand.
  function closeCorner(outer:number[],inner:number[],sign:number) {
    let i=0,j=0
    const height=(k:number)=>p[k*3+1]
    while (i<outer.length-1 || j<inner.length-1) {
      const a=inner[j],b=outer[i]
      const takeOuter=j===inner.length-1 ||
        (i<outer.length-1 && height(outer[i+1])<height(inner[j+1]))
      const tip=takeOuter ? outer[++i] : inner[++j]
      if (tip!==a && tip!==b) {
        if (sign>0) faces.push(a,tip,b)
        else faces.push(b,tip,a)
      }
    }
  }
  let flight:number[]=[]
  let bankRows:number[][]=[]
  for (const [i,x] of stations.entries()) {
    const span=(x-head)/(toe-head)
    const curve=sin(span*tau)*sin(Math.PI*span)
    const row:number[]=[]
    const nose=i===0 || x===toe ? 0 : (i%2===0 ? -.023 : .017)
    for (let j=0;j<=across;j++) {
      const q=j*2/across-1
      if (i===0) {
        const [a,b]=inner[0]
        row.push(!j ? a : j===across ? b :
          point(head,blend(p[a*3+1],p[b*3+1],j/across),q*half,.74,1,.24))
        continue
      }
      const h=slope(x)+nose*(.69+.82*q*q)+.017*q*q*sin(span*11+.3)+.007*sin(5*q+12*x)
      const bend=.067*curve
      const width=half-.031*sin(Math.PI*span)**2+.017*sin(5*x)
      const z=q*width+bend
      const xx=x+.046*q*sin(8*x)*sin(Math.PI*span)
      row.push(point(xx,h,z,.8,.99+.12*cos(8*q+x),clamp(.29+.73*span+.23*cos(4*q+span))))
    }
    if (i) strip(row,flight,false)
    const layers=fine ? courses.length+1 : 2
    for (const [s,sign] of [1,-1].entries()) {
      const top=banks[s][cuts.length-1-i]
      const bottom=row[sign>0 ? across : 0]
      const wallRow:number[]=[bottom]
      if (i<cuts.length) {
        if (i) {
          for (let j=1;j<layers;j++) {
            if (!fine) {
              const z=blend(p[bottom*3+2],p[top*3+2],.5)
              wallRow.push(point(x,blend(p[bottom*3+1],p[top*3+1],.5),
                z+sign*(.035*sin(5+1.7*x)+.056),.48+.17*sin(5),.865))
              continue
            }
            const [t,inset,shade]=courses[j-1]
            const wave=sin(7*x+sign+seed+t*2)
            const h=blend(p[bottom*3+1],p[top*3+1],t+.026*wave*sin(Math.PI*t))
            const wear=.015*wave+inset
            const z=blend(p[bottom*3+2],p[top*3+2],t)+sign*wear
            const u=blend(p[bottom*3],x,t)+(.013*cos(16*h+sign)-inset)*sin(Math.PI*t)
            wallRow.push(point(u,h,z,.65+.11*sin(18*h),shade))
          }
          wallRow.push(top)
          if (i===1) {
            for(let j=1;j<=layers;j++) {
              if (fine && sign>0) faces.push(bankRows[s][0],wallRow[j],wallRow[j-1])
              else faces.push(bankRows[s][0],wallRow[j-1],wallRow[j])
            }
          } else if (fine && sign>0) strip(wallRow,bankRows[s],false)
          else strip(bankRows[s],wallRow,false)
        }
        bankRows[s]=wallRow
      }
      if (x>=mouth) {
        const q=world(site,x,p[bottom*3+2])
        const base=point(x,Math.min(slope(x)-.12,ground(q.x,q.z)-site.y-.08),
          p[bottom*3+2]+sign*(.073+.09*sin(span*4)),.6,.73,.97)
        const side=[bottom,base]
        if (fine && x===mouth) closeCorner([...cheeks[s],top],[base,...wallRow],sign)
        if (x>mouth) {
          if (fine && sign>0) strip(side,bankRows[s],false)
          else strip(bankRows[s],side,false)
        }
        bankRows[s]=side
      }
    }
    flight=row
  }
  // The ramp runs into the sand even on a slightly tilted shore.
  const under=flight.map(j=>point(toe+.053,ramp.foot.h-.095,p[j*3+2],.54,.94,1))
  strip(under,flight,false)

  // Ground slopes and mineral content come from beneath the drift.
  // Vary the depth in the lee of broken beds, then feather the last
  // few centimetres into the terrain, including both sides of the cut.
  const drift=(depth:number,run:number)=>depth*(1-T.MathUtils.smoothstep(run,.035,.39))
  function groundLook(u:number,v:number) {
    const {x,z}=world(site,u,v)
    const up=1/Math.hypot(1,ground(x-.5,z)-ground(x+.5,z),ground(x,z-.5)-ground(x,z+.5))
    if (!data) return {up,mask:0}
    const ix=Math.round((x+data.size/2)/data.cell), iz=Math.round((z+data.size/2)/data.cell)
    return {up,mask:data.volcanic?.[iz*data.resolution+ix]??0}
  }
  if (sheet) {
    const {positions,colors,indices,soil}=sheet
    const n=edge.length
    const slopes=edge.map(({u,v})=>groundLook(u,v))
    // Start inside the rock. The narrow band of occlusion stays with
    // the toe even when there are no sun shadows on the ground.
    const start=-.24
    for (const d of [start,-.09,0,.09,.145,.225,.31,.40,.5]) {
      for (const [i,{u,v,s,depth,contact}] of edge.entries()) {
        const lip=clamp(Math.min(i,n-i-1)*2/count)
        const run=contact+d
        const x=u+run*cos(s), z=v+run*sin(s)
        const q=world(site,x,z)
        const base=ground(q.x,q.z)-site.y
        const k=positions.length/3
        positions.push(x,base+.006+lip*drift(depth,d),z)
        const shade=data ? .36+.64*T.MathUtils.smoothstep(d,.095,.4) : .09
        const opacity=(data ? 1 : .45)*lip*(1-T.MathUtils.smoothstep(d,.15,.5))
        colors.push(shade,shade,shade,opacity)
        soil.push(slopes[i].up,slopes[i].mask,1)
        if (i && d!==start) indices.push(k-n-1,k-n,k-1,k-n,k,k-1)
      }
      yield
    }
  }

  // A fallen block sits outside the main drift. Wrap its own patch
  // of occlusion over the ground in the same sand draw.
  function contactSand(u:number,v:number,rx:number,rz:number,turn:number) {
    if (!sheet) return
    const {positions,indices,soil,colors}=sheet
    const {up,mask}=groundLook(u,v)
    const n=12,base=positions.length/3
    for (const [i,[spread,opacity]] of [[0,1],[.88,.93],[1.21,.55],[1.82,0]].entries()) {
      const first=positions.length/3
      for (let j=0;j<(i ? n : 1);j++) {
        const a=tau*j/n
        const x=u+spread*(rx*cos(a)*cos(turn)+rz*sin(a)*sin(turn))
        const z=v+spread*(rz*sin(a)*cos(turn)-rx*cos(a)*sin(turn))
        const q=world(site,x,z)
        positions.push(x,ground(q.x,q.z)-site.y+.01,z)
        soil.push(up,mask,1)
        colors.push(.36,.36,.36,opacity)
        const k=first+j,next=first+(j+1)%n
        if (i===1) indices.push(base,next,k)
        if (i>1) indices.push(k-n,next-n,k,next-n,next,k)
      }
    }
  }

  // Soften the inner edge as it approaches the walking channel.
  const clearPath=(distance:number)=>distance<half+.07
    ? half+.07*Math.exp((distance-half-.07)/.07) : distance

  // Run the beds from the exposed end of the wall right through the
  // remnant beside it. Use their actual elevations, including local dip.
  function remnant(s:number,u:number,front:boolean,around:number,rows:number) {
    const left=s>0, hood=left && !front
    const v=front ? .581 : .68
    const key=seed+u*11+v*s*8
    const lo=-.48
    const hi=front ? Math.min(.42,slope(u)+(left ? .186 : .156)) : left ? .664 : .542
    const rim=hi-(front ? .058 : .085)
    const side=cheeks[left ? 0 : 1]
    const levels=[[lo,-.015,.35,.63]]
    for (let i=1;i<=(front ? 8 : 15);i++) {
      if (front && mobile && ![2,4,6,8].includes(i)) continue
      const h=p[3*side[i]+1]
      if (h<=lo+.014 || h>=rim-.027) continue
      const [,step,pale,light]=beds[i]
      levels.push([h,.44*step,pale,light])
    }
    // A resistant lip above the softer parting. Spread spare contours
    // over the long faces, keeping the thin beds at their real heights.
    const ledge=hood ? .032 : front ? .008 : .019
    levels.push([rim,ledge,.68,.94])
    while (levels.length<rows-4) {
      let i=1
      for (let j=2;j<levels.length;j++)
        if (levels[j][0]-levels[j-1][0]>levels[i][0]-levels[i-1][0]) i=j
      levels.splice(i,0,levels[i].map((x,k)=>blend(levels[i-1][k],x,.5)))
    }
    // Two coplanar rings join the scuffed upper corner to a tilted
    // fracture plane. The final fan cannot pinch the centre into a peak.
    levels.push([blend(rim,hi,.54),ledge-.006,.79,1],[hi-.01,ledge-.032,.81,1],
      [hi,ledge-.068,.76,1],[hi,ledge-.109,.76,1])
    // Axis drift per metre, cap gradient, then bearing of the split.
    const [lean,cant,pitch,roll,cut]=front
      ? left ? [-.12,.078,-.21,.13,1.16] : [-.075,-.094,.11,-.22,-.48]
      : left ? [-.078,.143,-.078,-.126,-.56] : [-.157,-.067,-.19,.128,.72]
    const nx=cos(cut),nz=sin(cut)
    let prev:number[]=[]
    for (const [i,[y,step,pale,light]] of levels.entries()) {
      const rise=clamp((y-lo)/(rim-lo))
      const axis=u+lean*(Math.min(y,rim)-.08)
      const offset=v+cant*(Math.min(y,rim)-.08)
      const neck=hood ? Math.exp(-(((y-.414)/.108)**2)) : 0
      const breadth=1-(front ? .28 : hood ? .079 : .19)*rise-.24*neck
      const ring=Array.from({length:around},(_,j)=>{
        const b=tau*(j+.18*i)/around
        const a=s*(b-.20*sin(b)+.12*sin(2*b))
        const eroded=.07*cos(3*a+key)+.041*sin(2*a-key)+.017*cos(5*a+key)
        const radius=breadth*(1+eroded)
        const x=cos(a),z=sin(a)
        // A split face, softened back at the corners by wind and grit.
        const facet=Math.max(0,nx*x+nz*z-.54)**2*1.27
        const band=step*(.87+.13*sin(2*a+key+y*5))
        const du=(radius*(front ? .235 : .312)+band)*(x-nx*facet)
        const dv=(radius*(front ? .224 : .317)+band)*(z-nz*facet)
        const flank=clearPath(offset+dv)
        const h=y+rise*(pitch*du+roll*(flank-offset))
        return point(axis+du,h,s*flank,.27+.57*pale+.052*(1-rise)*sin(a+key),
          .28+.72*light,.12)
      })
      if (!i) cap(ring,point(axis,y,s*offset,.3,.52),true)
      else strip(prev,ring)
      prev=ring
    }
    cap(prev,point(u+lean*(rim-.08),hi,s*(v+cant*(rim-.08)),.27+.57*.76,1,.12))
  }

  function worn(u:number,v:number,rx:number,rz:number,lo:number,hi:number,
    lean:number,tilt:number,turn:number,around:number,rows:number) {
    const key=seed+u*6+v*17
    const ca=cos(turn),sa=sin(turn)
    const crown=Math.floor(.48*rows)
    const height=hi-lo
    let ring:number[]=[]
    for (let i=0;i<rows;i++) {
      const phi=Math.max(0,i-crown)/(rows-crown)*Math.PI/2
      const f=.62*Math.min(1,i/crown)+.38*sin(phi)
      const w=cos(phi)*(.97+.016*cos(17*f+key)-.08*(1-f)**5)
      const row=Array.from({length:around},(_,j)=>{
        const a=tau*(j+.5*i)/around
        const r=w*(1-.044*cos(4*a)+.039*sin(3*a+key)+.024*cos(2*a+key+f*3))
        const x=cos(a)*r,z=sin(a)*r
        const h=lo+f*(height*(1+.48*tilt*z+.035*x)+.018*x*z)
        const streak=sin(28*h+key+.52*x)
        const side=v+rz*z*ca-rx*x*sa
        return point(u+rx*x*ca+rz*z*sa+lean*(f-.5),h,Math.sign(side)*clearPath(Math.abs(side)),
          .58+.21*f+.08*streak,.69+.31*f+.044*streak,.14)
      })
      if (!ring.length) cap(row,point(u-lean*.5,lo,v,.25,.5),true)
      else strip(ring,row)
      ring=row
    }
    cap(ring,point(u+lean*.5,hi,v,.8,.99,.17))
  }

  // Break the face into joint-bounded blocks. A thick heel and a
  // planed, tilted top keep even the loose slabs recognisably bedded.
  // The same seam crosses adjoining blocks at different depths.
  const corners=[[-1,-.51],[-.79,-.91],[-.22,-1],[.65,-.90],[.98,-.54],
    [.94,.36],[.78,.83],[.21,1],[-.73,.91],[-.97,.64]]
  function block(u:number,v:number,rx:number,rz:number,lo:number,hi:number,
    lean:number,tilt:number,turn=0,small=false) {
    const key=seed+u*6+v*17
    const cuts=small || !fine ? [[0,.84],[.22,1],[.85,.94],[1,.71]]
      : [[0,.81],[.11,.98],[.27,1],[.37,.91],[.41,.98],[.76,.94],[.91,.98],[.99,.86],[1,.63]]
    let ring:number[]=[]
    const ca=cos(turn), sa=sin(turn)
    for (const [f,r] of cuts) {
      const row=corners.map(([a,b],i)=>{
        const chip=.09*sin(5*i+key)+.046*cos(3*i+key+f)
        const w=a*(r+chip)*rx, d=b*(r+chip)*rz
        const h=lo+(hi-lo)*f*(1+tilt*b+.085*a+.033*sin(key+3*i))
        return point(u+w*ca+d*sa+lean*(f-.5),h,v+d*ca-w*sa,
          .53+.27*f+.15*cos(2*i+key),.66+.34*f+.086*sin(h*48+key),small ? .23 : .14)
      })
      if (ring.length) strip(ring,row)
      else cap(row,point(u-lean*.5,lo,v,.25,.5),true)
      ring=row
    }
    cap(ring,point(u+lean*.5,hi+.002,v,.8,.99,.26))
  }
  // A fallen block and the canted slices either side of the gully.
  // Sample the bed at the stone itself, not at the centre of the rock.
  function rubble(u:number,v:number,rx:number,rz:number,high:number,turn:number) {
    const q=world(site,u,v), h=ground(q.x,q.z)-site.y
    block(u,v,rx,rz,h-.075,h+high,.03,.26,turn,true)
  }
  for (const cut of breaks) {
    const a=cut.angle*mirror
    const q=edge.reduce((best,item)=>Math.abs(item.s-a)<Math.abs(best.s-a) ? item : best)
    const u=q.u+.28*q.du,v=q.v+.28*q.dv
    if (fine && cut===breaks[0]) {
      const at=world(site,u,v),h=ground(at.x,at.z)-site.y-.28/5
      worn(u,v,.25,.39,h-.075,h+.28,.03,.20,a*.43,mobile?14:18,mobile?6:8)
      contactSand(u,v,.25,.39,a*.43)
    } else rubble(u,v,.25,.39,.28,a*.43)
    rubble(q.u+.32*q.du-.29*q.dv,q.v+.32*q.dv+.29*q.du,.22,.13,.15,a)
  }
  for (const s of [-1,1]) {
    const x=s>0 ? 3.13 : 3.19
    if (fine) {
      remnant(s,x,false,mobile?16:21,mobile?21:26)
      remnant(s,x+.22,true,mobile?12:16,mobile?10:14)
      const at=world(site,x+.45,s*.45), h=ground(at.x,at.z)-site.y
      worn(x+.45,s*.45,.24,.14,h-.075,h+.11,.03,.22,.24,mobile?11:14,mobile?4:5)
      yield
    } else {
      block(x,s*.67,.32,.36,-.43,s>0 ? .55 : .42,-.17,s*.27,s*.06)
      block(x+.22,s*.56,.23,.26,-.44,slope(x+.22)+.135,-.09,s*.21,s*.19)
      rubble(x+.45,s*.45,.24,.14,.11,.24)
    }
    // Flat flakes settle into the slope. Keep their buried halves
    // short so that the tilt cannot stand a chip on end.
    for (const k of (fine ? [3,6,8,10,11,14,17] : [3,8,14])) {
      const q=edge[s>0 ? k*count : edge.length-1-k*count]
      const r=.083+.041*sin(seed+k*2.3+s)
      const d=.20+.081*cos(3.5*k+seed+s)
      const u=q.u+(q.contact+d)*q.du,v=q.v+(q.contact+d)*q.dv
      const at=world(site,u,v)
      const h=ground(at.x,at.z)-site.y+drift(q.depth,d)
      block(u,v,r*1.3,r*.69,h-r*.36,h+r*.32,.005,.12,q.s+.95*sin(k),true)
    }
  }
  yield

  // A broken spine, notched at its joints and eroded down at both
  // ends. The forward ribs taper into it behind the bed lashings.
  const summit=deck+wall.height
  block(-3.02,-.13,.31,1.95,deck-.17,summit-.16,-.06,-.12)
  block(-2.97,.24,.26,1.08,deck+.59,summit-.04,.05,.067,.06)
  for (const s of [-1,1]) {
    block(-2.92,s*1.57,.27,.7,deck-.09,summit-.25+.08*s,.04,-s*.17,-s*.05)
    block(-2.86,s*2.16,.32,.48,deck-.12,summit-.48,-.08,-s*.19,.09*s)
    // The outer rib supports both tips. Its shoulder stays behind
    // the lashings to leave the sling open to the pond.
    block(-2.68,s*2.31,.34,.28,deck-.095,summit-.29,.19,-s*.14,-.13*s)
    block(-2.71,s*.987,.31,.245,deck-.09,summit-.22,.11,.04*s,-s*.17)
  }
  // A hard bed resists erosion above the four noon seats.
  block(-2.4,0,.786,lip.half,deck+lip.low,deck+lip.high,-.14,.071,.017)
  block(-2.51,-.14,.69,.89,deck+lip.high-.14,deck+lip.high+.11,-.21,-.137,.078)
  yield
  // Each horn grows from the rib and narrows to a groove for the tie.
  // Height, centre along u, reach and half width of each worn section.
  const horn=[
    [-.365,-.456,.166,.086],[-.34,-.414,.265,.128],[-.29,-.363,.352,.157],
    [-.225,-.325,.412,.173],[-.155,-.32,.446,.17],[-.114,-.3,.425,.148],
    [-.086,-.242,.355,.129],[-.069,-.114,.212,.107],[-.055,-.023,.103,.081],
    [-.037,0,.073,.073],[.026,0,.072,.072],[.042,0,.078,.077],
    [.058,-.004,.09,.087],[.073,-.006,.092,.091],[.09,-.007,.085,.084],
    [.108,-.009,.068,.068],[.121,-.011,.042,.042],[.126,-.012,.021,.021],
  ]
  const around=hornSides(fine,mobile)
  for (const bed of plan.beds) {
    for (const {u,h,v} of bed.anchors) {
      const key=seed+v*4.35+h*8
      const tilt=.18*sin(key)
      let last:number[]=[]
      for (const [i,[dy,offset,rx,rz]] of horn.entries()) {
        if (!fine && i%2 && i!==9) continue
        const neck=clamp((Math.abs(dy)-.037)*27)
        const row=Array.from({length:around},(_,j)=>{
          const angle=j*tau/around
          const a=cos(angle), b=sin(angle)
          const r=1+neck*(.045*sin(3*angle+key)+.038*cos(2*angle-key))
          const y=dy+neck*rz*(tilt*b+.07*a)
          return point(u+offset+rx*a*r,h+y,v+rz*b*r,
            .66+.086*sin(24*y+key)+.07*a,.84+.13*neck+.045*b,.1)
        })
        if (last.length) strip(last,row)
        else cap(row,point(u+offset,h+dy-.012,v,.31,.59),true)
        last=row
      }
      cap(last,point(u-.012,h+.128,v,.7,.98,.1))
    }
    yield
  }
  const mesh=new T.BufferGeometry()
  mesh.setAttribute('position',new T.Float32BufferAttribute(p,3))
  mesh.setAttribute('color',new T.Float32BufferAttribute(c,3))
  mesh.setIndex(faces)
  yield
  mesh.computeVertexNormals()
  // Long narrow triangles meet at the centre of the deck. Sample
  // their shading normal across the bedding, independent of the fan.
  const normal=mesh.getAttribute('normal')
  for (let i=topFirst+edge.length;i<topLast;i++) {
    const x=p[i*3],z=p[i*3+2]
    const a=surface(x-.02,z).h-surface(x+.02,z).h
    const b=surface(x,z-.02).h-surface(x,z+.02).h
    const norm=1/Math.hypot(a,.04,b)
    normal.setXYZ(i,a*norm,.04*norm,b*norm)
  }
  return mesh
}
