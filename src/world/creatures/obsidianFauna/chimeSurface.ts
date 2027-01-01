/** One procedurally woven and scaled skin. The only light beneath it follows
 * the paired channels from the ribs to the hollow of the sounding crest. */
import * as THREE from 'three/webgpu'
import { luminance, materialColor, mix, renderGroup, smoothstep, texture as sample, uniform, uv, vec3, vertexColor } from 'three/tsl'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { drain, type SliceStep } from '../../../core/sliced'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import { dimLight } from '../../sky/dimLight'
import { skyAccessLight } from '../../terrain/caves/skyAccessNodes'
import { fireLight } from '../fireLight'
import { scenery, smooth } from '../worldFauna/sculpt'
import { useAnimalLight } from '../worldFauna/coatLight'

const size = 512
const tau = 2 * Math.PI

// Preserve the loft's seam and arc length. The trunk and crest each make
// one turn in the atlas, even when their ring counts change.
function band(low: number, span: number, wrap = false) {
  return (geometry: THREE.BufferGeometry) => {
    const { uv } = geometry.attributes
    let width = 0, height = 0
    for (let i = 0; i < uv.count; ++i) {
      width = Math.max(width, uv.getX(i))
      height = Math.max(height, uv.getY(i))
    }
    for (let i = 0; i < uv.count; ++i) {
      uv.setXY(i, wrap ? uv.getX(i) * .46 : .01 + .98 * uv.getX(i) / width, low + span * uv.getY(i) / height)
    }
  }
}

export function chimeAir() {
  const response = new THREE.Vector3()
  return {
    response, far: 0,
    breath({ x: breast, y: throat, z: bell, w: breath }: THREE.Vector4, distanceSq: number) {
      this.far = smooth(distanceSq, 12**2, 30**2)
      const ember = skyAccessLight.night * (.1 + .025*breath)
      response.set(
        .92 * (breast + (1-breast)*.34*ember),
        1.12 * (throat + (1-throat)*.65*ember),
        1.48 * (bell + (1-bell)*ember),
      )
    },
  }
}

// The trunk is the first loft. Its travel increases from the tail to
// the muzzle, then starts again at the first thigh. Keep the spine's
// channels on the trunk and let the limbs use the plain scale strip.
export function throat(g: THREE.BufferGeometry) {
  const { uv } = g.attributes
  let end = 1, wrap = 1
  while (end < uv.count && uv.getX(end) >= uv.getX(end-1)) {
    wrap = Math.max(wrap, uv.getY(end++))
  }
  const run = uv.getX(end-1)
  for (let i = 0; i < end; ++i) {
    // Ease in from the tail without stretching the pattern on the chest.
    const u = uv.getX(i) / run
    uv.setXY(i, .01 + .98*u*(.39 + .61*u), .008 + .484*uv.getY(i)/wrap)
  }
  for (let i = end; i < uv.count; i++) {
    uv.setXY(i, 1 + .46*uv.getX(i), .763 + .1*THREE.MathUtils.clamp(uv.getY(i)/4, 0, 1))
  }
}
export const instrument = band(.51, .23)
export const scales = band(.763, .1, true)
export const weave = band(.886, .062)
export const plain = band(.975, 0)

function* atlas(): Generator<SliceStep, { skin: Uint8Array; light: Uint8Array }> {
  const skin = new Uint8Array(size * size * 4), light = new Uint8Array(skin.length)
  for (let y = 0; y < size; ++y) {
    if (y && y % 16 === 0) yield
    const v = (y + .5) / size
    const bell = v >= .5 && v < .75
    const turn = bell ? (v - .51) / .23 : (v - .008) / .484
    const side = Math.abs(turn - .5)
    for (let x = 0; x < size; ++x) {
      const i = 4 * (y * size + x), u = (x + .5) / size
      let plum = 0, gold = 0, value = 1, opacity = 1
      if (bell) {
        // Light leaks through the thin end, with the bore folded inside it.
        const lip = smooth(u, .54, .94), inside = smooth(u, .876, .92)
        const path = side + .018 * Math.sin(8*u)
        gold = .75 * inside + .55 * smooth(u, .84, .89) * (1 - inside)
          + .68 * (1 - smooth(Math.abs(path - .245), .004, .032))
        plum = .28 * lip + .67 * (1 - smooth(Math.abs(path - .35), .004, .024))
        opacity -= .27 * lip * (1 - inside)
        value = .86 + .13 * Math.sin(turn * tau * 5 + 2*u)
      } else if (v < .875) {
        // Curve the rows around the keel. Vary their pitch as well as
        // the width of each scale and lose the relief at the flanks.
        const trunk = v < .5
        const row = trunk ? 149*v + .53*Math.sin(48*u + 29*v) + .24*Math.sin(173*v - 14*u)
          : v * 184 + .17 * Math.sin(5 * tau * u)
        const col = trunk ? 73*u + .54*Math.sin(36*u - 54*v) + .23*Math.sin(101*u + 37*v) : u*32
        const arc = Math.sin(Math.PI * (col + .5 * Math.floor(row)))
        const d = row - Math.floor(row) + .27 * arc * arc
        value = .84 + .095 * Math.cos(tau*d) - .08 * arc * arc
        if (v < .5) {
          value = .8 + (value - .8) * (.13 + .53*(1-smooth(side,.025,.235)))
          const body = u*1.21
          const edge = .243 + .057*Math.sin(6*body) + .009*Math.cos(12*body)
          const fade = smooth(body,.12,.38) * (1 - smooth(body,.955,1.05))
          const split = .04 + .017 * Math.sin(13*u)
          const width = .012 + .008*smooth(u,.5,.72)
          plum = fade * (1 - smooth(Math.abs(side - edge), .002, width))
          gold = .78 * fade * (1 - smooth(Math.abs(side - edge + split), .001, .72*width))
          // Three shorter branches follow the arch of the ribs.
          const rib = body - .31 * (side - edge) + 1.35 * (side - edge)**2
          const dist = Math.abs((rib - .32)*26 - Math.round((rib - .32)*26))
          plum += .72 * (1 - smooth(dist,.01,.106)) * smooth(rib,.26,.29) * (1 - smooth(rib,.36,.39))
            * smooth(side,edge-.15,edge-.05) * (1 - smooth(side,edge,edge+.01))
        }
      } else if (v < .96) {
        opacity = .93 - .16 * smooth(u, .45, .98)
        value = .86 + .08 * Math.sin(tau*84*u) * Math.cos(tau*180*v) + .06 * Math.cos(tau*70*v)
      }
      skin[i] = skin[i+1] = skin[i+2] = Math.round(255 * value)
      skin[i+3] = Math.round(255 * opacity)
      light[i] = 255 * Math.min(1, plum + gold)
      light[i+1] = 255 * (.038*plum + .415*gold)
      light[i+2] = 255 * (.38*plum + .06*gold)
      light[i+3] = 255
    }
  }
  return { skin, light }
}

