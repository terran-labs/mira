import {afterEach,describe,expect,it} from 'vitest'
import * as T from 'three/webgpu'
import {uniform} from 'three/tsl'
import {params} from '../../shared/params'
import {addLavaGlow} from '../../src/vehicles/skins/lavaGlow'
import {createLiquidState} from '../../src/vehicles/lava'
import {graphicsLevel,vehicleShading} from '../../src/core/quality'
import {DETAIL_HYSTERESIS,detailDistances,detailLevel,mergeStatic,mergedSurfaces,paintFar,vehicleDetailNear} from '../../src/vehicles/skins/mergeStatic'
import {presetCell,type QualityLevel} from '../../src/core/quality'
import {TRACK_LUGS,showroomShare,showroomWarm,applyShowroom,drawCoveredShowroom,drawCoveredShowroomVariant,markReducedShowroomDetail,paintCanopy,paintCoatTexture,paintFlakes,paintGloss,paintScaleDepth,paintScaleSize,paintSeamWidth,paintSeams,roleOf,setRole,showroomFlakesOn,syncShowroomEnvironment,wrapTrackScroll} from '../../src/vehicles/skins/showroom'
import {shaderScopeErrors} from '../lib/shaderScope'

const box=()=>new T.BoxGeometry(1,1,1)
const std=(name:string,color=0x336699)=>{const m=new T.MeshStandardMaterial({color});m.name=name;return m}
/**
 * The values a node graph holds as `object` draws: per-object uniforms (shared materials read
 * colours and heat from the mesh being drawn) are updated for it first.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const drawnFor=(node:any,object:T.Object3D):unknown[]=>{const out:unknown[]=[];node?.traverse((n:any)=>{if(n.updateType==='object'&&typeof n.update==='function')n.update({object});if('value' in n)out.push(n.value)});return out}
/** True when the drawn colour graph carries `color` directly or in slot 0 of the merged palette. */
const hasDrawnColor=(values:unknown[],color:T.Color)=>values.some(v=>
 v===color||(v instanceof T.Matrix4&&Math.abs(v.elements[0]-color.r)<1e-6&&Math.abs(v.elements[1]-color.g)<1e-6&&Math.abs(v.elements[2]-color.b)<1e-6)
)
afterEach(()=>{params.set(vehicleShading.def.id,3);params.set(paintCanopy.def.id,paintCanopy.def.default)})

