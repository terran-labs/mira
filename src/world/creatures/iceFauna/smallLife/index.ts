import type { Group, Vector3 } from 'three/webgpu'
import { LateJob, type SliceStep } from '../../../../core/sliced'
import { markStaticCurveTree } from '../../../curve'
import { worldVehicles } from '../../../people'
import { creatureRoomEpoch } from '../../events'
import { seaLevel } from '../../../seaLevel'
import { activeFloeView } from '../../../terrain/floes/mount'
import type { FloePlan } from '../../../terrain/floes/plan'
import type { LeadPlan } from '../../../terrain/seaLeads'
import { worldSeaKind } from '../../../terrain/settings'
import type { WildlifeVisitor } from '../../../wildlifeRegistry'
import type { IceFaunaContext } from '..'
import type { NarwhalPod } from '../narwhals'
import { PolarDraw } from './draw'
import { NOTICE, PART, SmallSwim } from './motion'
import { ANGELS, CLUSTERS, COD, planNursery, type Point } from './nursery'

/** The ice family owns the clock, the wildlife source and the lanes. The
 * white whales supply their home on worlds which carry them too. */
export function smallLife(ctx: IceFaunaContext, group: Group,
  leads: () => LeadPlan | null, narwhals: () => NarwhalPod | null, whiteWhales: () => Point | null,
  floes: () => FloePlan | undefined) {
  const { game, data } = ctx
  let prior: LeadPlan | null | undefined, white: Point | null | undefined, ice: FloePlan | undefined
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
  const warm = {
    // Start the slow mantle pipeline with the ground, before the fleet and hidden scenery.
    precompileLongestMeshes: () => angels.meshes.filter(mesh => mesh.material.transparent),
    precompileMeshes: () => meshes,
    precompileQualityMeshes: () => meshes,
    warmCpuDuringBatch: (next: (label: string) => Promise<void>) => skins.covered(next,'Small life under the ice'),
    dispose() {},
  }
  if (typeof game.add === 'function') game.add(warm,'Glacial small life')
  else skins.now()

  function place(t: number) {
    const plan = leads(), beluga = whiteWhales(), slabs = floes()
    if (plan !== prior || white !== beluga || ice !== slabs || worldSeaKind.value !== kind) {
      ice = slabs
      prior = plan
      white = beluga
      kind = worldSeaKind.value
      const home = planNursery(data,plan,ctx.arrival,narwhals(),beluga,slabs)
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
    triangles: (level: number) => angels.triangles(level)+cod.triangles(level),
    animals: () => habitable && swim ? [...angels.animals(swim.angels),...cod.animals(swim.school)] : [],
    update(t: number, dt: number, eye: Vector3, reach: number) {
      if (!skins.done && game.worldInView) void skins.sliced()
      const live = reach > 0 ? place(t) : undefined
      if (!live || !skins.done) {
        for (const mesh of meshes) mesh.visible = false
        return
      }
      angels.sync(live.angels,eye,data.size,dt,reach)
      cod.sync(live.school,eye,data.size,dt,reach)
    },
    visit(t: number, visit: WildlifeVisitor) {
      const live = place(t)
      if (!live) return
      for (const a of live.angels) if (a.visible) visit(a.x,a.y,a.z,.28,2,'sea-angels','a sea angel',true,NOTICE)
      for (const a of live.school) if (a.visible) visit(a.x,a.y,a.z,.26,2,'silver-cod','a silver cod',true,PART)
    },
    dispose() {
      skins.drop()
      if (typeof game.remove === 'function') game.remove(warm,false)
      angels.dispose()
      cod.dispose()
    },
  }
}
