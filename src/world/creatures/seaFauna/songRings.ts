import * as THREE from 'three/webgpu'
import { Fn, If, dot, positionView, positionWorld, renderGroup, sin, smoothstep, texture, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { whaleSongLight } from '../../../../shared/skyFloorParams'
import { nearestImage, wrapDelta } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { SONG_SIZE, songMapSteps } from './songModes'
import type { WhaleSong } from './whaleSong'

// One map for the lifetime of the sea shader. Other worlds can compile
// it with an empty texel before the first visit to the Tropic.
const empty = new THREE.DataTexture(new Uint8Array(4), 1, 1)
empty.needsUpdate = true
const atlas = texture(empty)
export function* prepareSongRings() {
  if (atlas.value !== empty) return
  const pixels = yield* songMapSteps()
  const map = new THREE.DataTexture(pixels, SONG_SIZE, SONG_SIZE)
  map.name = 'Standing waves of the whale song'
  map.magFilter = THREE.LinearFilter
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.generateMipmaps = map.needsUpdate = true
  atlas.value = map
}

const centre = uniform(new THREE.Vector4(0, 0, 0, 0)).setGroup(renderGroup)
const axis = uniform(new THREE.Vector4()).setGroup(renderGroup)
const light = uniform(new THREE.Vector4()).setGroup(renderGroup)
const wake = uniform(new THREE.Vector4()).setGroup(renderGroup)

export function quietSea() { centre.value.w = 0 }

export function illuminateSong(song: WhaleSong, eye: THREE.Vector3, sea: number, size: number, boats: readonly WorldPerson[]) {
  const { x, z, radius, elapsed, drift, heading, note } = song
  const cx = nearestImage(x, eye.x, size), cz = nearestImage(z, eye.z, size)
  const distance = Math.hypot(cx-eye.x, cz-eye.z, sea-eye.y)
  // The water keeps drifting after the last note has stopped.
  const last = note === 2
  const sustain = last ? song.night * THREE.MathUtils.smoothstep(song.seconds, 0, 1.9) : song.amplitude
  const fall = Math.exp(-.66 * drift) * (1 - THREE.MathUtils.smoothstep(drift, 2, 4))
  const gain = whaleSongLight.value * sustain * fall * (1 - THREE.MathUtils.smoothstep(distance, 190, 340))
  if (gain <= 0) { quietSea(); return }
  centre.value.set(cx, cz, sea, gain)
  axis.value.set(Math.cos(heading), Math.sin(heading), 1 / radius, elapsed)
  light.value.set(Number(note === 0), Number(note === 1), Number(last), drift)

  // Only the closest moving hull or swimmer in the patch. Deflect
  // water in the direction of passage without disturbing the clock.
  wake.value.set(0, 0, 0, 0)
  let best = radius + 4
  for (const v of boats) {
    const height = Math.abs(v.y - sea)
    if (height > 3) continue
    const vx = v.vx ?? 0, vz = v.vz ?? 0, speed = Math.hypot(vx, vz)
    if (speed < .05) continue
    const dx = wrapDelta(x, v.x, size), dz = wrapDelta(z, v.z, size)
    const d = Math.hypot(dx, dz)
    if (d >= best) continue
    best = d
    const scale = (1 - height / 3) / (speed + 2)
    wake.value.set(dx, dz, vx * scale, vz * scale)
  }
}

// The two sea tiers meet here after shading both faces. Explicit mip
// level keeps the only lookup inside the nonuniform footprint branch.
export const songLight = Fn(([colour, ocean]: [THREE.Node<'vec4'>, THREE.Node<'bool'>]) => {
  const result = colour.toVar()
  If(centre.w.greaterThan(0).and(ocean), () => {
    const p = positionWorld.xz.sub(centre.xy).toVar()
    const r2 = dot(p, p).mul(axis.z).mul(axis.z).toVar()
    If(r2.lessThan(1.25), () => {
      const time = axis.w
      const swell = positionWorld.y.sub(centre.z).toVar()
      const d = p.sub(wake.xy).toVar()
      const pulled = wake.zw.mul(smoothstep(0, 16, dot(d, d)).oneMinus())
      const flow = sin(p.xy.mul(.73).add(p.yx.mul(.39)).add(time.mul(.55))).toVar()
      const chop = sin(p.yx.mul(3.7).sub(p.xy.mul(2.2)).sub(time)).toVar()
      const offset = flow.mul(.055).add(chop.mul(.031)).add(swell.mul(.09))
        .sub(pulled).sub(flow.mul(.55).add(chop.mul(.15)).add(vec2(.48, .07)).mul(light.w))
      const q = p.add(offset).mul(axis.z).toVar()
      const uv = vec2(dot(q, axis.xy), q.y.mul(axis.x).sub(q.x.mul(axis.y))).mul(.5).add(.5)
      const mip = positionView.z.negate().mul(axis.z).mul(.18).max(1).log2()
      const texel = atlas.sample(uv).level(mip).toVar()
      const shine = dot(texel.rgb, light.xyz).mul(centre.w).mul(smoothstep(.84, 1.25, r2).oneMinus())
      const sparkle = sin(texel.a.mul(18).add(time.mul(2.3))).mul(.2).add(.8)
      const tint = vec3(.046, flow.x.mul(.068).add(.49), flow.x.mul(-.085).add(.54))
      result.rgb.addAssign(tint.mul(shine).mul(sparkle))
    })
  })
  return vec4(result)
})
