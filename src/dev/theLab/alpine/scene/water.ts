import * as T from 'three'
import { Reflector } from 'three/addons/objects/Reflector.js'
import { inletGLSL } from './inlet'
import { atmosphere, output, type Climate } from './light'

export function lake(climate: Climate) {
  const water = new Reflector(new T.PlaneGeometry(112, 227), {
    clipBias: .001,
    multisample: 0,
    shader: {
      name: 'Alpine lake',
      uniforms: { tDiffuse: { value: null }, textureMatrix: { value: new T.Matrix4() }, color: { value: new T.Color() } },
      vertexShader: /* glsl */ `
        uniform mat4 textureMatrix;
        varying vec3 world;
        varying vec4 mirror;
        void main() {
          world = (modelMatrix * vec4(position,1.0)).xyz;
          mirror = textureMatrix * vec4(position,1.0);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        ${atmosphere}
        uniform sampler2D tDiffuse;
        uniform vec3 waterColor;
        uniform float clock, wind;
        varying vec3 world;
        varying vec4 mirror;

        ${inletGLSL}
        vec3 gravelColor(vec2 p) {
          vec2 cell = floor(p);
          vec2 shift = vec2(hash21(cell),hash21(cell+24.7)) * .32 + .34;
          vec2 q = fract(p) - shift;
          float phase = hash21(cell + vec2(18.5,3.2));
          q.x += q.y * (phase - .5) * .8;
          float dome = 1.0 - smoothstep(.28, .46, length(q * vec2(1.0,1.18)));
          float mineral = noise2(p * 1.37 + 2.7);
          vec3 rock = mix(vec3(.082,.079,.051),vec3(.32,.28,.18), mineral * .57 + phase * .43);
          return mix(vec3(.079,.079,.050), rock * (.78 + dome*.26 + q.x*.29), dome);
        }
        void main() {
          vec2 p = world.xz;
          float shore = shelf(p);
          if (shore > .25) discard;
          vec3 toEye = normalize(eye - world);
          float distanceToEye = length(eye-world);
          float swell = wind * (.55 + .45 * noise2(p * .23));
          vec2 skewed = p + vec2(noise2(p*.17),noise2(p*.19+7.1)) * 2.8;
          vec2 wave = vec2(
            sin(dot(skewed,vec2(.67,1.13)) + clock*.95) * .40 + sin(dot(p,vec2(1.75,-.33))-clock*1.40)*.41,
            sin(dot(skewed,vec2(.24,1.91)) - clock*1.21) * .60 + sin(dot(p,vec2(-.92,3.4))+clock*1.73)*.42
          );
          float fine = 1.0 - smoothstep(.28,1.15,max(fwidth(p.x),fwidth(p.y)));
          wave += fine * vec2(sin(p.y*7.2+p.x*2.8+clock*2.54),cos(p.x*5.5-p.y*3.2-clock*1.98))*.38;
          vec3 normal = normalize(vec3(wave.x * .075 * swell,1.0,wave.y * .072 * swell));
          vec2 reflectedUv = mirror.xy / mirror.w + wave * swell * vec2(.006,.009);
          vec3 reflected = texture2D(tDiffuse, clamp(reflectedUv,vec2(.001),vec2(.999))).rgb;
          float fre = .022 + .978 * pow(1.0-clamp(dot(normal,toEye),0.0,1.0),4.15);
          float depth = min(15.0, max(0.0,-shore*.54));
          vec3 lakeBody = waterColor * (.38 + .25 * noise2(p*.19));
          vec2 bedUv = p * 6.4 + toEye.xz * depth * 2.2 + wave * .23;
          float gravel = noise2(bedUv) * .59 + noise2(bedUv * .34 + 7.6) * .41;
          vec3 bed = mix(vec3(.063,.066,.037),vec3(.30,.27,.18),smoothstep(.22,.76,gravel));
          if (depth < 3.25 && distanceToEye < 25.0) {
            float clarity = (1.0-smoothstep(1.25,3.25,depth)) * (1.0-smoothstep(9.0,25.0,distanceToEye));
            bed = mix(bed, gravelColor(bedUv * .57), clarity * .76);
          }
          float absorption = 1.0 - exp(-depth * (.58 + .34 / max(.20,toEye.y)));
          vec3 transmitted = mix(bed * vec3(.81,.94,.73), lakeBody, absorption);
          float glint = pow(max(0.0,dot(reflect(-sunDir,normal),toEye)), 165.0);
          float edge = (1.0 - smoothstep(.01,.27,depth)) * smoothstep(.57,.81,noise2(p*1.4+wave*.16));
          vec3 surface = mix(transmitted,reflected,clamp(fre,.07,.92));
          surface += directLight * (glint * .52 + edge * .028);
          // The reflection already contains distance haze. Apply lake fog only to the transmitted share.
          surface += (aerial(transmitted,world) - transmitted) * (1.0-fre) * smoothstep(2.0,45.0,distanceToEye);
          gl_FragColor = vec4(surface,1.0);
          ${output}
        }
      `,
    },
  })
  const material = water.material as T.ShaderMaterial
  Object.assign(material.uniforms, climate)
  water.getRenderTarget().texture.type = T.UnsignedByteType
  water.rotation.x = -Math.PI / 2
  water.position.z = -70
  // The scenery is static. Camera, lighting and resolution changes explicitly invalidate this pass.
  const renderReflection = water.onBeforeRender
  water.onBeforeRender = function (...args) {
    if (water.forceUpdate) renderReflection.apply(this, args)
  }
  return water
}
