import { Matrix4, Quaternion, Vector3, type BufferGeometry } from 'three/webgpu'
import { rng } from '../noise'
import { MIN_SPRING_CAVE_ARCH_HEIGHT } from '../springCaveLayout'
import { centreline, floorAt, toLocal, toWorld, type CavernPlacement } from './cavernShape'
import type { CavernRockMesh } from './cavernVolume'

// The portal is the first fully covered section. The lip may be several metres farther
// downstream on one side. Find the first downward face in each metre of the actual cut.
function traceBrow(c: CavernPlacement, rock: CavernRockMesh) {
  const profile = new Map<number, { s: number; height: number }>()
  const local = { s: 0, t: 0 }
  const p = rock.positions
  for (let i = 0; i < p.length; i += 3) {
    if (rock.normals[i + 1] > -0.14) continue
    const { s, t } = toLocal(c, p[i] + c.centreX, p[i + 2] + c.centreZ, local)
    const height = p[i + 1] - floorAt(c, s)
    if (height < 3.9 || s > c.portal + 5) continue
    const k = Math.round(t)
    if (s < (profile.get(k)?.s ?? Infinity)) profile.set(k, { s, height })
  }
  return (t: number) => {
    const k = Math.round(t)
    return profile.get(k) ?? profile.get(k - 1) ?? profile.get(k + 1)
      ?? { s: c.portal, height: c.springSurvey!.slotHeight }
  }
}

export interface SpringStone {
  pose: Matrix4
  ground: number
  water: number
  light: number
}

/** Extend the exposed beds back into the hillside. The paired shoulders close the ends
 * of the ledges. They are part of the same permanent rock body as the spring floor. */
export function springBrow(c: CavernPlacement, rock: CavernRockMesh, large: BufferGeometry, distant: BufferGeometry) {
  const survey = c.springSurvey!
  const { jointing, along, across } = survey
  const trace = traceBrow(c, rock)
  const random = rng(c.seed ^ 0x105819)
  const pieces: SpringStone[] = []
  const up = new Vector3(0, 1, 0)
  const axis = new Quaternion().setFromAxisAngle(up, -Math.atan2(c.dirZ, c.dirX))
  const point = new Vector3()
  const centre = centreline(c, c.portal)
  const left = centre - survey.slotLeft, right = centre + survey.slotRight
  const split = Math.max(left + 2.5, Math.min(right - 2.5, centre + survey.jointAt))
  const cleft = survey.jointTop > 0 ? Math.min(1.5, survey.jointHalf * 0.45) : 0

  // X runs along the fracture, Z back across it. Fit the leading edge and the underside
  // from both sampled surfaces, including their rounded corners, before translating.
  function piece(t: number, front: number, bottom: number, span: number, thick: number, depth: number,
    skew: number, side = 0) {
    const tilt = new Vector3(-along, 1, -across).normalize()
    const q = axis.clone().multiply(new Quaternion().setFromUnitVectors(up, tilt))
      .multiply(new Quaternion().setFromAxisAngle(up, -Math.PI / 2 + skew + (random() < 0.5 ? Math.PI : 0)))
    const pose = new Matrix4().makeRotationFromQuaternion(q).scale(new Vector3(span, thick, depth))
    let start = Infinity, end = -Infinity, low = Infinity, inside = Infinity
    for (const shape of [large, distant]) {
      const pos = shape.getAttribute('position')
      for (let i = 0; i < pos.count; i++) {
        point.fromBufferAttribute(pos, i).applyMatrix4(pose)
        const s = point.x * c.dirX + point.z * c.dirZ
        start = Math.min(start, s)
        end = Math.max(end, s)
        low = Math.min(low, point.y)
        inside = Math.min(inside, side * (point.z * c.dirX - point.x * c.dirZ))
      }
    }
    const s = front - start
    if (side) {
      for (let u = front; u <= s + end + 0.1; u += 0.1) {
        t = side * Math.max(side * t, 3.52 + Math.max(0, side * centreline(c, u)) - inside)
      }
    } else {
      // The spring floor climbs inward. Even a tyre on the highest part of the bed
      // gets the full arch clearance. Never inherit a low point from the cut lip.
      bottom = Math.max(bottom, floorAt(c, s + end) + MIN_SPRING_CAVE_ARCH_HEIGHT + 0.02)
    }
    const w = toWorld(c, s, t, { x: 0, z: 0 })
    pose.setPosition(w.x - c.centreX, bottom - low, w.z - c.centreZ)
    pieces.push({ pose, ground: side ? floorAt(c, s) + 1.7 : bottom - 1,
      water: side ? floorAt(c, s) + 1.4 : -1e6, light: side ? 0.71 : 0.86 })
  }

  function ledge(a: number, b: number, step: number) {
    const t = (a + b) / 2
    const lip = trace(t)
    const delta = (trace(b - 1).s - trace(a + 1).s) / Math.max(1, b - a)
    const skew = Math.max(-0.36, Math.min(0.36, delta + survey.skew))
    const front = lip.s - (0.68 + random() * 0.8) - Math.abs(skew) * (b - a) * 0.44
    const bottom = floorAt(c, front) + Math.max(5.8, lip.height - 0.28) + step
    piece(t, front, bottom, b - a, 1.86 + 0.72 * random(), 5.4 + random() * 1.8, skew)
  }

  // Long sheets overlap at a bedding seam. Jointed roofs step in toward a narrow
  // break at the surveyed cleft rather than spanning it with a straight beam.
  for (const side of [-1, 1]) {
    const edge = side < 0 ? left : right
    const outer = edge + side * (1.7 + random())
    const inner = split + side * (cleft || -1.1)
    const lo = Math.min(outer, inner), hi = Math.max(outer, inner)
    if (jointing > 0.42 && hi - lo > 5.5) {
      const mid = lo + (hi - lo) * (0.41 + random() * 0.18)
      ledge(lo, mid + 0.94, side > 0 ? 0.68 : 0)
      ledge(mid - 0.94, hi, side < 0 ? 0.68 : 0)
    } else ledge(lo, hi, random() * 0.24)

    const lip = trace(edge - side * 1.8)
    const foot = floorAt(c, lip.s)
    const height = Math.max(6.4, Math.min(10, lip.height + 1.25))
    const span = 3.3 + 1.6 * random()
    piece(edge, lip.s - 1.4 - random(), foot - 0.9, span, height + 1.7, 5 + random(), survey.skew, side)
    if (random() < 0.38 + jointing * 0.55) {
      piece(edge - side * 0.8, lip.s - 2.3 - random(), foot - 0.65,
        span * 0.86, height * 0.69, 4.2, survey.skew - side * 0.3, side)
    }
  }
  return pieces
}
