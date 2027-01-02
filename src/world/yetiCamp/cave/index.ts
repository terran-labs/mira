/**
 * Interior Glacial Yeti cavern civilization orchestrator (#1272).
 *
 * Places the illuminated interior central campfire directly beneath the natural rock convection
 * chimney, mounts the merged interior village huts & cultural decorations, launches the rising
 * chimney smoke & ember updraft visible from both inside and outside on the ridge, and warms the
 * village geometry and indoor Yeti coats via zero-light TSL shader warmth.
 */
import * as THREE from 'three/webgpu'
import { faunaRange, residentMid, residentNear, residentsOn } from '../../../../shared/faunaParams'
import { nearestImage } from '../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../core/quality'
import { orTakenBack, type SliceStep } from '../../../core/sliced'
import { retire } from '../../../core/retire'
import { markStaticCurveTree } from '../../curve'
import { campFadeFactor } from '../../sky/glacialOrbit'
import { FLOOR_LIFT, floorAt, type CavernPlacement } from '../../terrain/caves/cavernShape'
import { findYetiHomeCavern } from '../../terrain/caves/yetiHomeCave'
import type { WorldFaunaContext } from '../../creatures/worldFauna'
import type { fireLight } from '../fire/warmth'
import { keeping, shapeSteps } from '../../creatures/keepsakes'
import { createCampFire, hearthSteps } from '../fire'
import { createChimneyPlume } from './chimneyPlume'
import { approachShapeSteps } from './approachLights'
import { caveAlone } from './layout'
import { interiorVillageSteps, villageShapeSteps } from './village'

/** Metres from the eye within which the village is drawn on this machine. */
export const caveVillageReach = (mobile: boolean): number => (mobile ? 480 : 850) * faunaRange.value

export interface YetiCaveVillageHandle {
  readonly root: THREE.Group
  mount(): void
  readonly meshes: readonly THREE.Mesh[]
  update(roomSeconds: number, night: number, look: 1 | 2 | 3, campFade?: number): void
  dispose(): void
}

type VillageContext = Pick<WorldFaunaContext, 'data' | 'sampler' | 'interiorVisible'> & {
  game: Pick<WorldFaunaContext['game'], 'camera' | 'scene'>
}

/** Exact cavern floor height relative to interior hearth origin (local +Z = +dir, +X = -t). */
const floorOf = (cavern: CavernPlacement) => {
  const s = cavern.yetiSanctuary!, base = s.hearthY + FLOOR_LIFT
  return (_lx: number, lz: number) => floorAt(cavern, s.hearthS + lz) + FLOOR_LIFT - base
}

const stoneSteps = (cavern: CavernPlacement, seed: number) => shapeSteps('cave hearth stones', [caveAlone(cavern), seed], floorOf(cavern),
  ground => hearthSteps({ seed: seed ^ 0x1272f, mobile: true, ground }), stones => stones)

/** The shapes of the village as a stroke of a brush leaves it, made while the old one still stands (keepsakes.ts, #1504). Those that stay cost nothing. */
export function* caveVillageAhead({ data, sampler }: Pick<WorldFaunaContext, 'data' | 'sampler'>): Generator<SliceStep, void> {
  const cavern = findYetiHomeCavern(data), mobile = resolvedQualityProfile() === 'mobile'
  if (!cavern?.yetiSanctuary || !keeping()) return
  if (cavern.yetiSanctuary.snowApproach) yield* approachShapeSteps(cavern, data.seed, mobile, (x, z) => sampler.heightAt(x, z))
  yield* villageShapeSteps(cavern, data.seed, mobile, floorOf(cavern))
  yield* stoneSteps(cavern, data.seed)
  // The family changes in a frame of its own.
  yield
}

export function* caveVillageSteps(
  ctx: VillageContext,
  light?: ReturnType<typeof fireLight>,
): Generator<SliceStep, YetiCaveVillageHandle | null> {
  // A player can choose another planet while either plume is registered
  // with the water renderer, before the camp owns the new village.
  return yield* orTakenBack(made => buildVillage(made, ctx, light))
}

