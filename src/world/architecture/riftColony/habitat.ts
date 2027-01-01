import { AdditiveBlending, type BufferGeometry, type Node, FrontSide, Mesh, MeshBasicNodeMaterial } from 'three/webgpu'
import { nearestImage, wrapDistance } from '../../../../shared/wrap'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../../core/physics'
import { LateJob, nextFrame, runBreathing } from '../../../core/sliced'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import type { ColonySite } from '../../riftTraffic/colony'
import { gardenMaterial, orchard, startGardenPaint } from './alder'
import { lodHysteresis, lodViewFactor, wantedLevel } from '../../lod/lodTransitions'
import type { Station } from './roads'
import { roomMaterial } from './rooms'
import { daylightGlass, handover, screenMask, lanternStone, fadingStone } from './finish'
import { garden, gardenHull } from './garden'

type Game=ColonySite['game']
type Site=Omit<ColonySite,'game'> & {game:Pick<Game,'world'|'camera'|'scene'|'arrivalView'>
  & Partial<Pick<Game,'warmHiddenMeshes'|'input'|'worldInView'|'pendingResumes'>>}

export async function habitat({game,ground,materials,plan,staged=false}:Site,climb:Station[],cancelled:()=>boolean,townArrival:boolean) {
  const {scene,world,camera}=game
  const {size,riftStart}=ground.data
  const {town}=plan
  const away=(p:{x:number;z:number})=>wrapDistance(p.x,p.z,town.x,town.z,size)
  const landingLevel=handover()
  const defer=Boolean(game.warmHiddenMeshes && riftStart && !townArrival)
  const far=await runBreathing(garden(town,!townArrival,climb,ground,true,townArrival),5)
  const steady=townArrival?lanternStone(materials.solid):materials.solid
  const distant=new Mesh(far.shell,steady)
  distant.name='Lantern terraces'
  distant.receiveShadow=true
  let reserved=far.planting?far:undefined
  function releaseExtras(){
    far.glass.dispose()
    far.windows.dispose()
    far.planting?.dispose()
    reserved=undefined
  }
  if(!reserved)releaseExtras()
  const meshes:Mesh[]=[distant]
  const hull=await runBreathing(gardenHull(town,climb,ground),5)
  if(cancelled()){
    if(reserved)releaseExtras()
    if(townArrival)steady.dispose()
    far.shell.dispose()
    return
  }
  // Like the enterable base domes, this surface must repel from either side.
  const body=world.createCollider(RAPIER.ColliderDesc.trimesh(hull.solid,hull.triangles)
    .setTranslation(town.x,town.y,town.z).setCollisionGroups(groups(GROUP_TERRAIN,GROUP_ALL)).setEnabled(!staged))
  distant.visible=!staged
  function stand(){body.setEnabled(true)}
  scene.add(distant)
  let x=town.x,z=town.z
  function fixedUpdate(){
    const p=scene.userData.playerVehicleCache?.active?.object?.position??camera.position
    const a=nearestImage(town.x,p.x,size),b=nearestImage(town.z,p.z,size)
    if(a===x&&b===z)return
    x=a;z=b
    body.setTranslation({x,y:town.y,z})
  }

  let disposed=false,ready=false,started=false
  let panes:Mesh|undefined, galleries:Mesh|undefined
  let pending:LateJob|undefined
  let withdraw:(()=>void)|undefined
  let painter:ReturnType<typeof startGardenPaint>|undefined
  let release:(()=>void)|undefined
  function* detail(){
    // A failed painter leaves a planted garden. Use the untextured
    // palms in the shell batch instead of painting on a driving frame.
    const levels=painter?.levels
    const near=reserved??(yield* garden(town,false,climb,ground,!pending||!!levels))
    reserved=undefined
    const detailGeometry=near.planting??near.shell
    let grove:BufferGeometry|undefined
    let adopted=false
    try{
      yield
      grove=yield* orchard(near.trees)
      yield
      if(disposed||cancelled())return
      const leaves=grove?gardenMaterial(levels):undefined
      painter=undefined
      const amber=new MeshBasicNodeMaterial({vertexColors:true,transparent:true,
        blending:AdditiveBlending,side:FrontSide,depthWrite:false})
      // Only the sunward exterior holds amber. Outward views from
      // under the dome keep the actual sky without a second veil.
      amber.forceSinglePass=true
      daylightGlass(amber,materials.night)
      const stone=near.planting?fadingStone(materials.solid,true):lanternStone(materials.solid)
      const shell=new Mesh(detailGeometry,stone)
      const rooms=new Mesh(near.windows,roomMaterial(materials.night))
      rooms.name='Lantern galleries'
      const glass=new Mesh(near.glass,amber)
      const trees=grove&&leaves?new Mesh(grove,leaves):undefined
      shell.name=near.planting?'Lantern undergrowth':'Lantern terraces'
      glass.name='Lantern glass'
      panes=glass
      galleries=rooms
      if(trees){
        if(townArrival&&leaves){
          const mask=screenMask()
          leaves.maskNode=leaves.maskNode?mask.and(leaves.maskNode as Node<'bool'>):mask
        }
        trees.name='Lantern grove'
        trees.receiveShadow=true
      }
      shell.receiveShadow=true
      registerAcrossWater(glass,'above')
      const hidden:Mesh[]=trees?[shell,rooms,glass,trees]:[shell,rooms,glass]
      for(const mesh of hidden){mesh.visible=false;mesh.position.copy(distant.position)}
      scene.add(...hidden)
      meshes.push(...hidden)
      release=()=>{
        unregisterAcrossWater(glass)
        stone.dispose()
        leaves?.map?.dispose()
        leaves?.dispose()
        rooms.material.dispose()
        amber.dispose()
      }
      adopted=true
      if(pending&&game.warmHiddenMeshes){
        withdraw=game.warmHiddenMeshes(hidden,()=>{ready=true})
      }else ready=true
    }finally{
      if(!adopted){detailGeometry.dispose();near.glass.dispose();near.windows.dispose();grove?.dispose()}
    }
  }

  // A saved position, an invite or an arrival by the garden needs
  // detail under cover, even on a map with a distant canyon start.
  async function warm(){
    if(started||disposed)return
    const end=game.arrivalView?.end
    const active=scene.userData.playerVehicleCache?.active
    const player=active?.object?.position
    // Normal starts are stationary. A resumed driver, or one already
    // moving through a quality change, can cross the entire hidden
    // queue's lead in seconds. Include the 5.51 s busy direct entry,
    // half a second of margin and room for a chase camera.
    function close(p:{x:number;z:number},vx=0,vz=0){
      const speed=Math.sqrt(vx*vx+vz*vz)
      return away(p)<Math.max(400,reach[0]+20+6.1*speed)
    }
    const v=active?.body?.linvel?.()
    if(defer && !(end&&close(end,v?.x,v?.z)) && !(player&&close(player,v?.x,v?.z)) &&
      ![...game.pendingResumes?.()??[]].some(({p,v})=>close({x:p[0],z:p[2]},v[0],v[2])))return
    started=true
    painter=startGardenPaint()
    while(painter.pending&&!cancelled()&&!disposed)await nextFrame()
    painter.stop()
    if(!cancelled()&&!disposed)await runBreathing(detail(),5)
    painter=undefined
  }
  // Begin at reveal, while the camera is still descending. Waiting for
  // control loses the first hidden queue window between the two quiet
  // seconds. A 100 m/s car has only 2.15 s to the first change of level.
  // A portrait camera widens its vertical field. Keep the planted
  // terraces in the opening shot from the nearby landing just the same.
  const reach=[245]
  let level=-1
  function draw(dt:number){
    if(!started&&game.worldInView){
      started=true
      painter=startGardenPaint()
      pending=new LateJob(detail())
    }
    if(pending&&!pending.done&&!painter?.pending){
      painter?.stop()
      void pending.queued(1,()=>!disposed&&!!game.worldInView,true)
    }
    const p=camera.position
    const a=nearestImage(town.x,p.x,size),b=nearestImage(town.z,p.z,size)
    const distance=Math.sqrt((a-p.x)**2+(b-p.z)**2+(town.y+42-p.y)**2)
    const show=townArrival?landingLevel(distance,camera.fov,dt):undefined
    if(!show)level=wantedLevel(distance*lodViewFactor(camera.fov),reach,level,lodHysteresis.value)
    for(const mesh of meshes){
      mesh.position.set(a,town.y,b)
      if(!show)mesh.visible=mesh===distant ? !ready||level!==0 : ready&&level===0
      // The panes and recessed window rows match both shells exactly.
      else if(mesh===panes||mesh===galleries||mesh===distant)mesh.visible=ready
      else show(mesh,0)
    }
  }
  function dispose(){
    disposed=true
    pending?.drop()
    painter?.stop()
    withdraw?.()
    release?.()
    if(townArrival)steady.dispose()
    if(reserved)releaseExtras()
    scene.remove(...meshes)
    world.removeCollider(body,true)
    for(const mesh of meshes)mesh.geometry.dispose()
  }
  if(!defer){
    try { await warm() }
    catch(error){dispose();throw error}
  }
  return {body,stand,fixedUpdate,draw,dispose,meshes,warm,lights:far.lights}
}
