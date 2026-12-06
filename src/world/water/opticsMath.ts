/** Strength of a water-only lens effect as the camera crosses the physical surface. */
export function submergedOptics(kind: 'water' | 'lava' | null | undefined, depth: number): number {
  return kind === 'water' && Number.isFinite(depth) ? Math.max(0, Math.min(1, depth)) : 0
}
