import { Mesh } from 'three/webgpu'
import { nearestImage, wrapDistance } from '../../../../shared/wrap'
import { RAPIER } from '../../../core/physics'
import type { WorldPerson } from '../../people'
import { nextTask } from '../../../core/sliced'
import type { Game } from '../../../core/Game'
import type { ColonySite } from '../../riftTraffic/colony'
import { habitat } from './habitat'
import { townRoutes } from './roads'

export { townRoutes } from './roads'
import { attachDeck, deck, roadSampler, valleyLights } from './deck'

type Site = Omit<ColonySite,'game'> & { game: Pick<Game,'world'|'camera'|'scene'|'arrivalView'> & Partial<Pick<Game,'warmHiddenMeshes'|'input'|'worldInView'|'pendingResumes'>> }

export async function makeTown({game,ground,plan,materials,staged=false}:Site,cancelled=()=>false) {
  if(cancelled())return
  const {world,scene,camera}=game
  const {town,launch}=plan
  const {size,seed}=ground.data
  const roads=townRoutes(town,ground,seed===102488?152:96,launch)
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
  const far=new Mesh(deck(town,roads,true).geometry,materials.solid)
  far.name='Spoketown'
  far.receiveShadow=true
  const trail=seed===102488 && ground.data.riftStart?.x===4 && ground.data.riftStart.z===-298
    ? new Mesh(valleyLights(ground),materials.solid) : undefined
  let park:Awaited<ReturnType<typeof habitat>>
  const draw=()=>{
    park?.draw()
    const p=camera.position
    mesh.position.copy(image(p))
    const near=(p.x-mesh.position.x)**2+(p.z-mesh.position.z)**2
    const closeEnd=(p.x-mesh.position.x+town.x-end.x)**2+(p.z-mesh.position.z+town.z-end.z)**2
    // Stay detailed on the viaduct, including halfway between the two ends.
    far.position.copy(mesh.position)
    mesh.visible=Math.min(near,closeEnd)<520*520
    far.visible=!mesh.visible
    if(trail){
      trail.position.set(nearestImage(0,p.x,size),0,nearestImage(-320,p.z,size)+320)
      trail.visible=(p.x-trail.position.x)**2+(p.z-trail.position.z+320)**2<240*240
    }
  }
  await nextTask()
  if(cancelled()){built.geometry.dispose();far.geometry.dispose();trail?.geometry.dispose();return}
  const colliders=attachDeck(world,town,built)
  if(staged)for(const collider of colliders)collider.setEnabled(false)
  const dispose=()=>{
    park?.dispose()
    mesh.removeFromParent()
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
    park=await habitat({game,ground,plan,materials,staged},roads.climb,cancelled)
  } catch(error) {
    dispose()
    throw error
  }
  if(!park||cancelled()){dispose();return}
  const prepared=[mesh,far]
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
    for(const collider of colliders)collider.setEnabled(true)
    park!.stand()
  }
  fixedUpdate()
  if(staged)for(const m of prepared)m.visible=false
  else draw()
  scene.add(mesh,far)
  if(trail)scene.add(trail)
  return {roads,roadHeight,lights:park.lights,occupied,stand,fixedUpdate,draw,warm:park.warm,meshes:()=>[...prepared,...park!.meshes],dispose}
}
