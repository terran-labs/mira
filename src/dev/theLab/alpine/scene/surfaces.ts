import * as T from 'three'
import { atmosphere, output, surfaceVertex, type Climate } from './light'
import { contactBounds } from './land'

export function stone(uniforms: Climate, contact: T.DataTexture | null, terrain: boolean) {
  return new T.ShaderMaterial({
    uniforms: { ...uniforms, contact: { value: contact }, bounds: { value: contactBounds } },
    defines: { LAND: Number(terrain) },
    vertexShader: surfaceVertex,
    fragmentShader: /* glsl */ `
      ${atmosphere}
      varying vec3 world, surfaceNormal, tint;
      uniform float snowline;
      uniform sampler2D contact;
      uniform vec4 bounds;

      float parting(float phase, float width) {
        float edge = abs(fract(phase + .5) - .5);
        float aa = min(.16, fwidth(phase) * .85);
        return (1.0 - smoothstep(width, width + aa + .007, edge)) * (1.0 - smoothstep(.12,.48,aa * 3.0));
      }
      void main() {
        vec3 n = normalize(surfaceNormal);
        float distanceToEye = length(world - eye);
        float baseGrain = noise2(world.xz * .23 + world.y * vec2(.12,.26));
        float shape = noise2(world.xz * .048 - world.y * .021);
        float weave = noise2(world.xz * .088 + world.y * .038);
        float sheet = world.y * .22 + .22 * sin(world.x * .081) + .17 * sin(world.z * .12);
        float exposed = smoothstep(.33,.63,weave);
        float crosscut = world.x * .108 + world.z * .065 - world.y * .072 + .4 * shape;
        float joint = parting(crosscut, .031) * smoothstep(.33,.64,baseGrain);
        float sheetCut = parting(sheet, .078) * exposed;
        float seams = max(joint * .8, sheetCut);
        float fleck = .5;
        if (distanceToEye < mix(28.0,62.0,detail)) {
          vec2 p = world.xz * 13.0 + world.y * vec2(9.5,6.3);
          float grainAA = 1.0 - smoothstep(.32,1.2,max(fwidth(p.x),fwidth(p.y)));
          fleck = mix(.5, noise2(p), grainAA * (1.0 - smoothstep(22.0,62.0,distanceToEye)));
        }
        vec3 rock = mix(vec3(.25,.235,.204), vec3(.49,.465,.415), smoothstep(.16,.82,shape));
        rock *= .83 + .21 * baseGrain + .20 * fleck + .09 * smoothstep(.09,.22,fract(sheet)) * exposed;
        rock *= 1.0 - .47 * seams;
        float slope = clamp(n.y,0.0,1.0);
        float wet = 1.0 - smoothstep(.02,.95,world.y + baseGrain * .19);
        float ao = 1.0;
        vec3 albedo = rock * tint;
        #if LAND
          float grass = smoothstep(.56,.89,slope) * smoothstep(.55,2.8,world.y)
            * (1.0 - smoothstep(31.0,63.0,world.y)) * smoothstep(.16,.55,shape);
          vec3 meadow = mix(vec3(.078,.105,.033), vec3(.195,.216,.079), baseGrain);
          albedo = mix(rock, meadow, grass);
          float snow = smoothstep(snowline - 8.0, snowline + 15.0, world.y + shape * 18.0)
            * smoothstep(.43,.79,slope + .13 * weave);
          albedo = mix(albedo, vec3(.68,.75,.82) * (.79 + .21 * baseGrain), snow);
          vec2 uv = (world.xz - bounds.xy) / bounds.zw;
          if (all(greaterThan(uv,vec2(0.0))) && all(lessThan(uv,vec2(1.0)))) ao = texture2D(contact,uv).r;
        #endif
        vec3 toEye = normalize(eye - world);
        float incidence = max(0.0,dot(n,sunDir));
        float spec = pow(max(0.0,dot(n,normalize(sunDir+toEye))), 28.0) * wet * .05;
        vec3 lit = albedo * mix(1.0,.56,wet) *
          (skyLight * (.25 + .49 * slope) * sqrt(ao) + directLight * incidence * ao * .83) + directLight * spec;
        gl_FragColor = vec4(aerial(lit,world),1.0);
        ${output}
      }
    `,
  })
}

export function plants(uniforms: Climate, needles?: T.DataTexture) {
  return new T.ShaderMaterial({
    uniforms: { ...uniforms, needles: { value: needles ?? null } },
    defines: { NEEDLES: Number(Boolean(needles)) },
    side: T.DoubleSide,
    vertexShader: surfaceVertex,
    fragmentShader: /* glsl */ `
      ${atmosphere}
      varying vec3 world, surfaceNormal, tint;
      varying vec2 tex;
      uniform sampler2D needles;
      void main() {
        vec3 n = normalize(surfaceNormal);
        vec3 base = tint * mix(.53,1.0,smoothstep(0.0,.82,tex.y));
        float direct = .23 + .67 * max(0.0,dot(n,sunDir));
        #if NEEDLES
          vec4 needle = texture2D(needles,tex);
          if (needle.a < .39) discard;
          float back = max(0.0,dot(normalize(eye-world),-sunDir));
          direct = .20 + .48 * abs(dot(n,sunDir)) + .32 * pow(back,2.0);
          base = tint * needle.rgb * (.6 + .4 * tex.x);
        #endif
        vec3 lit = base * (skyLight * .69 + directLight * direct);
        gl_FragColor = vec4(aerial(lit,world),1.0);
        ${output}
      }
    `,
  })
}

export function bark(uniforms: Climate) {
  return new T.ShaderMaterial({
    uniforms,
    vertexShader: surfaceVertex,
    fragmentShader: /* glsl */ `
      ${atmosphere}
      varying vec3 world, surfaceNormal, tint;
      varying vec2 tex;
      void main() {
        vec3 n = normalize(surfaceNormal);
        float furrows = noise2(vec2(tex.x * 51.0 + .8 * sin(world.y * 1.4),world.y * .62));
        float plates = noise2(vec2(tex.x * 12.0, world.y * 1.9));
        float detailFade = 1.0 - smoothstep(17.0,65.0,length(world-eye));
        vec3 base = mix(vec3(.063,.042,.027),vec3(.24,.155,.094),plates);
        base *= tint * mix(1.0, .57 + .56 * smoothstep(.16,.65,furrows), detailFade);
        vec3 lit = base * (skyLight * .53 + directLight * max(0.0,dot(n,sunDir)));
        gl_FragColor = vec4(aerial(lit,world),1.0);
        ${output}
      }
    `,
  })
}
