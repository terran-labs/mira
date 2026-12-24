/**
 * Ice floes in the game (issue #1019): the plan for the world in play and the system that runs it.
 *
 * The plan is rebuilt when the lead planner's open water is (a new world, a new sea level, a
 * `sea.leads.*` setting; watched through `seaLeadRevision()`), or a `sea.floes.*` setting changes.
 * Every input is the room's, so every client plans the same floes.
 */
import * as THREE from 'three/webgpu'
import { worldGravity } from '../../../../shared/params'
import {
  seaFloeDamping, seaFloeDrift, seaFloeGiant, seaFloeMassShare, seaFloePeriod, seaFloeRefMass, seaFloesPerBasin, seaFloesPerLead, seaFloeTipAtRim, seaFloeTipSmall,
} from '../../../../shared/seaFloeParams'
import type { Game, System } from '../../../core/Game'
import { waterTime } from '../../water/seaWaves'
import { seaLeadRevision } from '../seaIce'
import { SHELF_DROP, leadEdgeAt, type LeadPlan } from '../seaLeads'
import { Floes, type FloeRider, type FloeView } from './Floes'
import { emptyFloePlan, planFloes, type FloePlan, type FloeSite } from './plan'

export interface FloeGameHooks {
  /** The frozen sea's open water (ProceduralTerrain.seaLeads), or null with no terrain yet. */
  leads(): LeadPlan | null
  /** The world's seed and the terrain grid's cell, metres. */
  seed(): number
  cell(): number
  /** Every vehicle in the world, and whether this client runs its physics. */
  riders(): Iterable<FloeRider>
}

let active: Floes | null = null
/** The floes in play, for the terrain's `seaFloes()` and the room's sync; null with none mounted. */
export function activeFloes(): Floes | null { return active }
/** The minimap's view of the floes in play, or null (Terrain.seaFloes). */
export function activeFloeView(): FloeView | null { return active && active.count > 0 ? active.view() : null }

/** Shape kinds on the lead plan (seaLeads.ts): 0 lead, 1 pool, 2 great lead, 3 basin. */
const KIND_POOL = 1, KIND_GREAT = 2, KIND_BASIN = 3

/**
 * The stretches of open water that take floes, from the lead plan. A basin takes a spread of
 * sizes, a great lead a few calved slabs, a pool one small floe where one fits, an ordinary lead
 * none (it is too narrow to float one clear of its shelf).
 */
export function floeSites(leads: LeadPlan, perBasin: number, perLead: number): FloeSite[] {
  const kinds = (leads as LeadPlan & { kinds?: Uint8Array }).kinds
  const sites: FloeSite[] = []
  for (let s = 0; s + 1 < leads.shapes.length; s++) {
    const a = leads.shapes[s], b = leads.shapes[s + 1]
    // Without kinds on the plan (before the planner tags them): a single capsule is a pool, a chain a lead.
    const kind = kinds ? kinds[s] : b - a === 1 ? KIND_POOL : 0
    const count = kind === KIND_BASIN ? perBasin : kind === KIND_GREAT ? perLead : kind === KIND_POOL ? Math.min(1, perBasin) : 0
    if (count > 0) sites.push({ caps: leads.caps.subarray(a * 5, b * 5), kind: kind === KIND_GREAT ? 'lead' : 'basin', count })
  }
  return sites
}

/**
 * How far (x, z) lies inside water at least `depth` deep, metres, positive inside. The ice top
 * falls SHELF_DROP metres for every `shelf` metres in from the edge, starting one grid cell in
 * (seaLeads.ts iceTopGrid), so water `depth` deep begins `cell + depth / SHELF_DROP * shelf` inside
 * the edge. A stand-in for the planner's own `leadOpenAt`, which replaces it when it lands.
 */
export function deepInside(leads: LeadPlan, cell: number, depth: number, x: number, z: number): number {
  return -leadEdgeAt(leads, x, z) - (cell + depth / SHELF_DROP * leads.shelf)
}

/** Plan the floes of the world in play. */
export function planWorldFloes(leads: LeadPlan, seed: number, cell: number): FloePlan {
  if (leads.count === 0) return emptyFloePlan(leads.size, leads.sea)
  const open = (leads as LeadPlan & { openAt?: (x: number, z: number, depth: number) => number }).openAt
  const deep = open ? (x: number, z: number, depth: number) => open(x, z, depth) : (x: number, z: number, depth: number) => deepInside(leads, cell, depth, x, z)
  return planFloes(seed, leads.size, leads.sea, floeSites(leads, seaFloesPerBasin.value, seaFloesPerLead.value), deep,
    { giant: seaFloeGiant.value, drift: seaFloeDrift.value })
}

export function mountFloes(game: Game, hooks: FloeGameHooks): System & { floes: Floes } {
  let plan: FloePlan = emptyFloePlan()
  let planned = ''
  let revision = 0
  let tuned = ''
  const refresh = (): number => {
    const leads = hooks.leads()
    const key = `${leads ? seaLeadRevision() : -1}|${leads?.count ?? 0}|${hooks.seed()}|${seaFloesPerBasin.value}|${seaFloesPerLead.value}|${seaFloeGiant.value}|${seaFloeDrift.value}`
    if (key !== planned) {
      planned = key
      plan = leads ? planWorldFloes(leads, hooks.seed(), hooks.cell()) : emptyFloePlan()
      revision++
    }
    const t = `${seaFloeTipAtRim.value}|${seaFloeTipSmall.value}|${seaFloeRefMass.value}|${seaFloePeriod.value}|${seaFloeDamping.value}|${worldGravity.value}|${seaFloeMassShare.value}`
    if (t !== tuned) { tuned = t; revision++ }
    return revision
  }
  const floes = new Floes(game.scene, {
    plan: () => plan,
    tuning: () => ({
      tipGiant: seaFloeTipAtRim.value, tipSmall: seaFloeTipSmall.value, refMass: seaFloeRefMass.value, period: seaFloePeriod.value,
      damping: seaFloeDamping.value, giantRadius: seaFloeGiant.value / 2, gravity: Math.abs(worldGravity.value) || 9.81, massShare: seaFloeMassShare.value,
    }),
    revision: refresh,
    roomTime: () => waterTime(),
    riders: () => hooks.riders(),
    view: (out: THREE.Vector3) => out.copy(game.camera.position),
  }, game.world)
  active = floes
  return {
    floes,
    // Plan under the covered entry: a few hundred hashed tries, but not in the first frame of play.
    warmCpuDuringBatch: async (yieldFrame: (label: string) => Promise<void>) => {
      await yieldFrame('ice floes')
      refresh()
    },
    precompileMeshes: () => floes.precompileMeshes(),
    fixedUpdate: (dt: number) => { if (!game.isPaused) floes.fixedUpdate(dt) },
    renderUpdate: () => { floes.update() },
    dispose: () => {
      if (active === floes) active = null
      floes.dispose()
    },
  }
}
