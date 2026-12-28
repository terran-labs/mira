import type { InstancedMesh, Object3D } from 'three/webgpu'

/** The shared surface of all bodies, drawn in instances: a shader of its own under the body's material name.
 * The Cyber's arms, springs, callipers and solar cover wear it, and the hardware of the Omega's tracks. */
const INSTANCED = 'instanced vehicle surface'

/**
 * Shaders that only one kind of vehicle wears, and that no player sees at the landing unless such a vehicle stands there
 * (#1477): its rider's head and cloth, and its panes. With gfx.lateShaders on, a covered entry asks for them last and
 * does not wait for them. Everything else on those vehicles shares shaders with the player's own.
 */
const PARTS: Record<string, readonly string[]> = {
  'rey-sculpt-head': ['omega', 'rey'], 'rey-drape': ['omega', 'rey'], glass: ['omega'], 'cyber-glass': ['cyber'], [INSTANCED]: ['omega', 'cyber'],
}
/** Metres: a vehicle nearer than this at the landing is seen, so its parts belong under the cover. None drives further than this in the second they take. */
const SEEN = 300

const partOf = (material: string | undefined): readonly string[] | undefined => PARTS[(material ?? '').replace(/ showroom \d$/, '')]

/** The name to hold a shader back by: its material's, unless that one name stands for two shaders. */
export function shaderName(object: object, material: { name?: string; userData?: Record<string, unknown> } | undefined): string | undefined {
  const mesh = object as InstancedMesh
  // The Buggy's stators light their tips by themselves: another shader again, and in sight.
  return mesh.isInstancedMesh && material?.userData?.mergedPalette === true && !mesh.geometry.hasAttribute('statorGlow') ? INSTANCED : material?.name
}

/** The vehicles that wear this material, when it is one of these parts. */
export const lateVehiclePartOwners = (material: string): readonly string[] => partOf(material) ?? []

/** The player's own vehicle and every other one near `at`, by the name its model carries. Parked models are not in the scene. */
export function vehiclesSeen(scene: Object3D, own: Object3D | undefined, at: { x: number; z: number }, size: number): Set<string> {
  const seen = new Set<string>(), away = (d: number) => size > 0 ? Math.abs(d - size * Math.round(d / size)) : Math.abs(d)
  for (const object of scene.children) {
    const kind = /^(omega|cyber|rey)/.exec(object.name)?.[1]
    if (kind && (object === own || Math.hypot(away(object.position.x - at.x), away(object.position.z - at.z)) < SEEN)) seen.add(kind)
  }
  return seen
}

/** Whether a shader can be asked for last: a part of vehicles of which none is `seen`. */
export function isLateVehiclePart(material: string | undefined, seen: ReadonlySet<string>): boolean {
  return partOf(material)?.every(kind => !seen.has(kind)) ?? false
}

let waiting: { kinds: ReadonlySet<string>; ready: Promise<void> } | null = null

/** These materials' shaders are on their way. Until then such a rider is not shown, and a switch to such a vehicle waits. */
export function vehiclePartsAsked(materials: readonly string[], ready: Promise<void>): void {
  const kinds = new Set(materials.flatMap(name => partOf(name) ?? []))
  if (!kinds.size) return
  const mine = waiting = { kinds, ready }
  void ready.then(() => { if (waiting === mine) waiting = null })
}

/** When this kind's parts can be drawn, or null when they can be now. */
export function vehiclePartsWait(kind: string): Promise<void> | null { return waiting?.kinds.has(kind) ? waiting.ready : null }
