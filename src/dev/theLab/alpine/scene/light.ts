import * as T from 'three'

export const looks = [
  {
    sun: [-0.77, 0.38, -0.51], direct: '#ffce91', skyLight: '#a9c1d9', zenith: '#487da3',
    horizon: '#d2c1a5', mist: '#aab3ad', water: '#285958', snowline: 96, haze: 0.0044, wind: 0.75,
  },
  {
    sun: [-0.49, 0.71, -0.49], direct: '#fff2dc', skyLight: '#a3c6ec', zenith: '#376d9d',
    horizon: '#b5cfdd', mist: '#a4bed4', water: '#2e7682', snowline: 62, haze: 0.0032, wind: 1.24,
  },
  {
    sun: [-0.69, 0.52, -0.50], direct: '#c4d4b9', skyLight: '#b3c8c4', zenith: '#899f9e',
    horizon: '#d1d7c5', mist: '#a5b7ab', water: '#3d6157', snowline: 105, haze: 0.009, wind: 0.40,
  },
] as const

export function climate() {
  const uniforms = {
    sunDir: { value: new T.Vector3() },
    directLight: { value: new T.Color() },
    skyLight: { value: new T.Color() },
    zenith: { value: new T.Color() },
    horizon: { value: new T.Color() },
    mistColor: { value: new T.Color() },
    waterColor: { value: new T.Color() },
    snowline: { value: 0 },
    haze: { value: 0 },
    wind: { value: 0 },
    detail: { value: 1 },
    eye: { value: new T.Vector3() },
    clock: { value: 0 },
  }
  function set(i: number) {
    const look = looks[i]
    if (!look) return
    uniforms.sunDir.value.fromArray(look.sun).normalize()
    uniforms.directLight.value.set(look.direct).multiplyScalar(i === 2 ? 0.58 : 1.28)
    uniforms.skyLight.value.set(look.skyLight)
    uniforms.zenith.value.set(look.zenith)
    uniforms.horizon.value.set(look.horizon)
    uniforms.mistColor.value.set(look.mist)
    uniforms.waterColor.value.set(look.water)
    uniforms.snowline.value = look.snowline
    uniforms.haze.value = look.haze
    uniforms.wind.value = look.wind
  }
  set(0)
  return { uniforms, set }
}

export type Climate = ReturnType<typeof climate>['uniforms']

export const atmosphere = /* glsl */ `
  uniform vec3 sunDir, directLight, skyLight, zenith, horizon, mistColor, eye;
  uniform float haze, detail;
  float hash21(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * .1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }
  float noise2(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f *= f * (3.0 - 2.0 * f);
    return mix(mix(hash21(i), hash21(i + vec2(1,0)), f.x),
      mix(hash21(i + vec2(0,1)), hash21(i + vec2(1,1)), f.x), f.y);
  }
  vec3 aerial(vec3 base, vec3 p) {
    float d = length(p - eye);
    float bank = exp(-max(0.0, p.y + eye.y) * .033);
    float extinction = d * haze * (.39 + .72 * bank);
    float sunward = pow(max(0.0, dot(normalize(p - eye), sunDir)), 7.0);
    vec3 air = mistColor + directLight * sunward * .065;
    return mix(base, air, min(.93, 1.0 - exp(-extinction)));
  }
`

export const output = /* glsl */ `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`

export const surfaceVertex = /* glsl */ `
  varying vec3 world, surfaceNormal, tint;
  varying vec2 tex;
  void main() {
    vec4 p = vec4(position, 1.0);
    vec3 n = normal;
    tint = vec3(1.0);
    #ifdef USE_INSTANCING
      mat3 m = mat3(instanceMatrix);
      n /= vec3(dot(m[0],m[0]), dot(m[1],m[1]), dot(m[2],m[2]));
      n = m * n;
      p = instanceMatrix * p;
    #endif
    #ifdef USE_INSTANCING_COLOR
      tint = instanceColor;
    #endif
    world = (modelMatrix * p).xyz;
    surfaceNormal = mat3(modelMatrix) * n;
    tex = uv;
    gl_Position = projectionMatrix * modelViewMatrix * p;
  }
`

export function makeSky(uniforms: Climate) {
  const material = new T.ShaderMaterial({
    uniforms,
    depthWrite: false,
    side: T.BackSide,
    vertexShader: /* glsl */ `
      varying vec3 world;
      void main() {
        world = (modelMatrix * vec4(position,1.0)).xyz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      ${atmosphere}
      varying vec3 world;
      void main() {
        vec3 ray = normalize(world - cameraPosition);
        float height = max(0.0, ray.y);
        float alignment = max(0.0, dot(ray, sunDir));
        vec3 sky = mix(horizon, zenith, pow(clamp(height * 1.65,0.0,1.0), .48));
        sky += directLight * (.18 * pow(alignment, 13.0) + 2.0 * pow(alignment, 650.0));
        vec2 plane = ray.xz / max(.13, height + .085);
        vec2 shift = vec2(noise2(plane * 2.0), noise2(plane * 2.0 + 9.24));
        vec2 p = plane * vec2(2.7, 4.1) + shift * 1.5;
        float cloud = noise2(p) * .57 + noise2(p * 2.04) * .28 + noise2(p * 4.17) * .15;
        cloud = smoothstep(.51,.75,cloud) * smoothstep(.018,.19,height);
        vec3 silver = mix(horizon, vec3(.78,.81,.84), .72) + directLight * .1;
        sky = mix(sky, silver, cloud * .73);
        gl_FragColor = vec4(sky, 1.0);
        ${output}
      }
    `,
  })
  const sky = new T.Mesh(new T.SphereGeometry(840, 24, 12), material)
  sky.renderOrder = -10
  sky.frustumCulled = false
  return sky
}
