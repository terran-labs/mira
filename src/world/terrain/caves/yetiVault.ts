import type { BufferGeometry } from 'three/webgpu'
import { smoothstep } from '../noise'
import { floorAt, FLOOR_LIFT, toLocal, type CavernPlacement } from './cavernShape'

/** Shape only the rendered ice after the terrain split. The sampled floor,
 * collider and outer cliff keep their original positions. */
export function shapeYetiVault(geometry: BufferGeometry, cave: CavernPlacement) {
  const home = cave.yetiSanctuary
  if (!home) return
  const pos = geometry.getAttribute('position').clone()
  const normal = geometry.getAttribute('normal')
  const data = geometry.getAttribute('cavernData')
  const fill = geometry.getAttribute('caveFill')
  const mouth = geometry.getAttribute('caveMouth')
  const local = { s: 0, t: 0 }
  for (let i = 0; i < pos.count; i++) {
    if (data.getX(i) > .36) continue
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i)
    const { s, t } = toLocal(cave, x + cave.centreX, z + cave.centreZ, local)
    const depth = cave.through ? Math.min(s, cave.length - s) : s
    if (depth <= 2) continue
    const h = y - floorAt(cave, s) - FLOOR_LIFT
    const ds = s - home.hearthS, dt = t - home.hearthT
    const r = Math.hypot(ds, dt)
    const interior = smoothstep(2, 12, depth) * (1 - smoothstep(.04, .36, data.getX(i)))
    // On ice the unused volcanic channel carries negative shelter. The
    // shader applies it only to daylight, never to the night fire.
    const skylight = (1 - smoothstep(2, home.chimneyRadius + 3, r)) * .16
    const shelter = interior * (.93 - skylight) * (1 - smoothstep(18, 28, h))
    data.setW(i, -shelter)
    if (h < .08 || h > 25) continue

    const face = 1 - smoothstep(.55, .96, normal.getY(i))
    const wall = face * interior * (1 - smoothstep(19, 25, h))
    if (!wall) continue
    const seam = 1 - smoothstep(.52, 1.85, h)
    fill.setX(i, fill.getX(i) * (1 - .92 * wall * seam))
    // The deep wall has full mouth tint. Use the range above one
    // for two panels of weaving, clamping the tint before lighting.
    if (Math.abs(dt) > 12 && Math.abs(ds) < 5 && h < 5 && mouth.getX(i) === 1) {
      const panel = (1 - smoothstep(2, 5, Math.abs(ds))) * (1 - smoothstep(.65, 1.8, Math.abs(h - 3)))
      mouth.setX(i, 1 + wall * panel)
    }
    // Ribs fan from the smoke hole. Two tilted beds interrupt them
    // with shelves, tapering away at the floor and inside the flue.
    const angle = Math.atan2(dt, ds)
    const ripple = Math.sin(ds * .38 + dt * .23 + h * .31)
    const rib = .5 + .5 * Math.sin(10 * angle + .16 * h + ripple * .74)
    const bed = Math.sin(1.07 * h + .14 * ds - .23 * dt + .64 * ripple)
    const shelf = smoothstep(-.35, .85, bed)
    const profile = .06 + .95 * rib ** 2 + .38 * shelf
    const protrusion = profile * wall * smoothstep(4.5, 8, h) * smoothstep(10, 16, s) *
      smoothstep(home.chimneyRadius + .5, home.chimneyRadius + 4, r)
    if (protrusion) {
      pos.setXYZ(i, x + normal.getX(i) * protrusion, y + normal.getY(i) * protrusion, z + normal.getZ(i) * protrusion)
    }
    // A trace of snow in the folds and a shadow where the wall meets
    // the floor. Bake it once so the folds read even at night.
    const fold = smoothstep(.58, .94, rib) * .64 + shelf * .39 - .5
    const shade = 1 + wall * (fold * (1 - seam) - .84 * seam)
    data.setY(i, data.getY(i) * shade)
    data.setZ(i, data.getZ(i) * shade)
  }
  geometry.setAttribute('position', pos)
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
}
