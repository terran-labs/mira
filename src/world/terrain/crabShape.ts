/**
 * The beach crab's body as smooth generated surfaces (#707), in two discrete levels of detail.
 *
 * The first crab gave every triangle its own three vertices and the flat normal of its face,
 * so a lit body showed every facet. Here each part is a parametric surface on shared vertices,
 * and every normal is the surface's own (the cross product of its two tangents), so the shading
 * runs smoothly across the triangles. Segments go where the outline bends: more round the shell's
 * rim and the claw's palm than along a leg. The proportions are those of the first crab, which
 * the owner liked (15 December 2026: "their proportions are good").
 *
 * Local frame as before: +Z front (eyes and claws), +-X the sides the crab walks toward, +Y up,
 * y = 0 the sand. `crabPart` per vertex: (part, side, detail, flex)
 *   part 0 shell   detail = latitude, -1 underside to 1 crown (its rim glows at night)
 *   part 1 eye     flex over 0.65 marks the glossy eye ball; the stalk is below that
 *   part 2 claw    flex from 0.2 at the shoulder to 1 at the pincer tips
 *   part 3 leg     detail = the leg's gait phase; flex 0.15 at the hip to 1 at the foot
 * No sand is part of the crab any more: the burrow leaves its mark on the ground instead.
 */

export interface CrabShape {
  position: number[]
  normal: number[]
  part: number[]
  index: number[]
}

export interface CrabDetail {
  shellU: number; shellV: number
  eyeU: number; eyeV: number; stalkSides: number
  palmU: number; palmV: number; armSides: number; pincerSides: number
  legSides: number
}

/** Near: the crab as the player sees it close up. */
export const CRAB_NEAR: CrabDetail = { shellU: 16, shellV: 8, eyeU: 8, eyeV: 5, stalkSides: 6, palmU: 10, palmV: 6, armSides: 6, pincerSides: 6, legSides: 5 }
/** Far: past `CRAB_FAR_FROM` metres, where a crab is a few dozen pixels. */
export const CRAB_FAR: CrabDetail = { shellU: 10, shellV: 6, eyeU: 6, eyeV: 4, stalkSides: 4, palmU: 6, palmV: 4, armSides: 4, pincerSides: 4, legSides: 4 }

type V3 = [number, number, number]
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const norm = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l] }

export function newCrabShape(): CrabShape {
  return { position: [], normal: [], part: [], index: [] }
}

/**
 * A closed surface of revolution-like patch: `at(u, v)` for u round (0..1, wrapping) and v from
 * one pole (0) to the other (1), each pole a single shared vertex. Normals come from the surface:
 * the cross product of its u and v tangents, taken by small steps, so any shape shades smoothly.
 * Normals point away from `centre`, the middle of the part.
 */
function closedSurface(
  s: CrabShape, segU: number, segV: number, centre: V3,
  at: (u: number, v: number) => V3,
  tag: (u: number, v: number) => [number, number, number, number],
): void {
  const base = s.position.length / 3
  const h = 1e-3
  const poleA = at(0, 0), poleB = at(0, 1)
  const push = (u: number, v: number, poleNormal?: V3): void => {
    const p = at(u, v)
    let n: V3
    if (poleNormal) n = poleNormal
    else {
      const du = sub(at(u + h, v), at(u - h, v)), dv = sub(at(u, Math.min(1, v + h)), at(u, Math.max(0, v - h)))
      n = norm(cross(du, dv))
      // Point away from the middle of the part.
      const out = sub(p, centre)
      if (n[0] * out[0] + n[1] * out[1] + n[2] * out[2] < 0) n = [-n[0], -n[1], -n[2]]
    }
    s.position.push(p[0], p[1], p[2])
    s.normal.push(n[0], n[1], n[2])
    s.part.push(...tag(u, v))
  }
  push(0, 0, norm(sub(poleA, centre)))
  for (let j = 1; j < segV; j++) for (let i = 0; i < segU; i++) push(i / segU, j / segV)
  push(0, 1, norm(sub(poleB, centre)))
  const ring = (j: number, i: number) => base + 1 + (j - 1) * segU + (i % segU)
  const last = base + 1 + (segV - 1) * segU
  for (let i = 0; i < segU; i++) s.index.push(base, ring(1, i + 1), ring(1, i))
  for (let j = 1; j < segV - 1; j++) for (let i = 0; i < segU; i++) {
    const a = ring(j, i), b = ring(j, i + 1), c = ring(j + 1, i), d = ring(j + 1, i + 1)
    s.index.push(a, b, c, b, d, c)
  }
  for (let i = 0; i < segU; i++) s.index.push(ring(segV - 1, i), ring(segV - 1, i + 1), last)
}

