import * as T from 'three/webgpu'

export type Point = readonly [x: number, y: number, z: number]
export type Section = readonly [y: number, rx: number, rz: number, z?: number, x?: number]

/** Horizontal cross sections, bottom to top. Zero-radius sections close the poles. */
export function loft(sections: readonly Section[], sides: number,
  relief?: (angle: number, y: number) => number, roundness = 1): T.BufferGeometry {
  const positions: number[] = [], uvs: number[] = [], indices: number[] = []
  for (const [i, [y, rx, rz, z = 0, x = 0]] of sections.entries()) {
    for (let j = 0; j < sides; j++) {
      const angle = j * 2 * Math.PI / sides
      const c = Math.cos(angle), s = Math.sin(angle)
      const lift = rx ? relief?.(angle, y) ?? 0 : 0
      positions.push(x + (rx + lift) * Math.sign(c) * Math.abs(c) ** roundness,
        y, z + (rz + lift) * Math.sign(s) * Math.abs(s) ** roundness)
      uvs.push(j / sides, i / (sections.length - 1))
      if (i === 0) continue
      const lower = (i - 1) * sides
      const next = (j + 1) % sides
      const a = lower + j, b = a + sides, d = lower + next, e = d + sides
      if (sections[i - 1][1] > 0) indices.push(a, b, d)
      if (rx > 0) indices.push(b, e, d)
    }
  }
  const g = new T.BufferGeometry()
  // The shadow silhouette can reuse a subset of these rings after packing.
  g.userData.reyRingSize = sides
  g.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  g.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2))
  g.setIndex(indices)
  g.computeVertexNormals()
  return g
}

export function oval(center: Point, size: Point, sides: number, rings: number, yaw = 0): T.BufferGeometry {
  return new T.SphereGeometry(1, sides, rings).scale(...size).rotateY(yaw).translate(...center)
}

/** Thin sculpted detail on the surface rather than a screen-space line. */
export function piping(points: readonly Point[], radius: number, sides = 4, steps = points.length - 1): T.BufferGeometry {
  const curve = new T.CatmullRomCurve3(points.map(p => new T.Vector3(...p)))
  return new T.TubeGeometry(curve, steps, radius, sides)
}

/** Beveled front-facing panel wrapped over the underlying anatomy. Outline is clockwise from the front. */
export function plate(outline: readonly [number, number][], surface: (x: number, y: number) => number,
  lift: number, bevel = .83, rim: 'open' | 'rolled' | 'simple' = 'open'): T.BufferGeometry {
  const count = outline.length
  const midX = outline.reduce((sum, [x]) => sum + x, 0) / count
  const midY = outline.reduce((sum, [, y]) => sum + y, 0) / count
  const positions: number[] = [], indices: number[] = []
  // The rolled rim and back share vertices all the way around the plate.
  const closed = rim !== 'open'
  const rings = closed ? [[.96, 0], [1, lift * .42], [bevel, lift]] : [[1, 0], [bevel, lift]]
  if (rim === 'rolled') rings.splice(2, 0, [.955, lift * .84])
  for (const [scale, depth] of rings) {
    for (const [px, py] of outline) {
      const x = T.MathUtils.lerp(midX, px, scale), y = T.MathUtils.lerp(midY, py, scale)
      positions.push(x, y, surface(x, y) - depth)
    }
  }
  positions.push(midX, midY, surface(midX, midY) - lift * 1.22)
  const center = rings.length * count
  if (closed) positions.push(midX, midY, surface(midX, midY))
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count
    for (let k = 0; k < center - count; k += count) {
      const a = k + i, b = k + j
      indices.push(a, b, a + count, b, b + count, a + count)
    }
    indices.push(center - count + i, center - count + j, center)
  }
  // Keep the return last so plateDepth always finds the visible face first.
  if (closed) for (let i = 0; i < count; i++) indices.push((i + 1) % count, i, center + 1)
  const g = new T.BufferGeometry()
  g.userData.reyPlate = { count, rings: rings.length }
  g.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  g.setAttribute('uv', new T.Float32BufferAttribute(new Float32Array(positions.length / 3 * 2), 2))
  g.setIndex(indices)
  g.computeVertexNormals()
  return g
}

