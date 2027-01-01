import type { InstancedBufferGeometry, InstancedMesh, Material, Mesh, Object3D } from 'three/webgpu'
import type { GearId } from '../gear/Gear'
import { recordEntryWarmIssue } from './diagnostics'

/** What a player can call up: the gear on the rack, and the Zorb's shield. */
export type GearPiece = GearId | 'zorb'

/** A shot of any kind can end in these: the light, the ring, the sparks, the plasma and the mark it leaves. */
const IMPACT = ['gear impact light', 'gear impact ring', 'gear ring edge', 'gear plasma', 'gear plasma light', 'gear scorch',
  'spark-batch-additive', 'spark-batch-solid', 'firework ground glow']

/**
 * The shaders each piece wears, by material, with everything it can leave behind (#1477). With gfx.lateShaders on, a
 * covered entry asks for them after all it waits for, before anything else that is late, unless somebody can use the
 * piece near the landing. The red glow and the Yoink's wave are plain materials whose shader something else in the
 * world may share, so they stay with what the entry waits for.
 */
const WEARS: Record<GearPiece, readonly string[]> = {
  beam: ['gear beam glow', 'gear underwater comet', ...IMPACT],
  red: ['thunder charge', 'gear beam glow', 'gear underwater comet', ...IMPACT],
  pester: ['gear pester light', 'gear pester haze', ...IMPACT],
  bungee: ['gear bungee tether', 'gear bungee spark'],
  yoink: ['gear yoink lift field', 'gear ring edge'],
  portal: ['portal-vortex-a', 'portal-vortex-b', 'spark-batch-additive', 'gear plasma', 'gear plasma light'],
  zorb: ['zorb-shield'],
}
export const GEAR_PIECES = Object.keys(WEARS) as GearPiece[]

/** Metres: whoever is nearer than this at the landing can be seen using gear. */
export const GEAR_SEEN = 300
/** Milliseconds a press waits for its shaders. After that the piece works without its effect. */
export const GEAR_WAIT_MS = 1000
/** Milliseconds after which a press nobody has asked about was let go of. */
const PRESS_GONE_MS = 250

const plain = (material: string | undefined): string => (material ?? '').replace(/[ -]beyond[ -]water$/, '')
const wearers = new Map<string, GearPiece[]>()
for (const piece of GEAR_PIECES) for (const material of WEARS[piece]) wearers.set(material, [...wearers.get(material) ?? [], piece])

/** The pieces that wear this material, none when it is not gear. */
export const gearWearing = (material: string | undefined): readonly GearPiece[] => wearers.get(plain(material)) ?? []

/** Whether a shader can be asked for last: gear of which no wearer is `near`. */
export function isLateGear(material: string | undefined, near: ReadonlySet<GearPiece>): boolean {
  const pieces = gearWearing(material)
  // Wildlife uses the Zorb material on contact without waiting for a gear
  // press. One covered draw can warm only one of its post variants.
  return pieces.length > 0 && pieces.every(piece => piece !== 'zorb' && !near.has(piece))
}

/** Whether this mesh draws anything now. An idle pool of gear stays in the scene with nothing in it. */
function drawsSomething(mesh: Mesh): boolean {
  const { drawRange } = mesh.geometry
  if (drawRange.count === 0) return false
  if ((mesh as InstancedMesh).isInstancedMesh) return (mesh as InstancedMesh).count > 0
  const batch = mesh.geometry as InstancedBufferGeometry
  return !batch.isInstancedBufferGeometry || batch.instanceCount > 0
}

/** Gear that is at work anywhere in the scene, in the picture or not: an open portal, fireworks, a cord, a worn shield. */
export function gearAtWork(scene: Object3D, near: Set<GearPiece>): void {
  scene.traverseVisible(object => {
    const mesh = object as Mesh
    if (!mesh.isMesh) return
    for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material as Material]) {
      const pieces = gearWearing(material?.name)
      if (pieces.length && drawsSomething(mesh)) for (const piece of pieces) near.add(piece)
    }
  })
}

/** Materials left for later and not built yet, with when they will be. */
const building = new Map<string, Promise<void>>()
/** Since when each piece's press has waited, and when it was last seen waiting. */
const presses = new Map<GearPiece, { since: number; last: number }>()

/** The pieces somebody waits for with a press now, the longest first. */
export function pressedGear(now = performance.now()): GearPiece[] {
  if (!presses.size) return []
  return [...presses].filter(([, press]) => now - press.last <= PRESS_GONE_MS).sort((a, b) => a[1].since - b[1].since).map(([piece]) => piece)
}

/** These materials' shaders are to come. */
export function gearAsked(asked: readonly { material: string; ready: Promise<void> }[]): void {
  for (const { material, ready } of asked) {
    const name = plain(material), before = building.get(name)
    // The two halves of a thing at the water, and each target it is drawn on, have a shader of their own.
    const all: Promise<void> = (before ? Promise.all([before, ready]) : ready).then(() => {
      if (building.get(name) === all) building.delete(name)
    })
    building.set(name, all)
  }
}

/**
 * Whether a player's press of this piece has to wait, because one of its shaders is still being built. `pressed` says
 * that somebody is waiting now, and starts the second after which the piece works without its effect rather than not at all.
 */
export function gearWaits(piece: GearPiece, pressed: boolean, now = performance.now()): boolean {
  if (!building.size) return false
  const missing = WEARS[piece].filter(material => building.has(material))
  if (!missing.length || !pressed) return missing.length > 0
  const press = presses.get(piece)
  // A press nobody has asked about for a moment was let go of: the next one is a new one.
  if (!press || now - press.last > PRESS_GONE_MS) { presses.set(piece, { since: now, last: now }); return true }
  press.last = now
  if (now - press.since < GEAR_WAIT_MS) return true
  for (const material of missing) building.delete(material)
  presses.delete(piece)
  recordEntryWarmIssue('Gear effect not ready in time')
  console.error('[mira] bug: gear works without its effect, whose shader took longer than a second:', piece, missing.join(', '))
  return false
}
