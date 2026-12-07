/** Strength of a water-only lens effect as the camera crosses the physical surface. */
export function submergedOptics(kind: 'water' | 'lava' | null | undefined, depth: number): number {
  if (kind !== 'water' || !Number.isFinite(depth) || depth <= 0) return 0
  return depth >= 1 ? 1 : depth
}
