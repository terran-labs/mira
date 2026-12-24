/**
 * Geometry core for the UFO craft generator (#630). Pure TypeScript, no three.js, so plans
 * and meshes build identically in tests, workers and the lab.
 *
 * Almost every craft is a stack of rings: a lathe (a saucer), a loft of changing sections
 * (a monolith shell), a planform lens (a triangle) or a swept tube (a tendril). They all go
 * through `ringGrid`, which welds each ring and its seam so normals are smooth everywhere,
 * and splits only where a crease is part of the design. Faceted solids go through
 * `bevelledSolid`, which keeps flat faces flat and rounds each edge with a narrow chamfer.
 *
 * The architecture mesh builder (`src/world/architecture/meshBuilder.ts`) emits flat
 * per-triangle facets, right for its decks and geodesic domes and wrong for a smooth hull,
 * so the smooth builder here is new; the roles, seeded generator and palette come from there.
 */

export type V3 = [number, number, number]
export type PartRole = 'hull' | 'trim' | 'glow'

export interface MeshData {
  positions: number[]
  normals: number[]
  indices: number[]
  /** 0 at a tendril's root, 1 at its tip; empty unless something sways. */
  sway: number[]
}

export function emptyMesh(): MeshData {
  return { positions: [], normals: [], indices: [], sway: [] }
}

export class CraftMeshes {
  readonly parts: Record<PartRole, MeshData> = { hull: emptyMesh(), trim: emptyMesh(), glow: emptyMesh() }

  triangles(): number {
    return (this.parts.hull.indices.length + this.parts.trim.indices.length + this.parts.glow.indices.length) / 3
  }

