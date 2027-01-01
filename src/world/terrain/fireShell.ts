import { Fn, glslFn, wgslFn } from 'three/tsl'
import { compact } from '../../core/shaderF16'
import type { GroundNode } from './material'

// Intersect shallow conchoidal cuts at three scales. The deepest scoop
// exposes its face. The small cuts survive only between larger ones.
// The reach plus jitter is below one stride, so four sources per scale
// suffice even at a crossing. No source can end at a search boundary.
// Bend the lip independently of the straight fracture. Differentiate
// the bent bowl before adding the small radial swells. The peak depth
// is 0.78 * pitch * aspect * radius, below 0.18 strides at every scale.
function fractureSlope(layers: number) {
  const body = `
    vec3 face = vec3(0.0);
    float blur = max(0.0006, pixel * 0.24);
    for (int layer = 0; layer < ${layers}; layer++) {
      float stride = 1.72 * pow(0.493, float(layer));
      if (face.z > 0.18 * stride + blur) { break; }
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
          float score = min(bowl, cut) * depth;
          if (score > face.z - blur) {
            vec2 fromCut = vec2(uv.x + 0.66 + 0.18 * pick.y, uv.y * aspect);
            float reach = max(length(fromCut), 0.001);
            float phase = (16.0 + 18.0 * pick.z) * reach;
            float resolved = 1.0 - smoothstep(0.023, 0.084, pixel / (stride * radius));
            float swell = cos(phase + 0.83 * sin(7.0 * reach)) * resolved * (1.0 - smoothstep(0.48, 1.84, reach));
            vec2 gradient = vec2((bent - 0.55 * bend * uv.y * uv.y * arch) * aspect, uv.y * (arch * arch + 2.0 * bend * bent));
            vec2 curve = -gradient * pitch * (1.12 + 0.88 * d) + fromCut * ((0.043 + 0.068 * pick.x) * aspect * swell / reach);
            float split = smoothstep(-blur, blur, (bowl - cut) * depth);
            vec2 slope = mix(curve, vec2(1.6 * pitch * aspect, 0.0), split);
            vec2 lean = axis * slope.x + across * slope.y;
            float share = smoothstep(-blur, blur, score - face.z);
            face = vec3(mix(face.xy, lean, share), max(face.z, score));
          }
        }
      }
    }
    return face.xy;
  `
  const gl = glslFn(compact(`vec2 shellSlope(vec2 point, float pixel) {${body}}`))
  const gpu = wgslFn(compact(`fn shellSlope(point: vec2<f32>, pixel: f32) -> vec2<f32> {
    ${body.replace('vec3 face =', 'var face =').replace(/\b(?:float|vec[23]) /g, 'let ')
      .replace(/\bvec([23])\(/g, 'vec$1f(').replace(/float\(/g, 'f32(')
      .replace(/for \(int /g, 'for (var ').replace('i >> 1', 'i >> 1u')}
  }`))
  return (point: GroundNode, pixel: GroundNode) => Fn((_: unknown[], builder: GroundNode) => {
    const webgpu = typeof builder.enableDirective === 'function' && builder.renderer?.backend?.isWebGPUBackend !== false
    return webgpu ? gpu({ point, pixel }) : gl({ point, pixel })
  })()
}

export const fireShells = fractureSlope(3)
export const phoneFireShells = fractureSlope(2)
