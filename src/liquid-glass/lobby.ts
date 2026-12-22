import { linkProgram } from '../ui/galaxy/programWarm'
import { presentLiquid } from '../ui/glassMaterial'
import { ScrollFaces } from './scrollFaces'
import { tintAdaptation } from './tintAdaptation'
import faceSource from './lobby.frag.glsl?raw'
import { glassBlurTaps } from './gaussianKernel'
import { GlassMotionClock } from './paintedSurface'
import type { GalaxyGlass } from '../ui/galaxy/glassAdapter'

const vertexSource = `#version 300 es
void main() {
  vec2 corner = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(corner * 2.0 - 1.0, 0, 1);
}`
const blurSource = `#version 300 es
precision highp float;
uniform sampler2D source, history;
uniform float response;
uniform bool horizontalPass;
uniform vec2 targetSize, axis;
out vec4 color;
void main() {
  vec2 uv = gl_FragCoord.xy / targetSize;
  vec3 sum = vec3(0);
  ${glassBlurTaps.map(t => `sum += texture(source, uv + axis * ${t.offset.toFixed(8)}).rgb * ${t.weight.toFixed(10)};`).join('\n')}
  float previous = texture(history, uv).a;
  if (horizontalPass) { color = vec4(sum, previous); return; }
  float current = dot(sum, vec3(.2126, .7152, .0722));
  // One code value is the smallest update representable in this RGBA8 target.
  float difference = current - previous;
  float increment = min(abs(difference), max(abs(difference)*response, 1./255.));
  color = vec4(sum, previous + sign(difference)*increment);
}`
// Settings owns one surface. The other sheets are text directly over the galaxy.
const surfaces = '.lobby-gear-dock > button, .lobby-sheet[open] button, #lobby-settings, .update-banner'
const plain = '.lobby-version, .card-close, .galaxy-label, .saved-world-moon, #lobby-settings button, .update-banner button, .welcome-ring-arrow, .welcome-ring-dot, .update-day-toggle, .update-release-toggle, .keep-tab, .keep-action-btn, .keep-copy-btn, .lobby-sheet button:has(img, video)'
type Shape = { el: HTMLElement; x: number; y: number; w: number; h: number; radius: number; alpha: number; clip?: DOMRect; panel: boolean; pressed: boolean }

/** Render after the galaxy and logo. The scene is already display-encoded.
 * Texture units 6 and 7 belong to this pass. The galaxy uses 0 through 3. */
