import * as T from 'three'
import { atmosphere, output, surfaceVertex, type Climate } from './light'
import { contactBounds, clamp, mix, noise } from './land'

// Baking seamless scalar fields keeps fracture, mineral and roughness detail
// mip-filtered at distance. Both stone materials in a scene share the same map.
const stoneMaps = new WeakMap<Climate, { map: T.DataTexture; users: number }>()

function graniteMap() {
  const size = 256
  const pixels = new Uint8Array(size * size * 4)
  // Blend opposite edges of a larger seeded field. Smooth blend weights
  // keep the corner and its slope continuous when the map repeats.
  function tile(u: number, v: number, xScale: number, yScale: number, seed: number) {
    const x = u * xScale, y = v * yScale
    const sx = u * u * (3 - 2 * u), sy = v * v * (3 - 2 * v)
    return mix(
      mix(noise(x + seed, y), noise(x - xScale + seed, y), sx),
      mix(noise(x + seed, y - yScale), noise(x - xScale + seed, y - yScale), sx),
      sy,
    )
  }
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const u = i / size, v = j / size
      const warped = tile(u, v, 7, 6, 21)
      const ribs = tile(u, v, 29, 8, 46)
      const packet = tile(u, v, 5, 13, 3)
      const crushed = tile(u, v, 63, 49, 18)
      const pyrite = tile(u, v, 105, 101, 81)
      const seam = clamp(1 - Math.abs(ribs + .32 * (warped - .5) - .54) * 13) * clamp((packet - .31) * 2.7)
      const offset = (j * size + i) * 4
      pixels[offset] = Math.round(clamp(.48 + .37 * (ribs - .5) + .25 * (crushed - .5) - .30 * seam) * 255)
      pixels[offset + 1] = Math.round(warped * 255)
      pixels[offset + 2] = Math.round(mix(crushed, pyrite, .6) * 255)
      pixels[offset + 3] = Math.round(seam * 255)
    }
  }
  const map = new T.DataTexture(pixels, size, size)
  map.wrapS = map.wrapT = T.RepeatWrapping
  map.magFilter = T.LinearFilter
  map.minFilter = T.LinearMipmapLinearFilter
  map.generateMipmaps = true
  map.needsUpdate = true
  return map
}

