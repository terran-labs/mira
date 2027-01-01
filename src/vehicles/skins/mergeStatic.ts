import * as T from 'three/webgpu'
import type Node from 'three/src/nodes/core/Node.js'
import {attribute,float,uniform,vec2,vec3} from 'three/tsl'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'
import {defineParam} from '../../../shared/params'

/** Source materials packed into one merged draw, in `surfaceId` order. Read by the showroom shading. */
export const mergedSurfaces=new WeakMap<T.Material,T.MeshStandardMaterial[]>()
/** Module-cached geometries that outlive individual vehicles and must not be disposed by mergeStatic. */
const sharedGeometries=new WeakSet<T.BufferGeometry>()
export function markSharedGeometry<G extends T.BufferGeometry>(geometry:G):G { sharedGeometries.add(geometry); return geometry }
export function isSharedGeometry(geometry:T.BufferGeometry):boolean { return sharedGeometries.has(geometry) }
/**
 * Emission nodes that are only the packed surfaces' own emissive colours (each surface's
 * emissive times its intensity, by surfaceId), as mergeStatic and its copies build them. The
 * showroom rebuilds exactly that per object, so a material carrying one can be shared between
 * vehicles; any other authored emission (the buggy's stator glow) keeps its vehicle's own.
 */
export const standardEmission=new WeakSet<object>()

/** Build the surfaceId-packed material used by mergeStatic over caller-owned source materials. */
export function mergedMaterial(materials:T.MeshStandardMaterial[]):T.MeshStandardNodeMaterial {
  const idx=attribute('surfaceId','float').round().toVar()
  let color:Node<'vec3'>=vec3(0),emission:Node<'vec3'>=vec3(0),roughness:Node<'float'>=float(0),metalness:Node<'float'>=float(0)
  materials.forEach((m,i)=>{const mask=idx.equal(i).select(1,0).toVar();color=color.add(uniform(m.color).mul(mask));emission=emission.add(uniform(m.emissive).mul(m.emissiveIntensity).mul(mask));roughness=roughness.add(mask.mul(m.roughness));metalness=metalness.add(mask.mul(m.metalness))})
  const vColor=color.toVarying('vSurfColor'),vEmit=emission.toVarying('vSurfEmit'),vRM=vec2(roughness,metalness).toVarying('vSurfRM')
  const material=new T.MeshStandardNodeMaterial();material.colorNode=vColor;material.emissiveNode=vEmit;material.roughnessNode=vRM.x;material.metalnessNode=vRM.y;mergedSurfaces.set(material,materials);standardEmission.add(vEmit)
  return material
}

