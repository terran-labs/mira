import { BufferAttribute, BufferGeometry } from 'three/webgpu'
import { riftLayout } from './solid'
import { nearestImage, wrapDelta } from '../../../../shared/wrap'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, bankedSurfaces, groups } from '../../../core/physics'
import { GROUP_BASE_GUARD, packedNormals, SPACE_BASE_FINISH, SPACE_BASE_PARTS } from '../meshBuilder'
import type { SitePoint } from '../../spaceport/schedule'
import { edge, frame, halfWidth, hub, left, mouthPanels, mouthScale, reverse, shift, type Station, type TownSite, type townRoutes } from './roads'

type P = SitePoint
type Face = [P,P,P]
type Streets = ReturnType<typeof townRoutes>
const asphalt = SPACE_BASE_PARTS.findIndex(p=>p.finish===SPACE_BASE_FINISH.asphalt && p.surface[2]>0)
const rim = SPACE_BASE_PARTS.findIndex(p=>p.finish===SPACE_BASE_FINISH.trim)
const joint = SPACE_BASE_PARTS.findIndex(p=>p.finish===SPACE_BASE_FINISH.concrete)
// Use the steady colour of the luminous planting for lane guidance.
// Calendar lights belong on lamps, never on a lane boundary.
const lamp = SPACE_BASE_PARTS.findIndex(p=>p.surface[2]>1.3)
const paving = [80,82,93,joint]
const worn = [71,81,101,asphalt]
const wash:Record<number,number[]>={
  8.52:[62,173,196,lamp],6:[41,86,112,lamp],3:[23,27,39,lamp],
}
const bronze = [170,101,64,rim]
const amber = [255,173,66,lamp]
const sky = [103,243,255,lamp]
const stone = [57,36,28,joint]
export const laneLights = { amber, sky, bronze, stone }
const soffit = [142,110,88,joint]
const brace = [196,167,134,rim]
export const lowRailHeight=.46
const underLight = [68,178,199,lamp]
// Keep the same edge and wash samples in both levels. At a distance
// merge only the dark tyre tracks and centre inlay into a single lane.
const closeBands = [9,8.52,6,3,.12,-.12,-3,-6,-8.52,-9]
const farBands = [9,8.52,6,3,-3,-6,-8.52,-9]

