import { Color, MeshStandardNodeMaterial, Vector3, Vector4 } from 'three/webgpu'
import { Fn, If, attribute, cos, mix, normalGeometry, normalViewGeometry, positionViewDirection, positionView, positionGeometry, sin, smoothstep, uniform, varying, vec3 } from 'three/tsl'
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
    const current = wake.mul(2).add(phase.w).add(.65)
    const energy = band.equal(voice.beam).select(spectrum.x.mul(.65).add(wave.mul(.35)),
      band.equal(voice.water).select(current,
      band.equal(voice.bass).select(spectrum.x,
      band.equal(voice.snap).select(spectrum.y,
      band.equal(voice.hat).select(spectrum.z,wave)))))
    // Shape the dim sides as well as the luminous tips. The long sides
    // of the stream and the mushroom gills otherwise vanish at dusk.
    const diffuse = normalGeometry.dot(vec3(-.48,.79,.37)).mul(.5).add(.5)
    const base = diffuse.mul(.20).add(.064)
    const lit = channels.z.mul(energy.mul(1.16).add(.52)).mul(diffuse.mul(.64).add(.72))
    const glow = varying(base.add(lit))
    const pigment = attribute<'vec3'>('color','vec3')
    const light = mix(pigment,tint,.065)
    // Evaluate the fine current after interpolation. Sampling its crests at
    // the corners of the sheet turns every diagonal into a visible crease.
    const emission = light.mul(glow)
    const scale = hotExposureNode()
    if (glass) {
      const q = varying(p)
      const fog = varying(band.equal(voice.mist).select(1,0))
      const curl = sin(q.x.mul(2.1).add(q.z).sub(phase.y))
      const billow = sin(q.z.mul(2.4).add(q.y.mul(5)).add(curl.mul(2)).add(phase.z))
      const beam = varying(band.equal(voice.beam).select(1,0))
      // A sheet can cut across the chase camera as the buggy turns.
      // Fade it both at grazing angles and over the first few metres.
      const rim = normalViewGeometry.dot(positionViewDirection).abs().clamp()
      const shaft = rim.mul(rim).mul(billow.mul(.14).add(.86))
      const depth = smoothstep(2.7,5.4,positionView.z.negate())
      const mist = rim.mul(rim).mul(3.4).min(1).mul(billow.mul(.42).add(.58)).mul(depth)
      mat.opacityNode = channels.w.mul(fog.greaterThan(.5).select(mist,
        beam.greaterThan(.5).select(shaft,1)))
      const water = varying(band.equal(voice.water).select(1,0))
      mat.emissiveNode = Fn(()=>{
        const colour = emission.toVar()
        If(water.greaterThan(.5),()=>{
          const s = q.z.sub(q.y.mul(1.65)).sub(q.x.mul(.48))
          const travel = s.mul(5.2).sub(phase.z.mul(3.4))
          const curl = sin(q.z.mul(2.3).add(q.x.mul(3.7)).sub(phase.z))
          const cross = q.x.add(q.z.sub(3).max(0).mul(.69)).mul(18).add(curl.mul(1.7))
          const ribbons = cos(cross.add(sin(travel).mul(.76))).mul(.5).add(.5)
          const foam = sin(travel.add(curl).add(cos(cross.mul(.47)))).mul(.5).add(.5)
          const flow = ribbons.pow(5).mul(.42).add(foam.pow(4).mul(.28))
          colour.addAssign(vec3(.38,.94,1).mul(flow))
        })
        return colour.mul(scale)
      })()
    } else {
      const rock=varying(band.equal(voice.stone).select(1,0))
      const q=varying(p)
      mat.emissiveNode=Fn(()=>{
        const colour=emission.toVar()
        If(rock.greaterThan(.5),()=>{
          // Organic stratified coastal limestone & mossy basalt mineral grain with soft
          // reflected cavern caustics (no synthetic neon-blue box wash).
          const fold=sin(q.z.mul(2.2).add(q.x.mul(1.7)))
          const seam=sin(q.y.mul(18).add(fold.mul(1.35)).add(sin(q.x.mul(5.5))))
          const hue=cos(q.x.mul(.55).add(q.z.mul(.48)).sub(phase.y)).mul(.5).add(.5)
          const wash=mix(vec3(.32,.26,.16),vec3(.12,.38,.36),hue)
          const pool=cos(q.x.mul(1.8).add(q.z.mul(1.25)).add(phase.z).add(fold.mul(.35))).mul(.5).add(.5)
          colour.addAssign(wash.mul(pool.pow(3).mul(.14).add(.035)).mul(seam.mul(.18).add(.85)))
        })
        return colour.mul(scale)
      })()
    }
    mat.maskNode = lodDitherKeep(uniform(1).onObjectUpdate(({object})=>Number(object?.userData.fade ?? 1)))
    // Standard node materials take the world's shared atmosphere fog hook,
    // including the normal-alpha coverage of the silk.
    applyCurve(mat)
    return mat
  }
  const solid = skin(false), glass = skin(true)
  return {
    solid,glass,colour:tint.value,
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
