import type { WebGPURenderer } from 'three/webgpu'
import { systemReportLines, type DiagnosticRenderSize } from './diagnosticSystem'
import { shaderReportLines } from './diagnosticShaders'
import { startupReportLines } from './diagnostics'
import { groundReportLine } from './groundReport'
import { longFrames } from './longFrames'
import { vehicleShellReportLine } from './vehicleShellStatus'
import type { PerformanceSnapshot } from './performance'
import type { VehicleKind } from '../vehicles'

const KNOWN_BOT_KINDS = new Set(['buggy', 'buggy-classic', 'buggy-syn3h', 'jet', 'hovercraft', 'tank'])

/** Read existing session state synchronously so copying also works offline. */
export function diagnosticReport(snapshot: PerformanceSnapshot, vehicle: VehicleKind, bots: readonly string[], world: string, biome: string,
  network: string | undefined, transitions: readonly { from: number; to: number; by: string }[], music?: string, renderSize?: DiagnosticRenderSize): string {
  const levels = transitions.filter(change => change.by === 'governor')
    .map(change => `${change.from}>${change.to}`).join(', ')
  const counts = new Map<string, number>()
  for (let i = 0; i < bots.length; i++) {
    const kind = bots[i]
    const name = KNOWN_BOT_KINDS.has(kind) ? kind : 'other'
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  const fleet = [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([kind, n]) => kind + ' ' + n)
  const local = (time: number) => {
    if (!Number.isFinite(time)) return 'unavailable'
    const date = new Date(time)
    if (Number.isNaN(date.getTime())) return 'unavailable'
    try { return date.toLocaleString('sv-SE', { timeZoneName: 'shortOffset' }) }
    catch { return date.toISOString() }
  }
  return [
    'Mira diagnostics v2',
    `Reported ${local(Date.now())}; session started ${local(performance.timeOrigin)}`,
    ...systemReportLines(snapshot, renderSize),
    'Automatic transitions in recent level history: ' + (levels || 'none'),
    '', ...startupReportLines(), '', ...shaderReportLines(),
    '', `World: ${world}, biome ${biome}`, groundReportLine(), `Play: ${vehicle}, ${bots.length} bots${fleet.length ? ' (' + fleet.join(', ') + ')' : ''}`, vehicleShellReportLine(), ...longFrames.playReportLines(),
    '', network ?? 'Room connection: not joined, drops 0, rejoins 0, RTT unavailable',
    ...(music ? [music] : []),
  ].join('\n')
}

/** Read only when copying diagnostics. Keep resource names and call stacks out of shared reports. */
export function gpuResourceLine(info: WebGPURenderer['info']): string {
  const bytes = new Map<string, number>()
  for (const { type, size } of info.resources) bytes.set(type, (bytes.get(type) ?? 0) + size)
  const mib = (size: number) => (size / 1048576).toFixed(2) + ' MiB'
  const groups = [...bytes].filter(([, size]) => size > 0).sort((a, b) => b[1] - a[1])
  return ['GPU resources (estimated): ' + info.resources.size + ', ' + mib(info.memory.total),
    ...groups.map(([type, size]) => type + ' ' + mib(size))].join(', ')
}
