import * as T from 'three'

export const looks = [
  {
    sun: [-0.79, 0.39, 0.46], direct: '#ffddab', skyLight: '#a0b6d2', zenith: '#416eaa',
    horizon: '#a9c5dd', mist: '#9bb6cd', water: '#285958', snowline: 119, haze: 0.00110, wind: 0.75,
  },
  {
    sun: [-0.59, 0.66, 0.42], direct: '#fff0d7', skyLight: '#a4c1e4', zenith: '#38639a',
    horizon: '#adcae5', mist: '#8caeca', water: '#2e7682', snowline: 72, haze: 0.00135, wind: 1.24,
  },
  {
    sun: [-0.70, 0.51, 0.42], direct: '#d7dec3', skyLight: '#b0c1bd', zenith: '#829ca7',
    horizon: '#d1d7c5', mist: '#a5b7ab', water: '#3d6157', snowline: 105, haze: 0.0062, wind: 0.40,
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
  let standardHaze: number = looks[0].haze
  let hazeMultiplier = .55
  function setHaze(multiplier: number) {
    if (!Number.isFinite(multiplier)) return
    hazeMultiplier = Math.max(0, multiplier)
    uniforms.haze.value = standardHaze * hazeMultiplier
  }

  function set(i: number) {
    const look = looks[i]
    if (!look) return
    uniforms.sunDir.value.fromArray(look.sun).normalize()
    uniforms.directLight.value.set(look.direct).multiplyScalar(i === 2 ? 0.66 : 1.48)
    uniforms.skyLight.value.set(look.skyLight)
    uniforms.zenith.value.set(look.zenith)
    uniforms.horizon.value.set(look.horizon)
    uniforms.mistColor.value.set(look.mist)
    uniforms.waterColor.value.set(look.water)
    uniforms.snowline.value = look.snowline
    standardHaze = look.haze
    uniforms.haze.value = standardHaze * hazeMultiplier
    uniforms.wind.value = look.wind
  }
  set(0)
  return { uniforms, set, setHaze }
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
    float altitude = max(0.0, (p.y + eye.y) * .5);
    float bank = exp(-altitude * .075);
    float extinction = max(0.0, d - 12.0) * haze * (.49 + .50 * bank);
    float sunward = pow(max(0.0, dot(normalize(p - eye), sunDir)), 7.0);
    vec3 air = mistColor + directLight * sunward * .065;
    return mix(base, air, min(.86, 1.0 - exp(-extinction)));
  }
`

export const output = /* glsl */ `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`

export const surfaceVertex = /* glsl */ `
  varying vec3 world, surfaceNormal, tint;
  varying vec2 tex, crownProfile;
  varying vec3 crownOut;
  void main() {
    vec4 p = vec4(position, 1.0);
    vec3 n = normal;
    vec3 radial = vec3(position.x, 0.0, position.z);
    crownProfile = vec2(length(radial), position.y);
    tint = vec3(1.0);
    #ifdef USE_INSTANCING
      mat3 m = mat3(instanceMatrix);
      n /= vec3(dot(m[0],m[0]), dot(m[1],m[1]), dot(m[2],m[2]));
      n = m * n;
      radial = m * radial;
      p = instanceMatrix * p;
    #endif
    #ifdef USE_INSTANCING_COLOR
      tint = instanceColor;
    #endif
    world = (modelMatrix * p).xyz;
    surfaceNormal = mat3(modelMatrix) * n;
    crownOut = mat3(modelMatrix) * radial;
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
        vec3 sky = mix(horizon, zenith, smoothstep(-.10,.52,height));
        sky += directLight * (.12 * pow(alignment, 16.0) + 2.0 * pow(alignment, 650.0));
        vec2 plane = ray.xz / max(.16, height + .14);
        vec2 bend = vec2(noise2(plane * .90 + 3.0), noise2(plane * .91 + 9.24));
        vec2 p = mat2(.93,.37,-.37,.93) * plane * vec2(1.21,2.35) + bend * 1.12;
        float body = noise2(p) * .49 + noise2(p * 2.37 + 11.0) * .26;
        float filaments = noise2(p * 6.12 - 4.0) * .19;
        if (detail > .5) filaments += noise2(p * 14.3 + 2.0) * .06;
        else filaments += .03;
        float density = body + filaments;
        float wisps = noise2(p * 32.0 + 5.4);
        density += (wisps - .5) * .053;
        float edgeAA = clamp(.90 * fwidth(density), .006, .041);
        float cloud = smoothstep(.61 - edgeAA,.695 + edgeAA,density);
        float veil = .15 * smoothstep(.49,.56,density);
        if (detail > .5) veil *= .62 + .77 * noise2(p * vec2(4.0,9.0));
        float deck = smoothstep(.045,.20,height);
        vec3 silver = mix(vec3(.47,.56,.68), vec3(.97,.955,.915),smoothstep(.58,.78,density));
        silver += directLight * (.06 + .08 * pow(alignment,3.0));
        sky = mix(sky, silver, deck * clamp(cloud * .93 + veil,0.0,1.0));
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