  /**
   * Weld a grid of rings into one smooth surface. `rows[i][j]` is ring i, point j. Rings run
   * so the surface's outside is on the left of increasing j when i increases downward
   * (the builders below keep that order). `closedU` joins the last point of each ring to the
   * first; `closedV` joins the last ring to the first (a torus). A ring that is a single
   * repeated point is a pole and gets the average of its neighbours' normals.
   */
  ringGrid(role: PartRole, rows: V3[][], closedU = true, closedV = false, sway?: number[]): void {
    const m = this.parts[role]
    const n = rows[0].length
    const base = m.positions.length / 3
    for (let i = 0; i < rows.length; i++) {
      for (let j = 0; j < n; j++) {
        const p = rows[i][j]
        m.positions.push(p[0], p[1], p[2])
        if (sway) m.sway.push(sway[i])
      }
    }
    const acc = new Float64Array(rows.length * n * 3)
    const cols = closedU ? n : n - 1
    const ringsJoined = closedV ? rows.length : rows.length - 1
    const tri = (a: number, b: number, c: number) => {
      const pa = rows[Math.floor(a / n)][a % n], pb = rows[Math.floor(b / n)][b % n], pc = rows[Math.floor(c / n)][c % n]
      const ux = pb[0] - pa[0], uy = pb[1] - pa[1], uz = pb[2] - pa[2]
      const vx = pc[0] - pa[0], vy = pc[1] - pa[1], vz = pc[2] - pa[2]
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
      if (nx * nx + ny * ny + nz * nz < 1e-18) return
      for (const k of [a, b, c]) { acc[k * 3] += nx; acc[k * 3 + 1] += ny; acc[k * 3 + 2] += nz }
      m.indices.push(base + a, base + b, base + c)
    }
    for (let i = 0; i < ringsJoined; i++) {
      const i2 = (i + 1) % rows.length
      for (let j = 0; j < cols; j++) {
        const j2 = (j + 1) % n
        const a = i * n + j, b = i2 * n + j, c = i2 * n + j2, d = i * n + j2
        tri(a, b, c)
        tri(a, c, d)
      }
    }
    // Poles: a ring whose points coincide takes the summed normal of the whole ring.
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]
      if (Math.hypot(r[0][0] - r[n >> 1][0], r[0][1] - r[n >> 1][1], r[0][2] - r[n >> 1][2]) > 1e-9) continue
      let sx = 0, sy = 0, sz = 0
      for (let j = 0; j < n; j++) { sx += acc[(i * n + j) * 3]; sy += acc[(i * n + j) * 3 + 1]; sz += acc[(i * n + j) * 3 + 2] }
      for (let j = 0; j < n; j++) { acc[(i * n + j) * 3] = sx; acc[(i * n + j) * 3 + 1] = sy; acc[(i * n + j) * 3 + 2] = sz }
    }
    // An open seam with matching end points (a closed outline sampled twice) is welded too.
    for (let k = 0; k < rows.length * n; k++) {
      const x = acc[k * 3], y = acc[k * 3 + 1], z = acc[k * 3 + 2]
      const l = Math.hypot(x, y, z) || 1
      m.normals.push(x / l, y / l, z / l)
    }
  }

  /**
   * A faceted solid with flat faces and narrow rounded edges. `faces` index `verts`, each
   * face counter-clockwise seen from outside. `bevel` is the chamfer width as a share of
   * the face's own inradius-like size (0.02 to 0.08 reads as machined).
   */
  bevelledSolid(role: PartRole, verts: V3[], faces: number[][], bevel: number, transform?: (p: V3) => V3): void {
    const m = this.parts[role]
    const tf = transform ?? (p => p)
    const faceNormal = (f: number[]): V3 => {
      let nx = 0, ny = 0, nz = 0
      for (let k = 0; k < f.length; k++) {
        const a = verts[f[k]], b = verts[f[(k + 1) % f.length]]
        nx += (a[1] - b[1]) * (a[2] + b[2])
        ny += (a[2] - b[2]) * (a[0] + b[0])
        nz += (a[0] - b[0]) * (a[1] + b[1])
      }
      const l = Math.hypot(nx, ny, nz) || 1
      return [nx / l, ny / l, nz / l]
    }
    const normals = faces.map(faceNormal)
    // The face across each directed edge, so the chamfer can blend into its neighbour.
    const across = new Map<string, number>()
    faces.forEach((f, fi) => f.forEach((v, k) => across.set(v + ':' + f[(k + 1) % f.length], fi)))
    const push = (p: V3, nrm: V3) => {
      const q = tf(p)
      m.positions.push(q[0], q[1], q[2])
      m.normals.push(nrm[0], nrm[1], nrm[2])
      return m.positions.length / 3 - 1
    }
    faces.forEach((f, fi) => {
      const fn = normals[fi]
      const c: V3 = [0, 0, 0]
      for (const v of f) { c[0] += verts[v][0] / f.length; c[1] += verts[v][1] / f.length; c[2] += verts[v][2] / f.length }
      const inset = f.map(v => {
        const p = verts[v]
        return [p[0] + (c[0] - p[0]) * bevel, p[1] + (c[1] - p[1]) * bevel, p[2] + (c[2] - p[2]) * bevel] as V3
      })
      const inner = inset.map(p => push(p, fn))
      for (let k = 1; k + 1 < inner.length; k++) m.indices.push(inner[0], inner[k], inner[k + 1])
      for (let k = 0; k < f.length; k++) {
        const k2 = (k + 1) % f.length
        const other = across.get(f[k2] + ':' + f[k])
        const on = other === undefined ? fn : normals[other]
        const en: V3 = [fn[0] + on[0], fn[1] + on[1], fn[2] + on[2]]
        const l = Math.hypot(en[0], en[1], en[2]) || 1
        en[0] /= l; en[1] /= l; en[2] /= l
        const a = push(verts[f[k]], en), b = push(verts[f[k2]], en)
        const ia = push(inset[k], fn), ib = push(inset[k2], fn)
        m.indices.push(a, b, ib, a, ib, ia)
      }
    })
  }

  /** A tube swept along a path with parallel-transport frames; radius per path point. */
  tube(role: PartRole, path: V3[], radius: number[], sides: number, swayAlong = false): void {
    const rows: V3[][] = []
    let t = sub(path[1], path[0])
    normalize(t)
    let nrm: V3 = Math.abs(t[1]) < 0.9 ? cross(t, [0, 1, 0]) : cross(t, [1, 0, 0])
    normalize(nrm)
    for (let i = 0; i < path.length; i++) {
      const next = i + 1 < path.length ? sub(path[i + 1], path[i]) : sub(path[i], path[i - 1])
      normalize(next)
      // Transport the frame: remove the part of the old normal along the new tangent.
      const d = dot(nrm, next)
      nrm = [nrm[0] - next[0] * d, nrm[1] - next[1] * d, nrm[2] - next[2] * d]
      normalize(nrm)
      t = next
      const bin = cross(t, nrm)
      const ring: V3[] = []
      for (let j = 0; j < sides; j++) {
        const a = (j / sides) * Math.PI * 2
        const ca = Math.cos(a) * radius[i], sa = Math.sin(a) * radius[i]
        ring.push([path[i][0] + nrm[0] * ca + bin[0] * sa, path[i][1] + nrm[1] * ca + bin[1] * sa, path[i][2] + nrm[2] * ca + bin[2] * sa])
      }
      rows.push(ring)
    }
    this.ringGrid(role, rows, true, false, swayAlong ? path.map((_, i) => i / (path.length - 1)) : undefined)
  }
}

