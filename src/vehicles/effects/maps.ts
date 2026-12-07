/**
 * The tank tread map, generated once at run time in place of tank-track.png.
 *
 * Why a texture and not shader nodes: the tread sits on a plain MeshStandardMaterial that
 * Tank.ts owns and disposes, and the tank scrolls it with `map.offset` to follow ground speed.
 * A generated map keeps that path unchanged and costs well under a millisecond of CPU once.
 *
 * The pixel data is built on first use and cached; every call returns a new texture over that
 * data, because each tread segment disposes the texture it holds.
 */
import * as T from 'three/webgpu'

function texture(data: Uint8Array, w: number, h: number, colorSpace: string = T.NoColorSpace): T.DataTexture {
  const t = new T.DataTexture(data, w, h, T.RGBAFormat, T.UnsignedByteType)
  t.wrapS = t.wrapT = T.RepeatWrapping
  t.magFilter = T.LinearFilter; t.minFilter = T.LinearMipmapLinearFilter; t.generateMipmaps = true
  t.colorSpace = colorSpace; t.needsUpdate = true
  return t
}

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
let treadData: Uint8Array | undefined
const TREAD_W = 8, TREAD_H = 64
/**
 * One tank tread link per tile along v, after tank-track.png: a light plate a quarter of the
 * tile long across the tile seam, dark between plates. The plate now has bevelled edges, a raised
 * grouser bar and a dark gap, where the original was one flat grey band. It varies along v only,
 * as the original did, so it suits whatever way the tread mesh lays out u. sRGB, as before.
 */
export function createTreadMap(): T.DataTexture {
  if (!treadData) {
    const data = new Uint8Array(TREAD_W * TREAD_H * 4)
    for (let j = 0; j < TREAD_H; j++) {
      const v = (j + 0.5) / TREAD_H
      const d = v < 1 - v ? v : 1 - v
      const plate = 1 - smooth(.105, .135, d)
      const bevel = smooth(.02, .1, .135 - d)
      const bar = 1 - smooth(.01, .03, Math.abs(d - .06))
      const g = plate * (.42 + .18 * bevel + .2 * bar) + (1 - plate) * .05
      const byte = Math.round((g <= 0 ? 0 : g >= 1 ? 1 : g) * 255)
      let o = j * TREAD_W * 4
      for (let i = 0; i < TREAD_W; i++) {
        data[o++] = byte
        data[o++] = byte
        data[o++] = byte
        data[o++] = 255
      }
    }
    treadData = data
  }
  return texture(treadData, TREAD_W, TREAD_H, T.SRGBColorSpace)
}
