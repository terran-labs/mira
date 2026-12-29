import { Color, MeshStandardNodeMaterial, Vector3, Vector4 } from 'three/webgpu'
import { attribute, cos, mix, positionGeometry, sin, uniform, varying, vec3 } from 'three/tsl'
import type { Pulse, djTime } from '../../../audio/geckoJam'
import { applyCurve } from '../../curve'
import { lodDitherKeep } from '../../lod/lodFadeNode'
import { hotExposureNode } from '../../../vehicles/skins/hotExposure'
import { voice } from './tidalShapes'

const hues = [0x49ffb0,0xff744b,0x54ceff,0xff72b6,0xb495ff].map(h=>new Color(h))

/** Only the small crystal tips follow fast transients. Moss runs one smooth
 * travelling swell per two beats. The fastest set is 156 BPM (1.3 Hz).
 * Passing values in cycles keeps long-running rooms precise on phones. */
export const mossHz = (bpm: number) => bpm/120

export function tidalLight() {
  const tint = uniform(new Color())
  const phase = uniform(new Vector4())
  const spectrum = uniform(new Vector3())
  const splash = uniform(new Vector4())
  function skin(glass: boolean) {
    const mat = new MeshStandardNodeMaterial({
      name: glass ? 'Tidal silk and calcite' : 'Tidal garden',
      transparent:glass,depthWrite:!glass,vertexColors:true,
      roughness:glass ? .28 : .77,
    })
    const p = positionGeometry
    const channels = attribute<'vec4'>('response','vec4')
    const band = channels.x
    const spin = band.equal(voice.deck)
    const pivot = vec3(p.x.sign().mul(.79),1.82,-4.47)
    const r = p.sub(pivot), a = phase.z.mul(p.x.sign())
    const platter = vec3(r.x.mul(cos(a)).add(r.z.mul(sin(a))),r.y,r.z.mul(cos(a)).sub(r.x.mul(sin(a)))).add(pivot)
    const draft = phase.y.add(p.z.mul(.32)).add(p.x.mul(.52))
    const wind = vec3(sin(draft),cos(draft).mul(.18),cos(draft)).mul(channels.y)
    mat.positionNode = spin.select(platter,p.add(wind))
    const radius = p.sub(vec3(0,1.55,-5)).length()
    const wave = cos(phase.x.sub(radius.mul(1.14))).mul(.35).add(.65)
    const distance = p.xz.sub(splash.xy).length()
    const wake = distance.sub(splash.z).abs().mul(1.8).oneMinus().max(0).mul(splash.w)
    const eddy = p.z.add(p.x.mul(.6)).mul(3.8).sub(phase.z)
    const current = sin(eddy).mul(.32).add(.7).add(wake.mul(2)).add(phase.w)
    const energy = band.equal(voice.water).select(current,
      band.equal(voice.bass).select(spectrum.x,
      band.equal(voice.snap).select(spectrum.y,
      band.equal(voice.hat).select(spectrum.z,wave))))
    const glow = varying(channels.z.mul(energy.mul(.85).add(.42)))
    const pigment = attribute<'vec3'>('color','vec3')
    const light = mix(pigment,tint,.23)
    mat.emissiveNode = light.mul(glow).mul(hotExposureNode())
    mat.maskNode = lodDitherKeep(uniform(1).onObjectUpdate(({object})=>Number(object?.userData.fade ?? 1)))
    if (glass) mat.opacityNode = channels.w
    // Standard node materials take the world's shared atmosphere fog hook,
    // including the normal-alpha coverage of the silk.
    applyCurve(mat)
    return mat
  }
  const solid = skin(false), glass = skin(true)
  return {
    solid,glass,
    update(clock: ReturnType<typeof djTime>, beat: Pulse, wake: Vector4, reply: number) {
      const {dj,next,mix,beat:b} = clock
      tint.value.copy(hues[dj]).lerp(hues[next],mix)
      const bar = Math.cos((b%4)*Math.PI/2)
      phase.value.set((b%2)*Math.PI,(b%8)*Math.PI/4,(b%4)*Math.PI/2,
        .41*(.5+.5*bar)+reply*.73)
      spectrum.value.set(.33+.67*beat.bass,.32+.68*beat.snareClick,.43+.57*beat.hihat)
      splash.value.copy(wake)
    },
    dispose() { solid.dispose(); glass.dispose() },
  }
}
