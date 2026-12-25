// Chrome draws on the graphics chip in a capture, also when the script forgot to ask for it (#1066).
//
// 80 of our scripts start Chrome without a graphics switch. The page is then drawn on the processor: 10 to 11 cores for each
// job on 24 December 2026, and fewer than 30 frames a second. nexus-capture.sh loads this file into every node process of the
// capture's command (NODE_OPTIONS), and it adds the switches when Playwright is about to start Chrome. The first start of each
// process says on stderr what it draws with:
//   browser draws with metal
//   browser draws on the processor, because the script asks for it
//
// A script that chose for itself keeps its choice: any --use-angle or --use-gl, or --disable-gpu, with which
// tests/ui/no-graphics.mjs plays a device that cannot draw. WebKit and Firefox are left alone, and so is a job that runs
// alone (`add --alone`), because its numbers are compared with older ones. Cost runs never come here (nexus-cost.sh).
//
// NEXUS_METAL=0 before the command turns it off for one job:  -- 'NEXUS_METAL=0 node tools/shots.mjs'
// A command that sets NODE_OPTIONS itself replaces this one, unless it writes NODE_OPTIONS="$NODE_OPTIONS ...".
//
// vite, tsx and npm load this file too, so it only listens: node tells a channel of every file that was required, and nothing
// is wrapped until that file is Playwright's.
import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const METAL = ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist']
const OWN = /^--(use-angle|use-gl|disable-gpu)(=|$)/
const LOADED = 'tracing:module.require:end'

const said = new Set()
function say(what) {
  if (!said.has(what)) process.stderr.write(`browser draws ${what}\n`)
  said.add(what)
}

function withMetal(options = {}) {
  const args = options.args ?? [], own = args.filter(arg => OWN.test(arg))
  if (own.length) {
    const processor = own.some(arg => arg === '--disable-gpu' || arg.includes('swiftshader'))
    say(processor ? 'on the processor, because the script asks for it' : own.includes('--use-angle=metal') ? 'with metal' : `as the script asks, ${own.join(' ')}`)
    return options
  }
  if (process.env.NEXUS_METAL === '0') { say('on the processor, because NEXUS_METAL=0 turns metal off'); return options }
  say('with metal')
  return { ...options, args: [...args, ...METAL.filter(arg => !args.includes(arg))] }
}

/** Whether the queue runs this job alone. Such a job never goes to another Mac, so its record is on this one. */
function alone() {
  const job = process.env.NEXUS_QUEUE_JOB
  if (!job) return false
  try { return !!JSON.parse(readFileSync(join(homedir(), 'mira-queue/running', `${job}.json`), 'utf8')).alone } catch { return false }
}

function loaded({ id, parentFilename, result }) {
  if (!/(^|\/)coreBundle(\.js)?$/.test(id) || !/[\\/]playwright-core[\\/]index\.js$/.test(parentFilename ?? '')) return
  unsubscribe(LOADED, loaded)
  const chromium = result?.inprocess?.playwright?.chromium
  if (!chromium || alone()) return
  const { launch, launchPersistentContext } = chromium
  chromium.launch = options => launch.call(chromium, withMetal(options))
  chromium.launchPersistentContext = (folder, options) => launchPersistentContext.call(chromium, folder, withMetal(options))
}
subscribe(LOADED, loaded)
