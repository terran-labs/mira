import { linkProgram } from './programWarm'
import type { LabelPlace, ScreenDisc } from './labels'
import type { TwinPlace } from './twinProjection'

const VERTEX = `#version 300 es
layout(location = 0) in vec4 aDisc;
layout(location = 1) in float aRimX;
uniform vec2 uSize;
out vec2 vPixel;
flat out vec4 vDisc;
flat out float vRimX;
void main() {
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  float pad = aDisc.z + 2.0;
  vec2 lo = vec2(min(aDisc.x - pad, aRimX), aDisc.y - pad);
  vec2 hi = vec2(max(aDisc.x + pad, aRimX), aDisc.y + pad);
  vPixel = mix(lo, hi, corner);
  vDisc = aDisc;
  vRimX = aRimX;
  vec2 clip = vPixel / uSize * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
}`

const FRAGMENT = `#version 300 es
precision highp float;
in vec2 vPixel;
flat in vec4 vDisc;
flat in float vRimX;
uniform vec4 uForeground[13];
uniform int uCount;
out vec4 colour;
void main() {
  for (int i = 0; i < uCount; i++) {
    vec4 body = uForeground[i];
    if (body.w < vDisc.w) {
      vec2 d = vPixel - body.xy;
      if (dot(d, d) < body.z) discard;
    }
  }
  vec2 at = vPixel - vDisc.xy;
  float radius = vDisc.z;
  float band = 0.0;
  float absY = abs(at.y);
  if (absY < 1.6) {
    float bandEnd = vDisc.x + sign(vRimX - vDisc.x) * radius;
    float inBand = step(min(vRimX, bandEnd), vPixel.x) * step(vPixel.x, max(vRimX, bandEnd));
    if (inBand > 0.0) {
      float bt = clamp((absY - 0.25) * (1.0 / 1.35), 0.0, 1.0);
      band = 1.0 - bt * bt * (3.0 - 2.0 * bt);
    }
  }
  // Skip inversesqrt and both Hermites outside the narrow 3 px ring annulus (~85% of quad area).
  float distSq = dot(at, at);
  float rLo = max(0.0, radius - 1.5), rHi = radius + 1.5;
  float rim = 0.0;
  if (distSq > rLo * rLo && distSq < rHi * rHi) {
    float invDist = inversesqrt(max(1e-6, distSq));
    float dist = distSq * invDist;
    vec2 radial = at * invDist;
    float arc = 0.90 * (radial.x * radial.x - radial.y * radial.y) - 0.87 * radial.x * radial.y;
    float at2 = clamp((abs(arc) - 0.02) * (1.0 / 0.22), 0.0, 1.0);
    float broken = at2 * at2 * (3.0 - 2.0 * at2);
    float rt = clamp((abs(dist - radius) - 0.35) * (1.0 / 1.15), 0.0, 1.0);
    rim = broken * (1.0 - rt * rt * (3.0 - 2.0 * rt));
  }
  float alpha = max(rim * 0.76, band * 0.38);
  if (alpha <= 0.0) discard;
  colour = vec4(0.69, 0.84, 1.0, alpha);
}`

const byDepthDesc = (a: TwinPlace, b: TwinPlace): number => b.depth - a.depth

/** A texture-free batch with one screen-space quad per twin. */
export class TwinRenderer {
  private readonly program: WebGLProgram
  private readonly vao: WebGLVertexArrayObject
  private readonly buffer: WebGLBuffer
  private readonly size: WebGLUniformLocation | null
  private readonly foreground: WebGLUniformLocation | null
  private readonly count: WebGLUniformLocation | null
  private readonly shownScratch: TwinPlace[] = []
  private vertexBuf = new Float32Array(64)
  private foregroundBuf = new Float32Array(13 * 4)

  static create(gl: WebGL2RenderingContext, restoreVao: WebGLVertexArrayObject | null = null): TwinRenderer | undefined {
    // Compiled ahead when the lobby comes back from a world (programWarm.ts).
    const program = linkProgram(gl, VERTEX, FRAGMENT)
    if (!program) return
    const vao = gl.createVertexArray(), buffer = gl.createBuffer()
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) || !vao || !buffer) {
      console.warn('Galaxy twin shader unavailable.', gl.getProgramInfoLog(program))
      gl.deleteVertexArray(vao); gl.deleteBuffer(buffer); gl.deleteProgram(program)
      return
    }
    return new TwinRenderer(gl, program, vao, buffer, restoreVao)
  }

  private constructor(private readonly gl: WebGL2RenderingContext, program: WebGLProgram, vao: WebGLVertexArrayObject, buffer: WebGLBuffer, restoreVao: WebGLVertexArrayObject | null) {
    this.program = program; this.vao = vao; this.buffer = buffer
    this.size = gl.getUniformLocation(program, 'uSize')
    this.foreground = gl.getUniformLocation(program, 'uForeground')
    this.count = gl.getUniformLocation(program, 'uCount')
    gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 20, 0); gl.vertexAttribDivisor(0, 1)
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 20, 16); gl.vertexAttribDivisor(1, 1)
    gl.bindVertexArray(restoreVao); gl.bindBuffer(gl.ARRAY_BUFFER, null)
  }

  draw(twins: readonly TwinPlace[], places: readonly LabelPlace[], sun: ScreenDisc, width: number, height: number, restoreVao: WebGLVertexArrayObject | null = null): void {
    const shown = this.shownScratch
    shown.length = 0
    for (let i = 0; i < twins.length; i++) if (twins[i].visible) shown.push(twins[i])
    if (!shown.length) return
    if (shown.length > 1) shown.sort(byDepthDesc)
    const needVert = shown.length * 5
    if (this.vertexBuf.length < needVert) this.vertexBuf = new Float32Array(Math.max(needVert, this.vertexBuf.length * 2))
    for (let i = 0, o = 0; i < shown.length; i++, o += 5) {
      const twin = shown[i]
      this.vertexBuf[o] = twin.x; this.vertexBuf[o + 1] = twin.y; this.vertexBuf[o + 2] = twin.radius; this.vertexBuf[o + 3] = twin.depth; this.vertexBuf[o + 4] = twin.rimX
    }
    const fg = this.foregroundBuf
    let occCount = 0
    let o = 0
    for (let i = 0; i < places.length && occCount < 13; i++) {
      const disc = places[i]
      if (!disc.visible) continue
      fg[o] = disc.x; fg[o + 1] = disc.y; fg[o + 2] = disc.radius * disc.radius; fg[o + 3] = disc.depth ?? 1e6
      occCount++; o += 4
    }
    if (occCount < 13) {
      fg[o] = sun.x; fg[o + 1] = sun.y; fg[o + 2] = sun.radius * sun.radius; fg[o + 3] = sun.depth ?? 1e6
      occCount++
    }
    const gl = this.gl
    gl.useProgram(this.program); gl.bindVertexArray(this.vao); gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer)
    gl.bufferData(gl.ARRAY_BUFFER, this.vertexBuf, gl.DYNAMIC_DRAW, 0, needVert)
    gl.uniform2f(this.size, width, height)
    gl.uniform4fv(this.foreground, fg, 0, occCount * 4)
    gl.uniform1i(this.count, occCount)
    gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, shown.length)
    gl.disable(gl.BLEND); gl.bindVertexArray(restoreVao); gl.bindBuffer(gl.ARRAY_BUFFER, null)
  }

  dispose(): void {
    this.gl.deleteProgram(this.program); this.gl.deleteVertexArray(this.vao); this.gl.deleteBuffer(this.buffer)
  }
}