let pixels: { skin: Uint8Array; light: Uint8Array } | undefined
/** The painted skin, a few rows at a time (#866), before `chimeSurface` needs it whole. */
export function* chimeAtlasSteps(): Generator<SliceStep, void> { if (!pixels) { const made = yield* atlas(); pixels ??= made } }
function texture(buffer: Uint8Array) {
  const map = new THREE.DataTexture(buffer, size, size)
  map.wrapS = THREE.RepeatWrapping
  map.magFilter = THREE.LinearFilter
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.generateMipmaps = map.needsUpdate = true
  return map
}

export function chimeSurface(mobile: boolean) {
  drain(chimeAtlasSteps())
  const { skin, light: lit } = pixels!
  const map = texture(skin), glow = texture(lit)
  // The far mesh combines both materials. Locate the resonating part in
  // the atlas so a change of detail cannot change the timing of a breath.
  // Every level of each singer reads its own breath through the same two materials.
  const response = uniform(new THREE.Vector3()).onObjectUpdate(({ object }) => object?.userData.chimeAir?.response)
  const body = mix(response.x, response.y, smoothstep(.34,.53,uv().x))
  const power = mix(body, response.z, smoothstep(.492,.51,uv().y))
  // At road distance the two narrow channels average into the dark
  // glass. Carry their peak over the existing lip, on the same breath.
  const far = uniform(0).onObjectUpdate(({ object }) => object?.userData.chimeAir?.far ?? 0)
  const lip = smoothstep(.56,.79,uv().x).mul(smoothstep(.496,.51,uv().y))
    .mul(smoothstep(.74,.759,uv().y).oneMinus()).mul(far)
  const trace = sample(glow).rgb.max(vec3(1,.08,.38).mul(lip))
  const base = { vertexColors: true, map, emissiveMap: glow }
  const fur = scenery(new THREE.MeshStandardNodeMaterial({
    ...base, name: 'Ash and scales', roughness: .61, bumpMap: mobile ? null : map, bumpScale: .00043,
  }), mobile)
  const polished = scenery(new THREE.MeshStandardNodeMaterial({
    ...base, name: 'Blown glass and crest', roughness: .23, transparent: true,
  }), mobile)
  // The dark limb scales reflect about .022 against Fire's ground
  // reference of .085. Bring them close in starlight. The world still
  // shades the skin and supplies its only night minimum.
  const light = new THREE.Vector2()
  const night = uniform(light).setGroup(renderGroup).onRenderUpdate(() => light.set(skyAccessLight.night, dimLight.reference))
  const glint = smoothstep(.981,.995,uv().y).mul(night.x)
  const emission = skipInNormalsPrePass(trace.mul(power).add(vec3(.32,.29,.25).mul(glint)).add(fireLight().coat), vec3(0))
  const limbs = smoothstep(.75, .763, uv().y).mul(smoothstep(.863, .875, uv().y).oneMinus())
  // Use the brightest point of the scale strip (.84 + .095) for
  // the whole pattern. Dark grooves keep their contrast on phones.
  const paint = luminance(vertexColor().rgb).mul(.935)
  const gain = night.y.div(paint.max(.01)).max(1)
  fur.colorNode = materialColor.rgb.mul(mix(1, gain, night.x.mul(limbs).mul(.8)))
  fur.emissiveNode = polished.emissiveNode = emission
  useAnimalLight(fur)
  useAnimalLight(polished)
  const palette = { fur, polished, dispose() { fur.dispose(); polished.dispose() } }
  return {
    palette,
    dispose() {
      deferTextureDispose(map)
      deferTextureDispose(glow)
      palette.dispose()
    },
  }
}
