// The resting body position after the capture's 1 s preroll, headless, for a scene's start: compare with
// the capture's `--trace 0` line (player body x y z) to check the computed world against the rendered one.
import { readFileSync } from 'node:fs'
import { loadWorld } from '../cinema-scout/world'
import { makeStage } from './sim'
for (const file of process.argv.slice(2)) {
  const sc = JSON.parse(readFileSync(file, 'utf8'))
  const w = loadWorld({ kind: sc.world.planet, seed: sc.world.seed, params: Object.fromEntries(Object.entries(sc.world.params ?? {}).filter(([k]) => k.startsWith('world.'))) as Record<string, number> })
  const st = await makeStage(w, sc.start.x, sc.start.z, 200)
  const s = st.run({ kind: sc.playerChoice.vehicleKind, start: sc.start, axes: [], duration: 0.04, settle: sc.preroll ?? 1 })
  const p = s[0]
  console.log(`${sc.name}: headless body ${p.x.toFixed(3)} ${p.y.toFixed(3)} ${p.z.toFixed(3)} (ground ${w.ground(sc.start.x, sc.start.z).toFixed(3)}, liquid ${w.liquid(sc.start.x, sc.start.z).toFixed(3)})`)
}
