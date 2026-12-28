import { recordStartupPhase } from '../../../core/diagnostics'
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
  const { game } = stage
  // Build the relief during covered CPU preparation as before. Only the
  // pipeline can wait, and only with asynchronous compilation available.
  let sandReady = game.backend !== 'webgpu' || !game.warmHiddenMeshes
  let firstView: number | undefined
  let cancelWarm: (() => void) | undefined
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
      // A link or a saved game can start right beside a circle. In that
      // case prepare it with the rest of the reef before lifting the cover.
      if (!cancelWarm && !game.worldInView && puffers.inRange(game.camera.position, plan)) sandReady = true
      if (sandReady) yield* sand.warmMeshes(game.camera)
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
      if (!sandReady && !cancelWarm && game.worldInView && plan.puffers.dwellers.length) {
        // Three builds the node graph synchronously before requesting the
        // pipeline. Give the first visible frame to the arrival itself.
        firstView ??= game.frames
        if (game.frames === firstView) return
        // Both stand-ins have the same material. Submit just one speck,
        // without the shadow pass or the geometry of any of the nests.
        const [sample] = sand.warmMeshes(game.camera)
        sample.castShadow = false
        const start = performance.now()
        cancelWarm = game.warmHiddenMeshes([sample], () => {
          sandReady = true
          recordStartupPhase('puffer sand warmup', start)
        })
      }
      if (sandReady) sand.sync()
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
    dispose() { cancelWarm?.(); dwellers.dispose(); sand.dispose(); material.dispose() },
  }
}
