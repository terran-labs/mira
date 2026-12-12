import { readFileSync } from 'node:fs'
const { readScene } = await import(process.argv[2] + '/tools/lib/cinema-scene.mjs')
for (const f of process.argv.slice(3)) {
  try { const s = readScene(JSON.parse(readFileSync(f, 'utf8'))); console.log('ok', s.name, s.duration, 'lead', s.lead, 'preroll', s.preroll) }
  catch (e) { console.log('FAIL', f, e.message.split('\n').slice(0, 4).join(' | ')) }
}
