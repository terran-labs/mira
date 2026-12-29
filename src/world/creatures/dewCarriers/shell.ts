import * as T from 'three/webgpu'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import { color, materials, mix, smooth } from '../worldFauna/sculpt'

const { sin, cos, PI } = Math
const tau = 2 * PI
const size = 128
// The first texel is white on both maps. At a distance the eyes and shell
// share one draw with the skin and need their own vertex colours unchanged.
export const plainUV = .5 / size

/** Three broad layers of pigment crossed by hairline inclusions. Only the shell
 * uses the patterned part of this map. The corneas sample the white margin. */
export function fanMaterials(mobile: boolean) {
  const palette = materials(mobile, true)
  const pixels = new Uint8Array(size * size * 4).fill(255)
  for (let y = 6; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, v = y / size
    const fold = 3 * sin(7*u + 3*v) + .93 * sin(19*u - 11*v) + .34 * sin(45*v + 27*u)
    const bed = 17*v + 4*u + fold + .084 * sin(93*u - 54*v)
    const light = .43 + .23 * sin(bed) + .115 * sin(3*bed) + .21 * cos(7*bed) ** 10
    const off = 4*(x + size*y)
    pixels[off] = 255 * light
    pixels[off + 1] = 14 + 238 * light
    pixels[off + 2] = 26 + 222 * light
  }
  const stone = new T.DataTexture(pixels, size, size)
  stone.generateMipmaps = true
  stone.minFilter = T.LinearMipmapLinearFilter
  stone.magFilter = T.LinearFilter
  stone.needsUpdate = true
  // Skin freckles cross the welded UV seam. Keep the eye highlights
  // and lids neutral by limiting pigment variation to the coat map.
  const coat = palette.fur.map as T.DataTexture
  // Other animal textures share cached fur pixels. Give this one its own storage.
  const w = size
  const data = new Uint8Array(w*w*4).fill(255)
  coat.image = { data, width:w, height:w }
  for (let y=0; y<w; y++) for (let x=0; x<w; x++) {
    if (!x && !y) continue
    const u = x*tau/w, v = y*tau/w
    const fleck = smooth(cos(7*u + 1.7*cos(4*v)) + cos(6*v - 2*sin(6*u)) + .38*sin(6*u+v),1.67,1.94)
    const k = (y*w+x)*4
    data[k] = 135 + 120*fleck
    data[k+1] = 61 + 194*fleck
    data[k+2] = 28 + 227*fleck
  }
  palette.fur.bumpMap = null
  palette.polished.map = stone
  palette.polished.roughness = .32
  return { ...palette, dispose() { deferTextureDispose(stone); palette.dispose() } }
}

// Cross sections fan out from the hinge. The first coordinate sweeps round
// the rim, the second crosses from the left cheek of the shell to the right.
function surface(angle: number, side: number, p: T.Vector3) {
  const span = cos(side), high = .5 + .5 * span * cos(angle)
  const flute = (.5 + .5*cos(14*angle)) ** 1.6 * span * smooth(high,.095,.493)
  const x = -.33*high + .79*span*sin(angle)*(.5 + .5*high)
  const y = .983*high - .082*flute
  const z = sin(side)*(.426 - .11*high)*(1 - .36*flute)
  p.set(x, y, z)
  return flute
}

/** A point on the leading rib. This is a vertex of every level, so
 * fingertips keep their purchase even as a carrier changes detail. */
export function shellContact(side: number) {
  const p = new T.Vector3()
  surface(PI/2, side*PI/3, p)
  return p
}

const jewels = [0x8419ca, 0x009f85, 0xc51744, 0x358dff, 0xe29121, 0x60c749]

export function fanShell(seed: number, mobile: boolean) {
  const gem = color(jewels[seed % jewels.length])
  const tint = gem.clone().offsetHSL(((seed >>> 8) % 101 - 50) * .0006, 0, 0)
  const rim = color(0xffc46b), ink = tint.clone().multiplyScalar(.044)
  const sky = color(0x4d526d)
  // Keep four samples round each flute even on the last silhouette.
  const sizes = [mobile ? [72,12] : [96,24], [56,12], [56,6]]
  return sizes.map(([cols, rows], level) => {
    const positions: number[] = [], colors: number[] = [], uvs: number[] = [], faces: number[] = []
    const p = new T.Vector3()
    for (let j=0; j<=rows; j++) {
      const lat = PI*(j/rows - .5)
      for (let i=0; i<cols; i++) {
        const a = tau*i/cols, flute = surface(a,lat,p)
        const shell = mix(ink,tint, .02 + .58*p.y + .16*sin(6*p.x + p.y) - .38*flute)
        const vein = smooth(flute,.77,.967)
        const c = mix(shell,rim, vein*.48 + .21*(1-smooth(p.y,.05,.19)))
        if (level) {
          // Average the translucent bands and the broad sky reflection
          // into the stone when the separate polished draw drops out.
          c.multiplyScalar(.54).lerp(sky,.16 + .14*p.y)
          uvs.push(plainUV,plainUV)
        } else uvs.push(.66 + .68*p.x,.1 + .85*p.y)
        positions.push(p.x,p.y,p.z)
        colors.push(c.r,c.g,c.b)
        if (j === rows) continue
        const k = j*cols+i, next = j*cols+(i+1)%cols
        if (j) faces.push(k,k+cols,next)
        if (j<rows-1) faces.push(next,k+cols,next+cols)
      }
    }
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.Float32BufferAttribute(positions,3))
    g.setAttribute('color', new T.Float32BufferAttribute(colors,3))
    g.setAttribute('uv', new T.Float32BufferAttribute(uvs,2))
    g.setIndex(faces)
    g.computeVertexNormals()
    // Collapse the duplicate pole normals onto the side tangent plane.
    for (const j of [0,rows]) for (let i=0; i<cols; i++) {
      g.attributes.normal.setXYZ(j*cols+i,0,0,j ? 1 : -1)
    }
    return g
  })
}
