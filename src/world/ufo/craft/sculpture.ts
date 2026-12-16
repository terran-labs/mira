import { splineProfile, type CraftMeshes, type PartRole, type ProfilePoint, type V3 } from './mesh'

export const TAU = Math.PI * 2

/** Revolve top-to-bottom profile stations, with azimuthal relief baked before normals are welded. */
export function sculptedHull(
  m: CraftMeshes, role: PartRole, controls: readonly (readonly [number, number])[],
  radius: number, height: number, rows: number, seg: number,
  section: (p: ProfilePoint, a: number) => readonly [number, number],
): void {
  const profile = splineProfile(controls.map(([r, y]) => ({ r, y })), rows)
  m.ringGrid(role, profile.map(p => Array.from({ length: seg }, (_, j): V3 => {
    const a = -TAU * j / seg
    const [r, y] = section(p, a)
    return [radius * r * Math.cos(a), height * y, radius * r * Math.sin(a)]
  })))
}

/** A closed annulus with a bevelled section and an optional sweep around the axis. */
export function annulus(
  m: CraftMeshes, role: PartRole, profile: readonly (readonly [number, number])[], seg: number,
  section: (r: number, y: number, a: number) => V3,
): void {
  m.ringGrid(role, profile.map(([r, y]) => Array.from(
    { length: seg }, (_, j) => section(r, y, -TAU * j / seg),
  )), true, true)
}

/** The mesh core's parallel-transport tube is wound inward. Turn the new surface outward. */
export function outerTube(m: CraftMeshes, role: PartRole, pts: V3[], radii: number[], sides: number, sway = false): void {
  const part = m.parts[role]
  const normalStart = part.normals.length, indexStart = part.indices.length
  m.tube(role, pts, radii, sides, sway)
  for (let i = normalStart; i < part.normals.length; i++) part.normals[i] *= -1
  for (let i = indexStart; i < part.indices.length; i += 3) {
    const b = part.indices[i + 1]
    part.indices[i + 1] = part.indices[i + 2]
    part.indices[i + 2] = b
  }
}
