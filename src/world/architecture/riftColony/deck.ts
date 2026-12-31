import { BufferAttribute, BufferGeometry } from 'three/webgpu'
import { wrapDelta } from '../../../../shared/wrap'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, bankedSurfaces, groups } from '../../../core/physics'
import { GROUP_BASE_GUARD, packedNormals, SPACE_BASE_FINISH, SPACE_BASE_PARTS } from '../meshBuilder'
import type { SitePoint } from '../../spaceport/schedule'
import { edge, frame, halfWidth, hub, left, reverse, shift, type Station, type TownSite, type townRoutes } from './roads'

type P = SitePoint
type Face = [P,P,P]
type Streets = ReturnType<typeof townRoutes>
const asphalt = SPACE_BASE_PARTS.findIndex(p=>p.finish===SPACE_BASE_FINISH.asphalt)
const rim = SPACE_BASE_PARTS.findIndex(p=>p.finish===SPACE_BASE_FINISH.trim)
const paving = [93,93,102,asphalt]
const stone = [157,88,61,rim]
const ceramic = [229,208,178,rim]

export function deck(town:TownSite,roads:Streets) {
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
    if(surface===driving)floor.push([a,b,c],[a,c,d])
  }
  function rail(a:P,b:P){
    const u={...a,y:a.y+2.4},v={...b,y:b.y+2.4}
    const pa={...a,y:a.y-1.1},pb={...b,y:b.y-1.1}
    quad(pa,pb,v,u,stone,guards)
    quad(v,pb,pa,u,ceramic)
  }
  for(const line of [roads.left,roads.right,roads.entry,roads.climb,roads.runout,roads.loop]){
    for(let i=line===roads.loop?1:2;i<line.length;i++){
      const a=line[i-1],b=line[i]
      // Divide the bank across its width too. Twisted panels in the
      // transitions give a wheel a different slope across the diagonal.
      const strips=a.slope!==b.slope?6:1
      for(let k=0;k<strips;k++){
        const l=halfWidth-2*halfWidth*k/strips,r=halfWidth-2*halfWidth*(k+1)/strips
        quad(edge(a,l),edge(b,l),edge(b,r),edge(a,r),paving,driving)
      }
      const al=edge(a,halfWidth),ar=edge(a,-halfWidth),bl=edge(b,halfWidth),br=edge(b,-halfWidth)
      rail(al,bl); rail(br,ar)
      const base=(p:P)=>({...p,y:p.y-1.1})
      quad(base(al),base(ar),base(br),base(bl),stone)
    }
  }
  const {centre,forward}=frame(town)
  function square(o:P,along:Station['out'],width:number,from:number,to:number,role:'gate'|'hub'|'port') {
    const across=left(along)
    const at=(u:number,v:number)=>shift(shift(o,along,v),across,u)
    const a=at(width,from),b=at(width,to),c=at(-width,to),d=at(-width,from)
    quad(a,b,c,d,paving,driving)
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
  const geometry=new BufferGeometry()
  const vertices=new Float32Array(positions)
  geometry.setAttribute('position',new BufferAttribute(vertices,3))
  geometry.setAttribute('aPaint',new BufferAttribute(new Uint8Array(colors),4,true))
  geometry.setIndex(faces)
  geometry.computeVertexNormals()
  const normals=geometry.getAttribute('normal').array as Float32Array
  geometry.setAttribute('normal',new BufferAttribute(packedNormals(normals),4,true))
  return {geometry,vertices,driving:new Uint32Array(driving),guards:new Uint32Array(guards),floor}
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
