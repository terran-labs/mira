// Shot lists for the animals and the open ice (#863, #892, #1019), on the shared stage.
//
//   cd <the worktree to film> && tools/heavy.sh node <this file> <out> [list,list] [--only=text]
//
// Lists: ice, pod, leads, drive, sky, sea, volcanic, ares, badlands, desert, mire, big, obsidian, wings. Each opens the worlds it needs, side by side, so a run takes about as long
// as its longest world. It starts and stops its own server for the folder it is run from, on a free
// port, with no room server. Every take is checked by the stage; a refused one fails the run.
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { CHROME_ARGS, openWorld, stageFor } from './creature-stage.mjs'

const [out = '/tmp/creature-shots', which = 'ice,leads', ...flags] = process.argv.slice(2)
const only = flags.find(f => f.startsWith('--only='))?.slice(7)
const DESKTOP = { width: 1280, height: 720 }, PHONE = { width: 390, height: 844 }
const SEED = { ice: 373048, alpine: 4, archipelago: 373048 }, REVIEW_SEED = 373048
const ICE = ['/src/world/creatures/iceFauna/index.ts', 'activeIceFauna']

/** The middle of the longest unbroken run of an act, by any animal whose name starts with `who`. */
function momentOf(rows, who, act, { dry = true } = {}) {
  const byName = new Map()
  for (const r of rows) if (r.name.startsWith(who)) byName.set(r.name, [...(byName.get(r.name) ?? []), r])
  let best = null
  for (const own of byName.values()) for (let i = 0; i < own.length; i++) {
    if (own[i].act !== act || (dry && own[i].wet)) continue
    let j = i
    while (own[j + 1]?.act === act && !(dry && own[j + 1].wet)) j++
    if (!best || j - i > best.run) best = { run: j - i, ...own[(i + j) >> 1] }
    i = j
  }
  return best && { subject: best.name, clock: best.t, from: best.at, act, run: best.run }
}

/** The other animals of the same group that are within `reach` metres at that moment, nearest first. */
function beside(rows, moment, prefix, reach) {
  return rows.filter(r => r.t === moment.clock && r.name !== moment.subject && r.name.startsWith(prefix))
    .map(r => [Math.hypot(r.at[0] - moment.from[0], r.at[2] - moment.from[2]), r.name])
    .filter(([d]) => d < reach).sort((a, b) => a[0] - b[0]).map(([, name]) => name)
}

/** Film a list of takes; one that throws is recorded as refused and the rest go on. */
async function roll(film, prefix, takes) {
  for (const { need, ...take } of takes) {
    const file = `${prefix}${take.file}`
    if (only && !file.includes(only)) continue
    if (need === null) {
      film.takes.push({ file, shows: take.shows, refused: ['no such moment in the scan'], warn: [], seen: [] })
      console.log('REFUSED', file, 'no such moment in the scan')
      continue
    }
    try { await film.take({ ...need, ...take, file }) } catch (e) {
      film.takes.push({ file, shows: take.shows, refused: [e.message.split('\n')[0]], warn: [], seen: [] })
      console.log('REFUSED', file, e.message.split('\n')[0])
    }
  }
}

/** Every named animal on Glacial over a stretch of the clock, and any found standing in open water. */
async function scanIce(film, page, folder, span = 1800) {
  const names = await page.evaluate(async ([module, name]) => (await import(module))[name]()?.animals().map(a => a.name) ?? [], ICE)
  if (!names.length) throw new Error('the Glacial family is not mounted on this build')
  const rows = await film.scan({ names, from: await film.now(), span, step: .5, family: ICE })
  const acts = {}, wet = {}
  for (const r of rows) {
    const kind = r.name.replace(/ [\d.]+$/, '')
    ;(acts[kind] ??= {})[r.act] = (acts[kind][r.act] ?? 0) + 1
    if (r.wet && !['enter', 'swim', 'porpoise', 'exit'].includes(r.act)) wet[`${r.name} (${r.act})`] = (wet[`${r.name} (${r.act})`] ?? 0) + 1
  }
  await writeFile(join(folder, 'scan.json'), JSON.stringify({ names, rows: rows.length, acts, standingInOpenWater: wet }, null, 1))
  console.log('SCAN', rows.length, JSON.stringify(acts), 'in open water:', JSON.stringify(wet))
  return rows
}

