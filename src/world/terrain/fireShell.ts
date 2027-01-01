import { Fn, glslFn, wgslFn } from 'three/tsl'
import { compact } from '../../core/shaderF16'
import type { GroundNode } from './material'

// Intersect shallow conchoidal cuts at three scales. The deepest scoop
// exposes its face. The small cuts survive only between larger ones.
// The reach plus jitter is below one stride, so four sources per scale
// suffice even at a crossing. No source can end at a search boundary.
// Bend the lip independently of the straight fracture. Differentiate
// the bent bowl before adding the small radial swells. A sixth of the
// sources cleave along a plane, clipped by straight sides. Only the last
// few millimetres at the meeting line roll into the lip. The peak depth
// is 0.78 * pitch * aspect * radius, below 0.18 strides at every scale.
function fractureSlope(layers: number) {
  // Leave the interior of a sheet intact. Two crossing fracture sets
  // and the terrain's own folds let deeper cuts reach its surface.
  // Compare against the same depth for every scale so small chips are
  // the first to disappear. The boundary is a bevel, never a texel.
  // The slope jump points across the ridge where two cuts meet. Keep
  // the strongest visible ridge, fading it under a deeper cut. Widen
  // its band to the pixel footprint while conserving its coverage.
  const body = `
    float seam = sin(dot(point, vec2(0.67, 0.36)) + 0.89 * sin(dot(point, vec2(-0.43, 0.76))));
    float splitLine = sin(dot(point, vec2(-0.32, 0.54)) + 0.62 * sin(dot(point, vec2(1.09, 0.37))));
    float intact = smoothstep(0.40, 0.79, abs(seam * splitLine) - 0.37 * abs(fold));
    vec4 face = vec4(0.0, 0.0, 0.31 * intact, 0.0);
    vec2 arc = vec2(0.0);
    float blur = max(0.0006, pixel * 0.49);
    float width = 0.0058 + blur * 0.89;
    float bevel = 1.0 - smoothstep(0.008, 0.031, pixel);
    for (int layer = 0; layer < ${layers}; layer++) {
      float stride = 1.72 * pow(0.493, float(layer));
      if (face.z > 0.18 * stride + blur + 0.006) { break; }
      vec2 q = point / stride + vec2(7.73, 2.48) * float(layer);
      vec2 corner = floor(q);
      for (int i = 0; i < 4; i++) {
        vec2 site = corner + vec2(float(i & 1), float(i >> 1));
        vec3 seed = fract(site.xyx * vec3(0.1031, 0.11369, 0.13787));
        vec3 h = seed + vec3(dot(seed, seed.yzx + vec3(19.19)));
        vec3 pick = fract((h.xxy + h.yzz) * h.zyx);
        vec2 offset = q - site - (pick.xy - vec2(0.5)) * 0.22;
        float radius = 0.421 + 0.439 * pick.z;
        if (dot(offset, offset) < 0.79) {
          float turn = dot(floor(site * 0.31), vec2(2.271, 1.742)) + 1.64 * pick.y;
          vec2 axis = vec2(cos(turn), sin(turn));
          vec2 across = vec2(-axis.y, axis.x);
          float aspect = 0.54 + 0.36 * pick.x;
          vec2 uv = vec2(dot(offset, axis), dot(offset, across) / aspect) / radius;
          float bend = 0.84 * (pick.x - 0.5);
          float bent = uv.x + bend * uv.y * uv.y;
          float arch = 1.0 - 0.55 * bend * uv.x;
          float d = bent * bent + uv.y * uv.y * arch * arch;
          float pitch = 0.17 + 0.12 * pick.y;
          float depth = pitch * aspect * radius * stride;
          float bowl = (1.0 - d) * (0.78 + 0.22 * d);
          float cut = (uv.x + 0.68 + 1.34 * pick.y) * 1.6;
          float planar = step(0.833333, fract((h.z + h.x) * h.x));
          float plane = min(0.63 + 0.22 * uv.x, 2.2 * (0.7 - abs(uv.y + uv.x * 0.16)));
          float score = min(mix(bowl, min(plane, bowl * 1.7), planar), cut) * depth;
          if (score > face.z - blur - 0.006) {
            vec2 fromCut = vec2(uv.x + 0.66 + 0.18 * pick.y, uv.y * aspect);
            float reach = max(length(fromCut), 0.001);
            float phase = (16.0 + 18.0 * pick.z) * reach;
            float resolved = 1.0 - smoothstep(0.023, 0.084, pixel / (stride * radius));
            float swell = cos(phase + 0.83 * sin(7.0 * reach)) * resolved * (1.0 - smoothstep(0.48, 1.84, reach));
            vec2 gradient = vec2((bent - 0.55 * bend * uv.y * uv.y * arch) * aspect, uv.y * (arch * arch + 2.0 * bend * bent));
            vec2 curve = -gradient * pitch * (1.12 + 0.88 * d) + fromCut * ((0.043 + 0.068 * pick.x) * aspect * swell / reach);
            float split = smoothstep(-blur, blur, (bowl - cut) * depth);
            vec2 slope = mix(curve, vec2(1.6 * pitch * aspect, 0.0), split);
            vec2 flank = mix(slope, vec2(0.22 * pitch * aspect, 0.25 * (pick.z - 0.5)), planar);
            vec2 lean = axis * flank.x + across * flank.y;
            float gap = score - face.z;
            float share = smoothstep(-blur, blur, gap);
            float lip = bevel * (1.0 - smoothstep(0.0, 0.005 + blur, abs(gap)));
            float crest = share + (share * 2.0 - 1.0) * lip * 0.27;
            vec2 jump = lean - face.xy;
            float steepness = length(jump);
            float sharp = smoothstep(0.22, 0.58, steepness);
            float band = (1.0 - smoothstep(0.0, width, abs(gap))) * (0.0058 / width);
            float remains = face.w * (1.0 - smoothstep(0.0, width, gap));
            arc = mix(arc, jump / max(0.001, steepness), step(remains, sharp * band));
            face = vec4(mix(face.xy, lean, crest), max(face.z, score), max(remains, sharp * band));
          }
        }
      }
    }
    return vec4(face.xy, arc * face.w);
  `
  const gl = glslFn(compact(`vec4 shellSlope(vec2 point, float pixel, float fold) {${body}}`))
  const gpu = wgslFn(compact(`fn shellSlope(point: vec2<f32>, pixel: f32, fold: f32) -> vec4<f32> {
    ${body.replace(/\b(?:float|vec[234]) (\w+) =/g, (_, name) => `${name === 'face' || name === 'arc' ? 'var' : 'let'} ${name} =`)
      .replace(/\bvec([234])\(/g, 'vec$1f(').replace(/float\(/g, 'f32(')
      .replace(/for \(int /g, 'for (var ').replace('i >> 1', 'i >> 1u')}
  }`))
  return (point: GroundNode, pixel: GroundNode, fold: GroundNode): GroundNode => Fn((_: unknown[], builder: GroundNode) => {
    const webgpu = typeof builder.enableDirective === 'function' && builder.renderer?.backend?.isWebGPUBackend !== false
    return webgpu ? gpu({ point, pixel, fold }) : gl({ point, pixel, fold })
  })()
}

export const fireShells = fractureSlope(3)
export const phoneFireShells = fractureSlope(2)
