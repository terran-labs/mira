// Judge a slide take with the game's wind on (the replay-matched stage): landing, stop, heading, slide.
import { readFileSync } from 'node:fs'
import { loadWorld } from '../cinema-scout/world'
import { makeStage } from './sim'
import { landAndSlide } from './goals'
const [file, crest, bearing] = process.argv.slice(2)
const f = JSON.parse(readFileSync(file, 'utf8')).fragment
const [cx, cz] = crest.split(',').map(Number)
const w = loadWorld({ kind: f.world.planet, seed: f.world.seed, params: f.world.params })
const goal = landAndSlide(w, { kind: 'omega', crest: { x: cx, z: cz }, heading: Number(bearing) * Math.PI / 180, runout: 45, halfWidth: 9, hot: { airtime: 0.5, tipUp: [0.57, 1], slideMetres: 10 } })
const st = await makeStage(w, cx, cz, 500)
const spec = { kind: 'omega' as const, start: f.start, axes: f.axes, input: f.input, duration: f.duration, settle: f.preroll - (f.lead ?? 0), wind: { epochMs: Date.UTC(2026, 11, 9) } }
console.log(JSON.stringify(goal.judge(st.run(spec), spec).notes))