const LISTS = {
  async ice(browser, base, folder, size, tag) {
    const page = await openWorld(browser, { base, planet: 'ice', seed: SEED.ice, ...size })
    const film = await stageFor(page, folder)
    const rows = await scanIce(film, page, folder)
    const at = (who, act) => momentOf(rows, who, act)
    const file = at('Penguin', 'file'), brow = at('Penguin', 'dither'), mill = at('Penguin', 'mill'), play = at('Arctic fox', 'play')
    const lounge = at('Weddell seal', 'lounge')
    const mates = (m, n, reach = 6) => m ? beside(rows, m, m.subject.replace(/\d+$/, ''), reach).slice(0, n) : []
    const swims = act => momentOf(rows, 'Lead penguin', act, { dry: false }), queue = swims('queue'), leaps = swims('porpoise')
    const phone = size === PHONE
    await roll(film, tag, phone ? [
      { file: 'penguins-milling.jpg', need: mill, shows: 'the group at home, as a phone sees it', offset: [5, 1.3, 2.5], aim: .1, fov: 55 },
      { file: 'seal-lounging.jpg', need: lounge, shows: 'a Weddell seal on the ice', offset: [2.5, 1.2, 4], aim: .1, fov: 55 },
      { file: 'foxes-playing.jpg', need: play, also: mates(play, 1, 8), shows: 'both foxes at their game', offset: [3, 1.4, 4], fov: 60, minPixels: 40 },
      { file: 'penguins-queuing.jpg', need: queue, also: mates(queue, 1), shows: 'the queue at the edge of a lead', offset: [3.5, 1.4, 4], aim: .1, fov: 60, minPixels: 40, park: 0 },
    ] : [
      { file: 'penguins-in-file.jpg', need: file, also: mates(file, 2), shows: 'a file walking to the slope, from ahead and to the side', offset: [4.5, .9, 4], aim: .1 },
      { file: 'penguins-in-file-far.jpg', need: file, shows: 'the same file as a player first sees it', offset: [-6, 3, 38], fov: 40, minPixels: 10 },
      { file: 'penguins-at-the-brow.jpg', need: brow, also: mates(brow, 2), shows: 'peering over the edge, nobody first', offset: [5, 1.6, 2.5], aim: .1 },
      { file: 'penguin-sliding.jpg', need: at('Penguin', 'slide'), shows: 'on its belly down the slope', offset: [2.4, .8, 2.6] },
      { file: 'penguins-milling.jpg', need: mill, also: mates(mill, 2), shows: 'the group at home', offset: [5, 1.4, 3], aim: .1 },
      { file: 'penguin-close.jpg', need: mill, shows: 'the near level, face and neck', offset: [1.25, .25, .55], aim: .1, minPixels: 200 },
      { file: 'penguins-greeting.jpg', need: mill, shows: 'a vehicle stopped nearby: they look, one greets', offset: [3.4, 1, 1.6], aim: .1, park: 6, lead: 6 },
      { file: 'penguins-queuing.jpg', need: queue, also: mates(queue, 2), shows: 'the queue at the edge of a lead, nobody first', offset: [2.5, 1.3, 4.5], aim: .1, park: 0 },
      { file: 'penguin-going-in.jpg', need: swims('enter'), shows: 'leaning over and in', offset: [.5, .6, 3], park: 0 },
      { file: 'penguins-porpoising.jpg', need: leaps, shows: 'the low leap across the lead', offset: [1, .5, 4], side: 'air', minPixels: 50, park: 0 },
      { file: 'penguins-crossing.jpg', need: leaps, also: mates(leaps, 1, 14), shows: 'the party strung out across the water', offset: [4, 2.4, 9], fov: 55, side: 'air', minPixels: 20, park: 0 },
      { file: 'penguin-swimming.jpg', need: swims('swim'), shows: 'how it sits in the water, from the surface', offset: [.6, .5, 2.6], side: 'air', park: 0 },
      { file: 'penguin-hopping-out.jpg', need: swims('exit'), shows: 'up onto the far ice', offset: [1.5, .6, 3], park: 0 },
      { file: 'seal-lounging.jpg', need: lounge, shows: 'at rest, whole body', offset: [2, 1.1, 4.2], minPixels: 110 },
      { file: 'seal-close.jpg', need: lounge, shows: 'the near level, face', offset: [2.9, .45, 1.1], minPixels: 200 },
      { file: 'seal-yawning.jpg', need: at('Weddell seal', 'yawn'), shows: 'a yawn', offset: [3, .7, 1.4], minPixels: 150 },
      { file: 'seal-rolling.jpg', need: at('Weddell seal', 'roll'), shows: 'over onto its back', offset: [1.5, 1.4, 3.6], minPixels: 150 },
      { file: 'seal-hitching.jpg', need: at('Weddell seal', 'hitch'), shows: 'humping along the ice to its other spot', offset: [2, 1, 4], minPixels: 150 },
      { file: 'fox-trailing.jpg', need: at('Arctic fox', 'trail'), shows: 'following the penguins home at a polite distance', offset: [2, .7, 2.4] },
      { file: 'foxes-playing.jpg', need: play, also: mates(play, 1, 8), shows: 'both foxes at their game', offset: [2, 1.2, 4.5], minPixels: 40 },
      { file: 'fox-leaping.jpg', need: at('Arctic fox', 'leap'), shows: 'a pounce into the snow', offset: [.8, .7, 3], minPixels: 50 },
      { file: 'fox-close.jpg', need: at('Arctic fox', 'rest'), shows: 'the near level, coat and face', offset: [1.3, .35, .7], minPixels: 150 },
    ])
    return film
  },

  /** The narwhals (#1019), at the lead width players get; wider only when that world has no home for a pod, and it says so. */
  async pod(browser, base, folder, size, tag) {
    const page = await openWorld(browser, { base, planet: 'ice', seed: SEED.ice, ...size })
    const film = await stageFor(page, folder)
    let rows = await scanIce(film, page, folder), width = 'as shipped'
    const whale = act => momentOf(rows, 'Narwhal', act, { dry: false })
    if (!whale('travel')) {
      width = 45
      await page.evaluate(w => window.mira.params.set('sea.leads.width', w), width)
      await page.waitForTimeout(4000)
      rows = await scanIce(film, page, folder)
    }
    await writeFile(join(folder, `${tag}pod.json`), JSON.stringify({ leadWidth: width }))
    console.log('POD lead width', width)
    const travel = whale('travel'), rest = whale('rest'), tusk = whale('tusk') ?? null, others = (m, n) => m ? beside(rows, m, 'Narwhal', 25).slice(0, n) : []
    await roll(film, tag, [
      { file: 'narwhal-breathing.jpg', need: whale('breathe'), shows: 'surfacing tusk first, from the bank', offset: [6, 1.6, 8], side: 'air', park: 0 },
      { file: 'narwhals-resting.jpg', need: rest, also: others(rest, size === PHONE ? 0 : 2), shows: 'the circle, tusks up out of the water', offset: [10, 2.5, 6], side: 'air', fov: 55, minPixels: 40, park: 0 },
      { file: 'narwhals-tusking.jpg', need: tusk, also: others(tusk, size === PHONE ? 0 : 1), shows: 'two tusks slowly crossing: the greeting', offset: [5, 1.2, 4], side: 'air', fov: 55, park: 0 },
      { file: 'narwhals-passing.jpg', need: travel, also: others(travel, 1), shows: 'under water, as a diving player sees them', offset: [8, -.8, 5], side: 'water', fov: 60, minPixels: 45, park: 0 },
      { file: 'narwhals-from-above.jpg', need: travel, also: others(travel, 1), shows: 'the mottled backs between the ice edges', offset: [-1, 16, 1], side: 'air', fov: 60, minPixels: 40, park: 0 },
    ])
    return film
  },

  async leads(browser, base, folder, size, tag) {
    const page = await openWorld(browser, { base, planet: 'ice', seed: SEED.ice, ...size })
    const film = await stageFor(page, folder)
    const lead = await widestLead(page)
    await writeFile(join(folder, `${tag}lead.json`), JSON.stringify(lead, null, 1))
    // Metres across the lead from its middle, positive to the far side, and metres above the sea.
    const p = (across, up) => [lead.x + lead.nx * across, lead.sea + up, lead.z + lead.nz * across]
    const R = lead.r, S = lead.shelf, fov = size === PHONE ? 62 : 50
    // Metres along the crack from its first end toward its other one.
    const [e0, e1] = lead.ends, gap = Math.hypot(e1[0] - e0[0], e1[1] - e0[1]) || 1
    const along = (d, up) => [e0[0] + (e1[0] - e0[0]) / gap * d, lead.sea + up, e0[1] + (e1[1] - e0[1]) / gap * d]
    console.log(`LEAD ${tag}${lead.kind}, ${lead.length.toFixed(0)} m long, ${(lead.r * 2).toFixed(0)} m wide; the world has ${JSON.stringify(lead.world)}`)
    // The far view needs solid ice under it, clear of every other lead.
    const clear = await page.evaluate(async ({ from, nx, nz }) => {
      const { seaLeadEdgeAt } = await import('/src/world/terrain/seaIce.ts')
      for (let d = 0; d <= 300; d += 60) if (seaLeadEdgeAt(from[0] - nx * d, from[2] - nz * d) > 60) return d
      return null
    }, { from: p(-(R + 120), 0), nx: lead.nx, nz: lead.nz })
    await roll(film, tag, [
      { file: 'lead-from-the-ice.jpg', shows: 'the near edge, the shelf and the water, as a driver stops at it', eye: p(-(R + 6), 1.7), look: p(R * .3, -.4), side: 'air', fov },
      { file: 'lead-from-the-water.jpg', shows: 'afloat in the lead, the far ice ahead', eye: p(-(R - S - 4), .5), look: p(R, .3), side: 'air', fov, park: 0 },
      { file: 'lead-from-under.jpg', shows: 'under water on the shelf, up through the surface to the near edge', eye: p(-(R - S * 1.2), -1.7), look: p(-(R - 1), .6), side: 'water', fov: 65, park: 0 },
      { file: 'lead-shelf-from-above.jpg', shows: 'the ramp a vehicle drives out on', eye: p(-(R + 3), 6), look: p(-(R - S * .6), 0), side: 'air', fov },
      { file: 'lead-from-high.jpg', shows: 'the crack across the ice', eye: p(-(R * 2.2), 60), look: p(0, 0), side: 'air', fov: 60 },
      { file: 'crack-end-to-end.jpg', shows: 'the whole crack from beyond one end, as a flying player meets it', eye: along(-90, 70), look: along(Math.min(260, lead.length * .5), 0), side: 'air', fov: 60 },
      { file: 'crack-driving-at-it.jpg', shows: 'the crack ahead from a fast vehicle, 150 m out', eye: p(-(R + 150), 4), look: p(0, 0), side: 'air', fov: 60 },
      { file: 'crack-driving-at-it-80.jpg', shows: 'the same, 80 m out', eye: p(-(R + 80), 3), look: p(0, 0), side: 'air', fov: 60 },
      { file: 'crack-driving-at-it-40.jpg', shows: 'the same, 40 m out', eye: p(-(R + 40), 3), look: p(0, 0), side: 'air', fov: 60 },
      { file: 'open-ice.jpg', need: clear === null ? null : {}, shows: 'unbroken ice away from any lead', eye: p(-(R + 120 + (clear ?? 0)), 1.5), look: p(-(R + 160 + (clear ?? 0)), .6), side: 'air', fov },
    ])
    // The same lead on the map, with the car 120 m from it.
    if (!only || 'minimap'.includes(only)) {
      await page.evaluate(([x, , z]) => {
        const m = window.mira
        m.player.teleport({ x, y: m.terrain.heightAt(x, z) + 1.2, z }, 0)
        document.querySelector('.shell-minimap').style.visibility = 'visible'
      }, p(-(R + 120), 0))
      await page.waitForTimeout(4000)
      await page.locator('.shell-minimap').first().screenshot({ path: join(folder, `${tag}minimap.png`), timeout: 15000 })
        .then(() => console.log('TAKEN', `${tag}minimap.png`), e => console.log('REFUSED', `${tag}minimap.png`, e.message.split('\n')[0]))
    }
    return film
  },

  /** One real drive across a lead with the throttle held: in, across, and out up the far shelf. */
  async drive(browser, base, folder) {
    const page = await openWorld(browser, { base, planet: 'ice', seed: SEED.ice, ...DESKTOP, query: '&vehicle=buggy' })
    const lead = await widestLead(page), start = lead.r + 25
    await page.evaluate(({ lead, start }) => {
      const m = window.mira, x = lead.x - lead.nx * start, z = lead.z - lead.nz * start
      m.player.teleport({ x, y: m.terrain.heightAt(x, z) + 1.2, z }, Math.atan2(-lead.nx, -lead.nz))
      window.leadTrace = []
      // The lead's middle may lie past the world's seam: measure from the image nearest the car.
      const size = m.terrain.size, near = d => d - size * Math.round(d / size)
      window.leadProbe = m.game.add({ postPhysics() {
        const p = m.player.body.translation(), v = m.player.body.linvel()
        window.leadTrace.push({ across: +(near(p.x - lead.x) * lead.nx + near(p.z - lead.z) * lead.nz).toFixed(2), up: +(p.y - lead.sea).toFixed(2),
          speed: +Math.hypot(v.x, v.z).toFixed(2), wet: m.terrain.liquidKindAt(p.x, p.z) === 'water' })
      } })
    }, { lead, start })
    await page.waitForTimeout(1500)
    // The game drops a held key when a screenshot blurs the page, so the throttle is sent again and again.
    const shots = [[-lead.r + 2, 'drive-1-going-in.jpg'], [0, 'drive-2-afloat.jpg'], [lead.r - lead.shelf * .6, 'drive-3-climbing-out.jpg'], [lead.r + 8, 'drive-4-out.jpg']]
    const until = Date.now() + 75000
    await page.keyboard.down('KeyW')
    let last = null
    while (shots.length && Date.now() < until) {
      await page.waitForTimeout(100)
      last = await page.evaluate(() => window.leadTrace.at(-1))
      if (last.across < shots[0][0]) { await page.keyboard.down('KeyW'); continue }
      await writeFile(join(folder, shots.shift()[1]), await page.screenshot({ type: 'jpeg', quality: 90 }))
      await page.keyboard.up('KeyW'); await page.keyboard.down('KeyW')
    }
    await page.keyboard.up('KeyW')
    const trace = await page.evaluate(() => { window.mira.game.remove(window.leadProbe); return window.leadTrace })
    const wet = trace.filter(r => r.wet), done = !shots.length && !last.wet && trace[0].across < -lead.r && wet.length > 0
    await writeFile(join(folder, 'drive.json'), JSON.stringify({ lead, out: done, ticks: trace.length, wetTicks: wet.length, deepest: Math.min(...trace.map(r => r.up)), trace }))
    console.log(`DRIVE ${done ? 'out the far side' : 'did NOT get out'}: ${trace.length} ticks, ${wet.length} in water, stopped at ${last?.across} m of ${lead.r}`)
    return { finish: async () => {
      if (!done) throw new Error(`the buggy did not cross: ${last?.across} m from the middle, edge at ${lead.r}`)
      if (page.faults.length) throw new Error(`page faults: ${page.faults[0]}`)
    } }
  },

  /** The Tropic lagoon. Needs a build that carries feat/863-sea-life. */
  async sea(browser, base, folder, size, tag) {
    const page = await openWorld(browser, { base, planet: 'archipelago', seed: SEED.archipelago, ...size })
    const film = await stageFor(page, folder)
    const m = await lagoonMoments(page), T = m.turtle, O = m.octopus, phone = size === PHONE
    await writeFile(join(folder, `${tag}moments.json`), JSON.stringify(m, null, 1))
    console.log(`SEA ${tag}${JSON.stringify(m.counts)}, best leap ${m.leap?.height.toFixed(1)} m high and ${m.leap?.seconds.toFixed(1)} s clear of the water`)
    // A turtle lies on a shelf or sleeps afloat as its round allows: a world without one of them is not a fault.
    const ifAny = take => take.need ? [take] : (console.log('NOT ON THIS WORLD', take.file), [])
    const eel = m.eels, puffer = m.puffer, at = ([x, y, z], dx, dy, dz) => [x + dx, y + dy, z + dz]
    const eels = { mesh: 'Garden eels level', at: 'eelAt', need: 6, reach: 5 }
    const school = s => ({ mesh: `Reef school ${s} level`, at: 'fishAt', need: 8 })
    const side = { file: 'dolphins-side.jpg', need: m.cruise, also: m.mates.slice(0, 2), shows: 'the pod under way, fins and backs breaking the surface', offset: [1.5, 3.4, 8], side: 'air', fov: 48, minPixels: 60 }
    const glide = { file: 'turtle-gliding.jpg', need: T.glide, shows: 'fore flippers in a stroke, shell pattern readable', offset: [1.1, .35, 1.6], side: 'water', minPixels: 200 }
    const walk = { file: 'octopus-out.jpg', need: O?.out ?? null, shows: 'walking the bed in rust red, arms spread, on the sand and not under it', offset: [.9, .5, .8], side: 'water', fov: 44, minPixels: 120 }
    const colony = { file: 'eels-side.jpg', need: eel && { clock: m.day + 30 }, shows: 'the colony standing out of the sand, all facing one way', eye: eel && at(eel, 3.2, .5, 2.2), look: eel && at(eel, 0, .2, 0), side: 'water', fov: 40, shoal: eels }
    const beside = s => ({ file: `school-${s}-side.jpg`, need: m.schools[s] ?? null, shows: `school of species ${s} at its own height: a loose school, near the bed`, offset: [2.6, .3, 1.8], side: 'water', fov: 52, shoal: school(s) })
    if (phone) await roll(film, tag, [
      { ...side, fov: 60, also: m.mates.slice(0, 1), minPixels: 40 }, { ...glide, fov: 60, minPixels: 120 }, { ...walk, fov: 60, minPixels: 80 }, { ...colony, fov: 60 }, { ...beside(0), fov: 65 },
    ])
    else await roll(film, tag, [
      side,
      { file: 'dolphins-under-water.jpg', need: m.cruise, also: m.mates.slice(0, 1), shows: 'from below and behind, tails at different points of the stroke', offset: [-4.5, -1.6, 2.5], side: 'water', fov: 52 },
      { file: 'dolphin-close.jpg', need: m.cruise, shows: 'the near level: skin, eye, beak, flipper', offset: [.5, .05, -2.4], side: 'water', fov: 40, minPixels: 400 },
      { file: 'dolphin-leap-rising.jpg', need: m.leap?.rise ?? null, shows: 'leaving the water nose first, a splash where it came out', offset: [.5, .9, 6.5], side: 'air', fov: 44 },
      { file: 'dolphin-leap-top.jpg', need: m.leap?.top ?? null, shows: 'the top of the arc, clear of the water, in mid spin', offset: [.5, .9, 6.5], side: 'air', fov: 44, clear: true },
      { file: 'dolphin-leap-falling.jpg', need: m.leap?.fall ?? null, shows: 'going back in, nose first', offset: [.5, .9, 6.5], side: 'air', fov: 44 },
      { file: 'dolphin-spyhop.jpg', need: m.hop, shows: 'standing on its tail with its head out, looking round', offset: [3.2, .7, 2.2], side: 'air' },
      { file: 'dolphins-passing-seaweed.jpg', need: m.pass ?? null, shows: 'a green strand crossing from one flipper to the next', offset: [1.2, -.3, -2.8], side: 'water', fov: 50 },
      { file: 'dolphins-far.jpg', need: m.cruise, also: m.mates.slice(0, 2), shows: 'the pod at the far level, as a flying player meets it', offset: [10, 30, 50], side: 'air', fov: 40, minPixels: 10 },
      { file: 'dolphins-dusk.jpg', need: m.cruise, also: m.mates.slice(0, 1), shows: 'the pod at dusk', offset: [1.5, 1.2, 7], side: 'air', fov: 46, hour: 18 },
      { file: 'dolphins-night.jpg', need: m.cruise, shows: 'at night: visible, and not glowing', offset: [1.5, 1.2, 7], side: 'air', fov: 46, hour: .5 },
      glide,
      { file: 'turtle-breathing.jpg', need: T.breath, shows: 'at the surface, head out of the water', offset: [1.5, .42, 1.6], side: 'air', minPixels: 200 },
      { file: 'turtle-middle.jpg', need: T.glide, shows: 'the middle level from fifteen metres: the same animal', offset: [.2, 1.2, 14], fov: 40, minPixels: 30 },
      ...ifAny({ file: 'turtle-on-the-shelf.jpg', need: T.shelf, shows: 'asleep on the sand: belly on the bed, neither sunk in nor floating over it', offset: [1.3, .35, 1.5], side: 'water', minPixels: 200 }),
      ...ifAny({ file: 'turtle-afloat.jpg', need: T.afloat, shows: 'asleep at the surface, shell awash', offset: [1.3, .5, 1.5], side: 'air', minPixels: 200 }),
      ...ifAny({ file: 'turtle-afloat-below.jpg', need: T.afloat, shows: 'the same from below, against the bright surface', offset: [.4, -1.2, 2.4], side: 'water' }),
      { file: 'octopus-in-its-den.jpg', need: O?.den ?? null, shows: 'folded into its ring of cobbles, the colour of the sand', offset: [1.5, .6, 1.1], side: 'water', fov: 36 },
      { file: 'octopus-leaving.jpg', need: O?.leaving ?? null, shows: 'just out of the den, colour part way between sand and rust', offset: [1, .45, .9], side: 'water', fov: 44 },
      walk,
      colony,
      { file: 'eels-close.jpg', need: eel && { clock: m.day + 50 }, shows: 'faces and spots, from eel height', eye: eel && at(eel, 1.1, .35, .8), look: eel && at(eel, 0, .2, 0), side: 'water', fov: 48, shoal: { ...eels, need: 3 } },
      { file: 'puffer-circle.jpg', need: puffer && { subject: 'Pufferfish 0', clock: m.day + 30, from: puffer }, shows: 'the sand circle from above, lying along the slope of the bed, the fish on a spoke', eye: puffer && at(puffer, .5, 2.6, .5), look: puffer, side: 'water', fov: 50, minPixels: 20 },
      { file: 'puffer-close.jpg', need: puffer && { subject: 'Pufferfish 0', clock: m.day + 36, from: puffer }, shows: 'nose down on the sand, never puffed up', offset: [.5, .2, .45], side: 'water', fov: 40, minPixels: 80 },
      ...[0, 1, 2].flatMap(s => [beside(s), { ...beside(s), file: `school-${s}-above.jpg`, shows: `species ${s} from above: the shape of the school and the turn passing through it`, offset: [.5, 4, .5] }]),
    ])
    return film
  },

  async sky(browser, base, folder, size, tag) {
    const page = await openWorld(browser, { base, planet: 'alpine', seed: SEED.alpine, ...size })
    const film = await stageFor(page, folder)
    const names = ['Golden eagle', 'Golden eagle mate', 'Red-tailed hawk', 'Peregrine', 'Raven', 'Raven second', 'Raven third']
    const from = await film.now(), step = .5
    const rows = await film.scan({ names, from, span: 420, step })
    const moments = {}
    for (const name of names) {
      const own = rows.filter(r => r.name === name && r.seen)
      const pairs = own.slice(1).map((b, i) => ({ a: own[i], b, gap: b.t - own[i].t })).filter(p => p.gap < step * 1.5)
        .map(({ a, b, gap }) => ({ t: b.t, at: b.at, roll: Math.abs(b.roll), fall: (a.at[1] - b.at[1]) / gap, speed: Math.hypot(b.at[0] - a.at[0], b.at[1] - a.at[1], b.at[2] - a.at[2]) / gap }))
      const pick = (score, ok) => { const best = pairs.filter(ok).sort((p, q) => score(q) - score(p))[0]; return best ? { subject: name, clock: best.t, from: best.at } : null }
      moments[name] = {
        perched: pick(() => 0, p => p.speed < .02), dive: pick(p => p.fall, p => p.fall > 6), banking: pick(p => p.roll, p => p.roll > .25 && p.speed > 4),
        gliding: pick(p => -Math.abs(p.fall) - p.roll * 3, p => p.speed > 5),
      }
    }
    await writeFile(join(folder, `${tag}moments.json`), JSON.stringify(moments, null, 1))
    const m = (name, what) => moments[name][what]
    await roll(film, tag, [
      { file: 'eagle-gliding.jpg', need: m('Golden eagle', 'gliding'), shows: 'from just above, wings spread', offset: [4, 2, 5], minPixels: 120 },
      { file: 'eagle-from-below.jpg', need: m('Golden eagle', 'gliding'), shows: 'the primaries against the sky', offset: [2, -6, 3], minPixels: 120 },
      { file: 'eagles-banking.jpg', need: m('Golden eagle', 'banking'), also: ['Golden eagle mate'], shows: 'the pair in a thermal', offset: [-16, 6, 16], fov: 60, minPixels: 40 },
      { file: 'hawk-banking.jpg', need: m('Red-tailed hawk', 'banking'), shows: 'the red tail in a turn', offset: [-3, 1.5, 3.5], minPixels: 100 },
      { file: 'hawk-perched.jpg', need: m('Red-tailed hawk', 'perched'), shows: 'folded, on its perch', offset: [1.6, .4, 1.4], minPixels: 100, lead: 3 },
      { file: 'peregrine-diving.jpg', need: m('Peregrine', 'dive'), shows: 'the stoop, wings drawn in', offset: [2.5, 1, 4], minPixels: 80 },
      { file: 'peregrine-gliding.jpg', need: m('Peregrine', 'gliding'), shows: 'level flight', offset: [2, 1, 3], minPixels: 100 },
      { file: 'ravens-together.jpg', need: m('Raven', 'gliding'), also: ['Raven second'], shows: 'two of the three, playing', offset: [-9, 3, 9], fov: 60, minPixels: 30 },
      { file: 'raven-perched.jpg', need: m('Raven', 'perched'), shows: 'folded, on its perch', offset: [1.3, .3, 1.1], minPixels: 100, lead: 3 },
    ])
    return film
  },
}