describe('showroom vehicle shading',()=>{
 it('reads a tag first, then names, then an authored clear coat',()=>{
  expect(roleOf(setRole(std('Whatever'),'tyre'))).toBe('tyre')
  expect(roleOf(std('Cockpit'))).toBe('glass')
  expect(roleOf(std(''),'Body_Chrome')).toBe('chrome')
  expect(roleOf(std('Tail Lights'))).toBe('lamp')
  expect(roleOf(new T.MeshPhysicalMaterial({clearcoat:1}))).toBe('paint')
  expect(roleOf(std('Accent'))).toBe('trim')
  expect(roleOf(std('Mystery'))).toBe('trim')
 })
 it('keeps canopy glass out of the merged body draw and records what was merged',()=>{
  const root=new T.Group(),paint=setRole(std('Body'),'paint'),accent=setRole(std('Accent'),'accent'),glass=setRole(std('Cockpit'),'glass');glass.userData.separate=true
  root.add(new T.Mesh(box(),paint),new T.Mesh(box(),accent),new T.Mesh(box(),glass))
  mergeStatic(root,true)
  const meshes=root.children as T.Mesh[]
  expect(meshes.length).toBe(2)
  const merged=meshes.find(m=>m.name==='Merged static surfaces')!
  expect(mergedSurfaces.get(merged.material as T.Material)).toEqual([paint,accent])
  expect(meshes.find(m=>m!==merged)!.material).toBe(glass)
 })
 it('preserves vertex colors on a cloth and skin mesh without tinting a nearby plain part',()=>{
  const root=new T.Group(),cloth=std('Linen'),plain=std('Trim')
  cloth.vertexColors=true
  const cape=new T.Mesh(box(),cloth),part=new T.Mesh(box(),plain)
  cape.geometry.setAttribute('color',new T.Float32BufferAttribute(new Float32Array(cape.geometry.attributes.position.count*3).fill(1),3))
  root.add(cape,part)
  const dispose=applyShowroom(root,()=>{})
  try {
   for(const tier of [0,1,2,3,0]){
    params.set(vehicleShading.def.id,tier)
    expect(cape.material.vertexColors).toBe(true)
    expect(part.material.vertexColors).toBe(false)
   }
  } finally {
   dispose()
   cape.geometry.dispose()
   part.geometry.dispose()
   cloth.dispose()
   plain.dispose()
  }
 })
 it('swaps materials by tier, builds each tier once and decorates each tier once',()=>{
  params.set(paintCanopy.def.id,false)
  params.set(vehicleShading.def.id,0)
  const root=new T.Group(),paint=setRole(std('Body'),'paint'),glass=setRole(std('Cockpit'),'glass')
  const body=new T.Mesh(box(),paint),canopy=new T.Mesh(box(),glass),wing=new T.Mesh(box(),new T.MeshBasicMaterial());root.add(body,canopy,wing)
  const decorated:T.Material[][]=[]
  const dispose=applyShowroom(root,r=>{const seen:T.Material[]=[];r.traverse(o=>{if(o instanceof T.Mesh)seen.push(o.material as T.Material)});decorated.push(seen)})
  // Tier 0 is the vehicle exactly as it was built.
  expect(body.material).toBe(paint);expect(canopy.material).toBe(glass);expect(decorated.length).toBe(1)
  params.set(vehicleShading.def.id,1)
  const lit=body.material as T.Material
  expect(lit).toBeInstanceOf(T.MeshStandardNodeMaterial);expect(lit).not.toBeInstanceOf(T.MeshPhysicalNodeMaterial)
  expect((lit as T.MeshStandardNodeMaterial).normalNode).not.toBeNull()
  // A canopy still tagged `glass` stays opaque until the clear coat tier, as before.
  expect((canopy.material as T.Material).transparent).toBe(false)
  params.set(vehicleShading.def.id,2)
  expect(body.material).toBeInstanceOf(T.MeshPhysicalNodeMaterial);expect((canopy.material as T.Material).transparent).toBe(true)
  params.set(vehicleShading.def.id,3)
  const full=body.material
  expect(full).not.toBe(lit);expect(wing.material).toBeInstanceOf(T.MeshBasicMaterial)
  expect(decorated.length).toBe(4)
  // Returning to a tier reuses what was built and does not decorate it again.
  params.set(vehicleShading.def.id,1);expect(body.material).toBe(lit)
  params.set(vehicleShading.def.id,3);expect(body.material).toBe(full)
  params.set(vehicleShading.def.id,0);expect(body.material).toBe(paint)
  expect(decorated.length).toBe(4)
  dispose()
  // After disposal the parameter no longer drives this vehicle.
  params.set(vehicleShading.def.id,2);expect(body.material).toBe(paint)
 })
 it('keeps paint colour live across tiers through the source colour object',()=>{
  params.set(vehicleShading.def.id,3)
  const root=new T.Group(),paint=setRole(std('Body',0xff0000),'paint'),body=new T.Mesh(box(),paint);root.add(body)
  const dispose=applyShowroom(root,()=>{})
  const built=body.material as unknown as T.MeshPhysicalNodeMaterial
  expect(built).not.toBe(paint)
  // The shader reads the source's Color object as the mesh draws, so setColors on the source repaints every tier.
  expect(hasDrawnColor(drawnFor(built.colorNode,body),paint.color)).toBe(true)
  paint.color.set(0x00ff44)
  expect(hasDrawnColor(drawnFor(built.colorNode,body),paint.color)).toBe(true)
  dispose()
 })
 it('keeps a reduced detail model on the already-compiled showroom tier when vehicleShading >= 1 and plain at tier 0 (#151)',()=>{
  params.set(vehicleShading.def.id,3)
  const owner=new T.Group(),root=new T.Group(),paint=setRole(std('Body'),'paint'),body=new T.Mesh(box(),paint)
  root.add(body);owner.add(root)
  let detail:(distance:number,remote:boolean,level:number)=>void=()=>{}
  owner.userData.registerVehicleDetail=(fn:typeof detail)=>{detail=fn;return()=>{}}
  markReducedShowroomDetail(root)
  const dispose=applyShowroom(root,()=>{})
  // Never compiles a separate tier-0 plain pipeline while vehicleShading >= 1.
  expect(body.material).toBeInstanceOf(T.MeshPhysicalNodeMaterial)
  const tier2=body.material
  detail(140,true,3)
  expect(body.material).toBe(tier2)
  detail(8,true,3)
  expect(body.material).toBe(tier2)
  params.set(vehicleShading.def.id,0)
  expect(body.material).toBe(paint)
  dispose()
 })
 it('keeps remote vehicles on the compiled showroom tier without flakes when vehicleShading >= 1, and plain at tier 0 (#151)',()=>{
  params.set(vehicleShading.def.id,3)
  const owner=new T.Group(),root=new T.Group();owner.add(root)
  let detail:(distance:number,remote:boolean,level:number)=>void=()=>{}
  owner.userData.registerVehicleDetail=(fn:typeof detail)=>{detail=fn;return()=>{}}
  const paint=setRole(std('Body'),'paint'),body=new T.Mesh(box(),paint);root.add(body)
  const dispose=applyShowroom(root,()=>{})
  const local=body.material
  expect(showroomFlakesOn(body)).toBe(1)
  // Near and far remote vehicles share the compiled tier-2 look with flakes switched off.
  detail(10,true,2);const near=body.material
  expect(near).toBe(local);expect(near).toBeInstanceOf(T.MeshPhysicalNodeMaterial)
  expect(showroomFlakesOn(body)).toBe(0)
  const {paint:at}=detailDistances(),out=at*(1+DETAIL_HYSTERESIS)
  detail(out*1.01,true,2);expect(body.material).toBe(near);expect(showroomFlakesOn(body)).toBe(0)
  detail(at*1.01,true,2);expect(body.material).toBe(near)
  detail(at*.99,true,2);expect(body.material).toBe(near)
  detail(200,false,2);expect(body.material).toBe(local);expect(showroomFlakesOn(body)).toBe(1)
  // Manual plain tier (vehicleShading === 0) still switches cleanly to plain paint.
  params.set(vehicleShading.def.id,0)
  expect(body.material).toBe(paint)
  dispose()
 })
 it('warms a far vehicle\'s close-up materials on proxies, in turn, so arriving only swaps references',()=>{
  params.set(vehicleShading.def.id,3)
  const make=()=>{
   const owner=new T.Group(),root=new T.Group();owner.add(root);scene.add(owner);owner.position.set(40*++made,3,-7)
   // A far vehicle hides its close-up model and shows a distance model: proxies must not hang from it.
   root.visible=false
   let detail:(distance:number,remote:boolean,level:number)=>void=()=>{}
   owner.userData.registerVehicleDetail=(fn:typeof detail)=>{detail=fn;return()=>{}}
   const paint=setRole(std('Body'),'paint'),body=new T.Mesh(box(),paint);root.add(body)
   const wheels=new T.InstancedMesh(box(),setRole(std('Tyres'),'tyre'),4);wheels.castShadow=true;root.add(wheels)
   let decorated=0
   const dispose=applyShowroom(root,()=>{decorated++})
   const group=()=>scene.children.find(o=>o.name==='Showroom warm'&&o.position.x===owner.position.x)
   const proxies=()=>group()?.children as T.Mesh[]|undefined
   const draw=()=>proxies()?.forEach(p=>(p.onBeforeRender as unknown as ()=>void)())
   return {root,body,wheels,paint,dispose,proxies,group,draw,tick:(d:number,level=2)=>detail(d,true,level),decorations:()=>decorated}
  }
  const scene=new T.Scene();let made=0
  const before={...showroomWarm},a=make(),b=make()
  try {
   // Both far. The first to ask takes the turn; the other waits and builds nothing.
   a.tick(80);b.tick(80)
   expect(a.body.material,'compiled showroom tier while far').toBeInstanceOf(T.MeshPhysicalNodeMaterial)
   expect(a.proxies()?.length).toBe(2);expect(b.proxies()).toBeUndefined()
   const [bodyProxy,wheelProxy]=a.proxies()!,near=bodyProxy.material
   expect(near).toBeInstanceOf(T.MeshPhysicalNodeMaterial);expect(bodyProxy.geometry).toBe(a.body.geometry)
   expect(wheelProxy).toBeInstanceOf(T.InstancedMesh)
   expect(wheelProxy.castShadow).toBe(true);expect(bodyProxy.castShadow).toBe(false)
   expect(bodyProxy.frustumCulled).toBe(false)
   // In the scene at the vehicle's position, not under the hidden model, and far too small to see.
   expect(a.group()!.parent).toBe(scene);expect(a.group()!.position.toArray()).toEqual([40,3,-7]);expect(a.group()!.scale.x).toBeLessThan(.01)
   expect(a.root.children).toHaveLength(2)
   // Updates without a draw (the world behind the lobby) do not count.
   a.tick(80);a.tick(80);expect(a.proxies()?.length).toBe(2)
   for(let i=0;i<3;i++){a.draw();a.tick(80);b.tick(80)}
   expect(a.proxies(),'proxies gone after three drawn frames').toBeUndefined()
   expect(showroomWarm.warmed-before.warmed).toBe(1)
   // Now the second vehicle has the turn.
   b.tick(80);expect(b.proxies()?.length).toBe(2)
   // Arriving: the mesh takes the very material that was warmed, and nothing new is built or decorated.
   const decorations=a.decorations()
   a.tick(20);expect(a.body.material).toBe(near);expect(a.wheels.material).toBe(wheelProxy.material);expect(a.decorations()).toBe(decorations)
   a.tick(80);a.tick(80);expect(a.proxies(),'no second warm at the same tier and level').toBeUndefined()
   // A graphics level change replaces every pipeline: warm again, reusing the same materials.
   for(let i=0;i<3;i++){b.draw();b.tick(80)}
   a.tick(80,1);expect(a.proxies()?.[0].material).toBe(near)
   // Coming close mid-warm cancels it; a vehicle that is never drawn gives up its turn.
   const cancelledBeforeArrival=showroomWarm.cancelled
   a.tick(10,1);expect(a.proxies()).toBeUndefined();expect(showroomWarm.cancelled-cancelledBeforeArrival).toBe(1)
   b.tick(80,1);for(let i=0;i<200;i++)b.tick(80,1)
   expect(b.proxies()).toBeUndefined();expect(showroomWarm.abandoned-before.abandoned).toBe(1)
  } finally { a.dispose();b.dispose() }
  expect(showroomWarm.proxies-before.proxies,'no proxy left in a scene').toBe(0)
  expect(scene.children.filter(o=>o.name==='Showroom warm')).toHaveLength(0)
  // A model that is in no scene cannot be drawn, so it does not hold the turn.
  const loose=new T.Group(),lone=new T.Group();loose.add(lone);lone.add(new T.Mesh(box(),setRole(std('Body'),'paint')))
  let tick:(distance:number,remote:boolean,level:number)=>void=()=>{}
  loose.userData.registerVehicleDetail=(fn:typeof tick)=>{tick=fn;return()=>{}}
  const drop=applyShowroom(lone,()=>{});tick(80,true,2);tick(80,true,2)
  expect(showroomWarm.proxies-before.proxies).toBe(0);drop()
 })
 it('reuses only observed covered draws and warms again after a quality change',()=>{
  params.set(vehicleShading.def.id, 2)
  const scene = new T.Scene(), camera = new T.PerspectiveCamera()
  const owner = new T.Group(), root = new T.Group()
  scene.add(owner); owner.add(root)
  let tick: (distance: number, remote: boolean, level: number) => void = () => {}
  owner.userData.registerVehicleDetail = (fn: typeof tick) => { tick = fn; return () => {} }
  const body = new T.Mesh(box(), setRole(std('Body'), 'paint'))
  const trim = new T.Mesh(box(), setRole(std('Trim'), 'trim'))
  root.add(body, trim)
  const dispose = applyShowroom(root, () => {})
  const proxies = () => scene.children.find(o => o.name === 'Showroom warm')?.children
  try {
   const level = graphicsLevel.value
   tick(8, true, level)
   const coveredMaterial = body.material, previous = body.onAfterRender
   drawCoveredShowroom(root, scene, camera, () => {
    const renderer = {} as Parameters<typeof body.onAfterRender>[0]
    const group = {} as Parameters<typeof body.onAfterRender>[5]
    body.onAfterRender(renderer, scene, camera, body.geometry, body.material, group)
   })
   expect(body.onAfterRender).toBe(previous)
   tick(80, true, level)
   expect(proxies()?.map(proxy => (proxy as T.Mesh).geometry)).toEqual([trim.geometry])

   tick(8, true, level)
   expect(body.material).toBe(coveredMaterial)
   tick(80, true, level === 2 ? 1 : 2)
   // A real graphics level change changes the applied quality even if this material stays shared.
   expect(proxies()?.map(proxy => (proxy as T.Mesh).geometry)).toContain(body.geometry)
  } finally { dispose() }
 })
 it('fresh bots reuse real draws with matching vertex and shadow layouts while a source still owns them',()=>{
  params.set(vehicleShading.def.id, 2)
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(), decorate = () => {}
  const make = (geometry = box(), cast = false, receive = false, instanceCount?: number) => {
   const owner = new T.Group(), root = new T.Group()
   scene.add(owner); owner.add(root)
   let tick: (distance: number, remote: boolean, level: number) => void = () => {}
   owner.userData.registerVehicleDetail = (fn: typeof tick) => { tick = fn; return () => {} }
   const paint = setRole(std('Body'), 'paint')
   const body = instanceCount === undefined ? new T.Mesh(geometry, paint) : new T.InstancedMesh(geometry, paint, instanceCount)
   body.castShadow = cast; body.receiveShadow = receive; root.add(body)
   const dispose = applyShowroom(root, decorate)
   return { root, body, far: () => tick(80, true, graphicsLevel.value), dispose: () => { dispose(); owner.removeFromParent() } }
  }
  const first = make(), second = make()
  const submit = (model: typeof first) => drawCoveredShowroom(model.root, scene, camera, () => {
   const mesh = model.body
   mesh.onAfterRender({} as Parameters<typeof mesh.onAfterRender>[0], scene, camera, mesh.geometry, mesh.material,
    {} as Parameters<typeof mesh.onAfterRender>[5])
  })
  const requiresWarm = (geometry = box(), cast = false, receive = false, instanceCount?: number) => {
   const live = make(geometry, cast, receive, instanceCount)
   try {
    live.far()
    return scene.children.some(o => o.name === 'Showroom warm')
   } finally { live.dispose() }
  }
  try {
   expect(second.body.geometry).not.toBe(first.body.geometry)
   expect(second.body.material).toBe(first.body.material)
   submit(first); submit(second)
   expect(requiresWarm()).toBe(false)
   const indexed32 = box()
   indexed32.setIndex(new T.Uint32BufferAttribute(indexed32.index!.array, 1))
   expect(requiresWarm(indexed32)).toBe(true)
   const packed = box()
   packed.setAttribute('uv', new T.Uint16BufferAttribute(packed.attributes.uv.array, 2, true))
   expect(requiresWarm(packed)).toBe(true)
   expect(requiresWarm(box(), true)).toBe(true)
   expect(requiresWarm(box(), false, true)).toBe(true)
   const wheels = make(box(), false, false, 4)
   try {
    submit(wheels)
    expect(requiresWarm(box(), false, false, 4)).toBe(false)
    // Three's instance uniform array length enters the shader.
    expect(requiresWarm(box(), false, false, 6)).toBe(true)
   } finally { wheels.dispose() }
   first.dispose()
   expect(requiresWarm()).toBe(false)
   second.body.geometry.dispose()
   expect(requiresWarm()).toBe(true)
  } finally { second.dispose() }
 })
 it('keeps reduced showroom material selection without building a separate approach proxy',()=>{
  params.set(vehicleShading.def.id, 2)
  const scene = new T.Scene(), owner = new T.Group(), root = new T.Group()
  scene.add(owner); owner.add(root)
  markReducedShowroomDetail(root)
  let tick: (distance: number, remote: boolean, level: number) => void = () => {}
  owner.userData.registerVehicleDetail = (fn: typeof tick) => { tick = fn; return () => {} }
  const paint = setRole(std('Body'), 'paint'), body = new T.Mesh(box(), paint)
  root.add(body)
  const dispose = applyShowroom(root, () => {})
  try {
   tick(80, true, 2)
   expect(body.material).toBeInstanceOf(T.MeshPhysicalNodeMaterial)
   expect(scene.children.some(o => o.name === 'Showroom warm')).toBe(false)
   tick(8, true, 2)
   expect(body.material).toBeInstanceOf(T.MeshPhysicalNodeMaterial)
   params.set(vehicleShading.def.id, 0)
   expect(body.material).toBe(paint)
  } finally { dispose() }
 })
 it('gives a new set the sky map as it is built, so first use does not ask for a recompile',()=>{
  params.set(vehicleShading.def.id,2)
  const scene=new T.Scene(),sky=new T.Texture();scene.environment=sky
  const root=new T.Group();scene.add(root)
  const body=new T.Mesh(box(),setRole(std('Body'),'paint'));root.add(body)
  const dispose=applyShowroom(root,()=>{})
  const material=body.material as T.MeshStandardMaterial
  expect(material.envMap).toBe(sky);expect(material.version).toBe(0)
  dispose()
 })
 it('draws real adjacent showroom materials under cover and restores the current look',()=>{
  params.set(vehicleShading.def.id, 1)
  const scene = new T.Scene(), sky = new T.Texture(), root = new T.Group()
  scene.environment = sky
  scene.add(root)
  const paint = setRole(std('Body', 0x123456), 'paint')
  const body = new T.Mesh(box(), paint)
  body.castShadow = true
  body.receiveShadow = true
  root.add(body)
  const dispose = applyShowroom(root, () => {})
  const standard = body.material
  let clearcoat: T.MeshPhysicalNodeMaterial | undefined
  const failure = new Error('covered draw failed')
  try {
   expect(() => drawCoveredShowroomVariant(scene, 2, () => {
    expect(body.material).toBeInstanceOf(T.MeshPhysicalNodeMaterial)
    clearcoat = body.material as unknown as T.MeshPhysicalNodeMaterial
    expect(clearcoat.envMap).toBe(sky)
    expect(hasDrawnColor(drawnFor(clearcoat.colorNode, body), paint.color)).toBe(true)
    expect(body.castShadow && body.receiveShadow).toBe(true)
    expect(vehicleShading.value).toBe(1)
    throw failure
   })).toThrow(failure)
   expect(body.material).toBe(standard)

   params.set(vehicleShading.def.id, 2)
   expect(body.material).toBe(clearcoat)
   drawCoveredShowroomVariant(root, 1, () => {
    expect(body.material).toBe(standard)
    expect(vehicleShading.value).toBe(2)
   })
   expect(body.material).toBe(clearcoat)
  } finally {
   dispose()
   sky.dispose()
  }
 })
 it('keeps emission a skin added to a merged material, at every tier',()=>{
  params.set(vehicleShading.def.id,0)
  const root=new T.Group();root.add(new T.Mesh(box(),std('Body')),new T.Mesh(box(),std('Chrome')))
  mergeStatic(root,true)
  const mesh=root.children[0] as T.Mesh,merged=mesh.material as T.MeshStandardNodeMaterial
  // As the Mira stators do: add a glow to the merged material after merging.
  const glow=uniform(new T.Color(1,0,0)),base=merged.emissiveNode!
  merged.emissiveNode=(base as unknown as {add(n:unknown):typeof base}).add(glow)
  // A decorator that wraps emission in place, as the night and lava passes do.
  const dispose=applyShowroom(root,r=>r.traverse(o=>{if(o instanceof T.Mesh){const m=o.material as T.MeshStandardNodeMaterial;m.emissiveNode=(m.emissiveNode as unknown as {mul(n:number):typeof base}).mul(1)}}))
  const has=(m:T.MeshStandardNodeMaterial)=>{let found=false;m.emissiveNode!.traverse(n=>{if(n===glow)found=true});return found}
  for(const tier of [1,2,3]){params.set(vehicleShading.def.id,tier);expect(mesh.material).not.toBe(merged);expect(has(mesh.material as T.MeshStandardNodeMaterial)).toBe(true)}
  dispose()
 })
 it('drives scale depth, seams, seam width, size, flakes and the lacquer from live sliders without rebuilding materials',()=>{
  params.set(vehicleShading.def.id,3)
  const root=new T.Group(),body=new T.Mesh(box(),setRole(std('Body'),'paint'));root.add(body)
  const dispose=applyShowroom(root,()=>{})
  const built=body.material as unknown as T.MeshPhysicalNodeMaterial
  const values=()=>{const seen=new Set<number>();for(const node of [built.normalNode!,built.colorNode!,built.aoNode!,built.clearcoatNormalNode!])node.traverse(n=>{const v=(n as unknown as {value?:unknown}).value;if(typeof v==='number')seen.add(v)});return seen}
  for(const [param,value] of [[paintScaleDepth,1.37],[paintSeams,.93],[paintScaleSize,2.61],[paintFlakes,1.83],[paintSeamWidth,.135],[paintCoatTexture,.21]] as const){
   expect(values().has(value)).toBe(false)
   params.set(param.def.id,value)
   expect(values().has(value)).toBe(true)
   params.set(param.def.id,param.def.default)
  }
  expect(body.material).toBe(built)
  dispose()
 })
 it('gives a paint surface the same finish merged into a body draw as drawn alone',()=>{
  // The bug: a part that merges into the body's one draw (or one drawn apart, like a moving
  // fender) wears a different cell size, relief or lacquer than the panel next to it. The
  // merged palette and the single surface read the role's look through separate tables.
  params.set(vehicleShading.def.id,3)
  const alone=new T.Group(),single=new T.Mesh(box(),setRole(std('Body'),'paint'));alone.add(single)
  const offAlone=applyShowroom(alone,()=>{})
  const body=new T.Group();body.add(new T.Mesh(box(),setRole(std('Body'),'paint')),new T.Mesh(box(),setRole(std('Stripe'),'accent')))
  mergeStatic(body,true)
  const offBody=applyShowroom(body,()=>{})
  try {
   const one=single.material as unknown as T.MeshPhysicalNodeMaterial,merged=(body.children[0] as T.Mesh).material as unknown as T.MeshPhysicalNodeMaterial
   const of=<V,>(node:unknown,object:T.Object3D,type:new(...a:never[])=>V)=>drawnFor(node,object).filter((v):v is V=>v instanceof type)
   const slot0=(m:T.Matrix4)=>m.elements.slice(0,4)
   const close=(a:number[],b:number[])=>a.every((x,i)=>Math.abs(x-b[i])<1e-6)
   const mergedNode=body.children[0] as T.Mesh
   // Both single and merged opaque paint parts share the merged palette shader; slot 0 must match.
   drawnFor(one.colorNode,single)
   const oneEtch=of(one.normalNode,single,T.Matrix4).map(slot0).find(v=>v[0]>0&&Math.abs(v[0]*v[1]-1)<1e-6)!
   const oneRough=of(one.roughnessNode,single,T.Matrix4)[0].elements[3]
   const oneCoat=of(one.clearcoatRoughnessNode,single,T.Matrix4)[0].elements.slice(0,2)
   expect(oneEtch[0]).toBeGreaterThan(0)
   drawnFor(merged.colorNode,mergedNode)
   expect(of(merged.normalNode,mergedNode,T.Matrix4).some(m=>close(slot0(m).slice(0,3),oneEtch.slice(0,3)))).toBe(true)
   expect(of(merged.roughnessNode,mergedNode,T.Matrix4).some(m=>Math.abs(slot0(m)[3]-oneRough)<1e-6)).toBe(true)
   expect(of(merged.clearcoatRoughnessNode,mergedNode,T.Matrix4).some(m=>close([slot0(m)[0],slot0(m)[1]],oneCoat))).toBe(true)
  } finally { offAlone();offBody() }
 })
 it('gives every vehicle the same canopy, glow and frame from a role tag alone',()=>{
  params.set(vehicleShading.def.id,3)
  const owner=new T.Group(),root=new T.Group();owner.add(root)
  const accent=new T.Color(0x000040);owner.userData.vehicleColors={accent}
  const canopy=new T.Mesh(box(),setRole(std('Whatever'),'canopy')),nozzle=new T.Mesh(box(),setRole(std('Nozzle'),'glow')),arm=new T.Mesh(box(),setRole(std('Arm',0x222222),'frame')),fin=new T.Mesh(box(),setRole(std('Fin'),'paint'))
  ;(fin.material as T.MeshStandardMaterial).flatShading=true
  root.add(canopy,nozzle,arm,fin)
  const dispose=applyShowroom(root,()=>{})
  // Canopy and glow take the owner vehicle's live accent colour, not a colour the vehicle authored.
  const uses=(mesh:T.Mesh,value:unknown)=>drawnFor((mesh.material as T.MeshBasicNodeMaterial).colorNode,mesh).includes(value)
  expect(uses(canopy,accent)).toBe(true);expect(uses(nozzle,accent)).toBe(true)
  expect((nozzle.material as T.Material).blending).toBe(T.AdditiveBlending);expect((nozzle.material as T.Material).depthWrite).toBe(false)
  expect(arm.material).toBeInstanceOf(T.MeshStandardNodeMaterial)
  expect(arm.material).not.toBeInstanceOf(T.MeshPhysicalNodeMaterial)
  expect(fin.material).toBeInstanceOf(T.MeshPhysicalNodeMaterial)
  expect((fin.material as T.Material as T.MeshStandardMaterial).flatShading).toBe(true)
  dispose()
 })
 it('picks detail levels at the current level\'s distances, with slack on the way back in',()=>{
  // Distances from the registry (mergeStatic.ts detailDistances), never pinned: the owner tunes them.
  const d=detailDistances(),k=1+DETAIL_HYSTERESIS
  expect(detailLevel(d.far*10,false)).toBe(0)
  // Arriving from far away: inside each distance it is at that detail.
  expect([detailLevel(d.near*.99,true,2),detailLevel(d.near*1.01,true,2),detailLevel(d.far*.99,true,2),detailLevel(d.far*1.01,true,2)]).toEqual([0,1,1,2])
  // Going out: not before the slack, and once past it.
  expect(detailLevel(d.near*(k-.01),true,0)).toBe(0);expect(detailLevel(d.near*(k+.01),true,0)).toBe(1)
  expect(detailLevel(d.far*(k-.01),true,1)).toBe(1);expect(detailLevel(d.far*(k+.01),true,1)).toBe(2)
  // Paint steps down before the shape, slack included: never both in the same frame.
  expect(d.paint*k).toBeLessThan(d.near)
  expect(paintFar(d.near*.99,true,false)).toBe(true)
  expect(paintFar(d.paint*(k-.01),true,false)).toBe(false);expect(paintFar(d.paint*(k+.01),true,false)).toBe(true)
  expect(paintFar(d.paint*1.01,true,true)).toBe(true);expect(paintFar(d.paint*.99,true,true)).toBe(false)
  expect(paintFar(1e6,false,true)).toBe(false)
 })
 it('never brings other vehicles\' full detail nearer as the quality level rises',()=>{
  let last=0
  for(let level=0;level<=5;level++){
   const near=Number(presetCell(vehicleDetailNear.def.id,level as QualityLevel)??vehicleDetailNear.def.default)
   expect(near).toBeGreaterThanOrEqual(last);last=near
  }
 })
 it('uses the force field by default, retains the glass toggle and respects the plain tier',()=>{
  params.set(vehicleShading.def.id,2)
  const root=new T.Group(),canopy=new T.Mesh(box(),setRole(std('Cockpit'),'glass'));root.add(canopy)
  const dispose=applyShowroom(root,()=>{})
  const field=canopy.material as T.Material
  expect(field).toBeInstanceOf(T.MeshBasicNodeMaterial);expect(field.side).toBe(T.DoubleSide);expect(field.depthWrite).toBe(false)
  params.set(paintCanopy.def.id,false)
  expect(canopy.material).toBeInstanceOf(T.MeshPhysicalNodeMaterial)
  params.set(paintCanopy.def.id,true)
  expect(canopy.material).toBeInstanceOf(T.MeshBasicNodeMaterial)
  params.set(vehicleShading.def.id,0)
  // The plain tier's own faint canopy, not the force field: an unlit node material, so it can fade with the water (issue 501).
  const plain=canopy.material as unknown as T.MeshBasicNodeMaterial
  expect(plain).toBeInstanceOf(T.MeshBasicNodeMaterial);expect(plain).not.toBe(field)
  expect(plain.transparent).toBe(true);expect(plain.opacity).toBeLessThan(.1);expect(plain.depthWrite).toBe(false)
  params.set(paintCanopy.def.id,false)
  expect(canopy.material).toBeInstanceOf(T.MeshStandardMaterial)
  params.set(paintCanopy.def.id,true)
  expect(canopy.material).toBe(plain)
  dispose()
 })

 it('pools plain force-field canopies at tier 0 across vehicles while preserving each vehicle accent (#408)',()=>{
  params.set(vehicleShading.def.id,0)
  params.set(paintCanopy.def.id,true)
  const make=(accentHex:number)=>{
   const owner=new T.Group(),root=new T.Group();owner.add(root)
   const accent=new T.Color(accentHex)
   owner.userData.vehicleColors={accent}
   const canopy=new T.Mesh(box(),setRole(std('Cockpit',0x336699),'canopy'));root.add(canopy)
   return {canopy,accent,dispose:applyShowroom(root,()=>{})}
  }
  const beforeAlive=showroomShare.alive,beforeUsers=showroomShare.users
  const a=make(0xff0044),b=make(0x00ccff)
  try{
   expect(b.canopy.material).toBe(a.canopy.material)
   const mat=a.canopy.material as unknown as T.MeshBasicNodeMaterial
   expect(mat).toBeInstanceOf(T.MeshBasicNodeMaterial)
   expect(mat.forceSinglePass).toBe(true)
   expect(mat.userData.sharedShowroom).toBe(true)
   expect(drawnFor(mat.colorNode,a.canopy)).toContain(a.accent)
   expect(drawnFor(mat.colorNode,b.canopy)).toContain(b.accent)
  }finally{
   a.dispose();b.dispose()
  }
  expect(showroomShare.alive).toBe(beforeAlive)
  expect(showroomShare.users).toBe(beforeUsers)
 })

 it('guesses tracks from names, ahead of tyres',()=>{
  expect(roleOf(std('Tread'))).toBe('track')
  expect(roleOf(std(''),'Left track')).toBe('track')
  expect(roleOf(std('Rubber belt'))).toBe('track')
  expect(roleOf(std('Rubber'))).toBe('tyre')
  expect(roleOf(setRole(std('Whatever'),'track'))).toBe('track')
 })
 it('shades track lugs from tier 1 up and leaves tier 0 alone',()=>{
  params.set(vehicleShading.def.id,0)
  const root=new T.Group(),rubber=setRole(std('Belt',0x161616),'track'),mesh=new T.Mesh(new T.PlaneGeometry(.6,4),rubber);root.add(mesh)
  const dispose=applyShowroom(root,()=>{})
  expect(mesh.material).toBe(rubber)
  for(const tier of [1,2,3]){
   params.set(vehicleShading.def.id,tier)
   const m=mesh.material as unknown as T.MeshStandardNodeMaterial
   expect(m).not.toBe(rubber);expect(m.normalNode).not.toBeNull()
   expect(m.userData.instancedScroll).toBe(false)
  }
  dispose()
 })
 it('reads the scroll per object, so treads at different speeds share one material',()=>{
  params.set(vehicleShading.def.id,1)
  const root=new T.Group(),rubber=setRole(std('Belt'),'track'),geometry=new T.PlaneGeometry(.6,4)
  const left=new T.Mesh(geometry,rubber),right=new T.Mesh(geometry,rubber);root.add(left,right)
  const dispose=applyShowroom(root,()=>{})
  expect(left.material).toBe(right.material)
  const node=(left.material as T.Material).userData.trackScrollNode as {value:number,update(frame:unknown):void}
  left.userData.trackScroll=1.25;right.userData.trackScroll=-7.3
  node.update({object:left});expect(node.value).toBeCloseTo(wrapTrackScroll(1.25),6)
  node.update({object:right});expect(node.value).toBeCloseTo(wrapTrackScroll(-7.3),6)
  // Wrapped to one lug pitch, which leaves the pattern exactly where it was.
  expect(node.value).toBeGreaterThanOrEqual(0);expect(node.value).toBeLessThan(TRACK_LUGS.pitch)
  expect(wrapTrackScroll(1e6+.05)).toBeCloseTo((1e6+.05)%TRACK_LUGS.pitch,6)
  delete right.userData.trackScroll;node.update({object:right});expect(node.value).toBe(0)
  dispose()
 })
 it('reads the scroll per instance when the geometry carries it or the material asks',()=>{
  params.set(vehicleShading.def.id,1)
  const root=new T.Group(),rubber=setRole(std('Belt'),'track')
  const geometry=new T.PlaneGeometry(.6,4);geometry.setAttribute('trackScroll',new T.InstancedBufferAttribute(new Float32Array(6),1))
  const six=new T.InstancedMesh(geometry,rubber,6),one=new T.Mesh(new T.PlaneGeometry(.6,4),rubber);root.add(six,one)
  const asked=setRole(std('Belt'),'track');asked.userData.instancedScroll=true
  const flagged=new T.InstancedMesh(new T.PlaneGeometry(.6,4),asked,6);root.add(flagged)
  const dispose=applyShowroom(root,()=>{})
  const a=six.material as T.Material,b=one.material as T.Material,c=flagged.material as T.Material
  // The same source gets one material per way of scrolling.
  expect(a).not.toBe(b)
  expect(a.userData.instancedScroll).toBe(true);expect(b.userData.instancedScroll).toBe(false);expect(c.userData.instancedScroll).toBe(true)
  // The instanced path reads the attribute, not a per-object uniform.
  let reads='';(a.userData.trackScrollNode as {traverse(f:(n:{_attributeName?:string})=>void):void}).traverse(n=>{if(n._attributeName)reads=n._attributeName})
  expect(reads).toBe('trackScroll');expect(a.userData.trackScrollNode.isUniformNode).toBeFalsy()
  expect(b.userData.trackScrollNode.isUniformNode).toBe(true)
  dispose()
 })
 // A bot arriving with its own copies of its kind's materials paid for every node build again
 // (31 to 75 ms at High on a fast Mac). Alike vehicles now draw the same materials.
 // One named decoration for the test vehicles: sharing is keyed by the decoration's id.
 const lavaOnly=Object.assign((r:T.Object3D)=>{addLavaGlow(r)},{decorationId:'test-lava'})
 const vehicle=(paintHex:number,accentHex:number)=>{
  const owner=new T.Group(),root=new T.Group();owner.add(root)
  const accent=new T.Color(accentHex);owner.userData.vehicleColors={accent};owner.userData.vehicleHeat=createLiquidState()
  const paint=setRole(std('Body',paintHex),'paint'),body=new T.Mesh(box(),paint),canopy=new T.Mesh(box(),setRole(std('Cockpit'),'canopy'))
  root.add(body,canopy)
  const dispose=applyShowroom(root,lavaOnly)
  return {owner,root,paint,accent,body,canopy,dispose}
 }
 it('shares materials between alike vehicles, each drawing its own paint and accent',()=>{
  params.set(vehicleShading.def.id,2)
  const reused=showroomShare.reused,a=vehicle(0xff0000,0x00ff00),b=vehicle(0x0000ff,0xffff00)
  expect(b.body.material).toBe(a.body.material);expect(b.canopy.material).toBe(a.canopy.material)
  expect(showroomShare.reused).toBeGreaterThan(reused)
  const colour=(mesh:T.Mesh)=>drawnFor((mesh.material as T.MeshStandardNodeMaterial).colorNode,mesh)
  expect(hasDrawnColor(colour(a.body),a.paint.color)).toBe(true);expect(hasDrawnColor(colour(b.body),b.paint.color)).toBe(true);expect(hasDrawnColor(colour(b.body),a.paint.color)).toBe(false)
  expect(colour(a.canopy)).toContain(a.accent);expect(colour(b.canopy)).toContain(b.accent)
  // setColors writes the source in place: the next draw shows it.
  b.paint.color.set(0x123456);expect(hasDrawnColor(colour(b.body),b.paint.color)).toBe(true)
  a.dispose();b.dispose()
 })
 it('keeps the warmed canopy version when a detached model borrows it and enters the same scene',()=>{
  const scene = new T.Scene(), sky = new T.Texture()
  scene.environment = sky
  params.set(vehicleShading.def.id, 1)
  const active = vehicle(0xff0000, 0x00ff00)
  const gloss: number = paintGloss.value
  const refreshGloss = gloss === 0 ? .5 : 0
  let parked: ReturnType<typeof vehicle> | undefined
  try {
   scene.add(active.owner)
   params.set(paintGloss.def.id, refreshGloss)
   const canopy = active.canopy.material as unknown as T.MeshBasicMaterial
   const version = canopy.version
   expect(canopy.envMap).toBe(sky)

   parked = vehicle(0x0000ff, 0xffff00)
   expect(parked.canopy.material).toBe(canopy)
   expect(canopy.envMap).toBe(sky)
   scene.add(parked.owner)
   params.set(paintGloss.def.id, gloss)
   expect(canopy.envMap).toBe(sky)
   expect(canopy.version).toBe(version)

   scene.environment = null
   params.set(paintGloss.def.id, refreshGloss)
   expect(canopy.envMap).toBeNull()
   expect(canopy.version).toBe(version + 1)
  } finally {
   parked?.dispose()
   active.dispose()
   sky.dispose()
   params.set(paintGloss.def.id, gloss)
  }
 })
 it('syncShowroomEnvironment binds scene.environment onto pre-attached canopies before first draw (#151)', () => {
  const scene = new T.Scene(), sky = new T.Texture()
  params.set(vehicleShading.def.id, 2)
  const active = vehicle(0xff0000, 0x00ff00)
  let second: ReturnType<typeof vehicle> | undefined
  try {
   scene.add(active.owner)
   const canopy = active.canopy.material as unknown as T.MeshBasicMaterial
   expect(canopy.userData.rideFadeInline).toBe(true)
   expect(canopy.envMap).toBeNull()

   // Simulates SkyEnvironmentMap.discover() binding scene.environment before the first covered draw.
   scene.environment = sky
   syncShowroomEnvironment()
   expect(canopy.envMap).toBe(sky)
   const versionAfterSync = canopy.version

   // A second vehicle entering the same scene later reuses the exact canopy version with zero recompile.
   second = vehicle(0x0000ff, 0xffff00)
   scene.add(second.owner)
   expect(second.canopy.material).toBe(canopy)
   expect(canopy.envMap).toBe(sky)
   expect(canopy.version).toBe(versionAfterSync)
  } finally {
   second?.dispose()
   active.dispose()
   sky.dispose()
  }
 })
 it('never disposes a shared material while another vehicle draws it, and frees it after the last',()=>{
  params.set(vehicleShading.def.id,2)
  const a=vehicle(0xff0000,0x00ff00),b=vehicle(0x0000ff,0xffff00),shared=b.body.material as T.Material
  let disposed=0;shared.addEventListener('dispose',()=>disposed++)
  // The owner disposes whatever is still attached after the showroom lets go (as every vehicle class does).
  const release=(v:ReturnType<typeof vehicle>)=>{v.dispose();v.root.traverse(o=>{if(o instanceof T.Mesh)(o.material as T.Material).dispose()})}
  const users=showroomShare.users
  release(a)
  expect(showroomShare.users).toBeLessThan(users)
  expect(disposed).toBe(0);expect(b.body.material).toBe(shared)
  expect(a.body.material).not.toBe(shared)
  release(b)
  expect(disposed).toBe(1)
 })
 it('paints a later clone of a vehicle mesh (the lab\'s stress copies) in that vehicle\'s colours',()=>{
  params.set(vehicleShading.def.id,2)
  const a=vehicle(0xff0000,0x00ff00),b=vehicle(0x0000ff,0xffff00),copy=b.root.clone(true),body=copy.children[0] as T.Mesh
  expect(body.material).toBe(a.body.material)
  expect(hasDrawnColor(drawnFor((body.material as T.MeshStandardNodeMaterial).colorNode,body),b.paint.color)).toBe(true)
  a.dispose();b.dispose()
 })
 it('glows in lava only on the vehicle that is in it, though the material is shared',()=>{
  params.set(vehicleShading.def.id,2)
  const a=vehicle(0xff0000,0x00ff00),b=vehicle(0xff0000,0x00ff00)
  expect(b.body.material).toBe(a.body.material)
  ;(a.owner.userData.vehicleHeat as ReturnType<typeof createLiquidState>).heat=.8
  const emission=(mesh:T.Mesh)=>drawnFor((mesh.material as T.MeshStandardNodeMaterial).emissiveNode,mesh)
  expect(emission(a.body)).toContain(.8);expect(emission(b.body)).not.toContain(.8)
  a.dispose();b.dispose()
 })
 it('works out a shared material\'s heat plane only for a hot vehicle, once per frame',()=>{
  // The plane runs for every mesh in every pass; a cold vehicle must cost nothing there.
  params.set(vehicleShading.def.id,2)
  const a=vehicle(0xff0000,0x00ff00),b=vehicle(0xff0000,0x00ff00),m=b.body.material as unknown as T.MeshStandardNodeMaterial
  expect(m).toBe(a.body.material)
  let walks=0;const proto=T.Object3D.prototype,gq=proto.getWorldQuaternion
  proto.getWorldQuaternion=function(this:T.Object3D,q:T.Quaternion){walks++;return gq.call(this,q)}
  try{
   // eslint-disable-next-line @typescript-eslint/no-explicit-any
   const draw=(mesh:T.Mesh,frameId:number)=>m.emissiveNode!.traverse((n:any)=>{if(n.isUniformNode&&n.updateType==='object')n.update({object:mesh,frameId})})
   for(let f=0;f<3;f++){draw(a.body,f);draw(b.body,f);draw(a.canopy,f)}
   expect(walks).toBe(0)
   ;(a.owner.userData.vehicleHeat as ReturnType<typeof createLiquidState>).heat=.5
   draw(a.body,10);draw(a.body,10);draw(b.body,10)
   expect(walks).toBe(1)
   draw(a.body,11);expect(walks).toBe(2)
  }finally{proto.getWorldQuaternion=gq}
  a.dispose();b.dispose()
 })
 it('leaves a vehicle\'s own plain materials with no per-object uniforms from the lava glow, and heat still on that vehicle',()=>{
  // Per-object uniforms on every mesh cost each its own binding: a jet's first frame at Low
  // stalled for half a second. Only shared materials read heat per object.
  params.set(vehicleShading.def.id,0)
  const a=vehicle(0xff0000,0x00ff00),b=vehicle(0xff0000,0x00ff00)
  expect(b.body.material).not.toBe(a.body.material)
  // Uniforms with a callback run for each object drawn (not the group node every plain uniform sits in).
  const perObject=(m:T.Material)=>{let n=0;(m as T.MeshStandardNodeMaterial).emissiveNode?.traverse((x:unknown)=>{const u=x as {isUniformNode?:boolean;updateType?:string};if(u.isUniformNode&&u.updateType==='object')n++});return n}
  expect(perObject(a.body.material as T.Material)).toBe(0)
  ;(a.owner.userData.vehicleHeat as ReturnType<typeof createLiquidState>).heat=.8
  // The heat uniform is updated once per frame, from this vehicle: run that update and read it.
  const perRender=(m:T.Material)=>{const v:unknown[]=[];(m as T.MeshStandardNodeMaterial).emissiveNode?.traverse((x:unknown)=>{const u=x as {isUniformNode?:boolean;updateType?:string;update?:(f:unknown)=>void;value?:unknown};if(u.isUniformNode&&u.updateType==='render'&&typeof u.update==='function'){u.update({});v.push(u.value)}});return v}
  expect(perRender(a.body.material as T.Material)).toContain(.8);expect(perRender(b.body.material as T.Material)).not.toContain(.8)
  a.dispose();b.dispose()
 })
 it('shares a glow between craft at different throttles (its intensity is not part of it)',()=>{
  params.set(vehicleShading.def.id,2)
  const craft=(intensity:number)=>{const owner=new T.Group(),root=new T.Group();owner.add(root);owner.userData.vehicleColors={accent:new T.Color(0x00ffcc)}
   const glow=setRole(std('Port'),'glow');glow.emissiveIntensity=intensity;const port=new T.Mesh(box(),glow);root.add(port);return {port,dispose:applyShowroom(root,lavaOnly)}}
  const a=craft(.2),b=craft(1.7)
  expect(b.port.material).toBe(a.port.material)
  a.dispose();b.dispose()
 })
 it('does not share between decorators that are not the same named decoration',()=>{
  params.set(vehicleShading.def.id,2)
  const make=(decorate:(r:T.Object3D)=>void)=>{const root=new T.Group(),body=new T.Mesh(box(),setRole(std('Body'),'paint'));root.add(body);return {body,dispose:applyShowroom(root,decorate)}}
  const a=make(()=>{}),b=make(()=>{})
  expect(b.body.material).not.toBe(a.body.material)
  a.dispose();b.dispose()
 })
 it('rebuilds both vehicles\' canopies when the canopy setting changes with both alive, each in its own accent',()=>{
  params.set(vehicleShading.def.id,2)
  const a=vehicle(0xff0000,0x00ff00),b=vehicle(0x0000ff,0xffff00)
  const before=a.canopy.material as T.Material,users=showroomShare.users
  expect(b.canopy.material).toBe(before)
  let disposed=0;before.addEventListener('dispose',()=>disposed++)
  params.set(paintCanopy.def.id,!paintCanopy.value)
  const after=a.canopy.material as T.Material
  expect(b.canopy.material).toBe(after);expect(after).not.toBe(before)
  expect(disposed).toBe(1)
  const colours=(mesh:T.Mesh)=>drawnFor((mesh.material as T.MeshBasicNodeMaterial).colorNode,mesh)
  expect(colours(a.canopy)).toContain(a.accent);expect(colours(b.canopy)).toContain(b.accent)
  params.set(paintCanopy.def.id,!paintCanopy.value)
  expect(b.canopy.material).toBe(a.canopy.material)
  expect(showroomShare.users).toBe(users)
  a.dispose();b.dispose()
 })
 it('shares a packed body (several surfaces merged into one draw) and paints each vehicle\'s surfaces as its own',()=>{
  // The tank kit and the hovercraft pack their surfaces as mergeStatic does (standardEmission).
  params.set(vehicleShading.def.id,2)
  const packed=(paintHex:number,trimHex:number)=>{
   const owner=new T.Group(),root=new T.Group();owner.add(root);owner.userData.vehicleHeat=createLiquidState()
   const paint=setRole(std('Paint',paintHex),'paint'),trim=setRole(std('Trim',trimHex),'trim')
   const p=new T.Mesh(box(),paint),t=new T.Mesh(box(),trim);t.position.x=2;root.add(p,t)
   mergeStatic(root,true)
   const merged=root.children.find(o=>(o as T.Mesh).isMesh&&mergedSurfaces.has((o as T.Mesh).material as T.Material)) as T.Mesh
   return {merged,paint,trim,dispose:applyShowroom(root,lavaOnly)}
  }
  const a=packed(0xff0000,0x222222),b=packed(0x0000ff,0x444444)
  expect(a.merged).toBeTruthy()
  expect(b.merged.material).toBe(a.merged.material)
  const hexes=(m:T.Mesh)=>{
   const vals=drawnFor((m.material as T.MeshStandardNodeMaterial).colorNode,m)
   const mat=vals.find((v):v is T.Matrix4=>v instanceof T.Matrix4)
   if(mat)return [0,4].map(o=>new T.Color(mat.elements[o],mat.elements[o+1],mat.elements[o+2]).getHex())
   return vals.filter((v):v is T.Color=>v instanceof T.Color).map(c=>c.getHex())
  }
  expect(hexes(a.merged)).toEqual(expect.arrayContaining([a.paint.color.getHex(),a.trim.color.getHex()]))
  expect(hexes(b.merged)).toEqual(expect.arrayContaining([b.paint.color.getHex(),b.trim.color.getHex()]))
  expect(hexes(b.merged)).not.toContain(a.paint.color.getHex())
  a.dispose();b.dispose()
 })
 it('draws a fourteen-surface body (Omega\'s) with the merged palette, sharing it with a smaller body',()=>{
  // Sixteen slots: with twelve, Omega's body built a showroom shader of its own (about 59 KB).
  params.set(vehicleShading.def.id,2)
  const body=(count:number,base:number)=>{
   const owner=new T.Group(),root=new T.Group();owner.add(root);owner.userData.vehicleHeat=createLiquidState()
   const sources:T.MeshStandardMaterial[]=[]
   for(let i=0;i<count;i++){const m=setRole(std(`Part ${i}`,base+i),i%2?'trim':'paint');m.userData.noScales=true;sources.push(m);const mesh=new T.Mesh(box(),m);mesh.position.x=i*2;root.add(mesh)}
   mergeStatic(root,true)
   const merged=root.children.find(o=>(o as T.Mesh).isMesh&&mergedSurfaces.has((o as T.Mesh).material as T.Material)) as T.Mesh
   return {merged,sources,dispose:applyShowroom(root,lavaOnly)}
  }
  const big=body(14,0x100000),small=body(4,0x200000)
  expect(mergedSurfaces.get(big.merged.material as T.Material)).toBeUndefined()
  expect(big.merged.material).toBe(small.merged.material)
  // The big body's draw fills all four colour matrices from its own surfaces: 13 and 14 in the fourth.
  const mats=drawnFor((big.merged.material as T.MeshStandardNodeMaterial).colorNode,big.merged).filter((v):v is T.Matrix4=>v instanceof T.Matrix4)
  const colour=(slot:number)=>{const m=mats[slot>>2].elements,o=(slot&3)<<2;return new T.Color(m[o],m[o+1],m[o+2]).getHex()}
  expect(mats.length).toBeGreaterThanOrEqual(4)
  expect(colour(12)).toBe(big.sources[12].color.getHex());expect(colour(13)).toBe(big.sources[13].color.getHex())
  big.dispose();small.dispose()
 })
 it('gives back what a tier set took when building it fails part way',()=>{
  params.set(vehicleShading.def.id,2)
  const a=vehicle(0xff0000,0x00ff00)
  const users=showroomShare.users,alive=showroomShare.alive
  // A second vehicle whose second surface throws while its tier is built: its first surface has
  // already taken the shared paint material that the first vehicle holds.
  const owner=new T.Group(),root=new T.Group();owner.add(root);owner.userData.vehicleHeat=createLiquidState()
  const paint=setRole(std('Body',0x00ff00),'paint'),body=new T.Mesh(box(),paint),bad=setRole(std('Bad'),'paint')
  Object.defineProperty(bad,'roughness',{get(){throw new Error('broken surface')},configurable:true})
  root.add(body,new T.Mesh(box(),bad))
  expect(()=>applyShowroom(root,lavaOnly)).toThrow('broken surface')
  expect(showroomShare.users).toBe(users);expect(showroomShare.alive).toBe(alive)
  expect(body.material).toBe(paint)
  a.dispose()
 })
 it('keeps a vehicle\'s own authored emission to itself',()=>{
  params.set(vehicleShading.def.id,2)
  const make=()=>{const root=new T.Group(),m=new T.MeshStandardNodeMaterial();m.name='Stator';m.emissiveNode=uniform(new T.Color(1,0,0));const mesh=new T.Mesh(box(),m);root.add(mesh);return {mesh,dispose:applyShowroom(root,()=>{})}}
  const a=make(),b=make()
  expect(b.mesh.material).not.toBe(a.mesh.material)
  a.dispose();b.dispose()
 })
 it('unifies Buggy merged [tyre, chrome] and Omega single tyre InstancedMesh into one shared tyre4 pipeline (#151)',()=>{
  params.set(vehicleShading.def.id,2)
  // Buggy wheel: merged [tyre, chrome] InstancedMesh with surfaceId.
  const buggyOwner=new T.Group(),buggyRoot=new T.Group()
  buggyOwner.add(buggyRoot);buggyOwner.userData.vehicleHeat=createLiquidState()
  const buggyTyre=setRole(std('Tyre',0x181a1f),'tyre')
  const buggyChrome=setRole(std('Chrome',0xd0d6de),'chrome')
  const buggySrc=new T.Group()
  buggySrc.add(new T.Mesh(box(),buggyTyre),new T.Mesh(box(),buggyChrome))
  mergeStatic(buggySrc,true)
  const buggyMerged=buggySrc.children[0] as T.Mesh
  const buggyWheels=new T.InstancedMesh(buggyMerged.geometry,buggyMerged.material,4)
  buggyRoot.add(buggyWheels)
  const disposeBuggy=applyShowroom(buggyRoot,lavaOnly)

  // Omega wheel: single-material 'tyre' InstancedMesh without initial surfaceId.
  const omegaOwner=new T.Group(),omegaRoot=new T.Group()
  omegaOwner.add(omegaRoot);omegaOwner.userData.vehicleHeat=createLiquidState()
  const omegaTyre=setRole(std('tyre',0x121212),'tyre')
  const omegaWheels=new T.InstancedMesh(box(),omegaTyre,4)
  omegaRoot.add(omegaWheels)
  const disposeOmega=applyShowroom(omegaRoot,lavaOnly)

  try{
   expect((buggyWheels.material as T.Material).userData.tyrePalette).toBe(true)
   expect(omegaWheels.material).toBe(buggyWheels.material)
   expect(omegaWheels.geometry.hasAttribute('surfaceId')).toBe(true)
   expect(buggyWheels.geometry.hasAttribute('surfaceId')).toBe(true)

   // Each wheel reads its own per-object slot colours when drawn.
   const buggyMats=drawnFor((buggyWheels.material as T.MeshStandardNodeMaterial).colorNode,buggyWheels).filter((v):v is T.Matrix4=>v instanceof T.Matrix4)
   expect(new T.Color(buggyMats[0].elements[0],buggyMats[0].elements[1],buggyMats[0].elements[2]).getHex()).toBe(buggyTyre.color.getHex())
   expect(new T.Color(buggyMats[0].elements[4],buggyMats[0].elements[5],buggyMats[0].elements[6]).getHex()).toBe(buggyChrome.color.getHex())
   const omegaMats=drawnFor((omegaWheels.material as unknown as T.MeshStandardNodeMaterial).colorNode,omegaWheels).filter((v):v is T.Matrix4=>v instanceof T.Matrix4)
   expect(new T.Color(omegaMats[0].elements[0],omegaMats[0].elements[1],omegaMats[0].elements[2]).getHex()).toBe(omegaTyre.color.getHex())

   // Both compile byte-for-byte identical WGSL (f16 & f32) and GLSL with zero scope errors.
   const build=(mesh:T.Mesh,Builder:typeof T.WGSLNodeBuilder|typeof T.GLSLNodeBuilder,f16:boolean)=>{
    const renderer=new T.WebGPURenderer({canvas:{} as HTMLCanvasElement})
    Object.assign(renderer,{_bindings:undefined})
    renderer.hasFeature=(name:string)=>f16&&name==='shader-f16'
    const sun=new T.DirectionalLight(),scene=new T.Scene().add(mesh,sun)
    const b=new Builder(mesh,renderer) as unknown as {camera:T.Camera;scene:T.Scene;lightsNode:T.LightsNode;build():void;vertexShader:string;fragmentShader:string}
    b.camera=new T.PerspectiveCamera();b.scene=scene;b.lightsNode=new T.LightsNode().setLights([sun])
    b.build()
    return {vertex:b.vertexShader,fragment:b.fragmentShader}
   }
   for(const [lang,Builder,f16] of [['wgsl',T.WGSLNodeBuilder,true],['wgsl',T.WGSLNodeBuilder,false],['glsl',T.GLSLNodeBuilder,false]] as const){
    const bStage=build(buggyWheels,Builder,f16)
    const oStage=build(omegaWheels,Builder,f16)
    expect(shaderScopeErrors(bStage.vertex,bStage.fragment,lang),`buggy tyre4 (${lang} f16=${f16})`).toEqual([])
    expect(shaderScopeErrors(oStage.vertex,oStage.fragment,lang),`omega tyre4 (${lang} f16=${f16})`).toEqual([])
    expect(oStage.vertex).toBe(bStage.vertex)
    expect(oStage.fragment).toBe(bStage.fragment)
   }
  }finally{
   disposeOmega();disposeBuggy()
   buggyWheels.geometry.dispose();omegaWheels.geometry.dispose()
   buggyTyre.dispose();buggyChrome.dispose();omegaTyre.dispose()
  }
 })
})
