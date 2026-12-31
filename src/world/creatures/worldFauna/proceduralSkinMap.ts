import { DataTexture, LinearFilter, LinearMipmapLinearFilter, MathUtils, type Node } from 'three/webgpu'
import { normalGeometry, smoothstep, texture } from 'three/tsl'
import { faunaDetail } from '../../../../shared/faunaParams'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'

type Species = 'manatee' | 'trout'

function cell(x: number, y: number, seed: number) {
  let h = Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca6b) ^ seed
  h = Math.imul(h ^ h >>> 16, 0x7feb352d)
  h = Math.imul(h ^ h >>> 15, 0x846ca68b)
  return h ^ h >>> 16
}

function tile(data: Uint8Array, width: number, name: string) {
  const map = new DataTexture(data, width, width / 2)
  map.name = name
  map.generateMipmaps = true
  map.minFilter = LinearMipmapLinearFilter
  map.magFilter = LinearFilter
  map.needsUpdate = true
  return map
}

/** One pair per coat, made under cover. Pigment is a linear multiplier with
 * neutral grey at 128. The normal is the slope of each rounded mark in UV space. */
export function proceduralSkinMap(species: Species, mobile: boolean, detail = faunaDetail.value) {
  const width = mobile || !detail ? 256 : 512, height = width / 2
  const pigment = new Uint8Array(width * height * 4)
  const normal = new Uint8Array(pigment.length)
  const fish = species === 'trout'
  const smooth = MathUtils.smoothstep
  // Initialise both fields in bulk. Keep the margins neutral through the mip chain.
  new Uint32Array(pigment.buffer).fill(0xff808080)
  new Uint32Array(normal.buffer).fill(0xffff8080)

  // Paint compact ellipses along curved, jittered rows. Squared falloff has
  // zero slope at the rim, so even a tiny isolated dapple has no hard outline.
  function mark(cx: number, cy: number, rx: number, ry: number, tint: number, tilt: number, bend: number) {
    const x0 = Math.max(0, Math.ceil(cx - rx)), x1 = Math.min(width - 1, Math.floor(cx + rx))
    for (let x = x0; x <= x1; x++) {
      const u = (x - cx) / rx, mid = cy + bend * u * (1 + .4 * u)
      const y1 = Math.min(height - 1, Math.floor(mid + ry))
      for (let y = Math.max(0, Math.ceil(mid - ry)); y <= y1; y++) {
        const v = (y - mid) / ry, w = 1 - u * u - v * v
        if (w <= 0) continue
        const i = 4 * (y * width + x)
        const light = tint * w * w
        pigment[i] += Math.round(light)
        pigment[i + 1] += Math.round(light * .93)
        pigment[i + 2] += Math.round(light * .78)
        const slope = tilt * w
        const dx = slope * (u * ry - v * bend * (1 + .8 * u)) / rx
        const dy = slope * v
        const z = 127.5 / Math.sqrt(1 + dx * dx + dy * dy)
        normal[i] = 128 + dx * z
        normal[i + 1] = 128 + dy * z
        normal[i + 2] = 128 + z
      }
    }
  }

  const rows = fish ? 23 : 32, columns = fish ? 76 : 67
  const sx = width / columns, sy = height / rows
  for (let row = 0; row < rows; row++) {
    const side = (row + .5) / rows - .5
    const shift = .5 * (row & 1) + 3.6 * side * side + .31 * Math.sin(row * .72)
    for (let column = -1; column < columns; column++) {
      const h = cell(column, row, fish ? 739 : 1757)
      const u = (column + shift + .14 + (h & 255) * .0028) / columns
      const v = (row + .13 + (h >>> 8 & 255) * .0029) / rows + .038 * Math.sin(u * 8 + side * 3)
      const mask = smooth(u, fish ? .21 : .08, .30) * smooth(1 - u, .025, .18)
        * smooth(Math.min(v, 1 - v), .035, .22)
      if (!mask) continue
      const radius = .25 + (h >>> 16 & 255) * .00165
      mark(u * width, v * height, sx * radius, sy * (.76 - radius * .4),
        (h >> 24) * .15 * mask, (fish ? .42 : .26) * mask, (h >> 24) * sy * .0015)
    }
  }
  // Two pale, tapered marks on the shoulder.
  if (!fish) {
    mark(.425 * width, .627 * height, .052 * width, .009 * height, 26, -.16, -.04 * height)
    mark(.435 * width, .596 * height, .034 * width, .007 * height, 18, -.12, -.025 * height)
  }
  const paint = tile(pigment, width, species + ' pigment')
  const relief = tile(normal, width, species + ' relief')
  let disposed = false
  return {
    pigment: paint, normal: relief,
    dispose() {
      if (disposed) return
      disposed = true
      deferTextureDispose(paint)
      deferTextureDispose(relief)
    },
  }
}

/** Both flanks share an XY projection. Reverse the bitangent on the
 * opposite side and fade to the original hide where that chart folds. */
export function flankDetail(maps: ReturnType<typeof proceduralSkinMap>, st: Node<'vec2'>,
  mask: Node<'float'>, base: Node<'vec3'>, along: Node<'vec3'>) {
  const side = normalGeometry.z
  const amount = smoothstep(.18, .63, side.abs()).mul(mask)
  const tint = texture(maps.pigment, st).rgb.mul(255 / 128).sub(1).mul(amount).add(1)
  const tilt = texture(maps.normal, st).xyz.mul(2).sub(1)
  const t = along.sub(base.mul(base.dot(along)))
  const tangent = t.div(t.length().max(.001))
  const across = base.cross(tangent).mul(side.sign())
  const delta = tangent.mul(tilt.x).add(across.mul(tilt.y))
  const normal = base.mul(tilt.z).add(delta.mul(amount)).normalize()
  return { tint, normal: skipInNormalsPrePass(normal, base) }
}