/**
 * The families whose day is a fixed round. `clock` turns a moment of that round into room time from the family's own
 * plan, so nothing has to be searched for on screen. A take is [file, animal, moment, hour, offset, aim, what it shows,
 * more]. `moment` is seconds into the round, or a name the reader found. `offset` is [ahead, up, right] of the animal.
 */
const ROUNDS = {
  volcanic: { planet: 'volcanic', group: 'Volcanic wildlife', takes: (T = i => `Basalt tortoise ${i}`) => [
    ['tortoise-resting', T(1), -11, 12, [2.2, 1.5, 4.2], .7, 'at rest, whole body, feet on the ground'],
    ['tortoise-near-level', T(1), -11, 12, [1.7, 1.3, 5.2], .8, 'the near level at five and a half metres: compare the shell with the next frame', { fov: 28, minPixels: 200 }],
    ['tortoise-middle-level', T(1), -11, 12, [2.3, 1.7, 7.1], .8, 'the middle level from the same side, the same size in the frame: the same shell', { fov: 20.6, minPixels: 200 }],
    ['tortoises-together', T(1), -14, 12, [8.4, 2.6, 3.2], .7, 'the three of them', { fov: 52, also: [T(2), T(3)] }],
    ['tortoise-walking', T(1), 16, 12, [4.5, 1.5, 2.6], .6, 'under way, no foot sliding or floating', { phone: true }],
    ['tortoise-stretching', T(1), -2, 12, [1.4, 1.2, 3.6], 1, 'head up and out, before it sets off'],
    ['moths-at-dusk', T(1), -12, 18.5, [2, 1.6, 5.4], 1.2, 'the moths leaving the shell at dusk', { minPixels: 120, phone: true }],
    ['moth-close', 'Cinder moth 1', -12, 18.5, [.55, .3, .6], 0, 'one moth: wings, body, the ember pattern', { minPixels: 60 }],
    ['tortoises-at-night', T(1), -12, 23, [5.4, 1.5, 3.8], .9, 'by their own light, at night', { also: [T(2)] }],
  ] },
  ares: { planet: 'ares', group: 'Ares wildlife', takes: (T = i => `Rust tumbler ${['leader', 'second', 'third', 'fourth', 'last'][i]}`) => [
    ['tumblers-looking', T(2), 'look', 12, [3.4, .8, 1.3], .3, 'stood up at a stop, heads turned different ways', { fov: 46, also: [T(1), T(3)], minPixels: 50, phone: true }],
    ['tumbler-close', T(0), 'look', 12, [1.6, .55, .95], .4, 'the leader upright: face, plates on its back, paws on the sand', { fov: 36, minPixels: 200 }],
    ['tumbler-rolling', T(2), 'roll', 12, [1.2, .6, 3], .2, 'one ball rolling: plates closed, no gap between them', { minPixels: 80 }],
    ['tumblers-rolling-in-line', T(2), 'roll', 12, [2.5, 1.5, 9], .2, 'the line rolling across the sand', { fov: 50, also: [T(1), T(3)], minPixels: 20 }],
    ['tumblers-in-a-pile', T(2), 'pile', 12, [1.4, 1.5, 2.4], .1, 'the pile at the foot: touching, none sunk into another', { fov: 44, also: [T(1), T(3)], minPixels: 40 }],
    ['tumblers-climbing', T(2), 'climb', 12, [-2.6, 1.3, 5], .2, 'trotting back up in file, bodies along the slope', { also: [T(1)], minPixels: 50 }],
    ['skimmer-close', 'Dust skimmer', 'look', 12, [2.4, 1, 1.8], 0, 'wing wave and eye stalks, clear of the sand', { minPixels: 100, phone: true }],
    ['skimmers-in-a-ring', 'Dust skimmer', 'look', 18.8, [-3.6, 2, 2.4], 0, 'settled in a ring at dusk, facing the middle', { fov: 60, also: ['Dust skimmer second', 'Dust skimmer third'], minPixels: 40 }],
    ['ares-family-far', T(2), 'roll', 12, [-12, 9, 34], 0, 'the family as a driver first sees it', { minPixels: 5 }],
  ] },
  badlands: { planet: 'badlands', group: 'Drylands wildlife', takes: () => [
    ['town', 'Prairie dog sentinel', 11, 13, [2.4, 1.2, 2.9], .1, 'the town from standing height: mounds, the greeting pair, the owl', { fov: 46, also: ['Prairie dog west', 'Prairie dog east'], minPixels: 40, phone: true }],
    ['prairie-dogs-greeting', 'Prairie dog west', 11, 13, [.3, .25, 1], .13, 'nose to nose', { fov: 38, also: ['Prairie dog east'], minPixels: 100 }],
    ['sentinel-close', 'Prairie dog sentinel', 20, 13, [.75, .25, .45], .15, 'the lookout: coat, face, paws on the mound', { minPixels: 200 }],
    ['sentinel-yipping', 'Prairie dog sentinel', 23.4, 13, [.8, .2, .6], .15, 'the yip, head thrown back', { minPixels: 200 }],
    ['owl-on-its-mound', 'Burrowing owl', 1.9, 13, [.7, .15, .4], .1, 'the bob, standing on the mound', { minPixels: 200, phone: true }],
    ['owl-stretching', 'Burrowing owl', 12.5, 13, [.6, .15, .7], .1, 'one leg and one wing, out to the side', { minPixels: 150 }],
    ['owl-flying', 'Burrowing owl', 7.4, 13, [.5, .2, 1], 0, 'the short flight between mounds', { minPixels: 80 }],
  ] },
  desert: { planet: 'desert', group: 'Drylands wildlife', takes: () => [
    ['fennec-asleep', 'Fennec fox', 15, 12, [.35, .45, .75], .1, 'curled up through the heat of the day', { minPixels: 200, phone: true }],
    ['fennec-sitting', 'Fennec fox', 15.5, 18.1, [.95, .3, .6], .17, 'awake at dusk: ears, face, one tail', { minPixels: 200, phone: true }],
    ['fennec-pouncing', 'Fennec fox', 7.4, 18.1, [.5, .25, 1.2], .05, 'the pounce, all four feet off the sand', { minPixels: 100 }],
    ['fennec-trotting', 'Fennec fox', 24, 18.1, [.8, .3, 1.4], .12, 'the trot home', { minPixels: 100 }],
    ['jerboa-hopping', 'Jerboa', 3.1, 20, [.25, .12, .6], .08, 'a long bound, tail out behind', { minPixels: 60 }],
    ['jerboa-grooming', 'Jerboa', 9.5, 18.6, [.35, .12, .3], .07, 'sat up washing its face', { minPixels: 120 }],
    ['jerboa-daylight', 'Jerboa', 9.5, 12, [.35, .12, .3], .07, 'coat and tail flag at rest in daylight', { minPixels: 120, phone: true }],
  ] },
  mire: { planet: 'swamp', group: 'Mire wildlife', takes: (C = ['Capybara', 'Capybara with a passenger', 'Capybara calf']) => [
    ['capybaras-in-the-wallow', C[0], 7, 11, [1.8, 1, 3.6], .2, 'afloat to the shoulder in the shallows', { also: [C[1]], fov: 48 }],
    ['capybaras-grazing', C[0], 43, 12, [1.4, 1.1, 4.2], .3, 'the family out on the bank', { also: [C[1], C[2]], fov: 52, phone: true }],
    ['capybara-close', C[0], 66, 12, [1.5, .5, .8], .35, 'loafing: face, wet coat', { minPixels: 250 }],
    ['heron-landing', 'Visiting heron', 62, 12, [1.5, .8, 3.4], .3, 'coming down onto the capybara', { also: [C[1]], minPixels: 80 }],
    ['heron-riding', C[1], 67, 12, [1.6, 1, 2.6], .6, 'the passenger settled on its host', { also: ['Visiting heron'], minPixels: 120, phone: true }],
    ['heron-wading', 'Wading heron', 50, 12, [1.4, .6, 2.2], .6, 'on one leg at the edge of the water', { minPixels: 200 }],
    ['frog-by-day', 'Tree frog lantern 1', 5, 12, [.24, .16, .22], 0, 'asleep on its plant', { minPixels: 80 }],
    ['frog-singing', 'Tree frog lantern 1', .2, 22, [.28, .14, .16], 0, 'throat out, by the light of its own plant', { minPixels: 80 }],
  ] },
  big: { planet: 'alpine', group: 'Alpine bears and elk', takes: (B = ['Black bear adult 1', 'Black bear cub 2', 'Black bear cub 3'], E = ['Elk bull 1', 'Elk cow 2', 'Elk calf 3', 'Elk calf 4']) => [
    ['bear-rubbing', B[0], 11, 12, [1.9, 1.2, 3.5], .9, 'up on her hind legs with her back to the tree', { minPixels: 200 }],
    ['cubs-wrestling', B[1], 15, 12, [.9, .6, 2.4], .3, 'the cubs nose to nose', { also: [B[2]], fov: 48 }],
    ['bears-ambling', B[0], 41, 12, [4.6, 1.6, 3.6], .5, 'the three under way', { also: [B[1], B[2]], fov: 56, minPixels: 40, phone: true }],
    ['bear-close', B[0], 53, 12, [2.2, .9, 1.4], .6, 'face and coat, out of the shade', { minPixels: 250 }],
    ['cub-climbing', B[1], 61, 12, [1.4, .6, 2.4], .3, 'up the trunk, watched from below'],
    ['elk-in-the-meadow', E[0], 33, 12, [7, 2.4, 8.5], 1, 'the four grazing', { also: [E[1], E[2], E[3]], fov: 60, minPixels: 40, phone: true }],
    ['elk-bull-close', E[0], 34, 12, [3, 1.8, 2.4], 1.4, 'antlers, mane and face', { minPixels: 250 }],
    ['elk-calves', E[2], 16, 12, [1.4, 1, 4.4], .7, 'the calves at play', { also: [E[3]], fov: 56 }],
    ['elk-drinking', E[0], 81, 17, [3, 1.5, 5], .8, 'at the water, legs clear of the surface', { also: [E[1]], fov: 56, minPixels: 60 }],
  ] },
  obsidian: { planet: 'obsidian', group: 'Obsidian wildlife', takes: (P = ['Emberling leader', 'Emberling second', 'Emberling third', 'Emberling fourth', 'Late Emberling']) => [
    ['emberlings-in-file', P[1], 'walk', 12, [1.2, 1.2, 6], .3, 'walking in file on black glass', { also: [P[0], P[2]], fov: 56, minPixels: 40, phone: true }],
    ['emberling-close', P[0], 'walk', 12, [1.7, .5, 1.1], .3, 'the leader: feathers, crest, throat', { minPixels: 200 }],
    ['late-emberling', P[4], 'walk', 12, [1.2, .5, 1.8], .25, 'the last one, hurrying', { minPixels: 100 }],
    ['emberlings-at-a-stop', P[0], 'stop', 12, [3.2, .8, .9], .3, 'heads tilted together', { also: [P[1]], fov: 54, minPixels: 50 }],
    ['emberlings-napping', P[0], 'nap', 12, [1.5, 1.5, 1.2], .1, 'the pile: none lying inside another', { also: [P[1], P[2]], fov: 50, minPixels: 50, phone: true }],
    ['emberlings-at-dusk', P[0], 'walk', 18.3, [2.6, .8, 2.6], .3, 'crests and throats beginning to glow', { also: [P[1]], fov: 54, minPixels: 50 }],
    ['emberlings-at-night', P[0], 'stop', 23, [2.6, .7, 1.2], .3, 'the glow held low', { also: [P[1]], fov: 54, minPixels: 50 }],
  ] },
}

