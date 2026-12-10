import { params } from "../../shared/params"
import { channel } from '../core/channel'
import { systemReportLines } from '../core/diagnosticSystem'
import { lateShaderWorkCount } from "../core/diagnosticShaders"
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
  const isBeta = currentChannel === 'beta'
  const allParams = params.all()
  const previewParts: string[] = []
  const overrideParts: string[] = []
  for (let i = 0; i < allParams.length; i++) {
    const entry = allParams[i]
    if (isBeta && entry.def.betaDefault !== undefined && entry.value === entry.def.betaDefault) {
      previewParts.push(entry.def.id + '=' + entry.value)
    }
    if (entry.value !== entry.def.default) {
      overrideParts.push(entry.def.id + '=' + entry.value)
    }
  }
  const previewText = previewParts.length > 0 ? previewParts.join(', ') : 'none'
  const overrideText = overrideParts.length > 0 ? overrideParts.join(', ') : 'none'
  return [
    ['Build', live?.build ? "Version: " + live.build : pick('Version'), (import.meta.env.DEV ? "dev" : currentChannel) + ' · ' + pick('Source commit').replace(COMMIT_HASH_RE, hash => hash.slice(0, 9)), at.toISOString(), at.toLocaleString(undefined, {timeZoneName:'short'})],
    ['Performance', pick('Graphics quality'), ...(live && live.fps > 0 ? ["Live FPS: " + live.fps.toFixed(1)] : []), p && p.frameMs > 0 ? Math.round(1000 / p.frameMs) + ' FPS · mean ' + p.frameMs.toFixed(1) + ' ms' : live && live.fps > 0 ? "Smoothed frame: " + (1000 / live.fps).toFixed(1) + " ms" : 'FPS unavailable',
      p ? 'p90 / p95: ' + p.p90Ms.toFixed(1) + ' / ' + p.p95Ms.toFixed(1) + ' ms' : 'Frame percentiles unavailable',
      (live ?? p) ? (live ?? p)!.drawCalls.toLocaleString() + ' draws · ' + (live ?? p)!.triangles.toLocaleString() + ' triangles' : 'Draw counts unavailable',
      p ? p.stalls + ' stalls / ' + p.frames + ' frames' : 'Stalls unavailable',
      'Live pipelines: ' + (snapshot?.pipelines?.live ?? 'unavailable'), "Post-reveal build calls: " + lateShaderWorkCount()],
    ['Renderer / device', pick('Renderer').split(';')[0], snapshot?.environment.adapter || pick('Adapter').split(';')[0], pick('Browser'), pick('OS').split(' (')[0],
      'Viewport ' + innerWidth + ' × ' + innerHeight + ' · DPR ' + devicePixelRatio,
      q ? 'Scale ' + (q.pixelRatio / devicePixelRatio).toFixed(2) + ' · shadows ' + q.shadows : 'Render settings unavailable',
      'Post setting ' + postStatus + ' · graph ' + (live?.postTier ?? 'unavailable') + ' · governor budget ' + (q?.post ?? 'unavailable')],
    ['World / player', ...world],
    ['Previews / diagnostics', "Beta previews: " + previewText, "Overrides: " + overrideText, fieldSwitchLine(), snapshot?.environment.deviceLost ? 'Graphics device lost' : 'No device loss recorded'],
  ]
}

/** Stamp a copy of the scene and append its diagnostics at the original scale. */
export function composeBugshot(frame: HTMLCanvasElement, sections: string[][]): HTMLCanvasElement {
  const output = document.createElement('canvas')
  const unit = frame.height / 900
  const width = 370
  output.width = frame.width + Math.ceil(width * unit)
  output.height = frame.height
  const ctx = output.getContext('2d')
  if (!ctx) throw new Error('Canvas unavailable')
  ctx.drawImage(frame, 0, 0)
  drawShotWatermark(ctx, frame.width, frame.height, 'left')
  ctx.translate(frame.width, 0)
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