export function stone(uniforms: Climate, contact: T.DataTexture | null, terrain: boolean) {
  let shared = stoneMaps.get(uniforms)
  if (!shared) {
    shared = { map: graniteMap(), users: 0 }
    stoneMaps.set(uniforms, shared)
  }
  const resource = shared
  resource.users++
  const material = new T.ShaderMaterial({
    uniforms: {
      ...uniforms,
      contact: { value: contact },
      bounds: { value: contactBounds },
      granite: { value: resource.map },
    },
    defines: { LAND: Number(terrain) },
    vertexShader: surfaceVertex,
    fragmentShader: /* glsl */ `
      ${atmosphere}
      varying vec3 world, surfaceNormal, tint;
      uniform float snowline;
      uniform sampler2D contact, granite;
      uniform vec4 bounds;

      vec4 projection(vec3 p, vec3 n) {
        vec3 weights = abs(n);
        weights *= weights;
        weights *= weights;
        weights /= max(.0001, weights.x + weights.y + weights.z);
        vec4 x = texture2D(granite, vec2(p.z - p.y * .43,p.y + p.z * .24) + .13);
        vec4 y = texture2D(granite, vec2(p.x - p.z * .37,p.z + p.x * .26) + .47);
        vec4 z = texture2D(granite, vec2(p.x + p.y * .29,p.y - p.x * .31));
        return x * weights.x + y * weights.y + z * weights.z;
      }

      vec3 rockNormal(vec3 n, float bumpHeight) {
        vec3 u = dFdx(world), v = dFdy(world);
        vec3 ru = cross(v,n), rv = cross(n,u);
        float determinant = dot(u,ru);
        vec3 gradient = (ru * dFdx(bumpHeight) + rv * dFdy(bumpHeight)) / max(abs(determinant),.000001);
        gradient *= sign(determinant);
        gradient /= max(1.0, length(gradient) * 1.28);
        return normalize(n - gradient);
      }

      void main() {
        vec3 n = normalize(surfaceNormal);
        float distanceToEye = length(world - eye);
        float slope = clamp(n.y,0.0,1.0);
        vec4 slab = projection(world * .039, n);
        vec4 chips = texture2D(granite, world.xz * .38 + world.y * vec2(.20,.27));
        float chipAmount = 1.0 - smoothstep(mix(13.0,29.0,detail), mix(62.0,89.0,detail), distanceToEye);
        float mineral = mix(slab.b, chips.b, chipAmount);
        float wetShore = 1.0 - smoothstep(.00,.86,world.y + chips.g * .23);
        float seam = slab.a * (.47 + .53 * smoothstep(.26,.63,chips.g));
        float wash = smoothstep(.48,.77,slab.g + .15 * slab.a);
        float wetStreak = wash * seam * (1.0 - smoothstep(.31,.77,slope));
        float cavity = smoothstep(.28,.50,slab.r);
        vec3 rock = mix(vec3(.26,.265,.249),vec3(.54,.512,.452),smoothstep(.19,.79,slab.g));
        rock *= (.84 + .30 * mineral) * (1.0 - .39 * seam - .16 * wetStreak);
        float quartz = smoothstep(.60,.78,mineral) * (1.0 - .64 * seam);
        rock += quartz * vec3(.058,.058,.052);
        float ao = 1.0;
        vec3 albedo = rock * tint;
        #if LAND
          float grass = smoothstep(.49,.92,slope) * smoothstep(.56,2.8,world.y)
            * (1.0 - smoothstep(27.0,62.0,world.y)) * smoothstep(.17,.51,slab.g);
          vec3 meadow = mix(vec3(.036,.054,.019), vec3(.127,.167,.061), chips.g);
          albedo = mix(rock, meadow, grass);
          float snow = smoothstep(snowline - 6.0, snowline + 18.0, world.y + slab.g * 14.0)
            * smoothstep(.51,.81,slope + .13 * slab.g);
          albedo = mix(albedo, vec3(.66,.72,.78) * (.83 + .17 * cavity), snow);
          vec2 coverUV = (world.xz - bounds.xy) / bounds.zw;
          if (all(greaterThan(coverUV,vec2(0.0))) && all(lessThan(coverUV,vec2(1.0)))) {
            ao = texture2D(contact,coverUV).r;
          }
        #endif

        float relief = slab.r * mix(.53,1.30,detail) + chipAmount * .19 * chips.r;
        vec3 roughNormal = rockNormal(n,relief);
        float incidence = max(0.0,dot(roughNormal,sunDir));
        float crevice = mix(.53,1.0,cavity) * (1.0 - .18 * seam);
        vec3 halfVector = normalize(sunDir + normalize(eye - world));
        float damp = max(wetShore, wetStreak * .64);
        float spec = pow(max(0.0,dot(roughNormal,halfVector)), mix(17.0,46.0,damp))
          * (.008 + .040 * damp) * incidence;
        vec3 shaded = albedo * mix(1.0,.49,wetShore) *
          (skyLight * (.16 + .52 * slope) * crevice * ao + directLight * incidence * mix(.70,1.0,crevice) * ao);
        gl_FragColor = vec4(aerial(shaded + directLight * spec,world),1.0);
        ${output}
      }
    `,
  })
  const release = () => {
    material.removeEventListener('dispose', release)
    if (--resource.users === 0) {
      resource.map.dispose()
      stoneMaps.delete(uniforms)
    }
  }
  material.addEventListener('dispose', release)
  return material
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
      varying vec2 tex, crownProfile;
      varying vec3 crownOut;
      uniform sampler2D needles;
      void main() {
        vec3 n = normalize(surfaceNormal);
        vec3 base = tint * mix(.53,1.0,smoothstep(0.0,.82,tex.y));
        float direct = .08 + .88 * max(0.0,dot(n,sunDir));
        float ambient = .48;
        #if NEEDLES
          vec4 needle = texture2D(needles,tex);
          if (needle.a < .39) discard;
          // Shade the sprays as an outward-facing crown with a dark interior.
          // The upward-facing card normal keeps individual boughs distinct.
          vec3 branchNormal = n.y < 0.0 ? -n : n;
          vec3 radial = crownOut / max(.015,length(crownOut));
          vec3 canopyNormal = normalize(branchNormal * .79 + radial * .61 + vec3(0,.33,0));
          float skyAccess = smoothstep(.085,.35,crownProfile.x);
          float crownTop = smoothstep(.49,.99,crownProfile.y);
          float sprayTip = smoothstep(.12,.94,tex.x);
          float exposure = mix(.20,1.0,max(skyAccess,crownTop * .8)) * mix(.61,1.0,sprayTip);
          float needleVariation = noise2(world.xz * .66 + world.y * vec2(.41,-.29));
          exposure *= mix(.59,1.12,smoothstep(.18,.82,needleVariation));
          float through = pow(max(0.0,dot(normalize(world-eye),sunDir)),3.0);
          direct = max(0.0,dot(canopyNormal,sunDir)) * exposure + through * .20 * sprayTip;
          ambient = mix(.22,.63,skyAccess) * mix(.70,1.0,crownTop);
          float needleTone = smoothstep(.42,.90,needle.g);
          vec3 pigment = mix(vec3(.43,.60,.43),vec3(1.27,1.16,.79),needleTone);
          base = tint * pigment * mix(.71,1.0,sprayTip);
        #endif
        vec3 lit = base * (skyLight * ambient + directLight * direct);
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
        vec3 lit = base * (skyLight * .37 + directLight * max(0.0,dot(n,sunDir)));
        gl_FragColor = vec4(aerial(lit,world),1.0);
        ${output}
      }
    `,
  })
}