/** Merge only explicitly static leaves. Animated parents and mapped/physical materials stay intact. */
export function mergeStatic(root:T.Object3D,flatten=false,vertexColors=false):void {
  root.updateWorldMatrix(true,true)
  const leaves:T.Mesh[]=[]
  if(flatten)root.traverse(o=>{if(o instanceof T.Mesh&&o.visible&&!o.children.length)leaves.push(o)})
  else for(const o of [...root.children]){if(o instanceof T.Mesh&&!o.children.length&&o.visible)leaves.push(o);else if(!(o instanceof T.Mesh))mergeStatic(o,false,vertexColors)}
  const buckets=new Map<string,{material:T.Material;parts:T.BufferGeometry[];sources:T.Mesh[]}>()
  const plain:{material:T.MeshStandardMaterial;geometry:T.BufferGeometry;source:T.Mesh}[]=[]
  const inverse=root.matrixWorld.clone().invert(),matrix=new T.Matrix4()
  for(const mesh of leaves){
    if(Array.isArray(mesh.material)||mesh.geometry.morphAttributes.position?.length)continue
    const m=mesh.material,g=mesh.geometry.index?mesh.geometry.toNonIndexed():mesh.geometry.clone()
    matrix.multiplyMatrices(inverse,mesh.matrixWorld);g.applyMatrix4(matrix)
    // Baking a reflection removes Three's determinant-based front-face flip.
    if(matrix.determinant()<0)for(const a of Object.values(g.attributes))for(let i=0;i<a.count;i+=3)for(let k=0;k<a.itemSize;k++){
      const a1=a.getComponent(i+1,k),a2=a.getComponent(i+2,k);a.setComponent(i+1,k,a2);a.setComponent(i+2,k,a1)
    }
    g.clearGroups()
    const simple=m instanceof T.MeshStandardMaterial&&!(m instanceof T.MeshPhysicalMaterial)&&!m.transparent&&!m.map&&!m.normalMap&&!m.bumpMap&&!m.roughnessMap&&!m.metalnessMap&&!m.emissiveMap&&!m.alphaMap&&!m.aoMap&&!m.envMap&&!m.lightMap&&!m.displacementMap&&m.envMapIntensity===1&&!m.vertexColors&&m.alphaTest===0&&m.side===T.FrontSide&&!m.userData.separate
    if(simple){plain.push({material:m,geometry:g,source:mesh});continue}
    const key=m.uuid+':'+Object.keys(g.attributes).sort().join(',')
    let bucket=buckets.get(key);if(!bucket){bucket={material:m,parts:[],sources:[]};buckets.set(key,bucket)}bucket.parts.push(g);bucket.sources.push(mesh)
  }
  if(plain.length>1){
    const materials:T.MeshStandardMaterial[]=[],materialIndex=new Map<T.MeshStandardMaterial,number>()
    for(let i=0;i<plain.length;i++){const mat=plain[i].material;if(!materialIndex.has(mat)){materialIndex.set(mat,materials.length);materials.push(mat)}}
    const material=mergedMaterial(materials)
    material.vertexColors = vertexColors
    const parts = plain.map(p => {
      const g = p.geometry
      for (const name of Object.keys(g.attributes)) {
        if (name !== 'position' && name !== 'normal' && name !== 'uv' && !(vertexColors && name === 'color')) g.deleteAttribute(name)
      }
      if (!g.attributes.normal) g.computeVertexNormals()
      const count = g.attributes.position.count
      if (!g.attributes.uv) g.setAttribute('uv', new T.BufferAttribute(new Float32Array(count * 2), 2))
      // White is neutral for generated parts sharing a draw with baked micro-AO.
      if (vertexColors && !g.attributes.color) g.setAttribute('color', new T.BufferAttribute(new Float32Array(count * 3).fill(1), 3))
      g.setAttribute('surfaceId', new T.BufferAttribute(new Float32Array(count).fill(materialIndex.get(p.material)!), 1))
      return g
    })
    const geometry=mergeGeometries(parts);if(geometry){const mesh=new T.Mesh(geometry,material);mesh.name='Merged static surfaces';mesh.castShadow=plain.some(p=>p.source.castShadow);mesh.receiveShadow=plain.some(p=>p.source.receiveShadow);root.add(mesh);plain.forEach(p=>p.source.removeFromParent())}
    else material.dispose()
    parts.forEach(g=>g.dispose())
  }else plain.forEach(p=>p.geometry.dispose())
  for(const b of buckets.values()){
    if(b.parts.length>1){const geometry=mergeGeometries(b.parts);if(geometry){const mesh=new T.Mesh(geometry,b.material);mesh.name='Merged '+b.material.name;mesh.castShadow=b.sources.some(o=>o.castShadow);mesh.receiveShadow=b.sources.some(o=>o.receiveShadow);root.add(mesh);b.sources.forEach(o=>o.removeFromParent())}}
    b.parts.forEach(g=>g.dispose())
  }
  const geometries=new Set<T.BufferGeometry>(),materials=new Set<T.Material>()
  root.traverse(o=>{if(o instanceof T.Mesh){geometries.add(o.geometry);for(const m of Array.isArray(o.material)?o.material:[o.material])materials.add(m)}})
  for(const o of leaves)if(!o.parent){if(!geometries.has(o.geometry)&&!sharedGeometries.has(o.geometry))o.geometry.dispose();for(const m of Array.isArray(o.material)?o.material:[o.material])if(!materials.has(m))m.dispose()}
}

export type VehicleDetail=(distance:number,remote:boolean,level:number)=>void
/**
 * How far from the camera another player's vehicle (or a bot) stays in full detail, in metres
 * (PATTERN.md rule 4). Each quality level sets it (src/core/quality.ts PRESET_TABLE): the owner,
 * 25 November 2026, "I have to get really clear to other cars before I see them in their full
 * detail": the same 30 m at every level kept a car you could see well in its reduced model.
 * Weak levels keep 30 m; capable ones see full detail further out.
 */
export const vehicleDetailNear=defineParam({id:'vehicle.detailNear',label:'Other vehicles: full detail within (m)',group:'Graphics',scope:'client',default:30,min:10,max:250,step:5})
/** How far from the camera other vehicles cast dynamic shadows, in metres (0 disables remote shadows). */
export const vehicleShadowFar=defineParam({id:'vehicle.shadowFar',label:'Other vehicles: cast shadows within (m)',group:'Graphics',scope:'client',default:45,min:0,max:250,step:5})
/** The reduced model gives way to the silhouette at this multiple of the full-detail distance (30 and 120 m before). */
export const DETAIL_FAR_RATIO=4
/**
 * Showroom paint (clear coat, flakes) steps down to plain at this multiple of the full-detail
 * distance: before the shape does, so the two never change in the same frame. Before rather
 * than after: a full model in plain paint is a look every vehicle already has (the plain
 * shading tier), its materials shared and prepared; a reduced model in showroom paint would be a
 * new look, with materials of its own to build.
 */
export const DETAIL_PAINT_RATIO=.75
/**
 * On the way out, a threshold is this share further, so a vehicle pacing the boundary does not
 * flicker. Outward rather than inward: inside its distance a vehicle is always at that detail.
 */
