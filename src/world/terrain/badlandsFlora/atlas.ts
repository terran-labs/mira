/**
 * The Badlands plants' one texture, painted from a seed when the world loads (#864): three sprays of
 * leaves and a strip of bark. Red is shade, alpha is where there is leaf. Hue comes from the plant's
 * own vertex colours, so one small texture serves every species.
 *
 * Painted by plain arithmetic into bytes, with its own mip levels: each level keeps the share of the
 * spray that is solid, or a crown would thin to nothing with distance.
 */
import * as THREE from 'three/webgpu'
import { rng } from '../noise'

export const ATLAS_SIZE = 512
/** A pixel is leaf at or above this alpha. */
export const LEAF_CUTOFF = .42
/** Where each picture lies, as [left, bottom, width, height] in texture coordinates. */
export const CELL = {
  gold: [0, 0, .5, .5], scale: [.5, 0, .5, .5], silver: [0, .5, .5, .5],
  bark: [.5, .5, .5, .25], plain: [.5, .75, .25, .25], pad: [.75, .75, .25, .25],
} as const
export type Cell = keyof typeof CELL

type Paint = (x: number, y: number, angle: number, length: number, width: number, belly: number, shade: number) => void

function paintSpray(data: Uint8Array, cell: Cell, seed: number, draw: (leaf: Paint, random: () => number) => void) {
  const n = ATLAS_SIZE, [cx, cy, cw, ch] = CELL[cell], w = cw * n, h = ch * n
  const leaf: Paint = (x, y, angle, length, width, belly, shade) => {
    const dx = Math.sin(angle), dy = Math.cos(angle), r = length + width
    for (let j = Math.max(2, Math.floor((y - r) * h)); j < Math.min(h - 2, (y + r) * h); j++)
      for (let i = Math.max(2, Math.floor((x - r) * w)); i < Math.min(w - 2, (x + r) * w); i++) {
        const px = (i + .5) / w - x, py = (j + .5) / h - y
        const t = (px * dx + py * dy) / length, s = Math.abs(px * dy - py * dx)
        if (t < 0 || t > 1) continue
        // Rounded at both ends, widest at `belly`.
        const u = t < belly ? t / belly : (1 - t) / (1 - belly), edge = width * .5 * Math.sqrt(u * (2 - u))
        if (s > edge) continue
        const k = (((cy * n + j) | 0) * n + ((cx * n + i) | 0)) * 4
        // A pale midrib, a darker foot and a soft fold from one half to the other.
        const rib = s < width * .05 ? .1 : 0, fold = (px * dy - py * dx) > 0 ? .05 : -.05
        data[k] = data[k + 1] = data[k + 2] = Math.max(0, Math.min(255, 255 * (shade * (.82 + .18 * t) + rib + fold)))
        data[k + 3] = 255
      }
  }
  draw(leaf, rng(seed))
}

/** How long a shoot may be at `angle` before it leaves the picture, whose edge would cut it straight. */
const within = (angle: number, x = .5) => Math.min(.86, (.41 - Math.abs(x - .5)) / Math.max(.05, Math.abs(Math.sin(angle))))

/** A cactus pad's skin: soft dimples in staggered rows, each with a pale tuft at its heart. */
function dimple(u: number, v: number): number {
  const row = Math.floor(v * 7), x = u * 9 + (row % 2) * .5, dx = (x - Math.floor(x) - .5) / 9, dy = (v * 7 - row - .5) / 7
  const r = Math.sqrt(dx * dx + dy * dy) * 9
  return r < .13 ? 1 : .94 - .12 * Math.max(0, 1 - r / .42)
}

