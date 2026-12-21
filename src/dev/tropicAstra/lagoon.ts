import * as T from 'three/webgpu'
import {
  cameraPosition,
  float,
  mix,
  mx_noise_float as noise,
  positionWorld,
  reflector,
  smoothstep,
  vec2,
  vec3,
} from 'three/tsl'

export function horizon(dusk: boolean) {
  const m = new T.MeshBasicNodeMaterial({ side: T.BackSide, fog: false, depthWrite: false })
  const d = positionWorld.sub(cameraPosition).normalize()
  const h = d.y.max(0)
  const sky = mix(
    dusk ? vec3(1, 0.33, 0.14) : vec3(0.88, 0.98, 1),
    dusk ? vec3(0.28, 0.06, 0.38) : vec3(0.12, 0.65, 1),
    h.mul(4).clamp().sqrt(),
  )
  const zenith = mix(sky, dusk ? vec3(0.006, 0.009, 0.085) : vec3(0.006, 0.15, 0.63), smoothstep(0.09, 0.65, h))
  const p = d.div(h.add(0.09)).mul(vec3(1.6, 3, 1.6))
  const f = noise(p)
    .add(noise(p.mul(2.2)).mul(0.52))
    .add(noise(p.mul(5)).mul(0.23))
    .add(noise(p.mul(11)).mul(0.13))
  const cloud = smoothstep(0.12, 0.88, f).mul(float(1).sub(h.mul(0.9)).clamp())
  const disc = d.dot(vec3(-0.09, dusk ? 0.31 : 0.45, -1).normalize()).max(0)
  m.colorNode = mix(zenith, dusk ? vec3(1, 0.19, 0.21) : vec3(1, 0.99, 0.95), cloud)
    .add(vec3(1, 0.49, 0.16).mul(disc.pow(32)).mul(0.32))
    .add(
      vec3(1, 0.8, 0.53)
        .mul(smoothstep(0.99955, 0.99961, disc))
        .mul(1.32),
    )
    .add(vec3(1, 0.58, 0.26).mul(disc.pow(480)).mul(0.67))
  return new T.Mesh(new T.SphereGeometry(270, 48, 24), m)
}

export function lagoon(dusk: boolean) {
  const m = new T.MeshBasicNodeMaterial()
  const lake = new T.Mesh(new T.PlaneGeometry(280, 280), m)
  lake.rotation.x = -Math.PI / 2
  const mirror = reflector()
  lake.add(mirror.target)
  const p = positionWorld
  const eye = cameraPosition.sub(p).normalize()
  const a = noise(p.mul(vec3(0.68, 1, 2.5)))
  const b = noise(p.mul(vec3(2, 1, 7)).add(a))
  const c = noise(p.mul(vec3(5, 1, 18)).add(b))
  const wave = a.mul(0.6).add(b.mul(0.31)).add(c.mul(0.15))
  mirror.uvNode = mirror.uvNode!.add(vec2(b.mul(0.006), wave.mul(0.054)))
  const fade = float(1).sub(eye.y).pow(3)
  const shallows = mix(
    dusk ? vec3(0.002, 0.023, 0.09) : vec3(0, 0.2, 0.39),
    dusk ? vec3(0, 0.4, 0.48) : vec3(0.01, 0.94, 0.82),
    noise(p.mul(0.14)).mul(0.36).add(0.54).add(wave.mul(0.2)),
  )
  const sheen = mix(shallows, mirror.rgb, fade.mul(0.39).add(dusk ? 0.37 : 0.26))
  const glint = smoothstep(0.42, 0.7, wave.add(c.mul(0.23)))
  m.colorNode = sheen.add(
    vec3(dusk ? 0.18 : 1, 1, 1)
      .mul(glint)
      .mul(0.86),
  )
  return lake
}
