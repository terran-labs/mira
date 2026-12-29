import { Group, Mesh, type MeshStandardNodeMaterial } from 'three/webgpu'
import { nearestImage } from '../../../../shared/wrap'
import type { Game } from '../../../core/Game'
import { lodViewFactor } from '../../lod/lodTransitions'
import type { HeightSampler } from '../../terrain/sampler'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import {
  attachSpaceBaseCollider, buildGlassBuffer, removeSpaceBaseCollider, translateSpaceBaseCollider,
} from '../meshBuilder'
import { gardenMaterial } from './alder'
import { surveyPlots } from './plots'
import { buildTown } from './masses'
import { buildColonySolidBuffer } from './paint'
import { colonyRoads, localGround, roadSampler, townRoutes, type TownSite } from './roads'

export { townRoutes } from './roads'

interface Site {
  game: Pick<Game, 'scene' | 'camera' | 'world'>
  ground: HeightSampler
  plan: { town: TownSite }
  materials: { solid: MeshStandardNodeMaterial; glass: MeshStandardNodeMaterial }
}

/** The Rift terrain owner calls this under cover. All three levels are
 * ready for the same precompile sweep as the port and the passing trucks. */
export function makeTown({game, ground, plan: {town}, materials}: Site) {
  const {scene, camera, world} = game
  const {size, seed} = ground.data
  const run = seed===102488 ? 152 : 96
  const plots = surveyPlots(town,ground)
  const terrain = localGround(town,ground)
  const roads = townRoutes(town,ground,run)
  const root = new Group()
  root.name = 'Spoke town'
  root.rotation.y = town.yaw
  const trees = gardenMaterial()
  const prepared: Mesh[] = []
  const levels = (['near','middle','far'] as const).map(detail => {
    const built = buildTown(terrain,plots,detail,run,detail==='near')
    const level = new Group()
    level.name = detail
    const walls = new Mesh(buildColonySolidBuffer(built),materials.solid)
    walls.castShadow = walls.receiveShadow = true
    const glass = new Mesh(buildGlassBuffer(built)!,materials.glass)
    registerAcrossWater(glass,'above')
    level.add(walls,glass)
    prepared.push(walls,glass)
    if (built.garden) {
      const garden = new Mesh(built.garden,trees)
      level.add(garden)
      prepared.push(garden)
    }
    root.add(level)
    return {level, glass, collider: detail==='near' ? attachSpaceBaseCollider(world,built,town,town.yaw) : undefined}
  })
  const collider = levels[0].collider!
  const roadHeight = roadSampler(town,ground,size,colonyRoads(terrain,run))
  const anchor = {x:town.x,y:town.y,z:town.z}
  function fixedUpdate() {
    const p = scene.userData.playerVehicleCache?.active?.object?.position ?? camera.position
    const x = nearestImage(town.x,p.x,size), z = nearestImage(town.z,p.z,size)
    if (anchor.x===x && anchor.z===z) return
    anchor.x=x
    anchor.z=z
    translateSpaceBaseCollider(collider,anchor)
  }

  let shown = -1
  function draw() {
    const eye = camera.position
    root.position.set(nearestImage(town.x,eye.x,size),town.y,nearestImage(town.z,eye.z,size))
    const distance = eye.distanceTo(root.position)*lodViewFactor(camera.fov)
    const next = distance < (shown===0 ? 240 : 220) ? 0 : distance < (shown===2 ? 445 : 475) ? 1 : 2
    if (next===shown) return
    for (let i=0;i<levels.length;i++) levels[i].level.visible = i===next
    shown = next
  }

  fixedUpdate()
  draw()
  scene.add(root)
  return {
    roads, roadHeight, fixedUpdate, draw, meshes: () => prepared,
    dispose() {
      root.removeFromParent()
      removeSpaceBaseCollider(world,collider)
      for (const {glass} of levels) unregisterAcrossWater(glass)
      for (const mesh of prepared) mesh.geometry.dispose()
      // Both base materials are borrowed. Only the alder atlas belongs here.
      trees.map?.dispose()
      trees.dispose()
    },
  }
}