/** The room time at which `moment` of a family's round comes up, and the round as read from its plan. */
function roundClock(page, group, moments) {
  return page.evaluate(({ group, moments }) => {
    const family = window.mira.game.scene.getObjectByName(group)?.userData.fauna
    if (!family) throw new Error(`${group} is not mounted on this build`)
    const land = family.plan?.groups?.[0] ?? family.emberlings?.plan.groups[0]
    let cycle, phase = 0, named = {}, home = null
    if (family.emberlings) {
      ({ cycle, phase } = land)
      const legs = land.members[0].legs, end = l => l.start + l.pre + l.move + l.post
      const long = legs.reduce((a, b) => b.move > a.move ? b : a), nap = family.emberlings.naps[1]?.[0]
      const stop = legs.find(l => land.stops[l.to].activity !== 'rest') ?? legs[0]
      named = { walk: long.start + long.pre + long.move * .5, stop: end(stop) + 6, nap: nap ? nap.at + (nap.trip.end - nap.trip.start) * .5 : undefined }
    } else if (land) ({ cycle, phase } = land)
    else if (family.plan?.segments) {
      cycle = family.plan.cycle
      for (const s of family.plan.segments) named[s.kind] ??= s.start + s.duration * (s.kind === 'pile' ? .3 : .5)
    } else if (family.site) { cycle = 32; phase = 32 * family.site.phase }
    else if (family.plan?.bank) { cycle = 120; phase = family.plan.offset }
    else if (family.valley) return { bears: family.valley.plan.groups[family.valley.bears] && { cycle: 139, phase: family.valley.plan.groups[family.valley.bears].phase }, elk: { cycle: 144, phase: 0 } }
    else throw new Error(`${group} has no round on this world`)
    const zero = Math.ceil(259200 / cycle) * cycle - phase
    return { cycle, clock: Object.fromEntries(moments.map(m => [m, typeof m === 'number' ? zero + m : named[m] === undefined ? null : zero + named[m]])) }
  }, { group, moments })
}

