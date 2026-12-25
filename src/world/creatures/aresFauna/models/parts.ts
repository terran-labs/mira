import * as T from 'three/webgpu'
import { joint, Sculpt, type Coat } from '../../worldFauna/sculpt'

export type Tier = 0 | 1 | 2

/** Keep a single bone for the three explicitly sampled surfaces. */
export function part(ctx: Coat, parent: T.Group, name: string, build: (tier: Tier) => T.BufferGeometry,
  glossy = false, levels = 3) {
  const anchor = joint(parent, name)
  const near = build(0)
  if (ctx.batch) {
    ctx.batch.add(anchor, glossy, [near, levels > 1 ? build(1) : undefined, levels > 2 ? build(2) : undefined])
  } else {
    anchor.add(new T.Mesh(near, glossy ? ctx.palette.polished : ctx.palette.fur))
  }
  return anchor
}

/** Explicit profiles retain fine feelers which the standard radius filter drops. */
export function sculpt(ctx: Coat, parent: T.Group, name: string, draw: (s: Sculpt, tier: Tier) => void,
  glossy = false, levels = 3) {
  const local = { ...ctx, batch: undefined, mobile: false }
  const scratch = new T.Group()
  return part(ctx, parent, name, tier => {
    const s = new Sculpt(local, scratch, name, glossy)
    draw(s, tier)
    const mesh = s.finish(true) as T.Mesh
    scratch.remove(mesh)
    return mesh.geometry
  }, glossy, levels)
}

type Surface = (u: number, v: number, i: number, j: number) => [number, number, number, T.Color]

/** Indexed grids keep the normal continuous through the camber of each panel. */
export class Skin {
  private readonly position: number[] = []
  private readonly tint: number[] = []
  private readonly uv: number[] = []
  private readonly index: number[] = []

  vertex(x: number, y: number, z: number, c: T.Color, u = 0, v = 0) {
    this.position.push(x, y, z)
    this.tint.push(c.r * 1.34, c.g * 1.34, c.b * 1.34)
    this.uv.push(u, v)
    return this.position.length / 3 - 1
  }

  triangle(a: number, b: number, c: number) {
    this.index.push(a, b, c)
  }

  patch(rows: number, columns: number, reverse: boolean, sample: Surface,
    opening?: (i: number, j: number) => boolean) {
    const start = this.position.length / 3
    for (let i = 0; i <= rows; i++) for (let j = 0; j <= columns; j++) {
      const u = i / rows, v = j / columns
      this.vertex(...sample(u, v, i, j), u, v)
      if (!i || !j || opening?.(i - 1, j - 1)) continue
      const d = start + i * (columns + 1) + j, b = d - 1, c0 = d - columns - 1, a = c0 - 1
      if (reverse) this.index.push(a, c0, b, b, c0, d)
      else this.index.push(a, b, c0, b, d, c0)
    }
  }

  finish() {
    const geometry = new T.BufferGeometry()
    geometry.setAttribute('position', new T.Float32BufferAttribute(this.position, 3))
    geometry.setAttribute('color', new T.Float32BufferAttribute(this.tint, 3))
    geometry.setAttribute('uv', new T.Float32BufferAttribute(this.uv, 2))
    geometry.setIndex(this.index)
    geometry.computeVertexNormals()
    return geometry
  }
}
