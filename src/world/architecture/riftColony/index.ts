import { Mesh } from 'three/webgpu'
import { nearestImage } from '../../../../shared/wrap'
import { nextTask } from '../../../core/sliced'
import type { Game } from '../../../core/Game'
import type { ColonySite } from '../../riftTraffic/colony'
import { townRoutes } from './roads'

export { townRoutes } from './roads'
import { attachDeck, deck, roadSampler } from './deck'

type Site = Omit<ColonySite,'game'> & { game: Pick<Game,'world'|'camera'|'scene'|'arrivalView'> }

export async function makeTown({game,ground,plan,materials}:Site,cancelled=()=>false) {
  if(cancelled())return
  const {world,scene,camera}=game
  const {town,launch}=plan
  const {size,seed}=ground.data
  const roads=townRoutes(town,ground,seed===102488?152:96,launch)
  const built=deck(town,roads)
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
  const draw=()=>{mesh.position.copy(image(camera.position))}
  await nextTask()
  if(cancelled()){built.geometry.dispose();return}
  const colliders=attachDeck(world,town,built)
  const dispose=()=>{
    mesh.removeFromParent()
    built.geometry.dispose()
    for(const collider of colliders)world.removeCollider(collider,true)
  }
  let anchor:{x:number;z:number}=town
  function fixedUpdate(){
    const p=scene.userData.playerVehicleCache?.active?.object?.position ?? camera.position
    const q=image(p)
    if(q.x===anchor.x&&q.z===anchor.z)return
    for(const collider of colliders)collider.setTranslation(q)
    anchor=q
  }
  await nextTask()
  if(cancelled()){dispose();return}
  const roadHeight=roadSampler(town,ground,size,built.floor)
  fixedUpdate()
  draw()
  scene.add(mesh)
  return {roads,roadHeight,fixedUpdate,draw,meshes:()=>[mesh],dispose}
}
