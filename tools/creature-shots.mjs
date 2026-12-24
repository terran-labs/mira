// Shot lists for the animals and the open ice (#863, #892, #1019), on the shared stage.
//
//   cd <the worktree to film> && tools/heavy.sh node <this file> <out> [list,list] [--only=text]
//
// Lists: ice, pod, leads, drive, sky. Each opens the worlds it needs, side by side, so a run takes about as long
// as its longest world. It starts and stops its own server for the folder it is run from, on a free
// port, with no room server. Every take is checked by the stage; a refused one fails the run.
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { CHROME_ARGS, openWorld, stageFor } from './creature-stage.mjs'

const [out = '/tmp/creature-shots', which = 'ice,leads', ...flags] = process.argv.slice(2)
const only = flags.find(f => f.startsWith('--only='))?.slice(7)
const DESKTOP = { width: 1280, height: 720 }, PHONE = { width: 390, height: 844 }
const SEED = { ice: 373048, alpine: 4 }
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
      { file: 'penguin-swimming-under.jpg', need: swims('swim'), shows: 'the same bird from under water', offset: [.8, -.6, 2.2], side: 'water', park: 0 },
      { file: 'penguin-hopping-out.jpg', need: swims('exit'), shows: 'up onto the far ice', offset: [1.5, .6, 3], park: 0 },
      { file: 'seal-lounging.jpg', need: lounge, shows: 'at rest, whole body', offset: [2, 1.1, 4.2], minPixels: 200 },
      { file: 'seal-close.jpg', need: lounge, shows: 'the near level, face', offset: [2.6, .5, .9], minPixels: 200 },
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
      { file: 'narwhals-resting.jpg', need: rest, also: others(rest, 2), shows: 'the circle, tusks up out of the water', offset: [10, 2.5, 6], side: 'air', fov: 55, minPixels: 40, park: 0 },
      { file: 'narwhals-tusking.jpg', need: tusk, also: others(tusk, 1), shows: 'two tusks slowly crossing: the greeting', offset: [5, 1.2, 4], side: 'air', fov: 55, park: 0 },
      { file: 'narwhals-passing.jpg', need: travel, also: others(travel, 1), shows: 'under water, as a diving player sees them', offset: [8, -.8, 5], side: 'water', fov: 60, park: 0 },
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
      { file: 'open-ice.jpg', need: clear === null ? null : {}, shows: 'unbroken ice away from any lead', eye: p(-(R + 120 + (clear ?? 0)), 1.5), look: p(-(R + 160 + (clear ?? 0)), .6), side: 'air', fov },
    ])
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
      window.leadProbe = m.game.add({ postPhysics() {
        const p = m.player.body.translation(), v = m.player.body.linvel()
        window.leadTrace.push({ across: +((p.x - lead.x) * lead.nx + (p.z - lead.z) * lead.nz).toFixed(2), up: +(p.y - lead.sea).toFixed(2),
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
    const wet = trace.filter(r => r.wet), done = !shots.length && !last.wet
    await writeFile(join(folder, 'drive.json'), JSON.stringify({ lead, out: done, ticks: trace.length, wetTicks: wet.length, deepest: Math.min(...trace.map(r => r.up)), trace }))
    console.log(`DRIVE ${done ? 'out the far side' : 'did NOT get out'}: ${trace.length} ticks, ${wet.length} in water, stopped at ${last?.across} m of ${lead.r}`)
    return { finish: async () => {
      if (!done) throw new Error(`the buggy did not cross: ${last?.across} m from the middle, edge at ${lead.r}`)
      if (page.faults.length) throw new Error(`page faults: ${page.faults[0]}`)
    } }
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
