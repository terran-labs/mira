import * as T from 'three/webgpu'
import { attribute, materialColor, mix as blend, smoothstep, texture, uniform, uv, vec2, vec3 } from 'three/tsl'
import { lodDitherKeep } from '../../lod/lodFadeNode'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import { useAdaptiveRoughEnvironment } from '../../terrain/vegBlend'
import { color, materials, mix, smooth } from '../worldFauna/sculpt'

const { sin, cos, PI } = Math
const tau = 2 * PI
const coatSize = 128
// A neutral texel for eyes and ear fans on the combined distance mesh.
export const plainUV = .5 / coatSize

/** Store band depth, inclusions and gold separately from the seed colour.
 * The horizontal texture coordinate counts channels, so inlay stays in
 * the groove through the lift and across all three mesh resolutions. */
export function* fanMaterials(mobile: boolean) {
  const size = 256, pixels = new Uint8Array(size * size * 4).fill(255)
  for (let y=0; y<size; y++) for (let x=0; x<size; x++) {
    if (!x && y%12===0) yield
    const u = (x+.5)/size, v = (y+.5)/size
    const fold = 1.5*sin(12*u+8*v) + .65*sin(24*u-14*v) + .28*sin(47*v+38*u)
    const bed = 27*v + 7*u + fold + .12*sin(88*u-54*v) + .052*cos(170*u+34*v)
    const band = .59 + .185*sin(bed) + .1*sin(2.72*bed+u) + .07*cos(5*bed)
    const vein = (.5+.5*cos(4*bed))**18 * (.47+.35*sin(bed+6*u)**2)
    const thread = (.5+.5*sin(8*bed+.33))**24
    const q = 9*u-4.5
    const distance = Math.abs(q-Math.round(q))
    // The two short end channels meet the spine below the taper.
    // Leave them stone to avoid a hazy gold arc above the head and tail.
    const taper = Math.abs(q)>3.5 ? 0 : smooth(v,.21,.57)
    const gold = taper * (1-smooth(distance,.016*taper,.041+.019*taper))
    const off = 4*(x+size*y)
    pixels[off] = 255*band
    pixels[off+1] = 255*(.56*vein + .10*thread)*smooth(v,.14,.48)
    pixels[off+2] = 255*gold
  }
  const palette = materials(mobile, true), { fur } = palette
  const fade = uniform(1).onObjectUpdate(({object}) => object?.userData.lodFade ?? 1)
  fur.maskNode = lodDitherKeep(fade)
  const stone = new T.DataTexture(pixels, size, size)
  stone.generateMipmaps = true
  stone.minFilter = T.LinearMipmapLinearFilter
  stone.magFilter = T.LinearFilter
  stone.needsUpdate = true
  // Skin freckles cross the welded UV seam. Keep the eye highlights
  // and lids neutral by limiting pigment variation to the coat map.
  const coat = fur.map as T.DataTexture
  // Other animal textures share cached fur pixels. Give this one its own storage.
  const w = coatSize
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
  fur.name = 'Fan skin and stone'
  fur.bumpMap = null
  // Only the near shell and eyes are polished. Their negative V keeps
  // the original roughness at every distance without another draw.
  const gloss = uv().y.lessThan(0)
  const shell = uv().x.lessThan(-4)
  const layer = texture(stone,vec2(uv().x.add(8),uv().y.abs()))
  const paint = attribute('color','vec3')
  const mineral = blend(paint.mul(layer.r),vec3(.88,.83,1),layer.g)
  const inlaid = blend(mineral,vec3(1.35,.76,.13),layer.b)
  // The colour nodes already apply the vertex tint.
  fur.vertexColors = false
  const cream = smoothstep(.8,1.05,paint.b)
  const skin = paint.mul(blend(materialColor.rgb,vec3(.73,.65,.53),cream))
  fur.colorNode = shell.select(inlaid,gloss.select(paint,skin))
  fur.roughnessNode = gloss.select(.32,fur.roughness)
  useAdaptiveRoughEnvironment(fur)
  return { fur, polished:fur, dispose() { deferTextureDispose(stone); palette.dispose() } }
}

// The study lays the channels out at 28 * atan2(a*(.43+.57*y),y+.106).
// Trace that angle back through the shell, from the foot over the rim
// and down the other side. Each groove gets a continuous row of vertices.
export function rib(channel: number) {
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

const jewels = [0x993af0, 0x00c59e, 0xe61f58, 0x358dff, 0xe29121, 0x60c749, 0x08bfd9]

export function jewel(seed: number) {
  return color(jewels[seed % jewels.length]).offsetHSL(((seed >>> 8) % 101 - 50) * .0006,0,0)
}

export function fanShell(tint: T.Color, mobile: boolean) {
  const ink = tint.clone().multiplyScalar(.19)
  const sizes = [mobile ? [8,16] : [10,32], [6,12], [4,8]]
  return sizes.map(([steps,cols],level) => {
    const positions: number[] = [], colors: number[] = [], uvs: number[] = [], faces: number[] = []
    const p = new T.Vector3()
    const end = 4*steps+1
    for (let j=-end; j<=end; j++) {
      const channel = Math.abs(j)===end ? Math.sign(j)*4.2 : j/steps
      const trace = rib(channel)
      for (let i=0; i<cols; i++) {
        const flute = trace(tau*i/cols,p)
        const c = mix(ink,tint,.07+.94*smooth(p.y,.18,1)-.31*flute)
        uvs.push((channel+4.5)/9-8, (level ? 1 : -1)*(.025+.89*p.y))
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