/** Sample the authored triangles rather than the underlying body when seating an inlay. */
export function plateDepth(geometry: T.BufferGeometry, x: number, y: number): number | undefined {
  const p = geometry.attributes.position, index = geometry.index!
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2)
    const ax = p.getX(a), ay = p.getY(a)
    const bx = p.getX(b) - ax, by = p.getY(b) - ay
    const cx = p.getX(c) - ax, cy = p.getY(c) - ay
    const area = bx * cy - by * cx
    if (Math.abs(area) < 1e-8) continue
    const u = ((x - ax) * cy - (y - ay) * cx) / area
    const v = (bx * (y - ay) - by * (x - ax)) / area
    if (u >= 0 && v >= 0 && u + v <= 1) return p.getZ(a) * (1 - u - v) + p.getZ(b) * u + p.getZ(c) * v
  }
}

/** Front-only cap or band. Rings run outside in with no hidden back faces. */
export function frontPatch(center: readonly [number, number], rings: readonly (readonly [number, number, number])[],
  surface: (x: number, y: number) => number, sides: number, phase = 0): T.BufferGeometry {
  const positions: number[] = [], indices: number[] = []
  for (const [i, [rx, ry, lift]] of rings.entries()) {
    for (let j = 0; j < sides; j++) {
      const angle = phase + j * 2 * Math.PI / sides
      const x = center[0] + rx * Math.cos(angle), y = center[1] + ry * Math.sin(angle)
      positions.push(x, y, surface(x, y) - lift)
      if (!i) continue
      const outer = (i - 1) * sides
      const next = (j + 1) % sides
      indices.push(outer + j, outer + sides + j, outer + next)
      if (rx > 0) indices.push(outer + next, outer + sides + j, outer + sides + next)
    }
  }
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new T.Float32BufferAttribute(new Float32Array(positions.length / 3 * 2), 2))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

/** Low relief inlay with tapered ends, projected onto the armor. */
export function inlay(path: readonly (readonly [number, number])[], width: number,
  surface: (x: number, y: number) => number): T.BufferGeometry {
  const positions: number[] = [], indices: number[] = []
  for (const [i, [x, y]] of path.entries()) {
    const before = path[Math.max(i - 1, 0)]
    const after = path[Math.min(i + 1, path.length - 1)]
    const dx = after[0] - before[0], dy = after[1] - before[1]
    const half = width * (i === 0 || i === path.length - 1 ? .24 : .5) / Math.hypot(dx, dy)
    for (const side of [-1, 1]) {
      const px = x - dy * half * side, py = y + dx * half * side
      positions.push(px, py, surface(px, py))
    }
    if (i > 0) {
      const a = 2 * (i - 1)
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
    }
  }
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new T.Float32BufferAttribute(new Float32Array(positions.length / 3 * 2), 2))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

/** Z of the front of an elliptical loft, used to seat raised armor and the smile. */
export function frontOf(sections: readonly Section[], x: number, y: number): number {
  const upper = sections.findIndex(section => section[0] >= y)
  const i = T.MathUtils.clamp(upper === -1 ? sections.length - 1 : upper, 1, sections.length - 1)
  const [a, b] = [sections[i - 1], sections[i]]
  const t = T.MathUtils.clamp(T.MathUtils.inverseLerp(a[0], b[0], y), 0, 1)
  const rx = T.MathUtils.lerp(a[1], b[1], t)
  const rz = T.MathUtils.lerp(a[2], b[2], t)
  const z = T.MathUtils.lerp(a[3] ?? 0, b[3] ?? 0, t)
  return z - rz * Math.sqrt(1 - Math.min(1, Math.abs(x) / Math.max(rx, 1e-5)) ** 2)
}