/** Film one family's round: every take on a desktop, the ones marked for it on a phone. */
async function filmRound(name, browser, base, folder, size, tag) {
  const { planet, group, takes } = ROUNDS[name], phone = size === PHONE
  const page = await openWorld(browser, { base, planet, seed: REVIEW_SEED, ...size })
  const film = await stageFor(page, folder)
  const list = takes().filter(t => !phone || t[7]?.phone)
  const round = await roundClock(page, group, [...new Set(list.map(t => t[2]))])
  console.log('ROUND', tag + name, JSON.stringify(round))
  await roll(film, tag, list.map(([file, subject, moment, hour, offset, aim, shows, { phone: _, fov = 42, also = [], ...more } = {}]) => {
    let clock = round.clock?.[moment] ?? null
    // The bears keep one round and the elk another. The elk's is set by the hour unless the sun stands still, as here.
    const own = round.bears || round.elk ? (subject.startsWith('Elk') ? round.elk : round.bears) : null
    if (own) clock = Math.ceil(259200 / own.cycle) * own.cycle - own.phase + moment
    const near = name === 'desert' || name === 'badlands' ? .03 : undefined
    return { file: `${file}.jpg`, need: clock === null ? null : { subject, clock }, hour, offset, aim, shows, near, fov: phone ? fov * 1.3 : fov, also: phone ? also.slice(0, 1) : also, ...more, ...(phone && more.minPixels ? { minPixels: more.minPixels * .5 } : {}) }
  }))
  return film
}

