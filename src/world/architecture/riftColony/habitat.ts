import { Mesh } from 'three/webgpu'
import { nearestImage } from '../../../../shared/wrap'
import { GROUP_ALL, GROUP_TERRAIN, groups, RAPIER } from '../../../core/physics'
import { nextFrame, runBreathing } from '../../../core/sliced'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import type { ColonySite } from '../../riftTraffic/colony'
import { gardenMaterial, orchard, startGardenPaint } from './alder'
import type { Station } from './roads'
import { garden } from './garden'

type Site=Omit<ColonySite,'game'> & {game:Pick<ColonySite['game'],'world'|'camera'|'scene'>}

export async function habitat({game,ground,materials,plan}:Site,climb:Station[],cancelled:()=>boolean) {
  const {scene,world,camera}=game
  const {size}=ground.data
  const {town}=plan
  const painter=startGardenPaint()
  const near=await runBreathing(garden(town,false,climb),5)
  const far=await runBreathing(garden(town,true,climb),5)
  const trees=await runBreathing(orchard(near.trees),5)
  const disposeGeometry=()=>{
    for(const level of [near,far]){
      level.shell.dispose()
      level.glass.dispose()
    }
    trees?.dispose()
  }
  while(painter.pending&&!cancelled())await nextFrame()
  painter.stop()
  if(cancelled()||!trees){disposeGeometry();return}
  const leaves=gardenMaterial(painter.levels)
  const grove=new Mesh(trees,leaves)
  const shell=new Mesh(near.shell,materials.solid)
  const glass=new Mesh(near.glass,materials.glass)
  shell.receiveShadow=grove.receiveShadow=true
  shell.name='Lantern terraces'
  glass.name='Lantern glass'
  grove.name='Lantern grove'
  registerAcrossWater(glass,'above')
  const meshes=[shell,glass,grove]
  const body=world.createCollider(RAPIER.ColliderDesc.trimesh(near.solid,near.triangles,RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
    .setTranslation(town.x,town.y,town.z).setCollisionGroups(groups(GROUP_TERRAIN,GROUP_ALL)))
  scene.add(...meshes)
  let x=town.x,z=town.z
  function fixedUpdate(){
    const p=scene.userData.playerVehicleCache?.active?.object?.position??camera.position
    const a=nearestImage(town.x,p.x,size),b=nearestImage(town.z,p.z,size)
    if(a===x&&b===z)return
    x=a;z=b
    body.setTranslation({x,y:town.y,z})
  }
  function draw(){
    const p=camera.position
    const a=nearestImage(town.x,p.x,size),b=nearestImage(town.z,p.z,size)
    const close=(a-p.x)**2+(b-p.z)**2+(town.y+42-p.y)**2<370**2
    for(const mesh of meshes)mesh.position.set(a,town.y,b)
    shell.geometry=close?near.shell:far.shell
    glass.geometry=close?near.glass:far.glass
    grove.visible=close
  }
  function dispose(){
    unregisterAcrossWater(glass)
    scene.remove(...meshes)
    world.removeCollider(body,true)
    disposeGeometry()
    leaves.map?.dispose()
    leaves.dispose()
  }
  return {fixedUpdate,draw,dispose,meshes}
}