function paintLevel(): Uint8Array {
  const n = ATLAS_SIZE, data = new Uint8Array(n * n * 4)
  for (let k = 0; k < data.length; k += 4) data[k] = data[k + 1] = data[k + 2] = 175
  // Cottonwood: broad leaves hanging from a few fine twigs, thinning to a ragged edge.
  paintSpray(data, 'gold', 11, (leaf, random) => {
    for (let i = 0; i < 7; i++) leaf(.5, .06, (i - 3) * .3, .5 + .2 * random(), .012, .3, .5)
    for (let i = 0; i < 190; i++) {
      const a = i * 2.39996, r = .43 * Math.sqrt((i + .5) / 190) * (.82 + .3 * random())
      leaf(.5 + r * Math.sin(a), .5 + r * Math.cos(a) * 1.02, a + (random() - .5) * 2.4, .043 + .018 * random(), .036 + .014 * random(), .34, .6 + .36 * random() + .12 * (r / .43 - .5))
    }
  })
  // Juniper: a loose tuft of blunt, scaly branchlets with gaps between them.
  paintSpray(data, 'scale', 12, (leaf, random) => {
    for (let i = 0; i < 11; i++) {
      const a = (i - 5) * .23 + (random() - .5) * .16, bend = (random() - .5) * .5
      const reach = Math.min(.56 + .3 * random() - Math.abs(i - 5) * .03, within(a + bend) * (.82 + .18 * random()))
      for (let k = 0; k < 17; k++) {
        const t = k / 16, b = a + bend * t * t, x = .5 + Math.sin(b) * reach * t, y = .04 + Math.cos(b) * reach * t
        const shade = .5 + .4 * t + .12 * random()
        if (k > 3) for (const s of [-1, 1]) leaf(x, y, b + s * (.62 + .3 * random()), .1 * (1.1 - .55 * t), .034, .55, shade)
        leaf(x, y, b, .06, .034, .5, shade)
      }
    }
  })
  // Sagebrush: upright shoots set with small wedge leaves, widest at their tips.
  paintSpray(data, 'silver', 13, (leaf, random) => {
    for (let i = 0; i < 12; i++) {
      const foot = .5 + (i - 5.5) * .03, a = (i - 5.5) * .1 + (random() - .5) * .12
      const reach = Math.min(.68 + .2 * random() - Math.abs(i - 5.5) * .028, within(a, foot) * (.85 + .15 * random()))
      leaf(foot, .02, a, reach, .012, .4, .5)
      for (let k = 2; k < 19; k++) {
        const t = k / 19, x = foot + Math.sin(a) * reach * t, y = .02 + Math.cos(a) * reach * t
        leaf(x, y, a + (k % 2 ? 1 : -1) * (.75 - .4 * t) + (random() - .5) * .3, .095 * (1.1 - .4 * t), .036, .74, .52 + .4 * t + .12 * random())
      }
    }
  })
  // Bark: long furrows that part and close, joined across the seam. Above it, plain skin.
  const [bx, by, bw, bh] = CELL.bark, w = bw * n, h = (bh + CELL.plain[3]) * n
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const u = i / w * Math.PI * 2, v = j / (bh * n) * Math.PI * 2
    const wander = .5 * Math.sin(v + 2 * u) + .28 * Math.sin(3 * v - u)
    const plate = Math.sin(9 * u + 2.2 * wander) * .6 + Math.sin(17 * u - 1.6 * wander + v) * .4
    const shade = v < Math.PI * 2 ? .82 + .2 * Math.max(-1, Math.min(1, plate * 1.5)) : i < w / 2 ? .98 : dimple(i / w * 2 - 1, j / (bh * n) - 1)
    const k = (((by * n + j) | 0) * n + ((bx * n + i) | 0)) * 4
    data[k] = data[k + 1] = data[k + 2] = Math.min(255, 255 * shade)
    data[k + 3] = 255
  }
  return data
}

/** The share of each spray's pixels that are leaf at `gain`, so a mip level can be matched to the first. */
function solid(data: Uint8Array, n: number, cell: Cell, gain: number): number {
  const [cx, cy, cw, ch] = CELL[cell]
  let hit = 0, all = 0
  for (let j = cy * n | 0; j < (cy + ch) * n; j++) for (let i = cx * n | 0; i < (cx + cw) * n; i++) { all++; if (data[(j * n + i) * 4 + 3] * gain >= LEAF_CUTOFF * 255) hit++ }
  return all ? hit / all : 0
}

export function paintAtlas(): { texture: THREE.DataTexture; bytes: number } {
  const levels: { data: Uint8Array; width: number; height: number }[] = [{ data: paintLevel(), width: ATLAS_SIZE, height: ATLAS_SIZE }]
  const sprays: Cell[] = ['gold', 'scale', 'silver'], want = sprays.map(c => solid(levels[0].data, ATLAS_SIZE, c, 1))
  // Averages are taken from the unscaled level above, so one level's correction never feeds the next.
  let from = levels[0].data
  for (let n = ATLAS_SIZE >> 1; n >= 1; n >>= 1) {
    const raw = new Uint8Array(n * n * 4)
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) for (let c = 0; c < 4; c++) {
      const a = (j * 2 * n * 2 + i * 2) * 4 + c, b = a + n * 2 * 4
      raw[(j * n + i) * 4 + c] = (from[a] + from[a + 4] + from[b] + from[b + 4] + 2) >> 2
    }
    const out = raw.slice()
    if (n >= 4) sprays.forEach((cell, s) => {
      let lo = .5, hi = 4
      for (let k = 0; k < 9; k++) { const mid = (lo + hi) / 2; if (solid(raw, n, cell, mid) < want[s]) lo = mid; else hi = mid }
      const [cx, cy, cw, ch] = CELL[cell]
      for (let j = cy * n | 0; j < (cy + ch) * n; j++) for (let i = cx * n | 0; i < (cx + cw) * n; i++) { const k = (j * n + i) * 4 + 3; out[k] = Math.min(255, raw[k] * hi) }
    })
    levels.push({ data: out, width: n, height: n })
    from = raw
  }
  const texture = new THREE.DataTexture(levels[0].data, ATLAS_SIZE, ATLAS_SIZE, THREE.RGBAFormat, THREE.UnsignedByteType)
  texture.mipmaps = levels as unknown as THREE.DataTexture['mipmaps']
  texture.generateMipmaps = false
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.magFilter = THREE.LinearFilter
  texture.anisotropy = 4
  texture.needsUpdate = true
  return { texture, bytes: levels.reduce((sum, l) => sum + l.data.length, 0) }
}
