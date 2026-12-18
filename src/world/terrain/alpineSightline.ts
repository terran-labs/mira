import { easedHeight, limbAngle, limbEase, limbWeight, type LimbEase } from './limbEase'

type Point = { x: number; z: number; y: number }
type Lake = { x: number; z: number; radius: number; surface: number }
type TerrainView = { size: number; cell: number; relief: number; heightAt(x: number, z: number): number }

// Defaults from curve.ts, previewParams.ts and ChaseCamera.ts. The worker has
// no view registry and this check evaluates the default playtest only.
const bend = .75
const chaseArm = 9.25
const tanHalfFov = Math.tan(40 * Math.PI / 180)
const portraitAspect = 9 / 16

function radial(radius: number, ease: LimbEase, angle: number, height: number) {
  const length = radius + easedHeight(height, limbWeight(ease, angle))
  return { along: length * Math.sin(angle), up: length * Math.cos(angle) }
}

function triangleBreaks(terrain: TerrainView, a: Point, dx: number, dz: number): number[] {
  const x = (a.x + terrain.size / 2) / terrain.cell, z = (a.z + terrain.size / 2) / terrain.cell
  const u = dx / terrain.cell, v = dz / terrain.cell
  const cuts = [0, 1]
  // HeightSampler splits each tile's diagonal on fx + fz = 1.
  for (const [start, delta] of [[x, u], [z, v], [x + z, u + v]]) {
    if (Math.abs(delta) < 1e-8) continue
    const end = start + delta
    for (let i = Math.ceil(Math.min(start, end)); i < Math.max(start, end); i++) {
      const t = (i - start) / delta
      if (t > 0 && t < 1) cuts.push(t)
    }
  }
  return cuts.sort((a, b) => a - b)
}

function clearsTerrain(terrain: TerrainView, from: Point, target: Point, radius: number, ease: LimbEase,
  angle: number, end: ReturnType<typeof radial>): boolean {
  const dx = target.x - from.x, dz = target.z - from.z, eye = radius + from.y
  const cuts = triangleBreaks(terrain, from, dx, dz)
  const clears = (t: number) => {
    const a = angle * t
    const denom = end.along * Math.cos(a) + (eye - end.up) * Math.sin(a)
    if (!(denom > 0)) return false
    // Intersection of the drawn sight ray with the radial line through this flat terrain sample.
    const rayRadius = eye * end.along / denom
    const h = terrain.heightAt(from.x + dx * t, from.z + dz * t)
    return rayRadius > radius + easedHeight(h, limbWeight(ease, a))
  }
  if (!clears(0)) return false
  for (let i = 1; i < cuts.length; i++) {
    if (!clears((cuts[i - 1] + cuts[i]) * .5) || !clears(cuts[i])) return false
  }
  return true
}

/** Static view screen on native triangles. The returned chase count fits both
 * 16:9 desktop and 9:16 portrait. Dynamic camera pull-in and rendered LOD are
 * validated separately from the default lens model here. */
export function defaultAlpineLakeSightlines(terrain: TerrainView, origin: Point, lake: Lake, heading: number) {
  const radius = terrain.size / (2 * Math.sqrt(Math.PI) * bend)
  const fx = -Math.sin(heading), fz = -Math.cos(heading)
  const ahead = terrain.heightAt(origin.x + 7 * fx, origin.z + 7 * fz)
  const behind = terrain.heightAt(origin.x - 4 * fx, origin.z - 4 * fz)
  const pitch = .45 * Math.atan2(ahead - behind, 11)
  const planarArm = chaseArm * Math.cos(pitch)
  const anchorY = origin.y + .75 + chaseArm * .15 - chaseArm * Math.sin(pitch)
  const armAngle = Math.atan2(planarArm, radius + anchorY)
  const x = origin.x - fx * radius * armAngle, z = origin.z - fz * radius * armAngle
  const chaseY = Math.hypot(radius + anchorY, planarArm) - radius
  const positions = [
    { camera: 'bumper' as const, eye: { ...origin, y: origin.y + 1.05 }, pitch: 0 },
    { camera: 'driver' as const, eye: { ...origin, y: origin.y + 1.75 }, pitch: 0 },
    { camera: 'chase' as const, eye: { x, z, y: Math.max(chaseY, terrain.heightAt(x, z) + .5) }, pitch: pitch - armAngle },
  ]
  const inset = lake.radius * .4
  const offsets = [[0, 0], [inset, 0], [-inset, 0], [0, inset], [0, -inset]]
  const wrap = (d: number) => d - terrain.size * Math.floor(d / terrain.size + .5)
  return positions.map(({ camera, eye, pitch: lensPitch }) => {
    const dx = wrap(lake.x - eye.x), dz = wrap(lake.z - eye.z)
    const limb = limbAngle(radius, Math.max(1, eye.y))
    const far = radius * (limb + .02 + limbAngle(radius, lake.surface + 2))
    let visible = 0
    if (Math.hypot(dx, dz) - lake.radius > far) return { camera, visible, total: offsets.length }
    const ease = limbEase({ radius, height: eye.y, halfTile: terrain.size / 2, relief: terrain.relief,
      strength: .5, startDegrees: 60 })
    for (const [ox, oz] of offsets) {
      const u = dx + ox, v = dz + oz, span = Math.hypot(u, v), angle = span / radius
      const target = { x: eye.x + u, z: eye.z + v, y: lake.surface }
      if (angle >= Math.PI || terrain.heightAt(target.x, target.z) >= target.y) continue
      if (span < 1e-6) {
        if (camera !== 'chase' && eye.y > target.y) visible++
        continue
      }
      const end = radial(radius, ease, angle, target.y)
      const prior = radial(radius, ease, angle - .0001, target.y)
      const next = radial(radius, ease, angle + .0001, target.y)
      const vertical = end.up - radius - eye.y
      // The deformed water's tangent may face away even when its mesh has not been culled.
      if (end.along * (next.up - prior.up) - vertical * (next.along - prior.along) <= 0) continue
      if (camera === 'chase') {
        const forward = (u * fx + v * fz) * end.along / span
        const side = (u * fz - v * fx) * end.along / span
        const depth = forward * Math.cos(lensPitch) + vertical * Math.sin(lensPitch)
        const up = vertical * Math.cos(lensPitch) - forward * Math.sin(lensPitch)
        if (depth < .5 || Math.abs(up) > depth * tanHalfFov || Math.abs(side) > depth * tanHalfFov * portraitAspect) continue
      }
      if (clearsTerrain(terrain, eye, target, radius, ease, angle, end)) visible++
    }
    return { camera, visible, total: offsets.length }
  })
}
