/**
 * Jet loop probe: holds full pull-back from level flight and reports how far round the jet gets.
 * Headless, deterministic (the same scenarios as tests/vehicles2/jetScenarios.ts). Reports, never
 * judges: the numbers move with the registry.
 *
 *   npx tsx tools/jet-loop-probe.ts            the loop table
 *   npx tsx tools/jet-loop-probe.ts --trace    plus a per-0.25 s trace of the cruise loop
 *   npx tsx tools/jet-loop-probe.ts --set jet.vectorPitch=8   try a registry value
 */
import '../src/world/terrain/settings'
import { initPhysics } from '../src/core/physics'
import { params } from '../shared/params'
import { jetNeutralThrottle } from '../src/vehicles/Jet'
import { holdPullBack, steadyFlightSpeed } from '../tests/vehicles2/jetScenarios'

await initPhysics()
const trace = process.argv.includes('--trace')
// --set id=value (repeatable): try a registry value without editing the code.
process.argv.forEach((a, i) => { if (a === '--set') { const [id, v] = process.argv[i + 1].split('='); if (!params.get(id)) throw new Error(`unknown ${id}`); params.set(id, Number(v)) } })
const cruise = steadyFlightSpeed(jetNeutralThrottle.value)
const full = steadyFlightSpeed(1)
const rows: [string, number, number][] = [
  ['Cruise speed, full throttle', cruise, 1],
  ['Cruise speed, neutral throttle', cruise, jetNeutralThrottle.value],
  ['Full-throttle speed, full throttle', full, 1],
  ['30 m/s, full throttle', 30, 1],
  ['15 m/s, full throttle', 15, 1],
  ['15 m/s, idle', 15, 0],
]
console.log('| Start | Speed (m/s) | Throttle | Flight path 360 deg (s) | Nose 360 deg (s) | Nose past vertical (s) | Most nose-ahead-of-path (deg) | Least speed (m/s) | Height change at 360 (m) |')
console.log('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |')
for (const [name, speed, throttle] of rows) {
  const r = holdPullBack(speed, throttle, 12, trace && name.startsWith(process.env.TRACE ?? 'Cruise speed, full'))
  const f = (n: number | null, d = 2) => n === null ? 'never' : n.toFixed(d)
  console.log(`| ${name} | ${speed.toFixed(1)} | ${throttle} | ${f(r.loopTime)} | ${f(r.noseLoop)} | ${f(r.pastVertical)} | ${r.maxAlpha.toFixed(0)} | ${r.minSpeed.toFixed(1)} | ${f(r.loopHeight, 0)} |`)
  if (r.trace.length) console.log(r.trace.join('\n'))
}