export function deck(town:TownSite,roads:Streets, distant:boolean|'landing'=false, trail?:{
  points: readonly {x:number;z:number}[]; size:number; ground:{heightAt(x:number,z:number):number}
}) {
  const positions:number[]=[], colors:number[]=[], driving:number[]=[], guards:number[]=[]
  const floor:Face[]=[]
  const faces:number[]=[]
  function quad(a:P,b:P,c:P,d:P,color:number[],surface?:number[]){
    const i=positions.length/3
    for(const p of [a,b,c,d]){
      positions.push(p.x-town.x,p.y-town.y,p.z-town.z)
      colors.push(...color)
    }
    faces.push(i,i+2,i+1,i,i+3,i+2)
    surface?.push(i,i+2,i+1,i,i+3,i+2)
    if(surface && surface===driving)floor.push([a,b,c],[a,c,d])
  }
  function rail(a:P,b:P,ha=lowRailHeight,hb=lowRailHeight,light=amber){
    const u={...a,y:a.y+ha},v={...b,y:b.y+hb}
    const pa={...a,y:a.y-1.1},pb={...b,y:b.y-1.1}
    // The shared material is double sided. The coloured lip and wall
    // together are the whole guard, including the taper off the bank.
    const p={...u,y:u.y-.43},q={...v,y:v.y-.43}
    quad(pa,pb,q,p,stone,distant?undefined:guards)
    quad(p,q,v,u,light,distant?undefined:guards)
  }
  for(const line of [roads.left,roads.right,roads.entry,roads.climb,roads.runout,roads.loop]){
    // Only the drawn silhouette skips stations. The wheel surface and
    // the two ends of every road always use the original samples.
    const spiral=line===roads.climb
    const crest=line.length-76
    const mouth=line===roads.entry||line===roads.right||line===roads.runout
    const stop=mouth ? line.length-1-mouthPanels : line.length-1
    for(let first=line===roads.loop?0:1;first<line.length-1;){
      const bend=spiral&&first<crest
      // Save the distant triangles along the road, never across the
      // light gradient. Keep every panel of the flare down to the sand.
      // The straight is level in physics, but its vertices follow the
      // planet in the picture. Long chords kink visibly against the sky.
      const viaduct=spiral&&!bend
      const stride=!distant?1:bend||line===roads.loop?4:first<stop?3:1
      const i=Math.min(bend?crest:first<stop?stop:line.length-1,first+stride)
      const a=line[first],b=line[i]
      first=i
      const leftToGo=mouth?line.length-1-i:100
      const flare=(d:number)=>Math.max(0,1-d/mouthPanels)**2
      const fa=flare(leftToGo+1),fb=flare(leftToGo)
      const wa=mouthScale(leftToGo+1),wb=mouthScale(leftToGo)
      // Divide the bank across its width too. Twisted panels in the
      // transitions give a wheel a different slope across the diagonal.
      // The base shader already filters concrete joints and asphalt
      // aggregate. Set the worn wheel paths and centre inlay in the pour.
      const marking=line===roads.loop || i%4!==0 ? amber : bronze
      const widths=distant ? farBands : closeBands
      for(let k=0;k<widths.length-1;k++){
        const l=widths[k],r=widths[k+1]
        const paint=l===halfWidth||r===-halfWidth ? sky : !distant&&l===.12 ? marking : worn
        quad(edge(a,l*wa),edge(b,l*wb),edge(b,r*wb),edge(a,r*wa),paint,distant?undefined:driving)
        // Carry the blue wash all the way across the tyre lanes.
        // The central strip keeps its asphalt finish and gold inlay.
        const near=wash[Math.abs(l)], far=wash[Math.abs(r)]
        if(near&&far&&l*r>0){
          colors.splice(colors.length-16,16,...near,...near,...far,...far)
        }
        if(fb>0){
          // Drift starts on the verges. Fade the inlays while the
          // road is still above sand, before the driveable toe sinks.
          for(let v=0;v<4;v++){
            const offset=colors.length-16+v*4
            const t=v===0||v===3?fa:fb
            const amount=Math.min(1,t*(1.85+Math.abs(v<2?l:r)*.13))
            for(let j=0;j<3;j++){
              const tone=leftToGo<3?[137,79,52]:[70,41,27]
              colors[offset+j]=Math.floor(colors[offset+j]*(1-amount)+tone[j]*amount)
            }
            if(leftToGo<3)colors[offset+3]=joint
          }
        }
      }
      const al=edge(a,halfWidth*wa),ar=edge(a,-halfWidth*wa),bl=edge(b,halfWidth*wb),br=edge(b,-halfWidth*wb)
      const ha=lowRailHeight*Math.max(0,1-fa*2.6),hb=lowRailHeight*Math.max(0,1-fb*2.6)
      rail(al,bl,ha+2.78*a.slope,hb+2.78*b.slope,fb?stone:sky)
      rail(br,ar,hb,ha,fb?stone:viaduct?sky:amber)
      const base=(p:P)=>({...p,y:p.y-1.1})
      const u=base(al),v=base(ar),w=base(br),x=base(bl)
      // A recessed expansion joint across the soffit. Keep the deck
      // opaque and non-emissive right up to the luminous guard cap.
      const rib=spiral&&i<=crest&&(i-1)%6===0
      if(rib){
        const t=.42/stride
        const lip=(p:P,q:P)=>({x:p.x+(q.x-p.x)*t,y:p.y+(q.y-p.y)*t-.14,z:p.z+(q.z-p.z)*t})
        const l=lip(x,u),r=lip(w,v)
        quad(u,v,r,l,soffit)
        quad(l,r,w,x,brace)
        // Inset pool just under the outer guard. It faces the street.
        const mark=(p:P,q:P,d:number)=>({x:p.x+(q.x-p.x)*d,y:p.y+(q.y-p.y)*d-.055,z:p.z+(q.z-p.z)*d})
        quad(mark(l,r,.044),mark(l,r,.145),mark(x,w,.145),mark(x,w,.044),underLight)
      }else if(viaduct){
        // Beyond the crest the hill camera sees the underside. Return
        // the light around the lips without lighting the central soffit.
        const l=base(edge(a,halfWidth-1.4)),r=base(edge(a,1.4-halfWidth))
        const m=base(edge(b,halfWidth-1.4)),n=base(edge(b,1.4-halfWidth))
        quad(u,l,m,x,underLight)
        quad(l,r,n,m,soffit)
        quad(r,v,w,n,underLight)
      }else quad(u,v,w,x,spiral?soffit:stone)
    }
  }
  if(trail&&!distant){
    const end=roads.entry[roads.entry.length-1],axis=frame(town).forward
    let previous:P=end,count=0
    for(const point of trail.points){
      const x=nearestImage(point.x,end.x,trail.size),z=nearestImage(point.z,end.z,trail.size)
      if((x-end.x)*axis.x+(z-end.z)*axis.z<5)continue
      const dx=x-previous.x,dz=z-previous.z,d=Math.sqrt(dx*dx+dz*dz)
      if(d<13)continue
      const along={x:dx/d,z:dz/d},side=left(along)
      previous={x,y:0,z}
      for(const sign of [-1,1]){
        const o=shift(previous,side,sign*(count===0?9:6))
        o.y=trail.ground.heightAt(o.x,o.z)
        const ring=[along,side,reverse(along),reverse(side)]
        for(let j=0;j<4;j++){
          const u=ring[j],v=ring[(j+1)%4]
          quad(shift(o,u,.48,-.3),shift(o,v,.48,-.3),shift(o,v,.33,.35),shift(o,u,.33,.35),stone)
          quad(shift(o,u,.33,.35),shift(o,v,.33,.35),shift(o,v,.03,.63),shift(o,u,.03,.63),amber)
        }
      }
      if(++count===5)break
    }
  }
  const {centre,forward}=frame(town)
  function square(o:P,along:Station['out'],width:number,from:number,to:number,role:'gate'|'hub'|'port') {
    const across=left(along)
    const at=(u:number,v:number)=>shift(shift(o,along,v),across,u)
    const a=at(width,from),b=at(width,to),c=at(-width,to),d=at(-width,from)
    // Continue the blue pool across the apron, including the two
    // junctions. No second layer coplanar with the tyre surface.
    const bands=[-width,-width+.48,-width+3,-width+6,-3,-.12,.12,3,width-6,width-3,width-.48,width]
    const ink=[sky,wash[8.52],wash[6],paving,worn,amber,worn,paving,wash[3],wash[6],sky]
    for(let i=1;i<bands.length;i++){
      const l=bands[i-1],r=bands[i]
      quad(at(l,from),at(l,to),at(r,to),at(r,from),ink[i-1],distant?undefined:driving)
      if(i===2||i===3||i===9||i===10){
        const tone=i===3?wash[3]:i===10?wash[8.52]:wash[6]
        colors.splice(colors.length-8,8,...tone,...tone)
      }
    }
    const bottom=(p:P)=>({...p,y:p.y-1.1})
    quad(bottom(d),bottom(c),bottom(b),bottom(a),stone)
    rail(d,at(-halfWidth,from)); rail(at(halfWidth,from),a)
    if(role==='port'){
      rail(a,b);rail(c,d)
      rail(b,at(30+halfWidth,to))
      rail(at(30-halfWidth,to),at(-30+halfWidth,to))
      rail(at(-30-halfWidth,to),c)
    }else{
      rail(a,at(width,-halfWidth));rail(at(width,halfWidth),b)
      rail(b,at(halfWidth,to));rail(at(-halfWidth,to),c)
      if(role==='gate')rail(c,d)
      else {
        rail(c,at(-width,halfWidth));rail(at(-width,-halfWidth),d)
        rail(at(-halfWidth,from),at(halfWidth,from))
      }
    }
  }
  square(centre,forward,hub,-hub,hub,'hub')
  square(roads.gate,left(roads.gate.out),hub,-hub,hub,'gate')
  const end=roads.climb[roads.climb.length-1]
  square(end,reverse(left(end.out)),80,0,116,'port')
  return { ...painted(positions,colors,faces),driving:new Uint32Array(driving),guards:new Uint32Array(guards),floor}
}