/**
 * The lagoon's moments, read from its plan and its own pose functions: every animal's place is a pure function of
 * the room clock, so nothing has to be drawn to find when a dolphin is highest or a turtle lies still.
 */
function lagoonMoments(page) {
  return page.evaluate(async () => {
    const plan = (await import('/src/world/creatures/seaFauna/index.ts')).activeTropicSea()?.plan()
    if (!plan) throw new Error('the lagoon family is not mounted on this build')
    const { podPose, dwellerPose, newSwimPose } = await import('/src/world/creatures/swim/pose.ts')
    const day = 86400 * 3, pod = plan.dolphins, top = plan.sea.sea, bed = plan.bed ?? plan.sea
    const start = (period, from = 0) => day - ((day - from) % period) + period * 2
    /** Poses at each `step` of one round. */
    const round = (pose, period, step, from) => Array.from({ length: Math.floor(period / step) }, (_, i) => { const t = start(period, from) + i * step; return { t, ...pose(t) } })
    /** The middle of the longest unbroken stretch where `ok` holds. */
    const during = (rows, ok) => {
      let best = null
      for (let i = 0; i < rows.length; i++) if (ok(rows[i])) {
        let j = i
        while (rows[j + 1] && ok(rows[j + 1])) j++
        if (!best || j - i > best.run) best = { run: j - i, row: rows[(i + j) >> 1] }
        i = j
      }
      return best?.row ?? null
    }
    const most = (rows, score) => rows.length ? rows.reduce((a, b) => score(b) > score(a) ? b : a) : null
    const need = (subject, r) => r ? { subject, clock: r.t, from: [r.x, r.y, r.z] } : null
    const out = { counts: { dolphins: pod.members.length, turtles: plan.turtles.length, octopuses: plan.octopuses.dwellers.length, eels: plan.eels.dwellers.length, puffers: plan.puffers.dwellers.length, schools: plan.schools.map(s => s.schools.length) } }
    const D = m => `Spinner dolphin ${m}`, member = (m, t) => podPose(pod, plan.sea, m, t, newSwimPose())
    const lead = round(t => member(0, t), pod.path.period, .5)
    /** Another of the pod near this one at that moment, for a frame of two. */
    const mate = r => r && pod.members.map((_, m) => [m, member(m, r.t)]).slice(1)
      .map(([m, p]) => [Math.hypot(p.x - r.x, p.z - r.z), D(m)]).sort((a, b) => a[0] - b[0]).map(([, name]) => name)
    const cruise = during(lead, r => r.mood === 'travelling' && r.speed > 1)
    out.cruise = need(D(0), cruise); out.mates = mate(cruise) ?? []
    // The highest leap of all: its top, and the moments the body leaves the water and is back in it.
    const jump = pod.events.filter(e => e.kind === 'leap').map(e => {
      const rows = Array.from({ length: Math.ceil(e.duration / .05) }, (_, i) => { const t = start(pod.path.period) + e.start + i * .05; return { t, ...member(e.member, t) } })
      return { e, rows, best: most(rows, r => r.y), dry: rows.filter(r => r.y > top) }
    }).filter(j => j.dry.length).sort((a, b) => b.best.y - a.best.y)[0]
    if (jump) out.leap = { rise: need(D(jump.e.member), jump.dry[0]), top: need(D(jump.e.member), jump.best), fall: need(D(jump.e.member), jump.dry.at(-1)), height: jump.best.y - top, seconds: jump.dry.length * .05 }
    const hop = pod.events.filter(e => e.kind === 'spyhop').map(e => { const t = start(pod.path.period) + e.start + e.duration * .5; return { m: e.member, t, ...member(e.member, t) } }).find(r => r.upright > .8)
    out.hop = hop ? need(D(hop.m), hop) : null
    const pass = pod.events.find(e => e.kind === 'pass')
    if (pass) { const t = start(pod.path.period) + pass.start + pass.duration * .5; out.pass = { ...need(D(pass.member), { t, ...member(pass.member, t) }), also: [D(pass.turns)] } }
    // Turtles: the first that does each thing, since not every round has a shelf to lie on.
    const turtles = plan.turtles.map((p, i) => ({ name: `Green sea turtle ${i}`, rows: round(t => podPose(p, plan.sea, 0, t, newSwimPose()), p.path.period, 1) }))
    const turtle = find => { for (const t of turtles) { const r = find(t.rows); if (r) return need(t.name, r) } return null }
    out.turtle = {
      glide: turtle(rows => during(rows, r => r.rest < .05 && r.speed > .3 && top - r.y > 1.2)), breath: turtle(rows => during(rows, r => r.breath > .85)),
      shelf: turtle(rows => during(rows, r => r.rest > .95 && r.afloat < .1)), afloat: turtle(rows => during(rows, r => r.rest > .95 && r.afloat > .9)),
    }
    const oc = plan.octopuses.dwellers[0]
    if (oc) {
      const rows = round(t => dwellerPose(oc, bed, .06, t, newSwimPose()), oc.cycle, .5, oc.leaves), O = 'Day octopus 0'
      out.octopus = { den: need(O, during(rows, r => r.away < .01)), out: need(O, during(rows, r => r.away > .95)), leaving: need(O, rows.find(r => r.away > .35)) }
    }
    const spot = d => d && [d.x, d.y, d.z]
    out.eels = spot(plan.eels.dwellers[0]); out.puffer = spot(plan.puffers.dwellers[0]); out.day = day
    out.schools = plan.schools.map((s, i) => s.schools.length ? { subject: `Reef school ${i} shoal 0`, clock: day + 40, from: [s.schools[0].path.xz[0], s.schools[0].y, s.schools[0].path.xz[1]], fish: s.schools[0].fish.length } : null)
    return out
  })
}

