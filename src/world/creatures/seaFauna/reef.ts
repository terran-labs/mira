import type { WorldPerson } from '../../people'
import { dayNow } from '../../sky/dayCycle'
import { ReefDwellers } from './dwellers'
import { sandCircles } from './puffers'
import type { SeaCast, SeaStage } from './family'
import type { TropicSeaPlan } from './world'

export function reef(stage: SeaStage, initial: TropicSeaPlan): SeaCast<TropicSeaPlan> {
  const dwellers = new ReefDwellers(stage.group, stage.coat, stage.mobile)
  const puffers = sandCircles(stage)
  const company: WorldPerson[] = []
  let plan = initial, shown = NaN
  return {
    built() { dwellers.built() },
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
    whereabouts: puffers.whereabouts,
    hide() { dwellers.hide(); puffers.hide() },
    dispose() { dwellers.dispose() },
  }
}
