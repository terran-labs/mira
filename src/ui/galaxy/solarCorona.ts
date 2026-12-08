// Only compiled after a Sun gesture. Sample several depths through magnetised gas:
// the foreground filaments travel faster than the corona around the photosphere.
const fragment = `#version 300 es
precision highp float;
uniform vec2 size;
uniform vec2 origin;
uniform float sunRadius;
uniform float travel;
out vec4 result;

float vapor(vec3 p) {
  vec3 c = floor(p), f = fract(p);
  f = f*f*(3.0-2.0*f);
  // Vectorize the 8 lattice corner hashes across two vec4 lanes (36 calls/pixel).
  vec3 cScaled = c * .1031;
  vec3 p0 = fract(cScaled), p1 = fract(cScaled + .1031);
  vec4 px = vec4(p0.x, p1.x, p0.x, p1.x), py = vec4(p0.y, p0.y, p1.y, p1.y);
  vec4 pxy = px * py, sxy = px + py;
  vec4 d0 = pxy + sxy * (p0.z + 33.33) + p0.z * 33.33;
  vec4 d1 = pxy + sxy * (p1.z + 33.33) + p1.z * 33.33;
  vec4 h0 = fract((sxy + 2.0 * d0) * (p0.z + d0));
  vec4 h1 = fract((sxy + 2.0 * d1) * (p1.z + d1));
  vec4 hZ = mix(h0, h1, f.z);
  vec2 hY = mix(hZ.xy, hZ.zw, f.y);
  return mix(hY.x, hY.y, f.x);
}
float hermite(float x, float e0, float invSpan) { float t = clamp((x - e0) * invSpan, 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
float invHermite(float x, float e1, float invSpan) { float t = clamp((e1 - x) * invSpan, 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
void main() {
  float t = travel;
  if (t >= 1.0) { result = vec4(1.0, 0.976, 0.924, 1.0); return; }
  vec2 pixel = gl_FragCoord.xy / size;
  vec2 centre = mix(origin,vec2(.5),hermite(t,0.0,1.0/0.7));
  vec2 ray = (pixel-centre)*size/min(size.x,size.y);
  float r = length(ray);
  float radius = sunRadius * exp(6.0*t);
  float limb = r/max(.001,radius);
  vec2 point = ray / max(r,.0001);
  float angle = atan(point.y,point.x);
  float logLimb = log(1.0+limb);
  float turnBase = angle + .17*logLimb;
  float tubeZ = .22*logLimb - .65*t;
  float gas = 0., thread = 0.;
  for(int i=0; i<9; ++i) {
    float z = (float(i)+.5)*(1.0/9.0);
    vec3 drift = vec3(ray * (2.8+3.*z), 3.*z-2.7*t);
    float curl = vapor(drift * 2.) + .32*vapor(4.8*drift+4.);
    float turn = turnBase + .48*curl + .3*z;
    vec3 tube = vec3(cos(turn),sin(turn),tubeZ);
    float haze = vapor(5.5*tube + curl) + .30*vapor(14.*tube+vec3(curl,z,0.));
    float wisps = haze > .32 ? hermite(haze,.32,1.0/0.7) : 0.0;
    gas += (.12 + .68*wisps)*(.7 + .3*curl);
    if (wisps > 0.0) {
      float filament = 8.0*turn + 5.4*haze + 1.6*curl;
      // A folded sheet glows along the tangent; noise softens and breaks each arc.
      thread += exp(-8.*abs(sin(filament))) * wisps;
    }
  }
  gas *= 1.0/9.0; thread *= 1.0/9.0;
  float corona = exp(-.54*limb) * (1.3*gas+3.8*thread);
  float flare = exp(-1.65*limb) + .34*exp(-.28*limb)*gas;
  float surface = invHermite(limb + .20*gas,1.10,1.0/0.62);
  float entry = hermite(t,0.0,1.0/0.17);
  float emergence = hermite(t,.71,1.0/0.29);
  vec3 gold = vec3(1.,.53,.19), ivory = vec3(1.,.95,.80);
  vec3 light = gold*(corona*1.9 + flare*.30) + ivory*(flare*.68 + surface*(.60+.9*gas));
  vec3 color = mix(1.-exp(-light*1.58), vec3(1.,.976,.924), emergence);
  float opacity = mix(clamp(.3*entry + 1.8*corona + flare,0.,1.)*entry, 1., emergence);
  result = vec4(color,opacity);
}`;

export interface SolarDisc { x: number; y: number; radius: number }

export function solarCorona(canvas: HTMLCanvasElement, sun: SolarDisc) {
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: false, premultipliedAlpha: false })
  if (!gl) return
  const program = gl.createProgram()!
  const vertex = `#version 300 es
void main() {
  vec2 pos = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(pos*2.-1.,0.,1.);
}`
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  const dispose = () => {
    gl.useProgram(null)
    gl.deleteProgram(program)
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { dispose(); return }
  gl.useProgram(program)
  const size = gl.getUniformLocation(program, 'size'), origin = gl.getUniformLocation(program, 'origin')
  const radius = gl.getUniformLocation(program, 'sunRadius'), travel = gl.getUniformLocation(program, 'travel')
  // The corona is deliberately soft. Bound fragment work on tall phones and large monitors.
  const width = innerWidth, height = innerHeight, scale = Math.min(1, 700 / Math.max(width, height))
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  gl.viewport(0, 0, canvas.width, canvas.height)
  gl.uniform2f(size, canvas.width, canvas.height)
  gl.uniform2f(origin, sun.x / width, 1 - sun.y / height)
  gl.uniform1f(radius, sun.radius / Math.min(width, height))
  return {
    draw(progress: number) { gl.uniform1f(travel, progress); gl.drawArrays(gl.TRIANGLES, 0, 3) },
    dispose,
  }
}
