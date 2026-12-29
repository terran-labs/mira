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

// The study lays the channels out at 28 * atan2(a*(.43+.57*y),y+.106).
// Trace that angle back through the shell, from the foot over the rim
// and down the other side. Each groove gets a continuous row of vertices.
function rib(channel: number) {
  const slope = Math.tan(channel*tau/28)
  const across = (y: number) => slope*(y+.106)/(.43+.57*y)
  const width2 = (y: number) => 4*y*(1-y) - across(y)**2
  // The ray intersects the outline twice. Between them the cross section
  // has two cheeks, one on either side of the carrier's spine.
  function edge(outside: number) {
    let inside = .145
    for (let i=0; i<24; i++) {
      const mid = (inside+outside)/2
      if (width2(mid)>0) inside = mid
      else outside = mid
    }
    return (inside+outside)/2
  }
  const bottom = edge(0), top = edge(1)
  const wave = (.5 + .5*cos(tau*channel))**2.6
  return (angle: number, p: T.Vector3) => {
    // Put a few more rings near the rim, where the folds are deepest.
    const t = .5 + .5*cos(angle) + .12*sin(angle)**2
    const y = bottom + (top-bottom)*t, a = across(y)
    const z = Math.abs(sin(angle))<1e-6 ? 0 : Math.sign(sin(angle))*Math.sqrt(Math.max(0,width2(y)))
    const flute = wave*smooth(y,.04,.66)
    p.set(
      -.33*y + .59*a*(.46+.54*y),
      1.036*y - .052*y*flute - .085*a*y,
      z*(.421-.096*y)*(1-.19*flute),
    )
    return flute
  }
}

// The pad on the leading rib is a vertex of every detail level. The wrist
// and the other fingers follow this same arc in the moving shell frame.
export function shellContact(side: number, offset = 0, down = 0) {
  const p = new T.Vector3()
  rib(2.5+offset)(side*(PI/2+down),p)
  return p
}

const jewels = [0x8419ca, 0x009f85, 0xc51744, 0x358dff, 0xe29121, 0x60c749]

export function fanShell(seed: number, mobile: boolean) {
  const gem = color(jewels[seed % jewels.length])
  const tint = gem.clone().offsetHSL(((seed >>> 8) % 101 - 50) * .0006, 0, 0)
  const rim = color(0xffc46b), ink = tint.clone().multiplyScalar(.044)
  const sky = color(0x4d526d)
  const sizes = [mobile ? [8,16] : [10,32], [6,12], [4,8]]
  return sizes.map(([steps,cols], level) => {
    const positions: number[] = [], colors: number[] = [], uvs: number[] = [], faces: number[] = []
    const p = new T.Vector3()
    const end = 4*steps+1
    for (let j=-end; j<=end; j++) {
      const channel = Math.abs(j)===end ? Math.sign(j)*4.2 : j/steps
      const trace = rib(channel)
      for (let i=0; i<cols; i++) {
        const flute = trace(tau*i/cols,p)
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
        if (j === end) continue
        const k = (j+end)*cols+i, next = (j+end)*cols+(i+1)%cols
        faces.push(k,next,k+cols,next,next+cols,k+cols)
      }
    }
    // Close the two ends of the foot below the last visible groove.
    for (const base of [0,2*end*cols]) for (let i=1; i<cols-1; i++) {
      if (base) faces.push(base,base+i,base+i+1)
      else faces.push(0,i+1,i)
    }
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.Float32BufferAttribute(positions,3))
    g.setAttribute('color', new T.Float32BufferAttribute(colors,3))
    g.setAttribute('uv', new T.Float32BufferAttribute(uvs,2))
    g.setIndex(faces)
    g.computeVertexNormals()
    return g
  })
}
