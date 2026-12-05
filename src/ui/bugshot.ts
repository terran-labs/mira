import { params } from "../../shared/params"
import { channel } from '../core/channel'
import { systemReportLines } from '../core/diagnosticSystem'
import { lateShaderWorkCount } from "../core/diagnosticShaders"
import { fieldSwitchLine } from '../core/fieldSwitches'
import type { PerformanceSnapshot } from '../core/performance'

export function bugshotSections(snapshot: PerformanceSnapshot | null, world: string[], at: Date, live?: { fps: number; drawCalls: number; triangles: number; build?: string }) {
  const system = systemReportLines(snapshot)
  const pick = (name: string) => system.find(line => line.startsWith(name + ':')) ?? name + ': unavailable'
  const p = snapshot?.history.at(-1), q = snapshot?.quality
  const previews = params.all().filter(p => channel() === "beta" && p.def.betaDefault !== undefined && p.value === p.def.betaDefault)
  const overrides = params.all().filter(p => p.value !== p.def.default)
  const settings = (values: typeof overrides) => values.map(p => p.def.id + "=" + p.value).join(", ") || "none"
  return [
    ['Build', live?.build ? "Version: " + live.build : pick('Version'), (import.meta.env.DEV ? "dev" : channel()) + ' · ' + pick('Source commit').replace(/[0-9a-f]{40,64}$/i, hash => hash.slice(0, 9)), at.toISOString(), at.toLocaleString(undefined, {timeZoneName:'short'})],
    ['Performance', pick('Graphics quality'), ...(live && live.fps > 0 ? ["Live FPS: " + live.fps.toFixed(1)] : []), p && p.frameMs > 0 ? Math.round(1000 / p.frameMs) + ' FPS · mean ' + p.frameMs.toFixed(1) + ' ms' : live && live.fps > 0 ? "Smoothed frame: " + (1000 / live.fps).toFixed(1) + " ms" : 'FPS unavailable',
      p ? 'p90 / p95: ' + p.p90Ms.toFixed(1) + ' / ' + p.p95Ms.toFixed(1) + ' ms' : 'Frame percentiles unavailable',
      (live ?? p) ? (live ?? p)!.drawCalls.toLocaleString() + ' draws · ' + (live ?? p)!.triangles.toLocaleString() + ' triangles' : 'Draw counts unavailable',
      p ? p.stalls + ' stalls / ' + p.frames + ' frames' : 'Stalls unavailable',
      'Live pipelines: ' + (snapshot?.pipelines?.live ?? 'unavailable'), "Post-reveal build calls: " + lateShaderWorkCount()],
    ['Renderer / device', pick('Renderer').split(';')[0], snapshot?.environment.adapter || pick('Adapter').split(';')[0], pick('Browser'), pick('OS').split(' (')[0],
      'Viewport ' + innerWidth + ' × ' + innerHeight + ' · DPR ' + devicePixelRatio,
      q ? 'Scale ' + (q.pixelRatio / devicePixelRatio).toFixed(2) + ' · post ' + q.post + ' · shadows ' + q.shadows : 'Render settings unavailable'],
    ['World / player', ...world],
    ['Previews / diagnostics', "Beta previews: " + settings(previews), "Overrides: " + settings(overrides), fieldSwitchLine(), snapshot?.environment.deviceLost ? 'Graphics device lost' : 'No device loss recorded'],
  ]
}

/** Append a column so every pixel of the original scene survives capture. */
export function composeBugshot(frame: HTMLCanvasElement, sections: string[][]): HTMLCanvasElement {
  const output = document.createElement('canvas')
  const unit = frame.height / 900
  const width = 370
  output.width = frame.width + Math.ceil(width * unit)
  output.height = frame.height
  const ctx = output.getContext('2d')
  if (!ctx) throw new Error('Canvas unavailable')
  ctx.drawImage(frame, 0, 0)
  ctx.translate(frame.width, 0)
  ctx.scale(unit, unit)
  ctx.fillStyle = '#152029'
  ctx.fillRect(0, 0, width + 1, 900)
  for (let size = 18; size >= 1; size--) {
    const lines: {text: string; y: number; heading: boolean}[] = []
    let y = 10
    for (const section of sections) {
      y += size * 0.6
      section.forEach((entry, i) => {
        ctx.font = (i ? '' : 'bold ') + size + 'px sans-serif'
        let line = ''
        for (const char of entry.split(/(?<=\s)/)) {
          if (line && ctx.measureText(line + char).width > width - 36) {
            lines.push({text:line, y:y += size * 1.25, heading:!i})
            line = ''
          }
          line += char
        }
        lines.push({text:line, y:y += size * 1.25, heading:!i})
      })
    }
    if (y > 886) continue
    for (const line of lines) {
      ctx.font = (line.heading ? 'bold ' : '') + size + 'px sans-serif'
      ctx.fillStyle = line.heading ? '#85ded6' : '#f3f7f9'
      ctx.fillText(line.text, 18, line.y)
    }
    break
  }
  return output
}