/** An ellipsoid with its own tag; `under` flattens its lower half (a shell sits low on its legs). */
function ellipsoid(
  s: CrabShape, c: V3, r: V3, segU: number, segV: number,
  tag: (lat: number, v: number) => [number, number, number, number], under = 1,
): void {
  closedSurface(s, segU, segV, c, (u, v) => {
    const phi = v * Math.PI, theta = u * Math.PI * 2
    const sp = Math.sin(phi), cp = Math.cos(phi)
    const ry = cp < 0 ? r[1] * under : r[1]
    return [c[0] + Math.cos(theta) * sp * r[0], c[1] + cp * ry, c[2] + Math.sin(theta) * sp * r[2]]
  }, (_u, v) => tag(Math.cos(v * Math.PI), v))
}

/**
 * A tube along the points `path` (two or more), radius `radius[i]` at each, closed at the far
 * end by a rounded tip and left open at the near end (it starts inside the body). `flex[i]` and
 * the part tag ride along it.
 */
function tube(
  s: CrabShape, path: V3[], radius: number[], sides: number,
  part: number, side: number, detail: number, flex: number[],
): void {
  const base = s.position.length / 3
  const n = path.length
  const dirAt = (i: number): V3 => norm(sub(path[Math.min(n - 1, i + 1)], path[Math.max(0, i - 1)]))
  // A frame that turns with the tube, so the rings do not twist at the knee.
  let ref: V3 = Math.abs(dirAt(0)[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]
  for (let i = 0; i < n; i++) {
    const d = dirAt(i)
    const x = norm(cross(ref, d)), y = cross(d, x)
    ref = y
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a)
      const nx = x[0] * ca + y[0] * sa, ny = x[1] * ca + y[1] * sa, nz = x[2] * ca + y[2] * sa
      s.position.push(path[i][0] + nx * radius[i], path[i][1] + ny * radius[i], path[i][2] + nz * radius[i])
      s.normal.push(nx, ny, nz)
      s.part.push(part, side, detail, flex[i])
    }
  }
  for (let i = 0; i < n - 1; i++) for (let k = 0; k < sides; k++) {
    const a = base + i * sides + k, b = base + i * sides + ((k + 1) % sides)
    const c = a + sides, d = b + sides
    s.index.push(a, c, b, b, c, d)
  }
  // Rounded tip: one vertex a little past the last ring, its normal straight on.
  const d = dirAt(n - 1), r = radius[n - 1], tip = s.position.length / 3
  s.position.push(path[n - 1][0] + d[0] * r * 0.9, path[n - 1][1] + d[1] * r * 0.9, path[n - 1][2] + d[2] * r * 0.9)
  s.normal.push(d[0], d[1], d[2])
  s.part.push(part, side, detail, flex[n - 1])
  const lastRing = base + (n - 1) * sides
  for (let k = 0; k < sides; k++) s.index.push(lastRing + k, tip, lastRing + ((k + 1) % sides))
}

