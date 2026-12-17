/**
 * Extend a ground-entry ramp toe cleanly down into the actual local terrain height so no ramp foot
 * ever hovers in mid-air above sloped terrain (#552).
 */
export function anchorRampPointsToTerrain(
  pts: readonly (readonly [number, number, number])[],
  halfWidth: number,
  localGroundY?: (lx: number, lz: number) => number,
  groundEntry = false,
): readonly (readonly [number, number, number])[] {
  if (!localGroundY || pts.length < 2) return pts
  const p0 = pts[0], p1 = pts[1]
  // Only anchor ground-level ramp entries (elevated jump ramps start high on upper decks).
  if (!groundEntry && p0[1] > 1.5) return pts
  const dx = p1[0] - p0[0], dz = p1[2] - p0[2]
  const segLen = Math.hypot(dx, dz)
  if (segLen < 1e-4) return pts
  const tx = dx / segLen, tz = dz / segLen
  const rx = -tz, rz = tx

  const sampleWidth = (cx: number, cz: number): { min: number; max: number } => {
    const gc = localGroundY(cx, cz)
    const gl = localGroundY(cx - rx * halfWidth, cz - rz * halfWidth)
    const gr = localGroundY(cx + rx * halfWidth, cz + rz * halfWidth)
    return { min: Math.min(gc, gl, gr), max: Math.max(gc, gl, gr) }
  }

  const entryG = sampleWidth(p0[0], p0[2])
  // Case A: Ramp toe hovers above sloped ground -> prepend a smooth earth-hugging approach apron.
  if (p0[1] > entryG.min + 0.08) {
    const maxApronTan = Math.tan((19 * Math.PI) / 180)
    let apronLen = Math.max(4.0, Math.min(20.0, (p0[1] - (entryG.min - 0.18)) / maxApronTan))
    let toeX = p0[0] - tx * apronLen
    let toeZ = p0[2] - tz * apronLen
    let toeG = sampleWidth(toeX, toeZ)
    // One refinement pass if terrain slopes further down along the apron extension.
    if (p0[1] > toeG.min + 0.08) {
      apronLen = Math.max(apronLen, Math.min(24.0, (p0[1] - (toeG.min - 0.20)) / maxApronTan))
      toeX = p0[0] - tx * apronLen
      toeZ = p0[2] - tz * apronLen
      toeG = sampleWidth(toeX, toeZ)
    }
    const toeY = toeG.min - 0.16
    const apronSteps = 3
    const extended: [number, number, number][] = []
    for (let s = 0; s < apronSteps; s++) {
      const u = s / apronSteps
      const smooth = u * u * (3 - 2 * u)
      const yBlend = u * 0.72 + smooth * 0.28
      extended.push([
        toeX + (p0[0] - toeX) * u,
        toeY + (p0[1] - toeY) * yBlend,
        toeZ + (p0[2] - toeZ) * u,
      ])
    }
    for (let i = 0; i < pts.length; i++) extended.push([pts[i][0], pts[i][1], pts[i][2]])
    return extended
  }

  // Case B: Terrain rises above the ramp toe -> gently lift the first 4 points so the entry never buries.
  if (entryG.max > p0[1] + 0.12) {
    const lift = Math.min(3.2, entryG.max - p0[1] + 0.12)
    const lifted: [number, number, number][] = pts.map((p, i) => {
      const w = i === 0 ? 1 : i === 1 ? 0.65 : i === 2 ? 0.35 : i === 3 ? 0.12 : 0
      return [p[0], p[1] + lift * w, p[2]]
    })
    return lifted
  }
  return pts
}
