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
/**
 * Metres: a vehicle nearer than this at the landing is seen, so its parts belong under the cover. None drives further than this in the second they take.
 * Known and on purpose (#1477): another player's Cyber, Omega or Rey that already stands further off at the landing is not hidden, and lacks its panes,
 * arms or head for the second or two until they are built. Its parts go first of all vehicles (Game.leaveHeldBack). At that distance nobody makes them
 * out, and hiding a vehicle people can meet would be the worse fault.
 */
const SEEN = 300

const partName = (material: string | undefined): string => (material ?? '').replace(/ showroom \d$/, '')

/** The name to hold a shader back by: its material's, unless that one name stands for two shaders. */
export function shaderName(object: object, material: { name?: string; userData?: Record<string, unknown> } | undefined): string | undefined {
  const mesh = object as InstancedMesh
  // The Buggy's stators light their tips by themselves: another shader again, and in sight.
  return mesh.isInstancedMesh && material?.userData?.mergedPalette === true && !mesh.geometry.hasAttribute('statorGlow') ? INSTANCED : material?.name
}

/** The vehicles that wear this material, when it is one of these parts. */
export const lateVehiclePartOwners = (material: string): readonly string[] => PARTS[partName(material)] ?? []

const VEHICLE_KIND_RE = /^(omega|cyber|rey)/

function seenVehicleKind(object: Object3D): string | undefined {
  const direct = VEHICLE_KIND_RE.exec(object.name)?.[1]
  if (direct) return direct
  // Real Vehicle roots are unnamed Groups whose direct child carries the skin/rig name (`omega`, `omega-6x6`, `rey-rig`, `cyber`).
  for (let i = 0; i < object.children.length; i++) {
    const child = VEHICLE_KIND_RE.exec(object.children[i].name)?.[1]
    if (child) return child
  }
  return undefined
}

/** The player's own vehicle and every other one near `at`, by the name its model carries. Parked models are not in the scene. */
export function vehiclesSeen(scene: Object3D, own: Object3D | undefined, at: { x: number; z: number }, size: number, within = SEEN): Set<string> {
  const seen = new Set<string>(), away = (d: number) => size > 0 ? Math.abs(d - size * Math.round(d / size)) : Math.abs(d)
  for (const object of scene.children) {
    // A convoy's origin is not a vehicle position. It supplies its entry
    // materials separately. Still give its remaining parts priority in play.
    if (within !== Infinity && object.userData.vehicleFleet) continue
    const kind = seenVehicleKind(object)
    if (kind && (object === own || Math.hypot(away(object.position.x - at.x), away(object.position.z - at.z)) < within)) seen.add(kind)
  }
  return seen
}

/** Whether a shader can be asked for last: a part of vehicles of which none is `seen`. */
export function isLateVehiclePart(material: string | undefined, seen: ReadonlySet<string>, required?: ReadonlySet<string>): boolean {
  const part = partName(material)
  return !required?.has(part) && (PARTS[part]?.every(kind => !seen.has(kind)) ?? false)
}

/** By kind, when its parts can be drawn. */
const waits = new Map<string, Promise<void>>()
/** The kinds somebody waits for, or that stand in the world already, in the order they are to come. */
let wanted: string[] = []
const KINDS = ['cyber', 'omega', 'rey']

/** These materials' shaders are to come. Until then such a rider is not shown, and a switch to such a vehicle waits. */
export function vehiclePartsAsked(materials: readonly string[], ready: Promise<void>): void {
  for (const kind of new Set(materials.flatMap(lateVehiclePartOwners))) {
    const before = waits.get(kind)
    const all: Promise<void> = (before ? Promise.all([before, ready]) : ready).then(() => {
      if (waits.get(kind) !== all) return
      waits.delete(kind)
      wanted = wanted.filter(other => other !== kind)
    })
    waits.set(kind, all)
  }
}

/** Somebody is about to see this kind. `first` when it is the player who waits for it. */
export function wantVehicle(kind: string, first = false): void {
  if (!waits.has(kind) || (first ? wanted[0] === kind : wanted.includes(kind))) return
  wanted = first ? [kind, ...wanted.filter(other => other !== kind)] : [...wanted, kind]
}

/** Whether somebody waits for a vehicle with this part, or one stands in the world without it. */
export const vehicleAwaited = (material: string): boolean => lateVehiclePartOwners(material).some(kind => wanted.includes(kind))

/** Which of these parts' shaders comes first: those of the vehicles somebody waits for, then one kind whole after the other. */
export function vehicleTurn(material: string): number {
  const order = [...wanted, ...KINDS]
  return Math.min(order.length, ...lateVehiclePartOwners(material).map(kind => order.indexOf(kind)).filter(at => at >= 0))
}

/** Whether this kind's parts are still to come. Only a look: nobody waits for a vehicle by asking this. */
export const vehiclePartsMissing = (kind: string): boolean => waits.has(kind)

/** When this kind's parts can be drawn, or null when they can be now. Whoever asks wants to show one, so its parts come next. */
export function vehiclePartsWait(kind: string, first = false): Promise<void> | null {
  const ready = waits.get(kind)
  if (!ready) return null
  wantVehicle(kind, first)
  return ready
}
