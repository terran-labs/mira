import type { SliceStep } from '../../../core/sliced'
import type { WorldPerson } from '../../people'
import { dayNow } from '../../sky/dayCycle'
import { ReefDwellers, octopusSteps } from './dwellers'
import { sandCircles } from './puffers'
import { circleMaterial } from './models/rakedSand'
import { FaunaBatch } from '../worldFauna/batch'
import type { SeaCast, SeaStage } from './family'
import type { TropicSeaPlan } from './world'

/** Sculpted an animal at a time (#866). */
export function* reef(stage: SeaStage, initial: TropicSeaPlan): Generator<SliceStep, SeaCast<TropicSeaPlan>> {
  const octopuses = yield* octopusSteps(stage.group, stage.coat, stage.later)
  const dwellers = new ReefDwellers(stage.group, stage.coat, stage.mobile, octopuses)
  yield
  const sand = new FaunaBatch()
  const material = circleMaterial(stage.look)
  sand.standIn(stage.group, material, material, !stage.mobile, 1)
  const puffers = yield* sandCircles(stage, sand)
  const company: WorldPerson[] = []
  let plan = initial, shown = NaN
  return {
    *built() {
      yield* sand.buildSteps(stage.group, material, material, !stage.mobile)
      // The ridges catch the puffer's shadow. They do not need their own
      // shadow pass against the bed a few millimetres underneath.
      for (const child of stage.group.children) {
        if ('material' in child && child.material === material) child.castShadow = false
      }
      yield* dwellers.builtSteps()
    },
    sceneryTriangles: i => sand.triangles[i],
    *meshes() {
      yield* dwellers.meshes
      yield* sand.warmMeshes(stage.game.camera)
    },
    update(frame, current) {
      plan = current
      shown = frame.t
      company.length = 0
      for (const p of frame.people) company.push(p)
      for (const v of frame.vehicles) company.push(v)
      // The people list repeats each driver without their velocity. Judge a
      // quiet approach from the shared hulls, once per driver.
      dwellers.update(shown, frame.dt, plan, frame.view, frame.bodies, company, frame.vehicles)
      puffers.update(frame, plan, company)
      sand.sync()
    },
    visit(visit) {
      const t = Number.isFinite(shown) ? shown : dayNow()
      dwellers.visit(visit, t, plan)
      puffers.visit(visit, t, plan)
    },
    whereabouts(animal, t, current) {
      return dwellers.whereabouts(animal, t, current) ?? puffers.whereabouts(animal, t, current)
    },
    hide() { dwellers.hide(); puffers.hide(); sand.sync() },
    dispose() { dwellers.dispose(); sand.dispose(); material.dispose() },
  }
}