export function painted(positions:number[],colors:number[],faces:number[]) {
  const geometry=new BufferGeometry()
  const vertices=new Float32Array(positions)
  geometry.setAttribute('position',new BufferAttribute(vertices,3))
  geometry.setAttribute('aPaint',new BufferAttribute(new Uint8Array(colors),4,true))
  // The shared port shader chases a seasonal pulse over upward inlays.
  // Wind our double-sided light strips face down so they stay steady
  // even on level ground. The physics indices keep their original order.
  for(let i=0;i<faces.length;i+=3){
    const a=faces[i]*3,b=faces[i+1]*3,c=faces[i+2]*3
    if(colors[faces[i]*4+3]!==lamp)continue
    if((vertices[b+2]-vertices[a+2])*(vertices[c]-vertices[a])>
       (vertices[b]-vertices[a])*(vertices[c+2]-vertices[a+2])){
      const next=faces[i+1]
      faces[i+1]=faces[i+2]
      faces[i+2]=next
    }
  }
  geometry.setIndex(faces)
  geometry.computeVertexNormals()
  const normals=geometry.getAttribute('normal').array as Float32Array
  geometry.setAttribute('normal',new BufferAttribute(packedNormals(normals),4,true))
  return {geometry:riftLayout(geometry),vertices}
}