export function sub(a: V3, b: V3): V3 { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]] }
export function dot(a: V3, b: V3): number { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] }
export function cross(a: V3, b: V3): V3 { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]] }
export function normalize(a: V3): V3 { const l = Math.hypot(a[0], a[1], a[2]) || 1; a[0] /= l; a[1] /= l; a[2] /= l; return a }

/** One point of a lathe profile: radius and height. `crease` splits the surface there. */
export interface ProfilePoint { r: number; y: number; crease?: boolean }

/**
 * Revolve a profile about +Y, top first. Rings run with the profile from top to bottom and
 * each ring goes clockwise seen from above, so outward faces wind counter-clockwise.
 * `rz` scales the Z radius for oval craft. A creased point starts a new welded grid.
 */
export function lathe(m: CraftMeshes, role: PartRole, profile: ProfilePoint[], segments: number, rz = 1, axis: 'y' | 'x' = 'y'): void {
  let rows: V3[][] = []
  const flush = () => { if (rows.length > 1) m.ringGrid(role, rows); rows = [] }
  for (let i = 0; i < profile.length; i++) {
    const p = profile[i]
    const ring: V3[] = []
    for (let j = 0; j < segments; j++) {
      const a = -(j / segments) * Math.PI * 2
      const x = Math.cos(a) * p.r, z = Math.sin(a) * p.r * rz
      ring.push(axis === 'y' ? [x, p.y, z] : [p.y, -x, z])
    }
    rows.push(ring)
    if (p.crease && i > 0 && i < profile.length - 1) { flush(); rows.push(ring) }
  }
  flush()
}

/** Sample a smooth closed curve through control radii by a periodic Catmull-Rom. */
export function periodicSpline(values: number[], t: number): number {
  const n = values.length
  const x = ((t % 1) + 1) % 1 * n
  const i = Math.floor(x), f = x - i
  const p0 = values[(i - 1 + n) % n], p1 = values[i % n], p2 = values[(i + 1) % n], p3 = values[(i + 2) % n]
  return 0.5 * ((2 * p1) + (-p0 + p2) * f + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f * f + (-p0 + 3 * p1 - 3 * p2 + p3) * f * f * f)
}

/** Smooth step and a resampling helper used by the profile builders. */
export function smooth(t: number): number { const c = Math.max(0, Math.min(1, t)); return c * c * (3 - 2 * c) }

