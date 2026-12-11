// The hovercraft take under the solver's perturbations: kelp and bed clearance, depth and ends per trial.
import { readFileSync } from 'node:fs'
import { loadWorld } from '../cinema-scout/world'
import { makeStage, type RunSpec } from './sim'
import { perturb } from './solve'
import { check } from './hover-route'
const t = JSON.parse(readFileSync(process.argv[2], 'utf8')), f = t.fragment, trials = Number(process.argv[3] ?? 20)
const w = loadWorld({ kind: f.world.planet, seed: f.world.seed, params: f.world.params })
const st = await makeStage(w, -237.9, 325.5, 400)
const spaceAt = f.input[0].at, spec: RunSpec = { kind: 'hovercraft', start: f.start, axes: f.axes, input: f.input, duration: f.duration + f.lead + 0.5, settle: f.preroll - f.lead }
const o = { spaceAt, sink: 2, depth: 2.5, kelpClear: 4, hullHalf: 1.3, lead: f.lead, films: [8.5, f.duration] }
const base = st.run(spec)
const settled = base.filter(x => x.t > spaceAt + 3).map(x => Math.hypot(x.vx, x.vz))
console.log('nominal settled speed', Math.min(...settled).toFixed(1), Math.max(...settled).toFixed(1))
let n = 7; const r = () => ((n = (n * 16807) % 2147483647) / 2147483647)
const rows = Array.from({ length: trials }, () => check(w, st.run(perturb(spec, r)), o))
const range = (k: (c: ReturnType<typeof check>) => number) => { const v = rows.map(k); return [Math.min(...v).toFixed(2), Math.max(...v).toFixed(2)].join(' to ') }
console.log('kelp clearance', range(c => c.minKelpClearance), '| bed', range(c => c.minBedClearance), '| depth error', range(c => c.maxDepthError))
console.log('end 8.5 depth below surface', range(c => c.ends[0].depthBelowSurface), '| end 14', range(c => c.ends[1].depthBelowSurface), '| end 14 x', range(c => c.ends[1].x), 'z', range(c => c.ends[1].z))
console.log('fronds', range(c => c.minFrondClearance), '| least depth after dive', range(c => c.minDepthBelowSurfaceAfterDive))
console.log('kelp >= 4 in', rows.filter(c => c.minKelpClearance >= 4).length, 'of', trials, '; >= 3 in', rows.filter(c => c.minKelpClearance >= 3).length)