// On the surveyed return, pass the bluff to the east before turning
// onto its shoulder. The direct western cut rolls a buggy. Leave the
// arrival patch bare and inlay the trail on the existing terrain.
export function valleyLights(ground:{heightAt(x:number,z:number):number}) {
  const path=[[-116,-300],[-96,-300],[-52,-344],[68,-344],[84,-328],
    [104,-328],[116,-320],[116,-316],[112,-312],[16,-312],[4,-298]]
  const points:number[]=[],colors:number[]=[],indices:number[]=[]
  for(let i=1;i<path.length;i++){
    const [x,z]=path[i-1],dx=path[i][0]-x,dz=path[i][1]-z
    const length=Math.sqrt(dx*dx+dz*dz)
    const n=1+Math.floor(length/6)
    for(let j=0;j<n;j++){
      const px=x+dx*j/n,pz=z+dz*j/n
      if((px-4)**2+(pz+298)**2<30**2)continue
      const at=(u:number,v:number)=>{
        const a=x+dx*(j/n+v/length)+dz*u/length,b=z+dz*(j/n+v/length)-dx*u/length
        points.push(a,ground.heightAt(a,b)+.085,b)
        colors.push(...amber)
      }
      for(const side of [-1,1]){
        const k=points.length/3
        at(0,0);at(side*1.25,-.83);at(side*1.25,-.32);at(0,.51)
        indices.push(k,k+1,k+2,k,k+2,k+3)
      }
    }
  }
  return painted(points,colors,indices).geometry
}

export function attachDeck(world:RAPIER.World,town:TownSite,road:ReturnType<typeof deck>){
  const surface=world.createCollider(RAPIER.ColliderDesc.trimesh(road.vertices,road.driving,RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
    .setTranslation(town.x,town.y,town.z).setCollisionGroups(groups(GROUP_TERRAIN,GROUP_ALL)).setFriction(.9))
  bankedSurfaces.add(surface)
  // The hull meets the side, but wheel rays never treat it as a floor.
  const rails=world.createCollider(RAPIER.ColliderDesc.trimesh(road.vertices,road.guards)
    .setTranslation(town.x,town.y,town.z).setCollisionGroups(groups(GROUP_BASE_GUARD,GROUP_ALL))
    .setFriction(.08).setFrictionCombineRule(RAPIER.CoefficientCombineRule.Multiply).setRestitution(0)
    .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Min))
  return [surface,rails]
}

export function roadSampler(town:TownSite,ground:{heightAt(x:number,z:number):number},size:number,floor:Face[]){
  const cells=new Map<number,Face[]>()
  const bin=(x:number)=>Math.floor(x/16)
  const key=(x:number,z:number)=>x*256+z
  for(const face of floor){
    const [a,b,c]=face
    const xmax=bin(Math.max(a.x,b.x,c.x)+.001), zmax=bin(Math.max(a.z,b.z,c.z)+.001)
    for(let i=bin(Math.min(a.x,b.x,c.x)-.001);i<=xmax;i++)for(let j=bin(Math.min(a.z,b.z,c.z)-.001);j<=zmax;j++){
      const k=key(i,j),list=cells.get(k)
      if(list)list.push(face)
      else cells.set(k,[face])
    }
  }
  return (x:number,z:number,referenceY=town.y)=>{
    const u=town.x+wrapDelta(town.x,x,size),v=town.z+wrapDelta(town.z,z,size)
    const list=cells.get(key(bin(u),bin(v)))
    if(!list)return
    let y:number|undefined
    for(const [a,b,c] of list){
      const bx=b.x-a.x,bz=b.z-a.z,cx=c.x-a.x,cz=c.z-a.z
      const det=bx*cz-bz*cx
      const s=((u-a.x)*cz-(v-a.z)*cx)/det,t=((v-a.z)*bx-(u-a.x)*bz)/det
      if(s< -1e-7||t< -1e-7||s+t>1.0000001)continue
      const h=a.y+s*(b.y-a.y)+t*(c.y-a.y)
      if(y===undefined||Math.abs(h-referenceY)<Math.abs(y-referenceY))y=h
    }
    if(y!==undefined)return Math.max(y,ground.heightAt(x,z))
  }
}
