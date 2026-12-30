import type { Group, Vector3 } from 'three/webgpu'
import { faunaRange } from '../../../../../shared/faunaParams'
import { nearestImage } from '../../../../../shared/wrap'
import { FarGroup } from '../../../../core/farGroup'
import { LateJob, type SliceStep } from '../../../../core/sliced'
import { markStaticCurveTree } from '../../../curve'
import { dayNow } from '../../../sky/dayCycle'
import { worldPeople, worldVehicles } from '../../../people'
import { creatureRoomEpoch } from '../../events'
import { seaLevel } from '../../../seaLevel'
import { activeFloeView } from '../../../terrain/floes/mount'
import type { LeadPlan } from '../../../terrain/seaLeads'
import { worldSeaKind } from '../../../terrain/settings'
import type { WildlifeVisitor } from '../../../wildlifeRegistry'
import type { IceFaunaContext } from '..'
import type { NarwhalPod } from '../narwhals'
import { POLAR_SEEN, PolarDraw } from './draw'
import { NOTICE, PART, SmallSwim } from './motion'
import { ANGELS, CLUSTERS, COD, planNursery, type Point } from './nursery'

/** The ice family owns the clock, the wildlife source and the lanes. The
 * white whales supply their home on worlds which carry them too. */
export function smallLife(ctx: IceFaunaContext, group: Group,
  leads: () => LeadPlan | null, narwhals: () => NarwhalPod | null, whiteWhales: () => Point | null) {
  const { game } = ctx
  let prior: LeadPlan | null | undefined, white: Point | null | undefined
  let kind = NaN, at = NaN, epoch = -1, swim: SmallSwim | undefined
  let habitable = false
  const angels = new PolarDraw('angel',ANGELS*CLUSTERS,group)
  const cod = new PolarDraw('cod',COD,group)
  const meshes = [...angels.meshes,...cod.meshes]
  const skins = new LateJob((function* (): Generator<SliceStep,void> {
    yield* angels.build()
    yield* cod.build()
    markStaticCurveTree(group)
  })())
  /** Metres to the nearest of them. A world without a nursery has none. */
  const away = (eye: Point) => {
    const live = place(Number.isFinite(at) ? at : dayNow())
    let nearest = Infinity
    for (const swimmers of live ? [live.angels,live.school] : []) for (const a of swimmers) {
      nearest = Math.min(nearest,Math.hypot(nearestImage(a.x,eye.x,ctx.data.size)-eye.x,nearestImage(a.z,eye.z,ctx.data.size)-eye.z))
    }
    return nearest
  }
  const nearNursery = (margin = 0) => {
    const limit = POLAR_SEEN * faunaRange.value + margin
    if (away(game.camera.position) < limit) return true
    const driver = worldPeople()[0]
    if (driver && away(driver) < limit) return true
    for (const { p } of game.pendingResumes?.() ?? []) {
      if (away({ x: p[0], z: p[2] }) < limit) return true
    }
    return false
  }
  const far = new FarGroup('Glacial small life',() => meshes,away,eye => away(eye) < POLAR_SEEN*faunaRange.value,'hidden',POLAR_SEEN)
  const warm = {
    // Start the slow mantle pipeline with the ground, before the fleet and hidden scenery.
    precompileLongestMeshes: () => angels.meshes.filter(mesh => mesh.material.transparent),
    precompileMeshes: () => meshes,
    precompileQualityMeshes: () => meshes,
    farGroups: () => [far],
    async warmCpuDuringBatch(next: (label: string) => Promise<void>) {
      if (!skins.done && nearNursery()) await skins.covered(next,'Small life under the ice',2)
    },
    prepareWorldCapture() {
      if (!skins.done && nearNursery()) skins.now()
    },
    dispose() {},
  }
  if (typeof game.add === 'function') game.add(warm,'Glacial small life')
  else skins.now()

  function place(t: number) {
    const plan = leads(), beluga = whiteWhales()
    if (plan !== prior || white !== beluga || worldSeaKind.value !== kind) {
      prior = plan
      white = beluga
      kind = worldSeaKind.value
      const home = planNursery(ctx.data,plan,ctx.arrival,narwhals(),beluga)
      // The residents own the room's lamp visits, even across a beluga replan.
      habitable = !!home
      if (home) {
        if (swim) swim.replan(home)
        else swim = new SmallSwim(home)
      }
      at = NaN
    }
    if (!habitable) return
    if (swim && (t !== at || epoch !== creatureRoomEpoch)) {
      epoch = creatureRoomEpoch
      at = t
      swim.home.sea = seaLevel()
      swim.place(t,worldVehicles(),activeFloeView())
    }
    return swim
  }

  return {
    /** After somebody shaped the bed (`IceFaunaHandle.reseat`): look for the nursery again, with the same bodies. */
    replan() { prior = undefined },
    triangles: (level: number) => angels.triangles(level)+cod.triangles(level),
    animals: () => habitable && swim ? [...angels.animals(swim.angels),...cod.animals(swim.school)] : [],
    update(t: number, dt: number, eye: Vector3, reach: number) {
      if (!skins.done && game.worldInView) {
        if (away(eye) < POLAR_SEEN * reach + 60 || nearNursery(60)) skins.now()
        else if (game.landingSettled !== false) {
          void skins.queued(2, () => game.worldInView && game.landingSettled !== false)
        }
      }
      const live = reach > 0 ? place(t) : undefined
      if (!live || !skins.done || !far.mayDraw(eye)) {
        for (const mesh of meshes) mesh.visible = false
        return
      }
      angels.sync(live.angels,eye,ctx.data.size,dt,reach)
      cod.sync(live.school,eye,ctx.data.size,dt,reach)
    },
    visit(t: number, visit: WildlifeVisitor) {
      const live = place(t)
      if (!live) return
      for (const a of live.angels) if (a.visible) visit(a.x,a.y,a.z,.28,2,'sea-angels','a sea angel',true,NOTICE)
      for (const a of live.school) if (a.visible) visit(a.x,a.y,a.z,.26,2,'silver-cod','a silver cod',true,PART)
    },
    dispose() {
      skins.drop()
      far.dispose()
      if (typeof game.remove === 'function') game.remove(warm,false)
      angels.dispose()
      cod.dispose()
    },
  }
}
