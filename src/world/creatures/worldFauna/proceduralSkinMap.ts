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
  // One packed RGBA8 write per texel on the little-endian target devices.
  const pigment = new Uint32Array(width * height).fill(0xff808080)
  const normal = new Uint32Array(width * height).fill(0xffff8080)
  const fish = species === 'trout'
  const smooth = MathUtils.smoothstep
  const rows = fish ? 23 : 32, columns = fish ? 76 : 67
  const sx = width / columns, sy = height / rows

  // Bake a handful of rounded brush tips locally. The inner loop then
  // copies texels instead of solving the same slope thousands of times.
  function tip(rx: number, ry: number, tint: number, tilt: number, bend: number) {
    const pixels: number[] = []
    for (let x = -Math.floor(rx); x <= rx; x++) {
      const u = x / rx, mid = bend * u * (1 + .4 * u)
      for (let y = Math.ceil(mid - ry); y <= mid + ry; y++) {
        const v = (y - mid) / ry, w = 1 - u * u - v * v
        if (w <= 0) continue
        const light = tint * w * w
        const colour = Math.round(light) + (Math.round(light * .93) << 8) + (Math.round(light * .78) << 16)
        // Squared height has zero slope at the rim. Include the bend
        // in its partial derivative along the flank.
        const dx = tilt * w * (u * ry - v * bend * (1 + .8 * u)) / rx
        const dy = tilt * w * v
        const z = 127.5 / Math.sqrt(1 + dx * dx + dy * dy)
        const relief = 0xff000000 | (128 + z) << 16 | (128 + dy * z) << 8 | (128 + dx * z)
        pixels.push(y * width + x, colour, relief)
      }
    }
    return new Int32Array(pixels)
  }

  function dab(x: number, y: number, pixels: Int32Array) {
    const centre = Math.round(y) * width + Math.round(x)
    for (let i = 0; i < pixels.length; i += 3) {
      const at = centre + pixels[i]
      pigment[at] += pixels[i + 1]
      normal[at] = pixels[i + 2]
    }
  }

  const tips = Array.from({ length: 32 }, (_, i) => {
    const radius = .26 + (i & 7) * .054
    return tip(sx * radius, sy * (.74 - radius * .4), (i - 15.5) * 1.24,
      fish ? .30 : .26, ((i * 7 % 13) - 6) * sy * .032)
  })
  for (let row = 0; row < rows; row++) {
    const side = (row + .5) / rows - .5
    const shift = .5 * (row & 1) + 3.6 * side * side + .31 * Math.sin(row * .72)
    for (let column = -1; column < columns; column++) {
      const h = cell(column, row, fish ? 739 : 1757)
      const u = (column + shift + .14 + (h & 255) * .0028) / columns
      const v = (row + .13 + (h >>> 8 & 255) * .0029) / rows + .038 * Math.sin(u * 8 + side * 3)
      // Taper the density away from the head, belly and tail. The
      // margins also keep the whole tip inside the texture.
      const density = smooth(u, fish ? .21 : .08, .30) * smooth(1 - u, .025, .18)
        * smooth(Math.min(v, 1 - v), .04, .22)
      if (density > (h >>> 16 & 255) / 256) dab(u * width, v * height, tips[h >>> 27])
    }
  }
  if (!fish) {
    dab(.425 * width, .627 * height, tip(.052 * width, .009 * height, 26, -.16, -.04 * height))
    dab(.435 * width, .596 * height, tip(.034 * width, .007 * height, 18, -.12, -.025 * height))
  }
  const paint = tile(new Uint8Array(pigment.buffer), width, species + ' pigment')
  const relief = tile(new Uint8Array(normal.buffer), width, species + ' relief')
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
  const edge = st.min(st.oneMinus())
  const amount = smoothstep(.18, .63, side.abs()).mul(mask)
    .mul(smoothstep(.025, .15, edge.x.min(edge.y)))
  const tint = texture(maps.pigment, st).rgb.mul(255 / 128).sub(1).mul(amount).add(1)
  const tilt = texture(maps.normal, st).xyz.mul(2).sub(1)
  const t = along.sub(base.mul(base.dot(along)))
  const tangent = t.div(t.length().max(.001))
  const across = base.cross(tangent).mul(side.sign())
  const delta = tangent.mul(tilt.x).add(across.mul(tilt.y))
  const normal = base.mul(tilt.z).add(delta.mul(amount)).normalize()
  return { tint, normal: skipInNormalsPrePass(normal, base) }
}
