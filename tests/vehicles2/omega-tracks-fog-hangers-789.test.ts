/**
 * #789: Omega Tracks auxiliary fog lamp mounting hangers tie both fog assemblies back into the
 * relieved front bumper within the Tracks triangle/draw budget (+24 tris, 0 extra draw calls)
 * while staying clear of the full-bump/full-lock track belt crown and recovery pockets.
 */
import { describe, expect, it } from 'vitest'
import type { Mesh } from 'three/webgpu'
import { buildStockHardware } from '../../src/vehicles/omega/stockHardware'

function meshByRole(group: ReturnType<typeof buildStockHardware>[0], role: string): Mesh {
  const found = group.children.find((child) => (child as Mesh).isMesh && (child as Mesh).material && ((child as Mesh).material as { name?: string }).name === role) as Mesh | undefined
  if (!found) throw new Error(`missing mesh with material role "${role}"`)
  return found
}

function triangleCount(mesh: Mesh): number {
  const { index, attributes } = mesh.geometry
  return (index ? index.count : attributes.position.count) / 3
}

describe('Omega Tracks front auxiliary fog lamp hangers (#789)', () => {
  it('adds exactly 24 matte triangles and 0 extra meshes only on Hybrid Tracks', () => {
    const [standardFront] = buildStockHardware(true, false)
    const [tracksFront] = buildStockHardware(true, true)

    expect(tracksFront.children.length).toBe(standardFront.children.length)

    const standardMatte = meshByRole(standardFront, 'matte')
    const tracksMatte = meshByRole(tracksFront, 'matte')
    expect(triangleCount(tracksMatte) - triangleCount(standardMatte)).toBe(24)

    // Non-hybrid fallback must remain unaffected even if tracks=true is passed
    const [stockFalse] = buildStockHardware(false, false)
    const [stockTrue] = buildStockHardware(false, true)
    expect(triangleCount(meshByRole(stockTrue, 'matte'))).toBe(triangleCount(meshByRole(stockFalse, 'matte')))
  })

  it('places symmetric left/right hangers inside the relieved bumper shelf and well clear of the track belt crown', () => {
    const [standardFront] = buildStockHardware(true, false)
    const [tracksFront] = buildStockHardware(true, true)
    const standardMatte = meshByRole(standardFront, 'matte')
    const tracksMatte = meshByRole(tracksFront, 'matte')

    const triKey = (mesh: Mesh, t: number) => {
      const pos = mesh.geometry.attributes.position
      const index = mesh.geometry.index!
      const pts = [index.getX(t), index.getX(t + 1), index.getX(t + 2)].map((v) =>
        `${pos.getX(v).toFixed(4)},${pos.getY(v).toFixed(4)},${pos.getZ(v).toFixed(4)}`,
      )
      return pts.join('|')
    }

    const baseCounts = new Map<string, number>()
    const stdIdx = standardMatte.geometry.index!
    for (let t = 0; t < stdIdx.count; t += 3) {
      const key = triKey(standardMatte, t)
      baseCounts.set(key, (baseCounts.get(key) ?? 0) + 1)
    }

    const pos = tracksMatte.geometry.attributes.position
    const index = tracksMatte.geometry.index!
    const leftVerts: [number, number, number][] = []
    const rightVerts: [number, number, number][] = []
    let leftTriCount = 0
    let rightTriCount = 0
    let leftVolume6 = 0
    let rightVolume6 = 0

    for (let t = 0; t < index.count; t += 3) {
      const key = triKey(tracksMatte, t)
      const remaining = baseCounts.get(key) ?? 0
      if (remaining > 0) {
        baseCounts.set(key, remaining - 1)
        continue
      }
      const a = index.getX(t), b = index.getX(t + 1), c = index.getX(t + 2)
      const verts: [number, number, number][] = [
        [pos.getX(a), pos.getY(a), pos.getZ(a)],
        [pos.getX(b), pos.getY(b), pos.getZ(b)],
        [pos.getX(c), pos.getY(c), pos.getZ(c)],
      ]
      const cx = (verts[0][0] + verts[1][0] + verts[2][0]) / 3
      // Exclude frontBashPlate's Tracks pocket-bed triangles (|x| <= 0.592)
      if (Math.abs(cx) < 0.65) continue
      // Signed 6x volume contribution relative to each side's hanger centroid
      const sideSign = cx < 0 ? -1 : 1
      const ox = sideSign * 0.76, oy = -0.075, oz = -2.35
      const ux = verts[0][0] - ox, uy = verts[0][1] - oy, uz = verts[0][2] - oz
      const vx = verts[1][0] - ox, vy = verts[1][1] - oy, vz = verts[1][2] - oz
      const wx = verts[2][0] - ox, wy = verts[2][1] - oy, wz = verts[2][2] - oz
      const det = ux * (vy * wz - vz * wy) + uy * (vz * wx - vx * wz) + uz * (vx * wy - vy * wx)
      if (cx < 0) {
        leftTriCount++
        leftVolume6 += det
        leftVerts.push(...verts)
      } else {
        rightTriCount++
        rightVolume6 += det
        rightVerts.push(...verts)
      }
    }

    expect(leftTriCount).toBe(12)
    expect(rightTriCount).toBe(12)
    expect(leftVolume6).toBeGreaterThan(0)
    expect(rightVolume6).toBeGreaterThan(0)
    expect(leftVolume6).toBeCloseTo(rightVolume6, 6)

    // Left/right mirror symmetry and clearance above the -0.177 full-bump/rock belt crown
    // and well above the -0.252 silver D-ring recovery pockets.
    const sortedLeft = leftVerts.map(([x, y, z]) => [-x, y, z]).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2])
    const sortedRight = rightVerts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2])

    let minY = Infinity
    let maxY = -Infinity
    let minForeY = Infinity // Blender Y = -z_three (smaller means further aft into bumper)
    let maxForeY = -Infinity
    for (let i = 0; i < sortedRight.length; i++) {
      expect(sortedLeft[i][0]).toBeCloseTo(sortedRight[i][0], 5)
      expect(sortedLeft[i][1]).toBeCloseTo(sortedRight[i][1], 5)
      expect(sortedLeft[i][2]).toBeCloseTo(sortedRight[i][2], 5)
      minY = Math.min(minY, sortedRight[i][1])
      maxY = Math.max(maxY, sortedRight[i][1])
      const foreY = -sortedRight[i][2]
      minForeY = Math.min(minForeY, foreY)
      maxForeY = Math.max(maxForeY, foreY)
    }

    // At least 80 mm above the -0.177 full-bump/rock belt crown and well above the -0.252 recovery pockets
    expect(minY).toBeGreaterThanOrEqual(-0.095)
    expect(minY - (-0.177)).toBeGreaterThanOrEqual(0.08)
    // Rises into the upper bumper shelf (-0.062..-0.024) without poking above -0.050
    expect(maxY).toBeGreaterThan(-0.060)
    expect(maxY).toBeLessThan(-0.050)
    // Reaches back inside the relieved bumper cheek (<= 2.345) while seating behind the fog bezel front (<= 2.42)
    expect(minForeY).toBeLessThan(2.345)
    expect(maxForeY).toBeLessThan(2.42)
  })
})
