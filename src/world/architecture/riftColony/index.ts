import { Group, Mesh, type BufferGeometry, type MeshStandardNodeMaterial } from 'three/webgpu'
import { nearestImage, wrapDistance } from '../../../../shared/wrap'
import { FarGroup } from '../../../core/farGroup'
import { nextTask, type SliceStep } from '../../../core/sliced'
import { resolveRoads } from '../roadLanding'
import type { RAPIER } from '../../../core/physics'
import type { Game } from '../../../core/Game'
import type { WorldPerson } from '../../people'
import { lodViewFactor } from '../../lod/lodTransitions'
import type { HeightSampler } from '../../terrain/sampler'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import {
  spaceBaseColliderSteps, buildGlassBuffer, mergedSolidBufferSteps, removeSpaceBaseCollider, translateSpaceBaseCollider, setSpaceBaseEnabled,
} from '../meshBuilder'
import { gardenMaterial, startGardenPaint } from './alder'
import { bounds, surveyPlots, type Plot } from './plots'
import type { Beacon } from '../../riftTraffic/skyline'
import { townGeometrySteps, type Detail } from './masses'
import { paintColony, type ColonyGeometry } from './paint'
import { colonyRoads, localGround, roadSampler, routesFromPaths, type TownSite } from './roads'

export { townRoutes } from './roads'

interface Site {
  staged?: boolean
  game: Pick<Game, 'scene' | 'camera' | 'world' | 'arrivalView'>
  ground: HeightSampler
  plan: { town: TownSite; plots?: Plot[]; beacon?: Beacon }
  materials: { solid: MeshStandardNodeMaterial; glass: MeshStandardNodeMaterial }
}

interface Level {
  detail: Detail
  solid: BufferGeometry
  glass: BufferGeometry
  garden?: BufferGeometry
}

/** Give the page a task between slices. Closing the iterator also releases
 * the partial buffers and garden worker if the player leaves mid-build. */
export async function makeTown(site: Site, cancelled = () => false) {
  const steps = townSteps(site)
  let start = performance.now()
  while (!cancelled()) {
    const step = steps.next()
    if (step.done) return step.value
    if (step.value === 'paint') await new Promise(resolve => setTimeout(resolve, 4))
    else if (step.value === 'task' || performance.now()-start >= 6) await nextTask()
    else continue
    start = performance.now()
  }
  steps.return(undefined)
}

function* townSteps(site: Site): Generator<SliceStep | 'paint', ReturnType<typeof mount> | undefined> {
  const {ground, plan:{town}} = site
  const run = ground.data.seed===102488 ? 152 : 96
  const paint = startGardenPaint()
  const buffers: BufferGeometry[] = []
  let mounted = false
  let collider: RAPIER.Collider | undefined
  try {
    const plots = site.plan.plots ?? surveyPlots(town,ground)
    yield
    const mast = site.plan.beacon
    // The square encloses every polygonal foot, including the far model.
    const relay = mast && {...mast,low:bounds(town,ground,{...mast,w:9.2,d:9.2,angle:0}).low}
    const terrain = localGround(town,ground)
    const pieces = colonyRoads(terrain,run)
    const paths = resolveRoads(pieces,1)
    const roads = routesFromPaths(town,paths)
    const roadHeight = roadSampler(town,ground,ground.data.size,pieces,paths)
    const batches: Level[] = []
    let near: ColonyGeometry | undefined
    for (const detail of ['near','middle','far'] as const) {
      yield 'task' as const
      const built = yield* townGeometrySteps(terrain,plots,detail,run,detail==='near',pieces,relay)
      if (detail==='near') near = built
      if (built.garden) buffers.push(built.garden)
      yield 'task' as const
      const solid = yield* mergedSolidBufferSteps(built)
      buffers.push(solid)
      yield
      paintColony(built,solid)
      const glass = buildGlassBuffer(built)!
      buffers.push(glass)
      batches.push({detail,solid,glass,garden:built.garden})
    }

    // Build the collision shapes while the garden worker is still painting.
    yield 'task' as const
    collider = yield* spaceBaseColliderSteps(site.game.world,near!,town,town.yaw,!site.staged)
    yield 'task' as const
    while (paint.pending) yield 'paint' as const
    const result = mount(site,batches,collider,gardenMaterial(paint.levels),roads,roadHeight)
    mounted = true
    return result
  } finally {
    paint.stop()
    if (!mounted) {
      if (collider) removeSpaceBaseCollider(site.game.world,collider)
      for (const buffer of buffers) buffer.dispose()
    }
  }
}

