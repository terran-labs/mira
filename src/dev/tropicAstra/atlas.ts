import * as T from 'three/webgpu'
import { attribute, diffuseColor, normalWorld, vec3 } from 'three/tsl'

export function random(seed: number) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
}

const cut = 0.42

// Upper row: a divided fern blade and a banyan twig. Lower: bark and petal striae.
export function paint(seed: number) {
  const rng = random(seed),
    canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1024
  const c = canvas.getContext('2d', { willReadFrequently: true })!
  for (let tile = 0; tile < 2; tile++) {
    c.save()
    c.translate(tile * 512 + 256, 0)
    c.lineWidth = 7
    c.strokeStyle = '#ffe29c'
    c.beginPath()
    c.moveTo(0, 1)
    c.lineTo(0, 502)
    c.stroke()
    const count = tile ? 9 : 33
    for (let i = 0; i < count; i++)
      for (const side of [-1, 1]) {
        const t = i / count
        c.save()
        c.translate(0, 24 + 428 * t + rng() * 9)
        c.scale(side, 1)
        const l = (0.72 + rng() * 0.26) * (240 - 196 * t ** 4)
        const w = (tile ? 43 : 9) * (1 - 0.5 * t * t)
        const tip = 26 + t * 38 + rng() * 17
        const grad = c.createLinearGradient(0, 0, l, tip)
        grad.addColorStop(0, '#928f6b')
        grad.addColorStop(0.48, '#dbecbd')
        grad.addColorStop(1, '#fff8ad')
        c.fillStyle = grad
        c.beginPath()
        c.moveTo(0, 0)
        c.bezierCurveTo(l * 0.32, -w, l * 0.65, tip - w * 1.7, l, tip)
        c.bezierCurveTo(l * 0.7, tip - 0.2 * w, l * 0.54, w * 1.9, 0, 3)
        c.fill()
        c.strokeStyle = '#fff9bfad'
        c.lineWidth = tile ? 2 : 1
        c.beginPath()
        c.moveTo(0, 0)
        c.quadraticCurveTo(l * 0.53, tip * 0.23, l, tip)
        c.stroke()
        c.restore()
      }
    c.restore()
  }
  const data = new Uint8Array(c.getImageData(0, 0, 1024, 1024).data.buffer)
  for (let y = 0; y < 512; y++)
    for (let x = 0; x < 1024; x++) {
      const p = ((512 + y) * 1024 + x) * 4
      const f = x + Math.sin(y * 0.04 + x * 0.01) * 3
      const k =
        x < 512
          ? 174 + 29 * Math.sin(f * 0.19) + 21 * Math.cos(f * 0.52) + 15 * Math.sin(y * 0.15 + x * 0.014)
          : 222 +
            10 * Math.sin(f * 0.7) +
            8 * Math.sin(f * 0.2) +
            17 * Math.cos(y * 0.29 - Math.abs(x - 768) * 0.21)
      data.fill(Math.min(255, k + 17 * rng()), p, p + 3)
      data[p + 3] = 255
    }
  const levels = [{ data, width: 1024, height: 1024 }]
  const target = [0, 0]
  for (let i = 0; i < 1024 * 512; i++) if (data[4 * i + 3] >= 255 * cut) target[(i >> 9) & 1] += 1 / 512 ** 2
  for (let w = 512; w >= 1; w /= 2) {
    const src = levels.at(-1)!.data,
      dst = new Uint8Array(w * w * 4)
    const bins = [new Uint32Array(256), new Uint32Array(256)]
    for (let i = 0; i < w * w; i++) {
      const j = 8 * (i + Math.floor(i / w) * w)
      const a = j,
        b = j + 4,
        d = j + 8 * w,
        e = d + 4
      const sum = src[a + 3] + src[b + 3] + src[d + 3] + src[e + 3]
      for (let k = 0; k < 3; k++)
        dst[4 * i + k] = sum
          ? Math.round(
              (src[a + k] * src[a + 3] +
                src[b + k] * src[b + 3] +
                src[d + k] * src[d + 3] +
                src[e + k] * src[e + 3]) /
                sum,
            )
          : 210
      const alpha = (dst[4 * i + 3] = Math.round(sum / 4))
      if (i < (w * w) / 2) bins[Number(i % w >= w / 2)][alpha]++
    }
    // Find the alpha percentile that retains each spray's full resolution silhouette.
    if (w >= 2)
      for (let t = 0; t < 2; t++) {
        let n = 0,
          threshold = 255
        while (threshold > 1 && n + bins[t][threshold] < (target[t] * w * w) / 4) n += bins[t][threshold--]
        const gain = Math.ceil(cut * 255) / threshold
        for (let y = 0; y < w / 2; y++)
          for (let x = (t * w) / 2; x < ((t + 1) * w) / 2; x++) {
            const p = 4 * (y * w + x) + 3
            dst[p] = Math.min(255, Math.round(dst[p] * gain))
          }
      }
    levels.push({ data: dst, width: w, height: w })
  }
  const map = new T.DataTexture(data, 1024, 1024)
  map.mipmaps = levels as unknown as T.DataTexture['mipmaps']
  map.colorSpace = T.SRGBColorSpace
  map.minFilter = T.LinearMipmapLinearFilter
  map.magFilter = T.LinearFilter
  map.anisotropy = 4
  map.needsUpdate = true
  return { map, bytes: levels.reduce((sum, l) => sum + l.data.byteLength, 0) }
}

export function botanical(map: T.Texture, dusk: boolean, sun: T.Vector3) {
  const m = new T.MeshStandardNodeMaterial({
    map,
    vertexColors: true,
    side: T.DoubleSide,
    alphaTest: cut,
    roughness: 0.69,
  })
  // StandardNodeMaterial already multiplies instanceColor into diffuseColor.
  const through = normalWorld.dot(vec3(sun)).negate().max(0).mul(attribute('thin', 'float'))
  m.emissiveNode = diffuseColor.rgb.mul(
    through.mul(dusk ? 0.23 : 1.18).add(attribute('light', 'float').mul(dusk ? 4.2 : 0.21)),
  )
  return m
}
