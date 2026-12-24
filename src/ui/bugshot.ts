import { params } from "../../shared/params"
import { channel } from '../core/channel'
import { systemReportLines } from '../core/diagnosticSystem'
import { coveredShaderWorkCount, lateShaderWorkCount } from "../core/diagnosticShaders"
import { fieldSwitchLine } from '../core/fieldSwitches'
import type { PerformanceSnapshot } from '../core/performance'
import type { PostTier } from '../core/quality'
import { drawShotWatermark } from './shotWatermark'

const COMMIT_HASH_RE = /[0-9a-f]{40,64}$/i
const WORD_SPLIT_RE = /(?<=\s)/

export function bugshotSections(snapshot: PerformanceSnapshot | null, world: string[], at: Date, live?: { fps: number; drawCalls: number; triangles: number; build?: string; postTier?: PostTier }) {
  const system = systemReportLines(snapshot)
  const systemByKey = new Map<string, string>()
  for (let i = 0; i < system.length; i++) {
    const line = system[i]
    const colon = line.indexOf(':')
    if (colon > 0) {
      const key = line.slice(0, colon)
      if (!systemByKey.has(key)) systemByKey.set(key, line)
    }
  }
  const pick = (name: string) => systemByKey.get(name) ?? name + ': unavailable'
  const p = snapshot?.history.at(-1), q = snapshot?.quality
  const postSetting = params.get('post.on')?.value
  const postStatus = postSetting === true ? 'on' : postSetting === false ? 'off' : 'unavailable'
  const currentChannel = channel()
  const allParams = params.all()
  const overrideParts: string[] = []
  for (let i = 0; i < allParams.length; i++) {
    const entry = allParams[i]
    if (entry.value !== entry.def.default) {
      overrideParts.push(entry.def.id + '=' + entry.value)
    }
  }
  const previewText = 'none'
  const overrideText = overrideParts.length > 0 ? overrideParts.join(', ') : 'none'
  const safeAt = Number.isNaN(at.getTime()) ? new Date(0) : at
  const liveFps = live && Number.isFinite(live.fps) && live.fps > 0 ? live.fps : 0
  const meanMs = p && Number.isFinite(p.frameMs) && p.frameMs > 0 ? p.frameMs : 0
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1
  const fmtFixed = (v: number, digits = 1) => Number.isFinite(v) ? v.toFixed(digits) : 'unavailable'
  const fmtCount = (v: number) => Number.isFinite(v) ? v.toLocaleString() : 'unavailable'
  return [
    ['Build', live?.build ? "Version: " + live.build : pick('Version'), (import.meta.env.DEV ? "dev" : currentChannel) + ' · ' + pick('Source commit').replace(COMMIT_HASH_RE, hash => hash.slice(0, 9)), safeAt.toISOString(), safeAt.toLocaleString(undefined, {timeZoneName:'short'})],
    ['Performance', pick('Graphics quality'), ...(liveFps > 0 ? ["Live FPS: " + liveFps.toFixed(1)] : []), meanMs > 0 ? Math.round(1000 / meanMs) + ' FPS · mean ' + meanMs.toFixed(1) + ' ms' : liveFps > 0 ? "Smoothed frame: " + (1000 / liveFps).toFixed(1) + " ms" : 'FPS unavailable',
      p ? 'p90 / p95: ' + fmtFixed(p.p90Ms) + ' / ' + fmtFixed(p.p95Ms) + ' ms' : 'Frame percentiles unavailable',
      (live ?? p) ? fmtCount((live ?? p)!.drawCalls) + ' draws · ' + fmtCount((live ?? p)!.triangles) + ' triangles' : 'Draw counts unavailable',
      p ? p.stalls + ' stalls / ' + p.frames + ' frames' : 'Stalls unavailable',
      'Live pipelines: ' + (snapshot?.pipelines?.live ?? 'unavailable'),
      `Builds in view after reveal: ${lateShaderWorkCount()} (${coveredShaderWorkCount()} under the veil)`],
    ['Renderer / device', pick('Renderer').split(';')[0], snapshot?.environment.adapter || pick('Adapter').split(';')[0], pick('Browser'), pick('OS').split(' (')[0],
      'Viewport ' + innerWidth + ' × ' + innerHeight + ' · DPR ' + dpr,
      q ? 'Scale ' + fmtFixed(q.pixelRatio / dpr, 2) + ' · shadows ' + q.shadows : 'Render settings unavailable',
      'Post setting ' + postStatus + ' · graph ' + (live?.postTier ?? 'unavailable') + ' · governor budget ' + (q?.post ?? 'unavailable')],
    ['World / player', ...world],
    ['Previews / diagnostics', "Beta previews: " + previewText, "Overrides: " + overrideText, fieldSwitchLine(), snapshot?.environment.deviceLost ? 'Graphics device lost' : 'No device loss recorded'],
  ]
}

/** Stamp a copy of the scene and append its diagnostics at the original scale. */
export function composeBugshot(frame: HTMLCanvasElement, sections: string[][]): HTMLCanvasElement {
  const output = document.createElement('canvas')
  const frameW = Math.max(1, Math.floor(Number.isFinite(frame.width) ? frame.width : 0))
  const frameH = Math.max(1, Math.floor(Number.isFinite(frame.height) ? frame.height : 0))
  const unit = frameH / 900
  const width = 370
  output.width = frameW + Math.max(1, Math.ceil(width * unit))
  output.height = frameH
  const ctx = output.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('Canvas unavailable')
  if (frame.width > 0 && frame.height > 0) {
    ctx.drawImage(frame, 0, 0)
    drawShotWatermark(ctx, frameW, frameH)
  }
  ctx.translate(frameW, 0)
  ctx.scale(unit, unit)
  ctx.fillStyle = '#152029'
  ctx.fillRect(0, 0, width + 1, 900)
  const maxWidth = width - 36
  for (let size = 18; size >= 1; size--) {
    const lines: {text: string; y: number; heading: boolean}[] = []
    const boldFont = 'bold ' + size + 'px sans-serif'
    const bodyFont = size + 'px sans-serif'
    const lineStep = size * 1.25
    const sectionGap = size * 0.6
    let y = 10
    let overflow = false
    for (let s = 0; s < sections.length && !overflow; s++) {
      const section = sections[s]
      y += sectionGap
      for (let i = 0; i < section.length; i++) {
        const heading = i === 0
        ctx.font = heading ? boldFont : bodyFont
        const parts = section[i].split(WORD_SPLIT_RE)
        let line = ''
        for (let p = 0; p < parts.length; p++) {
          const chunk = parts[p]
          if (line && ctx.measureText(line + chunk).width > maxWidth) {
            y += lineStep
            if (y > 886) { overflow = true; break }
            lines.push({ text: line, y, heading })
            line = ''
          }
          line += chunk
        }
        if (overflow) break
        y += lineStep
        if (y > 886) { overflow = true; break }
        lines.push({ text: line, y, heading })
      }
    }
    if (overflow) continue
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      ctx.font = line.heading ? boldFont : bodyFont
      ctx.fillStyle = line.heading ? '#85ded6' : '#f3f7f9'
      ctx.fillText(line.text, 18, line.y)
    }
    break
  }
  return output
}