function* buildVillage(
  made: { drop(): void },
  { data, sampler, game, interiorVisible }: VillageContext,
  light?: ReturnType<typeof fireLight>,
): Generator<SliceStep, YetiCaveVillageHandle | null> {
  const cavern: CavernPlacement | undefined = findYetiHomeCavern(data)
  const s = cavern?.yetiSanctuary
  if (!cavern || !s) return null

  const mobile = resolvedQualityProfile() === 'mobile'
  const size = data.size
  const hearthBaseY = s.hearthY + FLOOR_LIFT
  const ground = floorOf(cavern)

  const root = new THREE.Group()
  root.name = 'Yeti cave civilization'
  root.rotation.y = Math.atan2(cavern.dirX, cavern.dirZ)

  const village = yield* interiorVillageSteps(cavern, data.seed, mobile, ground, (x, z) => sampler.heightAt(x, z))
  if (!village) return null
  made.drop = village.dispose

  yield
  const seed = data.seed ^ 0x1272f
  const stones = yield* stoneSteps(cavern, data.seed)
  const fire = createCampFire({ seed, mobile, ground, stones, worldSize: size, place: 'cave', light })
  fire.tint.value.setScalar(0) // The hearth has no world position until mounted.
  made.drop = () => { fire.dispose(); village.dispose() }
  yield
  // Slightly fuller interior village hearth glow scale.
  fire.root.scale.setScalar(1.18)

  const shaftHeight = Math.max(12, s.chimneyRimY - hearthBaseY)
  const chimney = createChimneyPlume(data.seed, shaftHeight, s.chimneyRadius, mobile)

  made.drop = () => { chimney.dispose(); fire.dispose(); village.dispose() }
  yield
  const hall = new THREE.Group()
  hall.name = 'Hall'
  hall.add(village.root, fire.root)
  root.add(hall, village.exterior, chimney.mesh)
  markStaticCurveTree(root)

  const meshes: THREE.Mesh[] = []
  root.traverse(node => { if (node instanceof THREE.Mesh) meshes.push(node) })

  let placed = false, disposed = false

  const update = (roomSeconds: number, night: number, look: 1 | 2 | 3, campFade = 1) => {
    if (disposed) return
    const eye = game.camera.position
    if (!Number.isFinite(eye.x + eye.y + eye.z)) return
    const x = nearestImage(s.hearthX, eye.x, size)
    const z = nearestImage(s.hearthZ, eye.z, size)
    if (!placed || root.position.x !== x || root.position.z !== z) {
      root.position.set(x, hearthBaseY, z)
      root.updateMatrixWorld(true)
      placed = true
    }
    const distance = Math.hypot(x - eye.x, hearthBaseY - eye.y, z - eye.z)
    const cutoff = caveVillageReach(mobile)
    const visible = residentsOn.value > 0 && (distance < 150 || distance < cutoff)
    if (!visible) {
      if (root.visible) {
        root.visible = false
        fire.update(0, 0, 0, 1, 0, 0)
      }
      return
    }
    root.visible = true
    const detail: 0 | 1 | 2 = distance < residentNear.value * 1.25 ? 2 : distance < residentMid.value * 1.25 ? 1 : 0
    // Keep the interior cavern hearth brightly burning even at noon (cave interior is sheltered!).
    const interiorNight = Math.max(0.72, night)
    const villageFade = Math.min(campFadeFactor(distance, cutoff), campFade)
    village.update(roomSeconds, detail, night, eye, villageFade)
    hall.visible = interiorVisible?.(cavern) !== false
    if (hall.visible) fire.update(roomSeconds, interiorNight, detail, look, villageFade, villageFade)
    chimney.update(roomSeconds, night, hall.visible, villageFade)
  }

  return {
    root,
    meshes,
    // Publish only once both fires are ready. Reverse this order on disposal.
    mount() {
      fire.warm(village.root, 28)
      game.scene.add(root)
    },
    update,
    dispose() {
      if (disposed) return
      disposed = true
      root.removeFromParent()
      retire(root)
      chimney.dispose()
      fire.dispose()
      village.dispose()
      root.clear()
      meshes.length = 0
    },
  }
}
