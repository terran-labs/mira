import type { SliceStep } from '../../../core/sliced'
import type { WorldPerson } from '../../people'
import { dayNow } from '../../sky/dayCycle'
import { ReefDwellers, octopusSteps } from './dwellers'
import { sandCircles } from './puffers'
import type { SeaCast, SeaStage } from './family'
import type { TropicSeaPlan } from './world'

/** Sculpted an animal at a time (#866). */
export function* reef(stage: SeaStage, initial: TropicSeaPlan): Generator<SliceStep, SeaCast<TropicSeaPlan>> {
  const octopuses = yield* octopusSteps(stage.group, stage.coat, stage.later)
  const dwellers = new ReefDwellers(stage.group, stage.coat, stage.mobile, octopuses)
  yield
  const puffers = yield* sandCircles(stage)
  const company: WorldPerson[] = []
  let plan = initial, shown = NaN
  return {
    built: () => dwellers.builtSteps(),
    meshes: () => dwellers.meshes,
    update(frame, current) {
      plan = current
      shown = frame.t
      company.length = 0
      for (const p of frame.people) company.push(p)
      for (const v of frame.vehicles) company.push(v)
      dwellers.update(shown, frame.dt, plan, frame.view, frame.bodies, company)
      puffers.update(frame, plan, company)
    },
    visit(visit) {
      const t = Number.isFinite(shown) ? shown : dayNow()
      dwellers.visit(visit, t, plan)
      puffers.visit(visit, t, plan)
    },
    whereabouts(animal, t, current) {
      return dwellers.whereabouts(animal, t, current) ?? puffers.whereabouts(animal, t, current)
    },
    hide() { dwellers.hide(); puffers.hide() },
    dispose() { dwellers.dispose() },
  }
}
