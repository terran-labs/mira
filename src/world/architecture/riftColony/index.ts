import { Mesh } from 'three/webgpu'
import { nearestImage, wrapDistance } from '../../../../shared/wrap'
import { RAPIER } from '../../../core/physics'
import type { WorldPerson } from '../../people'
import { nextTask } from '../../../core/sliced'
import type { Game } from '../../../core/Game'
import type { ColonySite } from '../../riftTraffic/colony'
import { PLANT_SHADOW_LAYER } from '../../terrain/plantShadows'
import { handover, fadingStone } from './finish'
import { habitat } from './habitat'
import { townAxis } from '../../riftTraffic/tracks'
import { townRoutes } from './roads'

export { townRoutes } from './roads'
import { attachDeck, deck, roadSampler, valleyLights } from './deck'

type Site = Omit<ColonySite,'game'> & { game: Pick<Game,'world'|'camera'|'scene'|'arrivalView'> & Partial<Pick<Game,'warmHiddenMeshes'|'input'|'worldInView'|'pendingResumes'>> }

export async function makeTown({game,ground,plan,materials,staged=false}:Site,cancelled=()=>false) {
  if(cancelled())return
  const {world,scene,camera}=game
  const {town,launch}=plan
  const {size,seed}=ground.data
  const roads=townRoutes(town,ground,townAxis(town)===undefined?96:152,launch)
  const built=deck(town,roads,false,{ground,size,points:plan.points})
  const mesh=new Mesh(built.geometry,materials.solid)
  mesh.name='Spoketown'
  mesh.receiveShadow=true
  // Centre the wrapping decision between the two sites. Anchoring
  // it at the hub can flip the entire road under a car on the far loop.
  const end=roads.climb[roads.climb.length-1]
  const x=(end.x+town.x)/2, z=(end.z+town.z)/2
  const image=(p:{x:number;z:number})=>({
    x:town.x+(nearestImage(x,p.x,size)-x),y:town.y,z:town.z+(nearestImage(z,p.z,size)-z),
  })
  await nextTask()
  if(cancelled()){built.geometry.dispose();return}
  const start=ground.data.riftStart
  const nearby=!!start&&wrapDistance(start.x,start.z,town.x,town.z,size)<=400
  const stone=nearby?fadingStone(materials.solid):materials.solid
  // Both decks have the same vertex layout. Stage one opaque finish and
  // one dithered finish so either level can fade without compiling on approach.
  const roadLevel=handover()
  const crest=roads.climb[roads.climb.length-76]
  const far=new Mesh(deck(town,roads,nearby?'landing':true).geometry,stone)
  far.name='Spoketown'
  far.receiveShadow=true
  // The sun sees one continuous deck, including while the two visible
  // levels cross-fade. Borrow both resources and never cast the dither.
  const shadow=new Mesh(far.geometry,materials.solid)
  shadow.name='Spoketown deck shadow'
  shadow.layers.set(PLANT_SHADOW_LAYER)
  shadow.castShadow=true
  const trail=seed===102488 && ground.data.riftStart?.x===4 && ground.data.riftStart.z===-298
    ? new Mesh(valleyLights(ground),materials.solid) : undefined
  let park:Awaited<ReturnType<typeof habitat>>
  const draw=(dt=0)=>{
    park?.draw(dt)
    const p=camera.position
    mesh.position.copy(image(p))
    const near=(p.x-mesh.position.x)**2+(p.z-mesh.position.z)**2
    const closeEnd=(p.x-mesh.position.x+town.x-end.x)**2+(p.z-mesh.position.z+town.z-end.z)**2
    // Stay detailed on the viaduct, including halfway between the two ends.
    far.position.copy(mesh.position)
    shadow.position.copy(mesh.position)
    if(nearby){
      // Measure to the actual elevated straight. Ground underneath
      // the bridge should not select the full road on the horizon.
      const u=p.x-mesh.position.x+town.x-crest.x,v=p.z-mesh.position.z+town.z-crest.z
      const dx=end.x-crest.x,dz=end.z-crest.z
      const t=Math.min(1,Math.max(0,(u*dx+v*dz)/(dx*dx+dz*dz)))
      const bridge=(u-t*dx)**2+(v-t*dz)**2+(p.y-crest.y)**2
      const show=roadLevel(Math.sqrt(Math.min(near,closeEnd,bridge*6.25)),camera.fov,dt)
      show(mesh,0)
      show(far,1)
      // Only overlapping levels need fragment discard. Keep the masked
      // variant on the hidden level for subsequent warm-up passes.
      mesh.material=mesh.visible && !far.visible ? materials.solid : stone
      far.material=far.visible && !mesh.visible ? materials.solid : stone
    }else{
      mesh.visible=Math.min(near,closeEnd)<520*520
      far.visible=!mesh.visible
    }
    if(trail){
      trail.position.set(nearestImage(0,p.x,size),0,nearestImage(-320,p.z,size)+320)
      trail.visible=(p.x-trail.position.x)**2+(p.z-trail.position.z+320)**2<240*240
    }
  }
  await nextTask()
  if(cancelled()){
    built.geometry.dispose();far.geometry.dispose();trail?.geometry.dispose()
    if(nearby)stone.dispose()
    return
  }
  const colliders=attachDeck(world,town,built)
  if(staged)for(const collider of colliders)collider.setEnabled(false)
  const dispose=()=>{
    park?.dispose()
    if(nearby)stone.dispose()
    mesh.removeFromParent()
    shadow.removeFromParent()
    far.removeFromParent()
    built.geometry.dispose()
    far.geometry.dispose()
    trail?.removeFromParent()
    trail?.geometry.dispose()
    for(const collider of colliders)world.removeCollider(collider,true)
  }
  let anchor:{x:number;z:number}=town
  function fixedUpdate(){
    park?.fixedUpdate()
    const p=scene.userData.playerVehicleCache?.active?.object?.position ?? camera.position
    const q=image(p)
    if(q.x===anchor.x&&q.z===anchor.z)return
    for(const collider of colliders)collider.setTranslation(q)
    anchor=q
  }
  await nextTask()
  if(cancelled()){dispose();return}
  try {
    park=await habitat({game,ground,plan,materials,staged},roads.climb,cancelled,nearby)
  } catch(error) {
    dispose()
    throw error
  }
  if(!park||cancelled()){dispose();return}
  const prepared=[mesh,far,shadow]
  if(trail)prepared.push(trail)
  const roadHeight=roadSampler(town,ground,size,built.floor)
  function occupied(v: WorldPerson){
    const radius=Math.max(.5,v.radius??0)
    // A shell is empty to Rapier even when the entire vehicle is inside.
    // Keep the gardens clear, then test the walls and both road meshes
    // in their own wrapped image, including the straight and launch loop.
    if(v.y-radius<town.y+120 && park!.lights.some(p=>wrapDistance(p.x,p.z,v.x,v.z,size)<p.r+radius+5))return true
    const ball=new RAPIER.Ball(radius), rotation={x:0,y:0,z:0,w:1}
    function hits(c:RAPIER.Collider,centre:{x:number;z:number}){
      const base=c.translation()
      const at={x:nearestImage(v.x,base.x+centre.x-town.x,size),y:v.y,z:nearestImage(v.z,base.z+centre.z-town.z,size)}
      return c.intersectsShape(ball,at,rotation)
    }
    return hits(park!.body,town)||colliders.some(c=>hits(c,{x,z}))
  }
  function stand(){
    shadow.visible=true
    for(const collider of colliders)collider.setEnabled(true)
    park!.stand()
  }
  fixedUpdate()
  if(staged)for(const m of prepared)m.visible=false
  else draw()
  scene.add(mesh,far,shadow)
  if(trail)scene.add(trail)
  return {roads,roadHeight,lights:park.lights,occupied,stand,fixedUpdate,draw,warm:park.warm,meshes:()=>[...prepared,...park!.meshes],dispose}
}
