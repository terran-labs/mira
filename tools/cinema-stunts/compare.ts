// Compare a capture's per-frame trace (`--trace 0-N`: the player's body each frame) with the headless
// run of the same scene: how far the game's path drifts from the solver's prediction over the take.
//   npx tsx tools/cinema-stunts/compare.ts scene.json capture.log
import { readFileSync } from 'node:fs'
import { loadWorld } from '../cinema-scout/world'
import { makeStage } from './sim'
const [sceneFile, logFile] = process.argv.slice(2)
const sc = JSON.parse(readFileSync(sceneFile, 'utf8'))
const fps = sc.fps ?? 60
const game = new Map<number, [number, number, number]>()
for (const line of readFileSync(logFile, 'utf8').split('\n')) {
  const m = line.match(/trace frame (\d+) sub 0 .* body (-?[\d.]+) (-?[\d.]+) (-?[\d.]+)/)
  if (m) game.set(Number(m[1]), [Number(m[2]), Number(m[3]), Number(m[4])])
}
const params = Object.fromEntries(Object.entries(sc.world.params ?? {}).filter(([k]) => k.startsWith('world.'))) as Record<string, number>
const w = loadWorld({ kind: sc.world.planet, seed: sc.world.seed, params, channel: sc.channel === 'beta' ? 'beta' : 'production' })
// A player `place` cue at timeline 0 (choreo.ts) stands in for `start` when the scene has one.
const pl = sc.bots?.cues?.find((c: { bot?: unknown; place?: unknown }) => c.bot === 'player' && c.place)?.place
const start = pl ? { x: pl.at[0], z: pl.at[2], heading: (pl.heading ?? 0) * Math.PI / 180 } : sc.start
const stage = await makeStage(w, start.x, start.z, pl ? 3000 : 500)
const DEFAULT_EPOCH = Date.UTC(2026, 11, 9)
const windOpt = process.argv.includes('--wind') ? { wind: { epochMs: sc.epoch ? (typeof sc.epoch === 'number' ? sc.epoch : Date.parse(sc.epoch)) : DEFAULT_EPOCH } } : {}
const s = stage.run({ ...windOpt, kind: sc.playerChoice?.vehicleKind ?? sc.world.vehicle, start, ...(pl ? { startY: pl.at[1], place: { at: pl.at, headingDeg: pl.heading ?? 0, speed: pl.speed } } : {}), axes: sc.axes ?? [], input: sc.input ?? [], duration: sc.duration + (sc.lead ?? 0), settle: (sc.preroll ?? 1) - (sc.lead ?? 0), fps })
let worst = 0, worstT = 0
const rows: string[] = []
for (const [f, g] of [...game.entries()].sort((a, b) => a[0] - b[0])) {
  // Frame 0 is timeline `lead` (the timeline starts that long before the first recorded frame).
  const t = f / fps + (sc.lead ?? 0)
  // The body a frame shows is the last physics step at or before its time.
  let k = 0
  while (k + 1 < s.length && s[k + 1].t <= t - 0.02 + 1e-9) k++
  const h = s[k], d = Math.hypot(w.delta(h.x, g[0]), g[1] - h.y, w.delta(h.z, g[2]))  // across the wrap: the game wraps positions at the tile seam
  if (d > worst) { worst = d; worstT = t }
  if (f % 60 === 0 || f === Math.max(...game.keys())) rows.push(`t ${t.toFixed(2)}  game ${g.map(v => v.toFixed(2)).join(' ')}  headless ${h.x.toFixed(2)} ${h.y.toFixed(2)} ${h.z.toFixed(2)}  apart ${d.toFixed(2)} m`)
}
console.log(rows.join('\n'))
console.log(`${game.size} traced frames; largest gap ${worst.toFixed(2)} m at t ${worstT.toFixed(2)} s`)
