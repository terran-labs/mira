/**
 * What stands where, asked of a granite shell's own triangles: the cliffs, the meadow rocks and
 * their loose stones. The physics engine cannot answer it, because a rock's collider is a hollow
 * surface: a point in the middle of the stone touches nothing.
 */
import { BufferAttribute, BufferGeometry, Euler, Quaternion, Vector3 } from 'three/webgpu'
import { graniteSurface } from './collision'

const GRID = 32
/** Three nearly coincident rays, two of which must agree, so a ray grazing an edge cannot flip the answer. */
const NUDGE = [[0, 0], [0.0031, 0.0017], [-0.0019, 0.0029]]

export interface ShellGrid {
  /** The farthest a vertex lies from the shell's origin. */
  reach: number
  /** Whether the shell closes over a point. Its buried base is open, so ask only of points above that base. */
  holds(x: number, y: number, z: number): boolean
  /** The height of the shell's highest surface over (x, z), or -Infinity beside it. */
  top(x: number, z: number): number
}

/**
 * Bucket a shell's triangles by their footprint in its own XZ, so a ray along local +Y meets only
 * its cell's triangles. Parity of crossings: odd is inside. The shell's buried base is open, which
 * a ray upward never needs.
 */
export function shellGrid(shell: BufferGeometry): ShellGrid {
  const pos = shell.getAttribute('position'), index = shell.index
  const T = index ? index.count / 3 : pos.count / 3
  const v = (t: number, k: number) => index ? index.getX(t * 3 + k) : t * 3 + k
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, reach = 0
  for (let i = 0; i < pos.count; i++) {
    x0 = Math.min(x0, pos.getX(i)); x1 = Math.max(x1, pos.getX(i))
    z0 = Math.min(z0, pos.getZ(i)); z1 = Math.max(z1, pos.getZ(i))
    reach = Math.max(reach, Math.hypot(pos.getX(i), pos.getY(i), pos.getZ(i)))
  }
  const cw = (x1 - x0) / GRID || 1, ch = (z1 - z0) / GRID || 1
  const cells: number[][] = Array.from({ length: GRID * GRID }, () => [])
  for (let t = 0; t < T; t++) {
    let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity
    for (let k = 0; k < 3; k++) { const x = pos.getX(v(t, k)), z = pos.getZ(v(t, k)); a = Math.min(a, x); b = Math.max(b, x); c = Math.min(c, z); d = Math.max(d, z) }
    for (let j = Math.max(0, Math.floor((c - z0) / ch)); j <= Math.min(GRID - 1, Math.floor((d - z0) / ch)); j++)
      for (let i = Math.max(0, Math.floor((a - x0) / cw)); i <= Math.min(GRID - 1, Math.floor((b - x0) / cw)); i++) cells[j * GRID + i].push(t)
  }
  let crossings = 0, highest = -Infinity
  /** Every surface over (x, z) and above `y`: how many, and the highest. */
  function look(x: number, y: number, z: number): void {
    crossings = 0; highest = -Infinity
    const i = Math.floor((x - x0) / cw), j = Math.floor((z - z0) / ch)
    if (i < 0 || j < 0 || i >= GRID || j >= GRID) return
    for (const t of cells[j * GRID + i]) {
      const ia = v(t, 0), ib = v(t, 1), ic = v(t, 2)
      const ax = pos.getX(ia), az = pos.getZ(ia), bx = pos.getX(ib), bz = pos.getZ(ib), cx = pos.getX(ic), cz = pos.getZ(ic)
      const det = (bx - ax) * (cz - az) - (cx - ax) * (bz - az)
      if (Math.abs(det) < 1e-12) continue
      const u = ((x - ax) * (cz - az) - (cx - ax) * (z - az)) / det
      const w = ((bx - ax) * (z - az) - (x - ax) * (bz - az)) / det
      if (u < 0 || w < 0 || u + w > 1) continue
      const at = pos.getY(ia) + u * (pos.getY(ib) - pos.getY(ia)) + w * (pos.getY(ic) - pos.getY(ia))
      if (at > y) { crossings++; highest = Math.max(highest, at) }
    }
  }
  return {
    reach,
    holds(x, y, z) {
      let odd = 0
      for (const [dx, dz] of NUDGE) { look(x + dx, y, z + dz); if (crossings % 2) odd++ }
      return odd >= 2
    },
    top(x, z) { look(x, -Infinity, z); return highest },
  }
}

/** One planted rock as its collider stands in the world. */
export interface RockShell {
  /** Where it was planted, as `staticObstacles` lists it. */
  x: number
  z: number
  /** Whether a point above its buried base is inside the stone. */
  holds(x: number, y: number, z: number): boolean
  /** The height of the rock's highest surface over (x, z), or -Infinity beside it. */
  topAt(x: number, z: number): number
}

/**
 * A rock with its middle at (wx, wz), the image of it nearest to whoever is asking. `radius` is the
 * farthest its shell reaches from there. Its triangles are sorted on the first question that comes
 * within that radius, so a rock nobody asks about costs nothing.
 */
export function rockShell(
  geometry: BufferGeometry, item: Parameters<typeof graniteSurface>[1] & { x: number; y: number; z: number; yaw: number; pitch: number; roll: number },
  wx: number, wz: number, radius: number,
): RockShell {
  let made: ShellGrid | undefined
  // The collider's own surface (scale and shelf dip baked in), turned as it stands, so up is up.
  const grid = () => {
    if (made) return made
    const { vertices, indices } = graniteSurface(geometry, item)
    const placed = new BufferGeometry().setAttribute('position', new BufferAttribute(vertices, 3)).setIndex(new BufferAttribute(indices, 1))
    const turn = new Quaternion().setFromEuler(new Euler(item.pitch, item.yaw, item.roll, 'YXZ')), p = new Vector3()
    for (let i = 0; i < vertices.length; i += 3) p.fromArray(vertices, i).applyQuaternion(turn).toArray(vertices, i)
    return made = shellGrid(placed)
  }
  const near = (x: number, z: number) => Math.hypot(x - wx, z - wz) <= radius
  return {
    x: item.x, z: item.z,
    holds: (x, y, z) => near(x, z) && grid().holds(x - wx, y - item.y, z - wz),
    topAt: (x, z) => near(x, z) ? item.y + grid().top(x - wx, z - wz) : -Infinity,
  }
}
