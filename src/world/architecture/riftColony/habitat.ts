import { Mesh, MeshBasicNodeMaterial, AdditiveBlending, DoubleSide } from 'three/webgpu'
import { nearestImage } from '../../../../shared/wrap'
import { GROUP_ALL, GROUP_TERRAIN, groups, RAPIER } from '../../../core/physics'
import { nextFrame, runBreathing } from '../../../core/sliced'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import type { ColonySite } from '../../riftTraffic/colony'
import { gardenMaterial, orchard, startGardenPaint } from './alder'
import { lodHysteresis, lodViewFactor, wantedLevel } from '../../lod/lodTransitions'
import type { Station } from './roads'
import { garden } from './garden'

type Site=Omit<ColonySite,'game'> & {game:Pick<ColonySite['game'],'world'|'camera'|'scene'>}

export async function habitat({game,ground,materials,plan}:Site,climb:Station[],cancelled:()=>boolean) {
  const {scene,world,camera}=game
  const {size}=ground.data
  const {town}=plan
  const painter=startGardenPaint()
  const near=await runBreathing(garden(town,false,climb,ground),5)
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
  const amber=new MeshBasicNodeMaterial({vertexColors:true,transparent:true,
    blending:AdditiveBlending,side:DoubleSide,depthWrite:false})
  amber.forceSinglePass=true
  const levels=[near,far].map(level=>{
    const shell=new Mesh(level.shell,materials.solid)
    const glass=new Mesh(level.glass,amber)
    shell.receiveShadow=true
    shell.name='Lantern terraces'
    glass.name='Lantern glass'
    registerAcrossWater(glass,'above')
    return {shell,glass}
  })
  grove.receiveShadow=true
  grove.name='Lantern grove'
  // Present both levels to covered preparation, even from a distant landing.
  const meshes=[...levels.flatMap(({shell,glass})=>[shell,glass]),grove]
  // Like the enterable base domes, this surface must repel from either side.
  // Fixing internal edges would push a pilot through the roof from inside.
  const body=world.createCollider(RAPIER.ColliderDesc.trimesh(near.solid,near.triangles)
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
  const reach=[370]
  let level=-1
  function draw(){
    const p=camera.position
    const a=nearestImage(town.x,p.x,size),b=nearestImage(town.z,p.z,size)
    const distance=Math.sqrt((a-p.x)**2+(b-p.z)**2+(town.y+42-p.y)**2)
    level=wantedLevel(distance*lodViewFactor(camera.fov),reach,level,lodHysteresis.value)
    for(const mesh of meshes)mesh.position.set(a,town.y,b)
    for(let i=0;i<levels.length;i++)levels[i].shell.visible=levels[i].glass.visible=level===i
    grove.visible=level===0
  }
  function dispose(){
    for(const {glass} of levels)unregisterAcrossWater(glass)
    scene.remove(...meshes)
    world.removeCollider(body,true)
    disposeGeometry()
    leaves.map?.dispose()
    leaves.dispose()
    amber.dispose()
  }
  return {fixedUpdate,draw,dispose,meshes}
}