export function createLobbyGlass(gl: WebGL2RenderingContext, canvas: HTMLCanvasElement, tuning: {
  face: { x: number; y: number; z: number; w: number }; panel: { x: number; y: number }; edges: { x: number; y: number; z: number }
  inkResponse(): number; respectReducedTransparency?: boolean; width(): number; growth(): number; revision(): number
}): GalaxyGlass {
  const dispose: (() => void)[] = []
  const program = (source: string) => {
    // Compiled ahead when the lobby comes back from a world (programWarm.ts).
    const p = linkProgram(gl, vertexSource, source)
    if (!p) throw Error('Lobby glass link failed (context unavailable)')
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(p) || 'Lobby glass link failed'
      gl.deleteProgram(p)
      throw Error(log)
    }
    dispose.push(() => gl.deleteProgram(p))
    return p
  }
  function uniforms<T extends string>(p: WebGLProgram, keys: T[]) {
    return Object.fromEntries(keys.map(k => [k, gl.getUniformLocation(p, k)])) as Record<T, WebGLUniformLocation | null>
  }
  const texture = () => {
    const t = gl.createTexture()!
    dispose.push(() => gl.deleteTexture(t))
    gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, t)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    return t
  }
  const target = () => {
    const tex = texture(), fb = gl.createFramebuffer()!
    dispose.push(() => gl.deleteFramebuffer(fb))
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    return { tex, fb }
  }
  let blur: WebGLProgram, face: WebGLProgram
  try { blur = program(blurSource); face = program(faceSource) }
  catch (error) { for (const free of dispose) free(); throw error }
  const u = uniforms(face, ['scene','frost','pixels','points','box','radius','dark','panel','opacity','pressed','veil','faceTransfer','panelTransfer','edgeStrength','inkResponse'])
  const b = uniforms(blur, ['source','history','targetSize','axis','response','horizontalPass'])
  const scene = texture(), horizontal = target(), vertical = target()
  const scope = canvas.closest('.mira-shell') ?? document.body
  const captions = scope.querySelector<HTMLElement>('.galaxy-ui')
  const clock = new GlassMotionClock()
  const events = new AbortController()
  const opts = { signal: events.signal, capture: true }
  const phone = matchMedia('(max-width: 700px), (max-height: 500px) and (pointer: coarse)')
  let revision = -1, growth = 0
  const reduced = matchMedia('(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)')
  let changed = true, observing = false, registered: HTMLElement[] = [], observed: HTMLElement[] = [], shapes: Shape[] = []
  let width = 0, height = 0, pw = 1, ph = 1, tw = 1, th = 1, active = false, hasPanel = false
  const dirty = () => { changed = true }
  const scrollFaces = new ScrollFaces()
  let scrollFacesActive = false
  let lastLobbyPresent: boolean | null = null
  const clearScrollFaces = () => { if (scrollFacesActive) { scrollFacesActive = false; scrollFaces.clear() } }
  const setLobbyPresent = (on: boolean) => { if (lastLobbyPresent !== on) { lastLobbyPresent = on; presentLiquid('lobby', on) } }
  const scrollHosts = new Map<HTMLElement, HTMLElement>()
  const stylesScratch = new Map<Element, CSSStyleDeclaration>()
  const currentSet = new Set<HTMLElement>()
  const ancestorsSet = new Set<Element>()
  const sceneRead = gl.createFramebuffer()
  dispose.push(() => gl.deleteFramebuffer(sceneRead))
  gl.bindFramebuffer(gl.FRAMEBUFFER, sceneRead)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, scene, 0)
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  const reclassify = dirty
  const size = new ResizeObserver(reclassify)
  const attributes = new MutationObserver(records => {
    if (records.some(r => r.oldValue !== (r.target as Element).getAttribute(r.attributeName!))) reclassify()
  })
  const membership = new MutationObserver(reclassify)
  membership.observe(scope, { childList: true })
  const galaxyUI = scope.querySelector('.galaxy-ui')
  if (galaxyUI) membership.observe(galaxyUI, { childList: true })
  for (const dialog of scope.querySelectorAll('.lobby-sheet')) membership.observe(dialog, { childList: true, subtree: true })
  let lastBlur = 0
  let disposed = false
  const resize = () => {
    lastBlur = 0
    width = Math.max(1, canvas.width); height = Math.max(1, canvas.height)
    pw = Math.max(1, canvas.clientWidth); ph = Math.max(1, canvas.clientHeight)
    tw = Math.max(1, Math.ceil(pw/4)); th = Math.max(1, Math.ceil(ph/4))
    for (const [tex, w, h] of [[scene,width,height],[horizontal.tex,tw,th],[vertical.tex,tw,th]] as const) {
      gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, tex)
      // The galaxy requests an opaque default framebuffer. WebGL rejects a
      // subimage copy that would have to manufacture an alpha channel.
      const format = tex === scene ? gl.RGB : gl.RGBA
      gl.texImage2D(gl.TEXTURE_2D, 0, tex === scene ? gl.RGB8 : gl.RGBA8, w, h, 0, format, gl.UNSIGNED_BYTE, null)
    }
    changed = true
  }
  // The shell also contains gameplay surfaces. Only retire markers that this
  // renderer assigned and that still carry the assigned value.
  const owned = new Map<HTMLElement, 'scroll' | 'shader'>()
  const canMark = (el: HTMLElement) => el.dataset.glassSurface === undefined || el.dataset.glassSurface === owned.get(el)
  const mark = (el: HTMLElement, kind: 'scroll' | 'shader') => {
    if (!canMark(el)) return
    if (el.dataset.glassSurface !== kind) el.dataset.glassSurface = kind
    owned.set(el, kind)
  }
  const clear = (el: HTMLElement) => {
    const kind = owned.get(el)
    if (kind && el.dataset.glassSurface === kind) delete el.dataset.glassSurface
    owned.delete(el)
  }
  const clearMarkers = () => {
    clearScrollFaces()
    for (const el of owned.keys()) clear(el)
  }
  const layout = (now: number) => {
    const modal = scope.querySelector('dialog[open]')
    const raw = (modal ?? scope).querySelectorAll<HTMLElement>(surfaces)
    const candidates: HTMLElement[] = []
    currentSet.clear()
    for (let i = 0; i < raw.length; i++) {
      const el = raw[i]
      if (!el.matches(plain) && canMark(el)) { candidates.push(el); currentSet.add(el) }
    }
    for (const el of owned.keys()) if (!currentSet.has(el)) clear(el)
    currentSet.clear()
    registered = candidates
    scrollHosts.clear()
    let sameObserved = observing && candidates.length === observed.length
    if (sameObserved) {
      for (let i = 0; i < candidates.length; i++) if (candidates[i] !== observed[i]) { sameObserved = false; break }
    }
    if (!sameObserved) {
      size.disconnect(); size.observe(canvas); attributes.disconnect()
      ancestorsSet.clear()
      ancestorsSet.add(document.documentElement)
      for (let i = 0; i < candidates.length; i++) {
        const el = candidates[i]
        size.observe(el)
        for (let p: Element | null = el; p; p = p.parentElement) ancestorsSet.add(p)
      }
      for (const el of ancestorsSet) attributes.observe(el, { attributes:true, attributeOldValue:true,
        attributeFilter:['class','style','hidden','aria-expanded','data-gfx','data-ui-frost','data-opening','data-boot'] })
      ancestorsSet.clear()
      for (const dialog of scope.querySelectorAll('dialog.lobby-sheet')) {
        membership.observe(dialog, { childList: true, subtree: true })
        attributes.observe(dialog, { attributes: true, attributeOldValue: true, attributeFilter: ['open'] })
      }
      observed = candidates
      observing = true
    }
    const rect = canvas.getBoundingClientRect()
    pw = Math.max(1,rect.width); ph = Math.max(1,rect.height)
    shapes = []
    stylesScratch.clear()
    const styleFor = (el: Element) => {
      let s = stylesScratch.get(el)
      if (!s) { s = getComputedStyle(el); stylesScratch.set(el, s) }
      return s
    }
    for (let i = 0; i < registered.length; i++) {
      const el = registered[i]
      if (!el.checkVisibility({visibilityProperty:true})) { clear(el); continue }
      let alpha = 1
      for (let p: Element | null=el; p; p=p.parentElement) {
        clock.follow(p,now); alpha *= Number(styleFor(p).opacity)
      }
      const box = el.getBoundingClientRect(), style = styleFor(el)
      if (!box.width || !box.height || box.right <= rect.left || box.left >= rect.right || box.bottom <= rect.top || box.top >= rect.bottom) { clear(el); continue }
      const host = el.closest<HTMLElement>(".about-updates, .lobby-sheet-body")
      const clip = host?.getBoundingClientRect()
      if (clip && (box.bottom <= clip.top || box.top >= clip.bottom || box.right <= clip.left || box.left >= clip.right)) {
        clear(el)
        continue
      }
      if (host && host.scrollHeight > host.clientHeight) scrollHosts.set(el, host)
      const half = Math.min(box.width,box.height) * 0.5
      const r = style.borderTopLeftRadius
      const parsedRadius = parseFloat(r)
      const rawRadius = Number.isFinite(parsedRadius)
        ? (r.endsWith('%') ? half*parsedRadius*0.02 : parsedRadius*box.width/(el.offsetWidth || box.width))
        : 0
      shapes.push({el,x:box.x-rect.x+box.width*0.5,y:box.y-rect.y+box.height*0.5,w:box.width*0.5,h:box.height*0.5,
        radius:Math.max(0, Math.min(half, rawRadius)),
        panel:el.id==='lobby-settings',clip:clip && new DOMRect(clip.x-rect.x,clip.y-rect.y,clip.width,clip.height),alpha,pressed:el.matches('button:is(:active, .held, .is-current)')})
    }
    stylesScratch.clear()
    // Captions and dock labels are DOM siblings of the galaxy. Cut the panel's
    // rounded outline out of that layer so it cannot write across the glass.
    let card: Shape | undefined
    for (let i = 0; i < shapes.length; i++) if (shapes[i].panel) { card = shapes[i]; break }
    hasPanel = card !== undefined
    if (captions && card) {
      const box = captions.getBoundingClientRect()
      const l = card.x - card.w + rect.left - box.left, t = card.y - card.h + rect.top - box.top
      const r = l + card.w * 2, b = t + card.h * 2, k = card.radius
      const corner = `a ${k} ${k} 0 0 1`
      captions.style.clipPath = `path(evenodd, "M0 0H${box.width}V${box.height}H0Z M${l+k} ${t}H${r-k}${corner} ${k} ${k}V${b-k}${corner} ${-k} ${k}H${l+k}${corner} ${-k} ${-k}V${t+k}${corner} ${k} ${-k}Z")`
    } else captions?.style.removeProperty('clip-path')
    changed = false
  }
  for (const type of ['scroll','resize','orientationchange']) window.addEventListener(type,dirty,opts)
  for (const type of ['resize','orientationchange']) window.addEventListener(type,reclassify,opts)
  for (const type of ['pointerdown','pointerup','pointercancel','transitionrun','animationstart']) {
    scope.addEventListener(type,event=>{
      if (event.target instanceof Element && (event.target.closest(surfaces) || registered.some(el=>event.target instanceof Element && event.target.contains(el)))) dirty()
    },opts)
  }
  reduced.addEventListener('change',dirty,opts)
  // Prime the actual programs behind the same cover as the galaxy shader.
  // Use the allocated blur framebuffer while warming, preserving the screen.
  resize()
  gl.useProgram(blur); gl.uniform1i(b.source,6); gl.uniform1i(b.history,7);
  gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D,vertical.tex); gl.uniform2f(b.targetSize,tw,th)
  gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D,scene)
  gl.bindFramebuffer(gl.FRAMEBUFFER,horizontal.fb); gl.viewport(0,0,1,1); gl.drawArrays(gl.TRIANGLES,0,3)
  gl.useProgram(face); gl.uniform1i(u.scene,6); gl.uniform1i(u.frost,7)
  gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D,vertical.tex)
  gl.uniform2f(u.pixels,width,height); gl.uniform2f(u.points,pw,ph); gl.drawArrays(gl.TRIANGLES,0,3)
  gl.bindFramebuffer(gl.FRAMEBUFFER,null); gl.viewport(0,0,width,height)
  const paint = (s: Shape, sx: number, sy: number) => {
    if (!canMark(s.el)) return
    const x = Math.floor((s.x - s.w - 14) * sx), y = Math.floor(height - (s.y + s.h + 14) * sy)
    const right = x + Math.ceil((s.w * 2 + 28) * sx) + 1, top = y + Math.ceil((s.h * 2 + 28) * sy) + 1
    if (s.clip) {
      const left = Math.max(x, Math.floor(s.clip.left * sx)), bottom = Math.max(y, Math.floor(height - s.clip.bottom * sy))
      const sw = Math.max(0, Math.min(right, Math.ceil(s.clip.right * sx)) - left)
      const sh = Math.max(0, Math.min(top, Math.ceil(height - s.clip.top * sy)) - bottom)
      if (sw < 1 || sh < 1) return
      gl.scissor(left, bottom, sw, sh)
    } else {
      const sw = Math.max(0, right - x), sh = Math.max(0, top - y)
      if (sw < 1 || sh < 1) return
      gl.scissor(x, y, sw, sh)
    }
    gl.uniform4f(u.box, s.x, s.y, s.w, s.h); gl.uniform1f(u.radius, s.radius)
    gl.uniform1f(u.panel, Number(s.panel)); gl.uniform1f(u.opacity, s.alpha); gl.uniform1f(u.pressed, Number(s.pressed))
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    mark(s.el, 'shader')
  }
  const releaseLayoutRefs = () => {
    size.disconnect(); attributes.disconnect()
    observing = false
    registered = []; observed = []; shapes = []
    scrollHosts.clear(); stylesScratch.clear(); currentSet.clear(); ancestorsSet.clear()
  }
  return {
    get available() { return !disposed && !(tuning.respectReducedTransparency && reduced.matches) },
    get dirty() { return !disposed && (changed || clock.active || (active && shapes.length > 0 && revision !== tuning.revision())) },
    draw(enabled) {
      if (disposed) return
      if (!enabled) {
        setLobbyPresent(false)
        if (active) {
          captions?.style.removeProperty('clip-path')
          scope.removeAttribute('data-lobby-glass')
          clock.release()
          clearMarkers()
          releaseLayoutRefs()
        }
        lastBlur = 0
        active = false; changed = false
        return
      }
      if (canvas.width < 1 || canvas.height < 1) {
        clearScrollFaces()
        return
      }
      if (canvas.width !== width || canvas.height !== height) resize()
      if (!active) scope.setAttribute('data-lobby-glass','')
      const now = performance.now()
      const nextGrowth = tuning.growth()
      if (clock.advance(now) || changed || !active || growth !== nextGrowth) layout(now)
      growth = nextGrowth
      active = true
      if (!shapes.length) { clearScrollFaces(); setLobbyPresent(true); return }
      const sx = width/pw, sy = height/ph
      if (hasPanel && phone.matches) {
        gl.useProgram(face); gl.uniform1f(u.veil,.78)
        gl.enable(gl.BLEND); gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA)
        gl.drawArrays(gl.TRIANGLES,0,3)
        gl.disable(gl.BLEND); gl.uniform1f(u.veil,0)
      }
      // Copy only the visible shapes plus their three-sigma sampling support.
      const blurWidth = tuning.width()
      const pad = Math.max(64, 4 + 48 * blurWidth)
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
      for (let i = 0; i < shapes.length; i++) {
        const s = shapes[i]
        const lx = s.x - s.w - pad, rx = s.x + s.w + pad
        const ty = s.y - s.h - pad, by = s.y + s.h + pad
        if (lx < minX) minX = lx
        if (rx > maxX) maxX = rx
        if (ty < minY) minY = ty
        if (by > maxY) maxY = by
      }
      const x0 = Math.max(0, Math.floor(minX * sx))
      const x1 = Math.min(width, Math.ceil(maxX * sx))
      const y0 = Math.max(0, Math.floor(height - maxY * sy))
      const y1 = Math.min(height, Math.ceil(height - minY * sy))
      if (x1 <= x0 || y1 <= y0) { clearScrollFaces(); setLobbyPresent(true); return }
      gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D,scene)
      gl.copyTexSubImage2D(gl.TEXTURE_2D,0,x0,y0,x0,y0,x1-x0,y1-y0)
      gl.useProgram(blur); gl.uniform2f(b.targetSize,tw,th)
      gl.uniform1f(b.response,lastBlur ? tintAdaptation(now-lastBlur) : 1)
      lastBlur = now
      gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D,vertical.tex)
      gl.activeTexture(gl.TEXTURE6); gl.uniform1i(b.horizontalPass,1)
      gl.viewport(0,0,tw,th); gl.bindFramebuffer(gl.FRAMEBUFFER,horizontal.fb)
      gl.uniform2f(b.axis,blurWidth/pw,0); gl.drawArrays(gl.TRIANGLES,0,3)
      gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D,horizontal.tex)
      gl.activeTexture(gl.TEXTURE6); gl.uniform1i(b.horizontalPass,0)
      gl.bindTexture(gl.TEXTURE_2D,horizontal.tex); gl.bindFramebuffer(gl.FRAMEBUFFER,vertical.fb)
      gl.uniform2f(b.axis,0,blurWidth/ph); gl.drawArrays(gl.TRIANGLES,0,3)
      gl.bindFramebuffer(gl.FRAMEBUFFER,null); gl.viewport(0,0,width,height)
      gl.useProgram(face); gl.bindTexture(gl.TEXTURE_2D,scene)
      gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D,vertical.tex)
      gl.uniform2f(u.pixels,width,height); gl.uniform2f(u.points,pw,ph); gl.uniform1f(u.dark,1)
      const nextRev = tuning.revision()
      if (revision !== nextRev) {
        revision = nextRev
        const { face, panel, edges } = tuning
        gl.uniform4f(u.faceTransfer,face.x,face.y,face.z,face.w)
        gl.uniform2f(u.panelTransfer,panel.x,panel.y)
        gl.uniform1f(u.inkResponse,tuning.inkResponse())
        gl.uniform3f(u.edgeStrength,edges.x,edges.y,edges.z)
      }
      gl.enable(gl.SCISSOR_TEST); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA)
      if (scrollHosts.size) {
        for (let i = 0; i < shapes.length; i++) if (scrollHosts.has(shapes[i].el)) paint(shapes[i], sx, sy)
        scrollFacesActive = true
        scrollFaces.draw(canvas, scrollHosts)
        gl.disable(gl.SCISSOR_TEST)
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, sceneRead)
        gl.blitFramebuffer(x0, y0, x1, y1, x0, y0, x1, y1, gl.COLOR_BUFFER_BIT, gl.NEAREST)
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null)
        gl.enable(gl.SCISSOR_TEST)
      } else clearScrollFaces()
      for (let i = 0; i < shapes.length; i++) if (!scrollHosts.has(shapes[i].el)) paint(shapes[i], sx, sy)
      gl.disable(gl.SCISSOR_TEST); gl.disable(gl.BLEND)
      setLobbyPresent(true)
    },
    dispose() {
      if (disposed) return
      disposed = true
      active = false; changed = false
      setLobbyPresent(false)
      captions?.style.removeProperty('clip-path')
      scope.removeAttribute('data-lobby-glass')
      clock.release(); membership.disconnect(); events.abort()
      clearMarkers()
      releaseLayoutRefs()
      for (const free of dispose) free()
      dispose.length = 0
    }
  }
}