export const DETAIL_HYSTERESIS=.15
const DETAIL_HYSTERESIS_SCALE=1+DETAIL_HYSTERESIS
/** The current level's distances, in metres: full detail within `near`, reduced to `far`, plain paint beyond `paint`. */
export function detailDistances():{near:number;far:number;paint:number} {
  const near=Math.max(1,vehicleDetailNear.value)
  return {near,far:near*DETAIL_FAR_RATIO,paint:near*DETAIL_PAINT_RATIO}
}
/** 0 full, 1 reduced, 2 silhouette. The player's own vehicle is always 0. Hysteresis is the caller's, keyed on its last level. */
export function detailLevel(distance:number,remote:boolean,last:0|1|2=0):0|1|2 {
  if(!remote)return 0
  const base=Math.max(1,vehicleDetailNear.value)
  const near=base*(last<1?DETAIL_HYSTERESIS_SCALE:1),far=base*DETAIL_FAR_RATIO*(last<2?DETAIL_HYSTERESIS_SCALE:1)
  return distance>far?2:distance>near?1:0
}
/** Whether another vehicle at `distance` wears plain paint, given whether it did last frame (with the same hysteresis). */
export function paintFar(distance:number,remote:boolean,wasFar:boolean):boolean {
  if(!remote)return false
  const out=Math.max(1,vehicleDetailNear.value)*DETAIL_PAINT_RATIO
  return distance>(wasFar?out:out*DETAIL_HYSTERESIS_SCALE)
}
/** Whether another vehicle at `distance` is past its shadow's `reach` (with hysteresis). The shadow then dissolves: ../shadowFade.ts. */
export function shadowFar(distance:number,remote:boolean,wasOff:boolean,reach:number=vehicleShadowFar.value):boolean {
  if(!remote)return false
  const out=Math.max(0,reach)
  if(out<=0)return true
  return distance>(wasOff?out:out*DETAIL_HYSTERESIS_SCALE)
}
/** Models register after loading, when their parent vehicle already exists. Viewers retain full detail. */
export function registerVehicleDetail(root:T.Object3D,callback:VehicleDetail):()=>void {
  for(let p:T.Object3D|null=root;p;p=p.parent){const register=p.userData.registerVehicleDetail as ((fn:VehicleDetail)=>()=>void)|undefined;if(register)return register(callback)}
  return()=>{}
}

/** Distance-only mesh reduction. Quantize positions, discard collapsed faces, preserve UVs and surface IDs. */
export function reducedGeometry(source:T.BufferGeometry,cell=.08):T.BufferGeometry {
  const g=source.index?source.toNonIndexed():source.clone(),p=g.getAttribute('position'),keep:number[]=[]
  const count=p.count,invCell=1/cell
  for(let i=0;i<count;i++)p.setXYZ(i,Math.round(p.getX(i)*invCell)*cell,Math.round(p.getY(i)*invCell)*cell,Math.round(p.getZ(i)*invCell)*cell)
  for(let i=0;i<count;i+=3){
    const ax=p.getX(i),ay=p.getY(i),az=p.getZ(i)
    const bx=p.getX(i+1)-ax,by=p.getY(i+1)-ay,bz=p.getZ(i+1)-az
    const cx=p.getX(i+2)-ax,cy=p.getY(i+2)-ay,cz=p.getZ(i+2)-az
    const nx=by*cz-bz*cy,ny=bz*cx-bx*cz,nz=bx*cy-by*cx
    if(nx*nx+ny*ny+nz*nz>1e-10)keep.push(i,i+1,i+2)
  }
  const low=new T.BufferGeometry(),keepLen=keep.length
  for(const [name,attr] of Object.entries(g.attributes)){
    const itemSize=attr.itemSize,values=new Float32Array(keepLen*itemSize)
    if(!('isInterleavedBufferAttribute' in attr)){
      const src=attr.array
      for(let j=0;j<keepLen;j++){
        const srcOff=keep[j]*itemSize,dstOff=j*itemSize
        for(let k=0;k<itemSize;k++)values[dstOff+k]=src[srcOff+k]
      }
    }else{
      for(let j=0;j<keepLen;j++){
        const index=keep[j],dstOff=j*itemSize
        for(let k=0;k<itemSize;k++)values[dstOff+k]=attr.getComponent(index,k)
      }
    }
    low.setAttribute(name,new T.BufferAttribute(values,itemSize))
  }
  g.dispose();low.computeBoundingSphere();return low
}

/** Independent static leaves only; caller retains any animated parent references. */
export function staticLods(root:T.Object3D):{high:T.Mesh;low:T.Mesh}[]{
  const pairs:{high:T.Mesh;low:T.Mesh}[]=[]
  root.traverse(o=>{if(o instanceof T.Mesh&&o.visible&&!o.children.length&&!/gear|collider/i.test(o.name)&&!Array.isArray(o.material)&&!o.material.transparent&&o.geometry.attributes.position.count>120){
    const low=o.clone();low.geometry=reducedGeometry(o.geometry);low.visible=false;pairs.push({high:o,low})
  }})
  for(const {high,low} of pairs)high.parent!.add(low)
  return pairs
}
