import { applyCurve } from '../../curve'
import { waterRiverMaxSpeed } from '../../water/params'
import { diffuseColor, vec3 } from 'three/tsl'
import { hotExposureNode } from '../../../vehicles/skins/hotExposure'
import { Mesh, type Node, type Scene } from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { worldGravity } from '../../../../shared/params'
import { qualityLevel } from '../../../core/quality'
import { buildFallSheet, createFallMaterial } from '../../water/falls'
import { WaterfallMist, type Fall } from '../../water/mist'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import type { Circle } from './geckoSites'
import type { Cascade } from './tidalSpring'

// The ledges under the airborne sheets belong to the stage, not the
// heightfield behind the cave. The surveyed foot is the receiving surface.
export function caveSheet({lip,foot,width}: Cascade) {
  return buildFallSheet({heightAt:()=>foot.y-.1},lip,foot,width,worldGravity.value,waterRiverMaxSpeed.value,true)
}

function layout(site: Circle, drops: Cascade[]) {
  const sources=drops.flatMap(drop=>{
    const geometry=caveSheet(drop)
    return geometry ? [{drop,geometry}] : []
  })
  const parts=sources.map(s=>s.geometry)
  if (!parts.length) return
  const geo=mergeGeometries(parts)
  for (const part of parts) part.dispose()
  const {dirX,dirZ}=site.tidal!
  const falls: Fall[]=sources.map(({drop:{lip,foot,width}})=>{
    const dx=foot.x-lip.x,dz=foot.z-lip.z, run=Math.max(.01,Math.hypot(dx,dz))
    return {x:site.x-dirZ*foot.x-dirX*foot.z,y:site.y+foot.y,z:site.z+dirX*foot.x-dirZ*foot.z,
      height:lip.y-foot.y,width,run,dirX:(-dirZ*dx-dirX*dz)/run,dirZ:(dirX*dx-dirZ*dz)/run}
  })
  return {geo,falls}
}

export function caveFalls(scene: Scene, site: Circle, drops: Cascade[], yaw: number, size: number) {
  const first=layout(site,drops)
  if (!first) return
  const sheet=new Mesh(first.geo,createFallMaterial())
  // Bounce the pool's turquoise glow back through the aerated sheet in
  // the unlit hall, retaining the river material's foam and thickness.
  sheet.material.emissiveNode=diffuseColor.rgb.mul(vec3(.67,1.36,1.48)).mul(hotExposureNode())
  const veil=sheet.material.opacityNode as Node<'float'>
  sheet.material.opacityNode=veil.mul(2.1).min(.94)
  // Set the curved position hook before covered entry. Installing it on
  // the first visible frame would invalidate the warmed pipeline.
  applyCurve(sheet.material)
  sheet.name='Gecko spring falls'
  sheet.rotation.y=yaw
  sheet.position.set(site.x,site.y,site.z)
  sheet.visible=false
  registerAcrossWater(sheet,'above')
  scene.add(sheet)
  const mist=new WaterfallMist(scene)
  mist.set(first.falls,size,qualityLevel.value,worldGravity.value)
  const spray=mist.coveredMesh
  if (spray) spray.visible=false
  return {
    meshes:spray ? [sheet,spray] : [sheet],
    // Detail swaps resurvey the lip. Keep the same meshes, uniforms and
    // materials that were compiled behind the arrival cover.
    refit(next: Cascade[]) {
      const plan=layout(site,next)
      if (!plan) return
      sheet.geometry.dispose()
      sheet.geometry=plan.geo
      mist.set(plan.falls,size,qualityLevel.value,worldGravity.value)
    },
    hide(){ sheet.visible=false; if (mist.coveredMesh) mist.coveredMesh.visible=false },
    show(dt:number,centre:typeof sheet.position,eye:typeof sheet.position) {
      sheet.position.copy(centre)
      sheet.visible=true
      mist.update(dt,eye.x,eye.z,eye.y)
    },
    dispose() {
      mist.dispose()
      unregisterAcrossWater(sheet)
      sheet.removeFromParent()
      sheet.geometry.dispose()
      sheet.material.dispose()
    },
  }
}
