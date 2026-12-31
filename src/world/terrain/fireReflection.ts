/** The same cut and specular response for spires, slabs and exposed crust. */
import { PhysicalLightingModel, type NodeBuilder } from 'three/webgpu'
import { Fn, cameraViewMatrix, float, max, min, mix, normalView, positionViewDirection, roughness, select, sin, smoothstep, step, vec2, vec3, vec4 } from 'three/tsl'

type Signal = any // TSL node

export const FIRE_ROCK = [0x101222, 0x303754] as const
// Three r188 inherits the scene's 0.15 intensity whenever material.envMap
// is absent. Restore the sky's radiance before Fresnel on exposed glass.
// Keep this factor in one place for the terrain, spires and ramp caps.
// The terrain passes its bare fraction, so soil and moss retain the scene value.
const FIRE_REFLECTION = 1 / .15
const SUN = [1.05, 1, .99] as const

/** A fixed cleavage direction in world space. A cut varies slightly
 * from the next one, but stays put as the camera goes by. */
export function fireCut(plane: Signal) {
  const axis = cameraViewMatrix.mul(vec4(.8, 0, -.6, 0)).xyz
  const lean = plane.dot(axis).mul(3.7).add(.33).fract().sub(.5).abs().sub(.25)
  return { normal: plane.add(axis.mul(lean.mul(.13))).normalize(), roughness: lean.mul(.72) }
}

// Corner sites compete by squared distance minus a weight. The common
// x² + z² cancels. Weights below one keep the winner among these four
// sites, with straight borders along the crust's axes and diagonals.
// The gap to the runner-up measures distance to the nearest joint.
const plates = Fn(([at]: [Signal]) => {
  const c = at.floor().toVar()
  const x = vec4(0, 1, 0, 1).add(c.x)
  const z = vec4(0, 0, 1, 1).add(c.y)
  const h = x.mul(.14339).add(z.mul(.31971)).fract().toVar()
  const w = h.mul(h.add(19.19)).mul(31.37).fract().toVar()
  const d = at.fract().mul(-2).add(1).toVar()
  const cost = vec4(0, d.x, d.y, d.x.add(d.y)).sub(w.mul(.78)).toVar()
  const lo = min(cost.xy, cost.zw).toVar()
  const hi = max(cost.xy, cost.zw).toVar()
  const second = min(max(lo.x, lo.y), min(hi.x, hi.y))
  const pair = mix(w.zw, w.xy, step(cost.xy, cost.zw)).toVar()
  return vec2(select(lo.x.lessThan(lo.y), pair.x, pair.y), second.sub(min(lo.x, lo.y)).mul(1.98))
}, { at: 'vec2', return: 'vec2' })

/** Relief in the lighting only. Reuse the ash grain and the footprint of
 * the smooth hillside so the native mesh cannot print through the glass. */
export function firePavement(p: Signal, plane: Signal, fine: Signal, mid: Signal, fold: Signal,
  foot: Signal, distance: Signal) {
  const at = p.xz.add(vec2(.13, -.19).mul(p.y)).add(vec2(mid, fine).mul(.16)).toVar()
  const cell = plates(at.mul(1 / 4.4)).toVar()
  const seed = cell.x, gap = cell.y
  const near = smoothstep(68, 119, distance).oneMinus().mul(smoothstep(.22, .82, foot).oneMinus()).toVar()
  const resolved = smoothstep(.025, .092, foot).oneMinus().mul(near).toVar()
  const cut = gap.add(fine.mul(.045)).toVar()
  const crack = smoothstep(.026, .116, cut).oneMinus().mul(smoothstep(.068, .19, foot).oneMinus()).mul(near).toVar()
  const rim = smoothstep(.052, .11, cut).mul(smoothstep(.115, .2, cut).oneMinus())
    .mul(resolved).mul(seed.mul(.86).add(.14)).toVar()
  const flow = at.x.sub(at.y.mul(.94)).add(mid.mul(.52)).add(fine.mul(.14)).toVar()
  const band = sin(flow.mul(18).add(sin(flow.mul(4.2))).add(seed.mul(17))).mul(resolved).toVar()
  const tilt = sin(vec2(0, Math.PI / 2).add(seed.mul(57.3))).mul(seed.mul(13.7).fract().mul(.068).add(.018))
  const slope = tilt.mul(near).add(rim.mul(.14))
  const normal = plane.add(cameraViewMatrix.mul(vec4(slope.x, 0, slope.y, 0)).xyz).normalize()
  const polish = seed.sub(.5).mul(near).toVar()
  const tone = polish.mul(1.26).add(1).add(band.mul(.074)).add(rim.mul(1.9))
    .mul(crack.mul(-.91).add(1)).mul(fold.mul(.28).add(1))
  const rough = polish.mul(-.29).add(.46).add(fine.mul(.082)).add(band.mul(.061))
    .add(crack.mul(.35)).sub(rim.mul(.37)).sub(fold.mul(.055)).clamp(.16, .89)
  return { normal, tone, rough, crack }
}

class FireGlassLighting extends PhysicalLightingModel {
  constructor(private readonly glass: Signal, private readonly kept: Signal, private readonly ground: boolean) { super() }

  override indirectSpecular(builder: NodeBuilder): void {
    // Reuse the filtered reflection. Leave irradiance, lamps and the
    // scene intensity alone. Three still applies Fresnel and occlusion.
    const { radiance } = (builder as Signal).context
    // Only a low sight line can catch the full horizon. A view down
    // onto the pavement sees the dark body beneath the polished skin.
    const grazing = smoothstep(.025, .39, normalView.dot(positionViewDirection).abs()).oneMinus()
    const strength = this.ground ? mix(.12, FIRE_REFLECTION, grazing.mul(grazing)) : float(FIRE_REFLECTION)
    radiance.mulAssign(mix(1, strength, this.glass))
    super.indirectSpecular(builder)
  }

  override direct(input: Signal, builder: NodeBuilder): void {
    if (!input.lightNode?.light?.isDirectionalLight) { super.direct(input, builder); return }
    const flash = vec3(0).toVar()
    super.direct({ ...input, reflectedLight: { ...input.reflectedLight, directSpecular: flash } }, builder)
    const weights = vec3(.2126, .7152, .0722)
    const incidence = normalView.dot(input.lightDirection).max(0)
    // The narrow polished lips catch the key. Coarse faces keep the
    // ordinary GGX lobe. Both use the key after the shadow test.
    const glint = input.lightColor.dot(weights).mul(incidence).mul(roughness.oneMinus().pow(10)).mul(.43)
    const shine = flash.dot(weights)
    const warm = vec3(...SUN).mul(this.ground ? shine.mul(.093).add(glint.mul(.35)) : shine.add(glint))
    input.reflectedLight.directSpecular.addAssign(mix(flash, warm, this.glass).mul(this.kept))
  }
}

export const fireSpecular = (glass: () => Signal = () => float(1), kept?: () => Signal) => Object.assign(
  () => new FireGlassLighting(glass(), kept?.() ?? float(1), !!kept), { frontFacesOnly: true },
)
