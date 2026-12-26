/**
 * Compact DDGI proxy box extractor for procedural Space Bases (#1339).
 *
 * Converts a `SpaceBasePlan` + `SpaceBasePlacement` into a lightweight list of base-local OBBs
 * (decks, support columns, overhangs, ramps, overpasses, skybridges, rooms, domes, plinths)
 * with biome-matched linear albedo and warm night-window/lantern emissive colors so DDGI rays
 * compute true overhang occlusion, colored bounce, and night lantern glow in < 0.05 ms/frame.
 */
import * as THREE from 'three/webgpu'
import type { DdgiLocalBox, DdgiSpaceBaseProxy } from '../../fx/gi/ToroidalDDGI'
import { paletteForLook, type SpaceBasePlan } from './grammar'
import type { SpaceBasePlacement } from './spaceBaseLayout'

const tmpCol = new THREE.Color()

function hexToLinear(hex: string): [number, number, number] {
  tmpCol.set(hex)
  return [tmpCol.r, tmpCol.g, tmpCol.b]
}

/** Build a compact DDGI ray-tracing proxy from one placed Space Base plan. */
export function buildSpaceBaseDdgiProxy(
  placement: SpaceBasePlacement,
  plan: SpaceBasePlan,
): DdgiSpaceBaseProxy {
  const pal = paletteForLook(placement.look)
  const deckCol = hexToLinear(pal.deck)
  const shellCol = hexToLinear(pal.shell)
  const trimCol = hexToLinear(pal.trim)
  const glowCol = hexToLinear(pal.glow)
  const boxes: DdgiLocalBox[] = []

  let minY = 0
  let maxY = 8
  let maxR = Math.max(12, plan.footprintRadius || placement.footprintRadius || 24)

  const pushBox = (
    cx: number, cy: number, cz: number,
    hx: number, hy: number, hz: number,
    col: readonly [number, number, number],
    emR = 0, emG = 0, emB = 0,
  ) => {
    if (hx < 0.1 || hy < 0.1 || hz < 0.1) return
    boxes.push({ cx, cy, cz, hx, hy, hz, r: col[0], g: col[1], b: col[2], emR, emG, emB })
    minY = Math.min(minY, cy - hy)
    maxY = Math.max(maxY, cy + hy)
    const r = Math.hypot(Math.abs(cx) + hx, Math.abs(cz) + hz)
    if (r > maxR) maxR = r
  }

  for (const part of plan.primitives) {
    switch (part.kind) {
      case 'deck': {
        const hy = Math.max(0.28, part.thickness * 0.5)
        const hr = Math.max(1.0, part.radius * 0.88)
        const em = part.glowRim ? 0.18 : 0.04
        pushBox(
          part.x, part.y - hy, part.z,
          hr, hy, hr,
          deckCol,
          glowCol[0] * em, glowCol[1] * em, glowCol[2] * em,
        )
        // Support columns under elevated decks (block horizontal lava/sky bounce naturally!).
        if (part.y > 2.2 && (part.columns ?? 0) > 0) {
          const colCount = Math.min(4, Math.max(2, Math.round((part.columns ?? 4) / 2)))
          const ringR = part.radius * 0.68
          const colH = part.y - part.thickness
          if (colH > 0.8) {
            for (let i = 0; i < colCount; i++) {
              const ang = (i / colCount) * Math.PI * 2 + (part.yaw ?? 0)
              pushBox(
                part.x + Math.cos(ang) * ringR,
                colH * 0.5,
                part.z + Math.sin(ang) * ringR,
                0.75, colH * 0.5, 0.75,
                trimCol,
              )
            }
          }
        }
        break
      }
      case 'room': {
        const roofY = part.y + part.ceilingHeight + part.wallThickness * 0.5
        const hx = part.halfWidth + part.wallThickness
        const hz = part.length * 0.5
        const cy = Math.cos(part.yaw), sy = Math.sin(part.yaw)
        // Axis-aligned bounding extent of rotated room roof + side walls.
        const eX = Math.abs(hx * cy) + Math.abs(hz * sy)
        const eZ = Math.abs(hx * sy) + Math.abs(hz * cy)
        pushBox(
          part.x, roofY, part.z,
          eX, Math.max(0.45, part.wallThickness * 0.5), eZ,
          shellCol,
          0.32, 0.24, 0.14, // warm interior ceiling/window spill at night
        )
        const wallH = part.ceilingHeight * 0.5
        for (const side of [-1, 1]) {
          const wx = part.x + side * (part.halfWidth + part.wallThickness * 0.5) * cy
          const wz = part.z - side * (part.halfWidth + part.wallThickness * 0.5) * sy
          pushBox(
            wx, part.y + wallH, wz,
            Math.max(0.5, Math.abs(part.wallThickness * 0.5 * cy) + Math.abs(hz * sy)),
            wallH,
            Math.max(0.5, Math.abs(part.wallThickness * 0.5 * sy) + Math.abs(hz * cy)),
            shellCol,
            0.22, 0.16, 0.08,
          )
        }
        break
      }
      case 'skybridge': {
        const [fx, fy, fz] = part.from
        const [tx, ty, tz] = part.to
        const cx = (fx + tx) * 0.5
        const cy = (fy + ty) * 0.5 - part.thickness * 0.5
        const cz = (fz + tz) * 0.5
        const hx = Math.abs(tx - fx) * 0.5 + part.halfWidth
        const hz = Math.abs(tz - fz) * 0.5 + part.halfWidth
        pushBox(cx, cy, cz, hx, Math.max(0.3, part.thickness * 0.5), hz, deckCol)
        break
      }
      case 'overpass':
      case 'ramp': {
        const pts = part.points
        if (pts.length >= 2) {
          // Sample at most 4 representative slab segments along the path to keep ray tests tiny.
          const segs = Math.min(4, pts.length - 1)
          for (let s = 0; s < segs; s++) {
            const i0 = Math.floor((s * (pts.length - 1)) / segs)
            const i1 = Math.floor(((s + 1) * (pts.length - 1)) / segs)
            const a = pts[i0], b = pts[i1]
            const cx = (a[0] + b[0]) * 0.5
            const cy = (a[1] + b[1]) * 0.5 - part.thickness * 0.5
            const cz = (a[2] + b[2]) * 0.5
            const hx = Math.abs(b[0] - a[0]) * 0.5 + part.halfWidth * 0.85
            const hy = Math.abs(b[1] - a[1]) * 0.5 + Math.max(0.35, part.thickness * 0.5)
            const hz = Math.abs(b[2] - a[2]) * 0.5 + part.halfWidth * 0.85
            pushBox(cx, cy, cz, hx, hy, hz, deckCol)
          }
        }
        break
      }
      case 'dome': {
        // Upper dome crown proxy (leaves lower drive-through portal open).
        const r = part.radius * 0.72
        const topH = part.radius * 0.32
        pushBox(
          part.x, part.y + part.radius * 0.68, part.z,
          r, topH, r,
          shellCol,
          0.18, 0.22, 0.24,
        )
        break
      }
      case 'onion-dome': {
        const r = part.radius * 0.85
        const totalH = (part.drumHeight + part.domeHeight) * 0.5
        pushBox(
          part.x, part.y + totalH, part.z,
          r, totalH * 0.5, r,
          shellCol,
          0.25, 0.19, 0.10,
        )
        break
      }
      case 'plinth': {
        const hr = Math.max(part.topRadius, part.bottomRadius) * 0.85
        const hy = Math.max(0.6, part.depth * 0.5)
        pushBox(part.x, part.y - hy, part.z, hr, hy, hr, trimCol)
        break
      }
      default:
        break
    }
  }

  const centerY = (minY + maxY) * 0.5
  const boundR = Math.hypot(maxR, (maxY - minY) * 0.5) + 4
  return {
    x: placement.x,
    y: placement.y,
    z: placement.z,
    yaw: placement.yaw,
    cosYaw: Math.cos(placement.yaw),
    sinYaw: Math.sin(placement.yaw),
    centerY,
    boundR,
    boxes,
  }
}