/** Resample a profile at `count` points along its arc length, keeping creases. */
export function resampleProfile(points: ProfilePoint[], count: number): ProfilePoint[] {
  // Segments between creases are resampled separately so creases stay exact.
  const runs: ProfilePoint[][] = [[points[0]]]
  for (let i = 1; i < points.length; i++) {
    runs[runs.length - 1].push(points[i])
    if (points[i].crease && i < points.length - 1) runs.push([points[i]])
  }
  const total = runs.reduce((s, r) => s + arc(r), 0) || 1
  const out: ProfilePoint[] = []
  runs.forEach((run, ri) => {
    const len = arc(run)
    const k = Math.max(2, Math.round((count * len) / total))
    for (let s = ri === 0 ? 0 : 1; s <= k; s++) {
      const p = at(run, (s / k) * len)
      out.push({ ...p, crease: s === k && ri < runs.length - 1 })
    }
  })
  return out
  function arc(r: ProfilePoint[]) { let l = 0; for (let i = 1; i < r.length; i++) l += Math.hypot(r[i].r - r[i - 1].r, r[i].y - r[i - 1].y); return l }
  function at(r: ProfilePoint[], d: number): ProfilePoint {
    for (let i = 1; i < r.length; i++) {
      const l = Math.hypot(r[i].r - r[i - 1].r, r[i].y - r[i - 1].y)
      if (d <= l || i === r.length - 1) {
        const f = l > 0 ? Math.min(1, d / l) : 0
        return { r: r[i - 1].r + (r[i].r - r[i - 1].r) * f, y: r[i - 1].y + (r[i].y - r[i - 1].y) * f }
      }
      d -= l
    }
    return { r: r[r.length - 1].r, y: r[r.length - 1].y }
  }
}

/**
 * A smooth closed profile curve for a lathe from a few control points (top pole to bottom
 * pole), evaluated by Catmull-Rom so the hull has no kinks except at creases.
 */
export function splineProfile(ctrl: ProfilePoint[], count: number): ProfilePoint[] {
  const runs: ProfilePoint[][] = [[ctrl[0]]]
  for (let i = 1; i < ctrl.length; i++) {
    runs[runs.length - 1].push(ctrl[i])
    if (ctrl[i].crease && i < ctrl.length - 1) runs.push([ctrl[i]])
  }
  const dense: ProfilePoint[] = []
  runs.forEach((run, ri) => {
    const steps = 24
    for (let i = 0; i < run.length - 1; i++) {
      const p0 = run[Math.max(0, i - 1)], p1 = run[i], p2 = run[i + 1], p3 = run[Math.min(run.length - 1, i + 2)]
      for (let s = i === 0 && ri === 0 ? 0 : 1; s <= steps; s++) {
        if (i > 0 && s === 0) continue
        const f = s / steps
        const cr = (a: number, b: number, c: number, d: number) =>
          0.5 * ((2 * b) + (-a + c) * f + (2 * a - 5 * b + 4 * c - d) * f * f + (-a + 3 * b - 3 * c + d) * f * f * f)
        dense.push({ r: Math.max(0, cr(p0.r, p1.r, p2.r, p3.r)), y: cr(p0.y, p1.y, p2.y, p3.y), crease: s === steps && i === run.length - 2 && ri < runs.length - 1 })
      }
    }
  })
  return resampleProfile(dense, count)
}

/** Smooth cubic Hermite segment, for the onion dome curve below. */
function hermite1D(p0: number, m0: number, p1: number, m1: number, u: number): number {
  const u2 = u * u, u3 = u2 * u
  return (2 * u3 - 3 * u2 + 1) * p0 + (u3 - 2 * u2 + u) * m0 + (-2 * u3 + 3 * u2) * p1 + (u3 - u2) * m1
}

/**
 * The procedural architecture's onion dome curve (`onionDomeProfile` in
 * `src/world/architecture/meshBuilder.ts`), copied here so the craft generator's plan stage
 * needs neither three.js nor the physics engine that module brings in. Same control points:
 * a radius factor at normalised height t, swelling past the drum and sweeping to a point.
 */
export function onionDomeProfile(t: number, swell = 1.18): number {
  const c = Math.max(0, Math.min(1, t))
  if (c <= 0.28) return hermite1D(0.93, 0.42, swell, 0.0, c / 0.28)
  if (c <= 0.64) return hermite1D(swell, 0.0, 0.56, -0.74, (c - 0.28) / 0.36)
  return Math.max(0, hermite1D(0.56, -0.74, 0.0, -0.14, (c - 0.64) / 0.36))
}

/** Turn what a builder wrote since `start` about +Z by -90 degrees: its +Y axis becomes +X. */
export function turnUpToNose(m: CraftMeshes, role: PartRole, start: number): void {
  const p = m.parts[role].positions, n = m.parts[role].normals
  for (let i = start; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1]; p[i] = y; p[i + 1] = -x
    const nx = n[i], ny = n[i + 1]; n[i] = ny; n[i + 1] = -nx
  }
}
