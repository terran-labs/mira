import * as T from 'three'
import { atmosphere, output, surfaceVertex, type Climate } from './light'
import { contactBounds, clamp, mix, noise } from './land'

// Baking seamless scalar fields keeps fracture, mineral and roughness detail
// mip-filtered at distance. Both stone materials in a scene share the same map.
const stoneMaps = new WeakMap<Climate, { map: T.DataTexture; users: number }>()

function graniteMap() {
  const size = 256
  const pixels = new Uint8Array(size * size * 4)
  const heights = new Float32Array(size * size)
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
  const cells = 5
  const joints = Array.from({ length: cells * cells }, (_, i) => {
    const x = i % cells, y = Math.floor(i / cells)
    return [mix(.13, .87, noise(x + 104, y + 49)), mix(.13, .87, noise(x + 29, y + 103))]
  })
  // Equal distances between neighbouring sites form continuous forks.
  // Warping the site coordinates breaks straight seams without breaking joins.
  function jointEdge(x: number, y: number) {
    const cx = Math.floor(x), cy = Math.floor(y)
    let first = Infinity, second = Infinity
    for (let j = cy - 1; j <= cy + 1; j++) {
      for (let i = cx - 1; i <= cx + 1; i++) {
        const site = joints[((j + cells) % cells) * cells + (i + cells) % cells]
        const dx = x - i - site[0], dy = y - j - site[1]
        const distance = dx * dx + dy * dy
        if (distance < first) {
          second = first
          first = distance
        } else {
          second = Math.min(second, distance)
        }
      }
    }
    return second - first
  }
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const u = i / size, v = j / size
      const warped = tile(u, v, 7, 6, 21)
      const ribs = tile(u, v, 29, 8, 46)
      const packet = tile(u, v, 5, 13, 3)
      const crushed = tile(u, v, 42, 47, 18)
      const grains = tile(u, v, 68, 61, 81)
      const fineChips = tile(u, v, 102, 97, 135)
      const edge = jointEdge(u * cells + (warped - .5) * .90, v * cells + (packet - .5) * .92)
      const seam = clamp(1 - edge * mix(8.7, 19, packet)) * mix(.30, 1, warped)
      const index = j * size + i
      const offset = index * 4
      heights[index] = .37 * ribs + .24 * crushed - .22 * seam
      const chips = .60 * crushed + .28 * grains + .12 * fineChips
      pixels[offset + 2] = Math.round(clamp(.5 + (chips - .5) * 1.70) * 255)
      pixels[offset + 3] = Math.round(seam * 255)
    }
  }
  // Store central differences of the same periodic field. Mips now average
  // the signed slopes, so shading does not depend on screen-space quads.
  for (let j = 0; j < size; j++) {
    const previous = (j + size - 1) % size
    const next = (j + 1) % size
    for (let i = 0; i < size; i++) {
      const index = j * size + i
      const dx = heights[j * size + (i + 1) % size] - heights[j * size + (i + size - 1) % size]
      const dy = heights[next * size + i] - heights[previous * size + i]
      pixels[index * 4] = Math.round(255 * (.5 + .5 * clamp(dx * 5.5, -1, 1)))
      pixels[index * 4 + 1] = Math.round(255 * (.5 + .5 * clamp(dy * 5.5, -1, 1)))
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

      vec2 slopes(vec4 graniteSample) {
        return (graniteSample.rg - vec2(128.0 / 255.0)) * 2.0;
      }

      vec2 projection(vec3 p, vec3 n, out vec3 gradient) {
        vec3 weights = abs(n);
        weights *= weights;
        weights *= weights;
        weights /= max(.0001, weights.x + weights.y + weights.z);
        vec4 x = texture2D(granite, vec2(p.z - p.y * .43,p.y + p.z * .24) + .13, .5);
        vec4 y = texture2D(granite, vec2(p.x - p.z * .37,p.z + p.x * .26) + .47, .5);
        vec4 z = texture2D(granite, vec2(p.x + p.y * .29,p.y - p.x * .31), .5);
        vec2 sx = slopes(x), sy = slopes(y), sz = slopes(z);
        gradient = weights.x * vec3(0.0, sx.y - .43 * sx.x, sx.x + .24 * sx.y)
                 + weights.y * vec3(sy.x + .26 * sy.y, 0.0, sy.y - .37 * sy.x)
                 + weights.z * vec3(sz.x - .31 * sz.y, sz.y + .29 * sz.x, 0.0);
        return x.ba * weights.x + y.ba * weights.y + z.ba * weights.z;
      }

      void main() {
        vec3 n = normalize(surfaceNormal);
        float distanceToEye = length(world - eye);
        float slope = clamp(n.y,0.0,1.0);
        vec3 gradient;
        vec2 slab = projection(world * .026, n, gradient);
        vec2 closeUV = vec2(world.x + .49 * world.z - .61 * world.y,
                            world.z - .32 * world.x + .70 * world.y) * .22;
        vec4 chips = texture2D(granite, closeUV);
        float chipAmount = 1.0 - smoothstep(mix(12.0,21.0,detail), mix(47.0,74.0,detail), distanceToEye);
        float broadMottle = smoothstep(.21,.79,slab.x);
        float mineral = mix(slab.x,chips.b,chipAmount * .57);
        float wetShore = 1.0 - smoothstep(.00,.86,world.y + chips.b * .23);
        float slabJoint = smoothstep(.045,.46,slab.y) * (.60 + .40 * slab.x);
        float closeFissure = smoothstep(.075,.56,chips.a) * chipAmount;
        float seam = max(slabJoint, closeFissure);
        float cliff = (1.0 - smoothstep(.27,.71,slope)) * smoothstep(10.0,43.0,world.y);
        // Long discontinuous fractures are nearly vertical with an oblique dip.
        // Adjacent kernels contribute unequal widths and depths.
        float fractureField = noise2(world.xz * vec2(.045,.037) + world.y * vec2(.012,-.023));
        float fracture = smoothstep(.66,.85,fractureField) * cliff;
        float wetStreak = (seam * .70 + fracture * .52) * (1.0 - smoothstep(.31,.77,slope));
        float cavity = 1.0 - clamp(seam * .42 + fracture * .34,0.0,.61);
        vec3 rock = mix(vec3(.205,.226,.224),vec3(.52,.486,.419),broadMottle);
        rock *= .84 + .30 * mineral;
        float mica = (1.0 - smoothstep(.21,.43,chips.b)) * chipAmount;
        float feldspar = smoothstep(.55,.74,chips.b) * chipAmount;
        rock = mix(rock,vec3(.049,.053,.052),mica * .88);
        rock = mix(rock,vec3(.69,.655,.548),feldspar * .67);
        float lichen = smoothstep(.53,.70,slab.x) * smoothstep(.42,.60,chips.b)
          * chipAmount * (1.0 - .82 * seam) * (1.0 - .79 * wetShore);
        vec3 lichenColor = mix(vec3(.16,.188,.065),vec3(.38,.305,.126),feldspar);
        rock = mix(rock,lichenColor,lichen * .60);
        rock *= 1.0 - .53 * seam - .23 * fracture - .10 * wetStreak;
        float ao = 1.0;
        vec3 albedo = rock * tint;
        float rockExposure = 1.0;
        #if LAND
          float grass = smoothstep(.49,.92,slope) * smoothstep(.56,2.8,world.y)
            * (1.0 - smoothstep(27.0,62.0,world.y)) * smoothstep(.17,.51,slab.x);
          float turf = mix(slab.x, smoothstep(.17,.82,chips.b), chipAmount * .77);
          vec3 meadow = mix(vec3(.043,.067,.023),vec3(.154,.193,.072),turf);
          vec3 straw = vec3(.196,.174,.068) * (.66 + .34 * broadMottle);
          meadow = mix(meadow,straw,feldspar * broadMottle * .46);
          albedo = mix(rock, meadow, grass);
          rockExposure = mix(1.0,.06,grass);
          float snow = smoothstep(snowline - 6.0, snowline + 18.0, world.y + slab.x * 14.0)
            * smoothstep(.51,.81,slope + .13 * slab.x);
          albedo = mix(albedo, vec3(.66,.72,.78) * (.83 + .17 * cavity), snow);
          vec2 coverUV = (world.xz - bounds.xy) / bounds.zw;
          if (all(greaterThan(coverUV,vec2(0.0))) && all(lessThan(coverUV,vec2(1.0)))) {
            ao = texture2D(contact,coverUV).r;
          }
        #endif

        vec2 fine = slopes(chips) * chipAmount * .15;
        gradient += vec3(fine.x, .47 * fine.x + .75 * fine.y, fine.y);
        vec3 tangentGradient = gradient - n * dot(n,gradient);
        float relief = mix(.10,.19,detail) * rockExposure;
        vec3 roughNormal = normalize(n - tangentGradient * relief);
        float incidence = max(0.0,dot(roughNormal,sunDir));
        float crevice = 1.0 - rockExposure * (1.0 - mix(.40,1.0,cavity) * (1.0 - .22 * seam));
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