for (const name of Object.keys(ROUNDS)) LISTS[name] = (...args) => filmRound(name, ...args)

/** The three Glasswings over Obsidian, by the same reading of a scan as the Alpine sky's. */
LISTS.wings = async (browser, base, folder, size, tag) => {
  const page = await openWorld(browser, { base, planet: 'obsidian', seed: REVIEW_SEED, ...size })
  const film = await stageFor(page, folder), names = ['Glasswing', 'Glasswing second', 'Glasswing third']
  const rows = (await film.scan({ names, from: await film.now(), span: 420, step: .5 })).filter(r => r.name === names[0])
  const at = rows.slice(1).map((b, i) => {
    const a = rows[i], gap = b.t - a.t
    return { t: b.t, at: b.at, rise: (b.at[1] - a.at[1]) / gap, speed: Math.hypot(b.at[0] - a.at[0], b.at[2] - a.at[2]) / gap }
  })
  const pick = (ok, score) => { const best = at.filter(ok).sort((p, q) => score(q) - score(p))[0]; return best ? { subject: names[0], clock: best.t, from: best.at } : null }
  const glide = pick(p => p.speed > 6, p => -Math.abs(p.rise + .8)), soar = pick(p => p.speed > 4, p => p.rise), roost = pick(p => p.speed < .02, () => 0)
  const three = { also: names.slice(1), minPixels: 25 }
  await roll(film, tag, size === PHONE ? [
    { file: 'glasswing-soaring.jpg', need: soar, shows: 'from below, against the sky', offset: [3, -7, 4], fov: 55 },
  ] : [
    { file: 'glasswing-close.jpg', need: glide, shows: 'three quarters front: the veins in the membrane', offset: [5, 1.4, 4], minPixels: 200 },
    { file: 'glasswing-soaring.jpg', need: soar, shows: 'from below, against the sky', offset: [3, -7, 4], minPixels: 150 },
    { file: 'glasswings-gliding.jpg', need: glide, shows: 'the three in a long glide, from behind and above', offset: [-24, 7, 3], fov: 55, ...three },
    { file: 'glasswings-from-the-ground.jpg', need: soar, shows: 'the three as a driver sees them', offset: [30, -40, 30], fov: 40, ...three, minPixels: 12 },
    { file: 'glasswing-roosting.jpg', need: roost, shows: 'wrapped in its wings at its roost, feet on the glass', offset: [3, .8, 2], minPixels: 120, lead: 3 },
  ])
  return film
}

