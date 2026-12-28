/**
 * How much of a view a tree's own branches take (#1065). A visitor of the black bears' link looked through a fir's
 * boughs while a round crown of one size said the view was free: low firs hang to the grass, an old one is open
 * below, and a pine is bare. So the drawn mesh is counted: how much needle stands in each cell round the trunk.
 */
import type { BufferGeometry } from 'three/webgpu'

/** Cells round the trunk, out from it and up from its foot, the last two `CELL` metres each at unit scale. Above them no lens beside an animal looks. */
const ROUND = 24, OUT = 12, UP = 9, CELL = .5
/** A trunk hides all of what is behind it. Its radius at unit scale, no thinner than the drawn one near the ground. */
const TRUNK = .5
/** One card of needles lets half through, seen square on; a card is met at any angle, which halves what it shows. */
const CARD = Math.LN2 / 2

/** For one tree shape: how fast a view fades in each cell, per metre, and how far out any needles hang, metres at unit scale. */
export interface Boughs { cells: Float32Array; reach: number }

/** Counted once for a shape, from its near mesh: the base crown and what a near tree adds. */
export function boughsOf(...meshes: (BufferGeometry | null | undefined)[]): Boughs {
  const cells = new Float32Array(ROUND * OUT * UP)
  for (const mesh of meshes) {
    const at = mesh?.getAttribute('position'), leaf = mesh?.getAttribute('leaf'), index = mesh?.index
    if (!at) continue
    for (let i = 0, n = index?.count ?? at.count; i < n; i += 3) {
      const [a, b, c] = [i, i + 1, i + 2].map(k => index ? index.getX(k) : k)
      if (leaf && leaf.getX(a) < .5) continue
      const ax = at.getX(a), ay = at.getY(a), az = at.getZ(a), ux = at.getX(b) - ax, uy = at.getY(b) - ay, uz = at.getZ(b) - az, vx = at.getX(c) - ax, vy = at.getY(c) - ay, vz = at.getZ(c) - az
      if (Math.min(ay, ay + uy, ay + vy) > UP * CELL) continue
      const area = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2, side = Math.min(8, Math.ceil(Math.sqrt(area) / .15))
      // Spread evenly over the card, which may be longer than a cell.
      for (let j = 0; j < side; j++) for (let k = 0; k < side; k++) {
        let s = (j + .5) / side, t = (k + .5) / side
        if (s + t > 1) { s = 1 - s; t = 1 - t }
        const cell = cellOf(ax + ux * s + vx * t, ay + uy * s + vy * t, az + uz * s + vz * t)
        if (cell >= 0) cells[cell] += area / (side * side)
      }
    }
  }
  let reach = TRUNK
  for (let r = 0; r < OUT; r++) {
    const volume = Math.PI * CELL * CELL * (2 * r + 1) / ROUND * CELL
    for (let k = 0; k < ROUND * UP; k++) if (cells[k * OUT + r]) { cells[k * OUT + r] *= CARD / volume; reach = (r + 1) * CELL }
  }
  return { cells, reach }
}
function cellOf(x: number, y: number, z: number): number {
  const up = Math.floor(y / CELL)
  if (up < 0 || up >= UP) return -1
  const out = Math.floor(Math.sqrt(x * x + z * z) / CELL)
  if (out >= OUT) return -1
  const turn = Math.floor((Math.atan2(z, x) / (2 * Math.PI) + 1) * ROUND) % ROUND
  return (up * ROUND + turn) * OUT + out
}

/** A tree as it is planted: its foot, its turn, how wide and how tall it is grown, and its shape's cells. */
export interface Stood { x: number; y: number; z: number; yaw: number; girth: number; height: number; boughs: Boughs }
interface Point { x: number; y: number; z: number }
/** The share of the way from one place to another that is lost behind these trees, 0 to 1. `near` is the short way between two of a repeating world. */
export function behindBoughs(trees: readonly Stood[], from: Point, to: Point, near: (d: number) => number): number {
  const dx = near(to.x - from.x), dy = to.y - from.y, dz = near(to.z - from.z), flat = dx * dx + dz * dz, long = Math.sqrt(flat + dy * dy)
  let lost = 0
  for (const tree of trees) {
    // From the tree's foot, and how near the line passes it.
    const x = near(from.x - tree.x), z = near(from.z - tree.z), reach = tree.boughs.reach * tree.girth
    const closest = flat ? -(x * dx + z * dz) / flat : 0, k = Math.max(0, Math.min(1, closest)), offX = x + dx * k, offZ = z + dz * k, off = offX * offX + offZ * offZ
    if (off >= reach * reach) continue
    if (off < (TRUNK * tree.girth) ** 2) return 1
    // Only the part of the line under this tree is walked.
    const aside = (x + dx * closest) ** 2 + (z + dz * closest) ** 2, half = flat ? Math.sqrt(Math.max(0, reach * reach - aside) / flat) : 1
    const start = Math.max(0, closest - half), part = Math.min(1, closest + half) - start
    const cos = Math.cos(tree.yaw), sin = Math.sin(tree.yaw), y = from.y - tree.y, steps = Math.max(1, Math.ceil(part * long / .3))
    for (let i = 0; i < steps; i++) {
      const s = start + part * (i + .5) / steps, px = (x + dx * s) / tree.girth, pz = (z + dz * s) / tree.girth
      const cell = cellOf(px * cos - pz * sin, (y + dy * s) / tree.height, px * sin + pz * cos)
      if (cell >= 0) lost += tree.boughs.cells[cell] * part * long / steps / tree.girth
    }
    if (lost > 4) return 1
  }
  return 1 - Math.exp(-lost)
}
