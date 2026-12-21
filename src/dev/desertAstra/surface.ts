import * as T from 'three/webgpu'
import { attribute, float, normalView, positionViewDirection, texture, uv, vec3 } from 'three/tsl'
import { rng } from '../../world/terrain/noise'

export const SIZE = 512
export const tile = { rind: 0, sword: 1, fan: 2, silk: 3 } as const

/** R holds pigment relief, G veins, B the fine waxy margin. Only the feather tile
 * has gaps. Keep its area above alpha test stable as leaflets fall below a pixel. */
export function desertAtlas(seed: number) {
  const random = rng(seed)
  const { abs, sin, cos, exp, PI } = Math
  const n = SIZE / 2, data = new Uint8Array(SIZE * SIZE * 4)
  const line = (x: number, width: number) => exp(-((x / width) ** 2))
  let covered = 0
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const i = (y * SIZE + x) * 4
    const s = ((x % n) + .5) / n * 2 - 1, t = ((y % n) + .5) / n
    const u = abs(s), k = Math.floor(x / n) + 2 * Math.floor(y / n)
    const grain = (random() - .5) * .14
    const mid = line(s, .033)
    const fibre = cos(122 * s + 2 * sin(7 * t + s * 12))
    let r = .7 + grain + .055 * fibre, g = 0, b = 0, a = 1
    if (k === tile.rind) {
      const channel = sin(32 * PI * s + 2 * sin(12 * t + 5 * s) + .58 * cos(33 * t + 12 * s))
      const scar = sin(t * 75 + 6 * cos(22 * s + t * 8) + 2 * sin(14 * t))
      r += .16 * channel - .28 * line(scar, .15) - .18 * line(channel + .97, .17)
      g = .42 * line(channel + .97, .14) * line(scar, .5)
    } else if (k === tile.fan) {
      const spread = .85 * sin(PI * t) ** .54 + .04
      const rib = (t - .083 * u - .077 * u * u) * 19
      const cut = abs(sin(PI * rib))
      a = u < spread && (cut > .12 + .23 * u || u < .066) ? 1 : 0
      r += .17 * sin(rib * PI * 2) + .16 * mid
      g = .69 * mid + .25 * line(cut - .75, .09)
      b = .82 * line(u - spread, .067)
      covered += a
    } else {
      const vein = sin((t - .12 * u - .21 * u ** 2) * PI * 15 + .24 * fibre)
      const secondary = sin((t - .32 * u) * PI * 55)
      const lace = line(vein, .14) + .26 * line(secondary, .17) * abs(vein)
      g = mid * .86 + lace * .63 + (random() < .013 && u > .6 ? .8 : 0)
      b = line(u - .97, .048) + .34 * line(u - .85, .013)
      r += .17 * lace + .09 * sin(PI * u * 5) - .19 * line(u - .79, .07)
      if (k === tile.silk) {
        r += .12 * cos(PI * s * 8) + .09 * t
        g += .46 * line(u, .32) * (1 - t)
      }
    }
    data[i] = 255 * T.MathUtils.clamp(r, 0, 1)
    data[i + 1] = 255 * Math.min(1, g)
    data[i + 2] = 255 * Math.min(1, b)
    data[i + 3] = a * 255
  }
  const levels = [{ data, width: SIZE, height: SIZE }]
  let source = data
  for (let w = n; w >= 1; w /= 2) {
    const raw = new Uint8Array(4 * w * w)
    const hist = new Uint32Array(256)
    for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
      const i = 4 * (x + y * w)
      let r = 0, g = 0, b = 0, sum = 0
      for (let j = 0; j < 4; j++) {
        const q = ((y * 2 + (j >> 1)) * w * 2 + x * 2 + (j & 1)) * 4
        const alpha = source[q + 3]
        sum += alpha
        r += source[q] * alpha
        g += source[q + 1] * alpha
        b += source[q + 2] * alpha
      }
      raw[i] = sum ? r / sum : 185
      raw[i + 1] = sum ? g / sum : 0
      raw[i + 2] = sum ? b / sum : 0
      raw[i + 3] = Math.round(sum / 4)
      if (x < w / 2 && y >= w / 2) hist[raw[i + 3]]++
    }
    // Pick the nearest representable quantile for a 0.5 cutoff. Downsample
    // the unadjusted data at the next step to avoid accumulating alpha gain.
    const pixels = raw.slice()
    if (w >= 2) {
      const target = covered * (w / SIZE) ** 2
      let threshold = 255, sum = 0
      while (threshold > 1 && sum + hist[threshold] < target) sum += hist[threshold--]
      if (sum > 0 && target - sum < hist[threshold] * .5) threshold++
      for (let y = w / 2; y < w; y++) for (let x = 0; x < w / 2; x++) {
        const i = 4 * (x + y * w) + 3
        pixels[i] = Math.min(255, Math.floor(raw[i] * 128 / threshold))
      }
    }
    levels.push({ data: pixels, width: w, height: w })
    source = raw
  }
  const atlas = new T.DataTexture(data, SIZE, SIZE, T.RGBAFormat)
  atlas.mipmaps = levels as unknown as T.DataTexture['mipmaps']
  atlas.generateMipmaps = false
  atlas.magFilter = T.LinearFilter
  atlas.minFilter = T.LinearMipmapLinearFilter
  atlas.anisotropy = 4
  atlas.needsUpdate = true
  return { atlas, bytes: levels.reduce((sum, l) => sum + l.data.byteLength, 0) }
}

export function desertSurface(atlas: T.Texture, dusk: boolean) {
  const mat = new T.MeshStandardNodeMaterial({ vertexColors: true, side: T.DoubleSide, alphaTest: .5 })
  const detail = texture(atlas, uv())
  const sap = attribute('sap', 'vec3')
  const rim = normalView.dot(positionViewDirection).abs().saturate().oneMinus().pow(2.7)
  // Standard applies vertex colour and instanceColor once after colorNode.
  mat.colorNode = vec3(detail.r.mul(1.18).add(.082)).add(vec3(.83, .47, .11).mul(detail.b))
    .add(detail.g.mul(.24))
  mat.opacityNode = detail.a
  mat.roughnessNode = float(.66).sub(detail.g.mul(.28)).sub(detail.b.mul(.2))
  const scatter = vec3(1, .47, .13).mul(rim).mul(dusk ? .065 : .19)
  const light = detail.g.mul(.87).add(detail.b.mul(.93)).add(.16).add(rim.mul(.38))
  mat.emissiveNode = sap.mul(light).mul(dusk ? 2.86 : .51).add(scatter)
  return mat
}