/**
 * One open lead to film: the widest part of a great lead where the world has one, else of a plain crack, else of a
 * pool. Its middle, the unit way across it, its outer radius and shelf, and the whole crack's two ends and length.
 */
function widestLead(page) {
  return page.evaluate(() => {
    const t = window.mira.terrain, plan = t.seaLeads?.()
    if (!plan?.count) throw new Error('this world has no open leads')
    const { caps, shapes } = plan, shapeCount = shapes.length - 1
    // LEAD_KIND in seaLeads.ts: 0 lead, 1 pool, 2 great, 3 basin. Before kinds, a shape of one round part is a pool.
    const kindOf = s => plan.kinds?.[s] ?? (shapes[s + 1] - shapes[s] > 2 ? 0 : 1)
    const wanted = [2, 0, 1, 3].find(k => { for (let s = 0; s < shapeCount; s++) if (kindOf(s) === k) return true; return false })
    let best = -1, shape = 0
    for (let s = 0; s < shapeCount; s++) if (kindOf(s) === wanted)
      for (let c = shapes[s]; c < shapes[s + 1]; c++) if (best < 0 || caps[c * 5 + 4] > caps[best * 5 + 4]) { best = c; shape = s }
    const k = best * 5, ax = caps[k], az = caps[k + 1], bx = caps[k + 2], bz = caps[k + 3], r = caps[k + 4], l = Math.hypot(bx - ax, bz - az)
    const ux = l > .001 ? (bx - ax) / l : 1, uz = l > .001 ? (bz - az) / l : 0
    const first = shapes[shape] * 5, last = (shapes[shape + 1] - 1) * 5
    let length = 0
    for (let c = shapes[shape]; c < shapes[shape + 1]; c++) length += Math.hypot(caps[c * 5 + 2] - caps[c * 5], caps[c * 5 + 3] - caps[c * 5 + 1])
    const count = [0, 0, 0, 0]
    for (let s = 0; s < shapeCount; s++) count[kindOf(s)]++
    return { x: (ax + bx) / 2, z: (az + bz) / 2, nx: -uz, nz: ux, r, shelf: plan.shelf, sea: plan.sea, count: plan.count,
      kind: ['lead', 'pool', 'great lead', 'basin'][wanted], length, ends: [[caps[first], caps[first + 1]], [caps[last + 2], caps[last + 3]]],
      world: { leads: count[0], pools: count[1], great: count[2], basins: count[3] } }
  })
}

const jobs = which.split(',').flatMap(name => {
  if (!LISTS[name]) throw new Error(`no shot list called ${name}`)
  if (name === 'drive') return [[name, DESKTOP, '']]
  return [[name, DESKTOP, 'desktop-'], [name, PHONE, 'phone-']]
})
process.env.MIRA_NO_ROOM_SERVER = '1'
setTimeout(() => { console.error('creature-shots: 20 minutes are up'); process.exit(3) }, 20 * 60 * 1000).unref()
const { createServer } = await import('vite')
const server = await createServer({ root: process.cwd(), server: { port: 0, host: '127.0.0.1', strictPort: false, watch: null }, logLevel: 'warn' })
await server.listen()
const base = `http://beta.localhost:${server.httpServer.address().port}/`
let failed = 0
try {
  // Two worlds at a time: enough to halve the wait without the pages starving each other.
  const queue = [...jobs]
  await Promise.all([0, 1].map(async () => {
    for (let job; (job = queue.shift());) {
      const [name, size, tag] = job, folder = resolve(out, `${name}-${size === PHONE ? 'phone' : 'desktop'}`)
      await mkdir(folder, { recursive: true })
      const browser = await chromium.launch({ channel: 'chrome', headless: true, args: CHROME_ARGS })
      try {
        const film = await LISTS[name](browser, base, folder, size, tag)
        await film.finish()
        console.log(`LIST ${name} ${tag} OK`)
      } catch (e) {
        failed++
        console.log(`LIST ${name} ${tag} FAILED: ${e.message.split('\n')[0]}`)
      } finally { await browser.close() }
    }
  }))
} finally { await server.close() }
console.log(`SHOTS ${jobs.length - failed} of ${jobs.length} lists clean`)
process.exit(failed ? 1 : 0)