/** The whole crab at one level of detail. */
export function crabShape(detail: CrabDetail = CRAB_NEAR): CrabShape {
  const s = newCrabShape()
  // Shell: wider across than long, flatter underneath. Latitude rides in the detail channel.
  ellipsoid(s, [0, 0.30, -0.02], [0.56, 0.23, 0.40], detail.shellU, detail.shellV,
    (lat, v) => [0, 0, lat, 0.9 * (0.4 + 0.6 * (1 - v))], 0.62)
  for (const side of [-1, 1] as const) {
    // Eye stalk and eye ball.
    tube(s, [[side * 0.16, 0.40, 0.25], [side * 0.21, 0.68, 0.31]], [0.045, 0.036], detail.stalkSides, 1, side, side * 0.4, [0.2, 0.5])
    ellipsoid(s, [side * 0.22, 0.72, 0.33], [0.095, 0.095, 0.095], detail.eyeU, detail.eyeV,
      () => [1, side, side * 0.4, 0.92])
    // Claw: the arm, the palm and two pincer jaws angled in to frame the face.
    tube(s, [[side * 0.36, 0.27, 0.18], [side * 0.62, 0.34, 0.48]], [0.075, 0.066], detail.armSides, 2, side, side * 0.7, [0.2, 0.55])
    ellipsoid(s, [side * 0.56, 0.39, 0.64], [0.18, 0.14, 0.21], detail.palmU, detail.palmV,
      (lat) => [2, side, side * 0.7, 0.85 + 0.03 * lat])
    tube(s, [[side * 0.55, 0.43, 0.72], [side * 0.44, 0.45, 0.84], [side * 0.32, 0.46, 0.92]], [0.072, 0.05, 0.022], detail.pincerSides, 2, side, side * 0.7, [0.85, 0.92, 1])
    tube(s, [[side * 0.55, 0.34, 0.72], [side * 0.45, 0.32, 0.82], [side * 0.34, 0.31, 0.89]], [0.062, 0.042, 0.02], detail.pincerSides, 2, side, side * 0.7, [0.85, 0.92, 1])
    // Three walking legs a side: hip, knee, a bend toward the foot, and the foot, one bent tube.
    const legZ = [0.14, -0.06, -0.25], legPhase = [0.0, 2.094, 4.189]
    for (let li = 0; li < 3; li++) {
      const z0 = legZ[li], ph = legPhase[li] + (side < 0 ? Math.PI : 0)
      const kneeZ = z0 + (li === 0 ? 0.08 : li === 2 ? -0.10 : 0)
      const hip: V3 = [side * 0.42, 0.25, z0], knee: V3 = [side * 0.76, 0.34, kneeZ]
      const shin: V3 = [side * 0.87, 0.17, kneeZ * 1.07], foot: V3 = [side * 0.94, 0.02, kneeZ * 1.15]
      tube(s, [hip, knee, shin, foot], [0.052, 0.044, 0.032, 0.018], detail.legSides, 3, side, ph, [0.15, 0.62, 0.82, 1])
    }
  }
  orientToNormals(s)
  return s
}

/** Wind every triangle so its face points the way its vertex normals do (the lit material culls back faces). */
function orientToNormals(s: CrabShape): void {
  const P = s.position, N = s.normal, I = s.index
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3
    const e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2]
    const e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2]
    const gx = e1y * e2z - e1z * e2y, gy = e1z * e2x - e1x * e2z, gz = e1x * e2y - e1y * e2x
    const nx = N[a] + N[b] + N[c], ny = N[a + 1] + N[b + 1] + N[c + 1], nz = N[a + 2] + N[b + 2] + N[c + 2]
    if (gx * nx + gy * ny + gz * nz < 0) { const k = I[t + 1]; I[t + 1] = I[t + 2]; I[t + 2] = k }
  }
}

/** Vertex and triangle counts, for the report and the tests. */
export function crabShapeCounts(s: CrabShape): { vertices: number; triangles: number } {
  return { vertices: s.position.length / 3, triangles: s.index.length / 3 }
}