function mount(
  {game, ground, plan:{town,beacon}, materials, staged}: Site, batches: Level[], collider: RAPIER.Collider,
  trees: ReturnType<typeof gardenMaterial>, roads: ReturnType<typeof routesFromPaths>,
  roadHeight: ReturnType<typeof roadSampler>,
) {
  const {scene, camera, world} = game
  const {size} = ground.data
  const root = new Group()
  root.name = 'Spoketown'
  root.visible = !staged
  root.rotation.y = town.yaw
  const prepared: Mesh[] = []
  const alders: Mesh[] = []
  const levels = batches.map(batch => {
    const level = new Group()
    level.name = batch.detail
    const walls = new Mesh(batch.solid,materials.solid)
    walls.castShadow = walls.receiveShadow = true
    const glass = new Mesh(batch.glass,materials.glass)
    registerAcrossWater(glass,'above')
    level.add(walls,glass)
    prepared.push(walls,glass)
    if (batch.garden) {
      const garden = new Mesh(batch.garden,trees)
      level.add(garden)
      alders.push(garden)
      prepared.push(garden)
    }
    root.add(level)
    return {level,glass}
  })
  const anchor = {x:town.x,y:town.y,z:town.z}
  function fixedUpdate() {
    const p = scene.userData.playerVehicleCache?.active?.object?.position ?? camera.position
    const x = nearestImage(town.x,p.x,size), z = nearestImage(town.z,p.z,size)
    if (anchor.x===x && anchor.z===z) return
    anchor.x=x
    anchor.z=z
    translateSpaceBaseCollider(collider,anchor)
  }

  // Only the near dome has trees. Include the whole flight and the narrowest
  // lens it uses, even when the lobby camera is still looking elsewhere.
  const away = (p: {x:number; z:number}) => wrapDistance(p.x,p.z,town.x,town.z,size)
  const sight = () => 240 / lodViewFactor(camera.fov)
  const inSight = () => {
    const path = game.arrivalView
    if (!path) return false
    const reach = 240 / lodViewFactor(Math.min(path.startFov,path.endFov))
    return away(path.top) <= reach + Math.hypot(path.top.x-path.end.x,path.top.z-path.end.z)
  }
  const garden = new FarGroup('Spoketown alders', () => alders, away,
    eye => away(eye) <= sight(), 'hidden', 240, { inSight, sight })
  let shown = -1
  function draw() {
    const eye = camera.position
    root.position.set(nearestImage(town.x,eye.x,size),town.y,nearestImage(town.z,eye.z,size))
    const distance = eye.distanceTo(root.position)*lodViewFactor(camera.fov)
    const next = distance < (shown===0 ? 240 : 220) && garden.mayDraw(eye) ? 0 : distance < (shown===2 ? 445 : 475) ? 1 : 2
    if (next===shown) return
    for (let i=0;i<levels.length;i++) levels[i].level.visible = i===next
    shown = next
  }

  fixedUpdate()
  draw()
  scene.add(root)
  const c = Math.cos(town.yaw), s = Math.sin(town.yaw)
  const mast = beacon && { x:town.x+c*beacon.x+s*beacon.z, z:town.z+c*beacon.z-s*beacon.x }
  return {
    occupied(v: WorldPerson) {
      const r = v.radius ?? 0
      // The outer lots are at 98 m. The long entry can run beyond
      // them, and the relay can stand on a separate wrapped ridge.
      return (away(v) <= 114+r && v.y-r <= town.y+220)
        || roads.entry.some(p => Math.abs(v.y-p.y) <= 4+r && wrapDistance(v.x,v.z,p.x,p.z,size) <= 12+r)
        || !!(mast && wrapDistance(v.x,v.z,mast.x,mast.z,size) <= 8+r)
    },
    stand() { setSpaceBaseEnabled(collider,true); root.visible=true },
    roads, roadHeight, fixedUpdate, draw, meshes: () => prepared,
    farGroups: () => [garden],
    dispose() {
      garden.dispose()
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
