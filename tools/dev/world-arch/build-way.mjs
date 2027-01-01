/**
 * World arch (#993): what someone who is building sees where the arch keeps its way open.
 *
 *   node tools/dev/world-arch/build-way.mjs <out-dir> [--world alpine] [--only desktop|phone]
 *
 * Four frames on a desktop page (1600 x 900), then four on a phone page, one page at a time:
 *
 *   b-before   the arch off, and a Biosphere garden (a sealed dome 22 m wide) built where it stands
 *   c-after    the same save, camera and hour with the arch on: the dome is gone and the card says why
 *   d-place    the remove tool on the dome's place, which a lit ring marks
 *   a-refusal  a landing pad in hand, aimed into the opening
 *
 * They are made in that order: the dome is built and removed through the card and the cursor as a
 * player does it, and is gone again for the last one. The camera is a still one, chosen once for each
 * page with the arch off, where the forest and the hills leave the ring in sight in the part of the
 * screen the Build card leaves free. Only the game's canvas and that card are drawn.
 *
 * What each frame claims is checked before and after its picture is taken. A frame that holds is
 * `way-<size>-<frame>.png` and a PASS line; one that does not is `way-<size>-<frame>-FAILED.png` and a
 * FAIL line with every reason, and the exit code is 1. It cannot tell what a plant or a rock hides: open
 * the frames.
 *
 * With $NEXUS_URL set it uses that server, with $NEXUS_OUT set it writes there; otherwise it needs
 * $ARCH_URL, a dev server. It starts no server. Every wait has a limit, and all of it ends in 13.5 minutes.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

const base = (process.env.NEXUS_URL ?? process.env.ARCH_URL ?? '').replace(/\/$/, '')
if (!base) { console.error('set NEXUS_URL or ARCH_URL'); process.exit(2) }
const option = (name, fallback) => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : fallback }
const first = process.argv[2]
const out = path.resolve(process.env.NEXUS_OUT ?? (first && !first.startsWith('--') ? first : 'build-way'))
const world = option('--world', 'alpine'), only = option('--only', null)
/** The public worlds' own seeds (shared/publicWorldIdentity.ts), checked against the game in the page. */
const SEEDS = { volcanic: 982014, desert: 558900, alpine: 373048, archipelago: 8526, ice: 526290, moon: 594610, swamp: 562949 }
if (!(world in SEEDS)) { console.error(`no world ${world}`); process.exit(2) }

const ALL_MS = 13.5 * 60000, ENTER_MS = 240000, SETTLE_MS = 90000, PICTURE_MS = 60000
// A phone frame is a phone page: src/core/device.ts tells a phone by its user agent, not its size.
const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
const SIZES = {
  desktop: { page: { viewport: { width: 1600, height: 900 } }, fov: 50, fill: 0.62 },
  phone: { page: { viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: PHONE_AGENT }, fov: 62, fill: 0.9 },
}
const sizes = Object.keys(SIZES).filter(size => !only || size === only)
if (!sizes.length) { console.error(`no size ${only}`); process.exit(2) }
const FRAMES = ['b-before', 'c-after', 'd-place', 'a-refusal']
const BLOCK = 'garden', IN_HAND = 'pad'

const sleep = ms => new Promise(r => setTimeout(r, ms))
const started = Date.now(), clock = () => `${((Date.now() - started) / 1000).toFixed(0)} s`
const first200 = e => String(e?.message ?? e).split('\n')[0].slice(0, 200)
const owed = new Set(sizes.flatMap(size => FRAMES.map(frame => `${size} ${frame}`)))
let failures = 0
await mkdir(out, { recursive: true })

const chromePath = process.env.NEXUS_CHROME ?? process.env.CHROME_PATH
const browser = process.env.NEXUS_CDP ? await chromium.connectOverCDP(process.env.NEXUS_CDP) : await chromium.launch({ ...(chromePath ? { executablePath: chromePath } : { channel: 'chrome' }), headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] })

async function finish(why) {
  for (const frame of owed) { failures++; console.log(`FAIL ${frame}: ${why} (${clock()})`) }
  await Promise.race([browser.close().catch(() => {}), sleep(5000)])
  console.log(`${sizes.length * FRAMES.length} frames wanted, ${failures} failed checks, ${clock()}`)
  process.exit(failures ? 1 : 0)
}
setTimeout(() => void finish('not made: out of time'), ALL_MS)

/** Runs once in each page: everything the frames need, as `window.buildWay`. */
async function install() {
  const [curve, archPieces, contract, playerBase] = await Promise.all(['/src/world/curve.ts', '/src/world/arch/archPieces.ts', '/src/world/arch/contract.ts', '/src/build/playerBase.ts'].map(at => import(at)))
  const m = window.mira, b = m.build, t = m.terrain, canvas = m.game.renderer.domElement
  const LINE = archPieces.ARCH_WAY_OPEN, OUTER = contract.ARCH_RING_OUTER_RADIUS
  const V = () => m.game.camera.position.clone()
  const wrapSize = t.wrapSize ?? 0
  const near = (v, to) => wrapSize > 0 ? v - Math.round((v - to) / wrapSize) * wrapSize : v
  const top = (x, z) => { const l = t.liquidHeightAt?.(x, z) ?? -Infinity; return Math.max(t.heightAt(x, z), Number.isFinite(l) ? l + 0.3 : -Infinity) }
  const frames = n => new Promise(done => { const step = () => n-- > 0 ? requestAnimationFrame(step) : done(); step() })
  const card = () => b.body.closest('.wi-card')
  const off = { x: 0, y: 0, z: 0 }
  let site = null, plan = null, last = null

  /** Where a point of the world is drawn by `cam`, -1 to 1 each way, or null behind it. */
  const project = (cam, bend, x, y, z) => {
    curve.curveOffsetAt(bend, x, y, z, off)
    const v = V().set(x + off.x, y + off.y, z + off.z).applyMatrix4(cam.matrixWorldInverse)
    if (v.z > -0.5) return null
    v.applyMatrix4(cam.projectionMatrix)
    return [v.x, v.y]
  }
  const live = (x, y, z) => { m.game.camera.updateMatrixWorld(); return project(m.game.camera, curve.copyCurveState(V()), x, y, z) }
  const pixel = at => { const r = canvas.getBoundingClientRect(); return [r.left + (at[0] + 1) / 2 * r.width, r.top + (1 - at[1]) / 2 * r.height] }
  /** The part of the canvas the card leaves free: beside it, or under it where it is as wide as the screen. */
  const region = () => {
    const c = canvas.getBoundingClientRect(), k = card().getBoundingClientRect()
    if (k.width > c.width * 0.7) return { x0: c.left, x1: c.right, y0: k.bottom, y1: c.bottom }
    return k.left - c.left > c.right - k.right ? { x0: c.left, x1: k.left, y0: c.top, y1: c.bottom } : { x0: k.right, x1: c.right, y0: c.top, y1: c.bottom }
  }
  const box = points => points.includes(null) ? null : { x0: Math.min(...points.map(p => p[0])), x1: Math.max(...points.map(p => p[0])), y0: Math.min(...points.map(p => p[1])), y1: Math.max(...points.map(p => p[1])) }

  const siteNow = () => {
    const s = t.worldArchSite?.(), c = m.player.body.translation()
    if (!s) return null
    const [x, y, z] = s.pose.p, long = Math.hypot(s.pose.n[0], s.pose.n[2])
    return { x: near(x, c.x), y, z: near(z, c.z), nx: s.pose.n[0] / long, nz: s.pose.n[2] / long, sill: y - contract.ARCH_OPENING_HEIGHT / 2 }
  }
  /** The ring's outer edge over its floor, and the front corners of the floor. */
  const outline = () => {
    const s = site, at = (right, y, out) => [s.x + s.nz * right + s.nx * out, y, s.z - s.nx * right + s.nz * out], points = []
    for (let a = 0; a < 360; a += 10) {
      const y = s.y + contract.ARCH_RING_CENTRE_Y + Math.sin(a * Math.PI / 180) * OUTER
      if (y >= s.sill) points.push(at(Math.cos(a * Math.PI / 180) * OUTER, y, 0))
    }
    points.push(at(-contract.ARCH_DECK_HALF_WIDTH, s.sill, contract.ARCH_DECK_FRONT), at(contract.ARCH_DECK_HALF_WIDTH, s.sill, contract.ARCH_DECK_FRONT))
    return points
  }

  /**
   * A still camera in front of the arch, off to one side and looking down on it, with the whole ring in
   * the free part of the screen, nothing of the ground or a base before it, the driver's own vehicle out
   * of sight and as few trees in the way as can be.
   */
  const choose = (fov, fill) => {
    const c = canvas.getBoundingClientRect(), r = region(), aspect = c.width / c.height, s = site, points = outline()
    const free = { x0: (r.x0 - c.left) / c.width * 2 - 1, x1: (r.x1 - c.left) / c.width * 2 - 1, y0: 1 - (r.y1 - c.top) / c.height * 2, y1: 1 - (r.y0 - c.top) / c.height * 2 }
    const wide = free.x1 - free.x0, high = free.y1 - free.y0, half = Math.tan(fov * Math.PI / 360)
    const cam = new m.game.camera.constructor(fov, aspect, 0.1, 5000), trees = t.data.trees ?? [], car = m.player.object.position
    cam.updateProjectionMatrix()
    const found = []
    for (let away = 44; away <= 116; away += 6) for (const side of [-20, -13, -7, 0, 7, 13, 20]) for (const up of [12, 16, 20, 25, 30]) {
      const a = side * Math.PI / 180, dx = s.nx * Math.cos(a) + s.nz * Math.sin(a), dz = s.nz * Math.cos(a) - s.nx * Math.sin(a)
      const P = V().set(s.x + dx * away, 0, s.z + dz * away)
      P.y = Math.max(s.sill + up, top(P.x, P.z) + 6)
      const bend = curve.copyCurveState(V()); bend.x = P.x; bend.y = P.z
      const T = V(), eyeUp = P.y - s.sill
      cam.position.copy(P)
      let yaw = Math.atan2(s.x - P.x, P.z - s.z), pitch = Math.atan2(s.y - P.y, away), seen = null
      for (let i = 0; i < 30; i++) {
        T.set(P.x + Math.sin(yaw) * Math.cos(pitch) * away, P.y + Math.sin(pitch) * away, P.z - Math.cos(yaw) * Math.cos(pitch) * away)
        curve.curveOffsetAt(bend, T.x, T.y, T.z, off)
        cam.lookAt(T.x + off.x, T.y + off.y, T.z + off.z); cam.updateMatrixWorld()
        seen = box(points.map(p => project(cam, bend, ...p)))
        if (!seen) break
        yaw += ((seen.x0 + seen.x1) / 2 - (free.x0 + free.x1) / 2) * Math.atan(half * aspect) * 0.8
        pitch += ((seen.y0 + seen.y1) / 2 - (free.y0 + free.y1) / 2) * Math.atan(half) * 0.8
      }
      if (!seen) continue
      const part = Math.max((seen.x1 - seen.x0) / wide, (seen.y1 - seen.y0) / high)
      if (part > 0.93) continue
      const own = project(cam, bend, car.x, car.y, car.z)
      if (own && Math.abs(own[0]) < 1.1 && Math.abs(own[1]) < 1.1) continue
      // The ground between, each point of it lowered by the planet's curve as the ring's foot is.
      const fall = bend.z / 2, clear = (x, y, z) => {
        const D = Math.hypot(x - P.x, z - P.z)
        for (let d = 3; d < D - 2; d += 2) if (top(P.x + (x - P.x) * d / D, P.z + (z - P.z) * d / D) - d * d * fall > P.y + (y - D * D * fall - P.y) * d / D) return false
        return true
      }
      const foot = right => [s.x + s.nz * right, s.sill + 0.5, s.z - s.nx * right]
      if (![-9, 0, 9].every(right => clear(...foot(right)))) continue
      let plants = 0
      for (let i = 0; i + 4 < trees.length; i += 5) {
        const x = near(trees[i], P.x) - P.x, z = near(trees[i + 2], P.z) - P.z, along = -(x * dx + z * dz), across = Math.abs(x * dz - z * dx)
        if (along > 3 && along < away + 4 && across < 17 * along / away + 4 && trees[i + 1] + 12 > P.y - eyeUp * along / away) plants++
      }
      found.push({ P, T: T.clone(), fov, away, side, up: eyeUp, part, plants, score: -Math.abs(part - fill) * 1.5 - Math.abs(eyeUp / away - 0.3) - Math.abs(Math.abs(side) - 11) / 40 - plants * 0.25 })
    }
    found.sort((p, q) => q.score - p.score)
    // A building between them, or round the camera: asked from the ring outwards, so its outer faces answer.
    const built = t.spaceBases?.group, ray = new b.ray.constructor()
    const open = f => !built || outline().filter((_, i) => i % 5 === 0).every(p => {
      const from = V().set(...p), D = from.distanceTo(f.P)
      ray.set(from, f.P.clone().sub(from).normalize()); ray.near = 6; ray.far = D
      try { return ray.intersectObject(built, true).length === 0 } catch { return true }
    })
    plan = found.slice(0, 40).find(open) ?? null
    return plan && { tried: found.length, away: plan.away, side: plan.side, up: +plan.up.toFixed(1), part: +plan.part.toFixed(2), plants: plan.plants, fov }
  }

  const hide = () => {
    const keep = card()
    for (const el of document.querySelectorAll('[data-arch-keep]')) if (el !== keep) delete el.dataset.archKeep
    if (keep) keep.dataset.archKeep = '1'
    b.help.dataset.archKeep = '1'
    canvas.dataset.archView = '1'
    const visit = root => {
      if (!root.querySelector('style[data-arch-hides]')) {
        const style = document.createElement('style')
        style.dataset.archHides = '1'
        style.textContent = '*:not(html):not(body):not([data-arch-view]):not([data-arch-keep], [data-arch-keep] *) { visibility: hidden !important } [data-arch-view], [data-arch-keep] { visibility: visible !important }'
        ;(root === document ? document.head : root).appendChild(style)
      }
      for (const el of root.querySelectorAll('*')) if (el.shadowRoot && !keep?.contains(el)) visit(el.shadowRoot)
    }
    visit(document)
  }
  /** What is still drawn beside the canvas and the card. */
  const strays = () => {
    const keep = card(), names = []
    for (const el of document.body.querySelectorAll('*')) {
      if (el === canvas || keep?.contains(el) || b.help.contains(el) || getComputedStyle(el).visibility !== 'visible') continue
      const r = el.getBoundingClientRect()
      if (r.width && r.height) names.push(`${el.tagName.toLowerCase()}.${String(el.className?.baseVal ?? el.className).split(' ')[0]}`)
    }
    return names
  }
  /** Why the card's line cannot be read, or null. */
  const unread = () => {
    const r = b.hint.getBoundingClientRect(), k = b.hint.parentElement.getBoundingClientRect(), all = canvas.getBoundingClientRect()
    if (!r.width || !r.height) return 'the line has no size'
    if (r.top < all.top || r.left < all.left || r.right > all.right + 0.5 || r.bottom > all.bottom + 0.5) return 'the line is off the screen'
    if (r.bottom > k.bottom + 1) return 'the line is cut off'
    let seen = 1
    for (let el = b.hint; el; el = el.parentElement) seen *= Number(getComputedStyle(el).opacity)
    if (seen < 0.95 || getComputedStyle(b.hint).visibility !== 'visible') return `the line is drawn at ${seen.toFixed(2)}`
    // The HUD normally passes clicks through to the world.
    b.help.style.pointerEvents = 'auto'
    const visible = b.help.contains(document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2))
    b.help.style.removeProperty('pointer-events')
    return visible ? null : 'something covers the line'
  }

  /** How much of the lit ring stands clear of the ground and of the arch's own floor, 0 to 1, and its height over that floor. */
  const marker = () => {
    const root = m.game.scene.getObjectByName('player-base-preview'), piece = b.target
    if (!root || !piece || !String(b.shownShape).startsWith('place|')) return null
    const s = site, r = playerBase.pieceRadius(piece), x = near(root.position.x, s.x), z = near(root.position.z, s.z), y = root.position.y
    let clear = 0
    for (let i = 0; i < 32; i++) {
      const px = x + Math.cos(i / 16 * Math.PI) * r, pz = z + Math.sin(i / 16 * Math.PI) * r
      const along = (px - s.x) * s.nx + (pz - s.z) * s.nz, across = Math.abs((px - s.x) * s.nz - (pz - s.z) * s.nx)
      const floor = across < contract.ARCH_DECK_HALF_WIDTH && along > -contract.ARCH_DECK_BACK && along < contract.ARCH_DECK_FRONT
      if (y + 0.1 > Math.max(top(px, pz), floor ? s.sill : -Infinity)) clear++
    }
    return { clear: clear / 32, over: y - s.sill, radius: r, visible: root.visible && !!root.parent }
  }

  window.buildWay = {
    LINE,
    frames, hide, choose,
    site: () => (site = siteNow()),
    /** Metres the arch stands from where it stood when the camera was chosen. */
    moved: () => { const s = siteNow(); return s && site ? Math.hypot(near(s.x, site.x) - site.x, s.y - site.y, near(s.z, site.z) - site.z) : null },
    /** True once the ground, the arch and the pictures being prepared have all been the same for three seconds. */
    settled: arch => {
      const now = performance.now(), data = t.data
      const busy = t.ready === false || !m.shell.playing || m.shell.transitioning || m.shell.qualityVeil || m.shell.queuedPost || m.game.preparingDraws
      const right = arch ? !!t.worldArchSite?.() && !!m.worldArch.standing : !m.worldArch.standing
      if (busy || !right || last?.data !== data || last?.arch !== arch) { last = { data, arch, since: now }; return false }
      return now - last.since > 3000
    },
    hold: () => { m.camera.setCinematicPose(V().copy(plan.P), V().copy(plan.T), plan.fov) },
    /** The camera is where it was put and has stopped turning. */
    held: () => {
      const cam = m.game.camera, now = performance.now(), turned = plan.q ? cam.quaternion.angleTo(plan.q) : 1
      if (cam.position.distanceTo(plan.P) > 0.03 || turned > 0.0002 || Math.abs(cam.fov - plan.fov) > 0.03) { plan.q = cam.quaternion.clone(); plan.since = now; return false }
      return now - plan.since > 500
    },
    /** The hour that lights the arch's front, with the sun well up. After dark the scene's light is the moon, so the sun itself is asked. */
    hour: async known => {
      const s = m.params
      s.set('sun.dayLength', 0)
      const at = async hour => {
        s.set('sun.timeOfDay', hour)
        await frames(8)
        const [x, y, z] = window.__miraTerminator?.sun ?? [0, -1, 0]
        return { hour, up: Math.asin(Math.max(-1, Math.min(1, y))) * 180 / Math.PI, front: (x * site.nx + z * site.nz) * 0.82 + y * 0.57 }
      }
      if (known !== null) return at(known)
      let best = null
      for (let hour = 0; hour < 24; hour += 0.5) { const now = await at(hour); if (now.up > 15 && (!best || now.front > best.front)) best = now }
      return best && at(best.hour)
    },
    still: async () => {
      let same = 0, was = ''
      for (const end = performance.now() + 1500; performance.now() < end && same < 6;) { await frames(1); const r = card()?.getBoundingClientRect(), now = r ? `${r.left},${r.top},${r.width},${r.height}` : ''; same = now && now === was ? same + 1 : 0; was = now }
    },
    openCard: async () => {
      if (!m.shell.cardShown('build')) m.shell.showCard('build')
      await frames(2)
      if (!b.isActive) b.toolButtons.mode.click()
    },
    /** The card's own header, as a player closes it. */
    pressHead: () => { const k = card(); (k.querySelector(':scope > .wi-head [data-wi="toggle"]') ?? k.querySelector(':scope > .wi-head')).click() },
    pick: id => { for (const [item, button] of b.picks) if (item.id === id) { button.click(); return `${b.tool} ${b.kind.id}` } return `no ${id} in the card` },
    erase: () => { if (b.tool !== 'erase') b.toolButtons.erase.click(); return b.tool },
    act: () => { b.primary.click() },
    /** Where on the page the middle of the opening's floor is. */
    aim: () => { const at = live(site.x, top(site.x, site.z), site.z), r = region(); if (!at) return null; const [x, y] = pixel(at); return { x, y, free: x > r.x0 && x < r.x1 && y > r.y0 && y < r.y1 } },
    /** Metres from there to what build mode has under its cursor. */
    aimedOff: () => { const hit = b.pick(); return hit ? Math.hypot(near(hit.x, site.x) - site.x, near(hit.z, site.z) - site.z) : Infinity },
    look: () => {
      const s = site, here = card(), r = here ? region() : null, seen = box(outline().map(p => live(...p)))
      const [x0, y1] = seen ? pixel([seen.x0, seen.y0]) : [], [x1, y0] = seen ? pixel([seen.x1, seen.y1]) : []
      const far = m.game.camera.position.distanceTo(V().set(s.x, s.y, s.z))
      const cars = [m.player, ...(m.bots?.vehicles ?? []), ...[...((window.miraNet ?? window.miraChat?.net)?.remotes?.values() ?? [])].map(o => o.vehicle)].filter(o => {
        const p = o?.object?.position, at = p && o.object.visible && live(p.x, p.y, p.z)
        return at && Math.abs(at[0]) < 1.05 && Math.abs(at[1]) < 1.05 && m.game.camera.position.distanceTo(p) < far + 12
      }).length
      let kept = []
      try { kept = playerBase.parseSave(JSON.parse(localStorage.getItem(`mira.build.v1:${b.key}`) ?? 'null')).pieces.map(p => p.k) } catch { /* Then nothing is kept, and the frame says so. */ }
      const stands = t.spaceBases?.playerBases, arch = m.worldArch.arch, cam = m.game.camera
      return {
        open: m.shell.cardShown('build') && b.opened, hint: b.hint.textContent, name: b.inHand.textContent, unread: unread(), notice: b.notice?.text ?? null, rule: b.rule,
        tool: b.tool, kind: b.kind.id, target: b.target?.k ?? null, proposed: !!b.candidate, action: b.primary.textContent, may: !b.primary.disabled,
        arch: !!m.worldArch.standing && !!arch?.group.parent && arch.group.visible, picture: m.worldArch.view?.apertureMesh?.visible === true,
        ring: seen && r && { x0, y0, x1, y1, inside: x0 >= r.x0 && x1 <= r.x1 && y0 >= r.y0 && y1 <= r.y1 },
        pieces: b.pieces.map(p => p.k), kept, stands: stands ? stands.length : null, solid: t.spaceBases?.playerColliders?.().length ?? null,
        marker: marker(), cars, strays: strays().slice(0, 5), veiled: !!m.shell.qualityVeil || !!m.game.preparingDraws, hour: m.params.get('sun.timeOfDay')?.value,
        camera: { p: cam.position.toArray(), q: cam.quaternion.toArray(), fov: cam.fov },
      }
    },
  }
  return { live: b.live, keeps: b.keeps, key: !!b.key, curved: curve.copyCurveState(V()).z > 0 }
}

/** A call into the page's own `buildWay`, with a limit. */
const call = (page, name, args = [], limit = 60000) => Promise.race([
  page.evaluate(({ name, args }) => window.buildWay[name](...args), { name, args }),
  sleep(limit).then(() => { throw new Error(`${name} did not answer in ${limit / 1000} s`) }),
])
const until = (page, name, args, timeout, what) => page.waitForFunction(({ name, args }) => window.buildWay[name](...args), { name, args }, { timeout, polling: 200 }).catch(() => { throw new Error(`${what} within ${timeout / 1000} s`) })

/** The arch on or off, the world made again and standing still, and the card open. */
async function archTo(page, on) {
  await page.evaluate(on => window.mira.params.set('world.arch', on), on)
  await sleep(500)
  await until(page, 'settled', [on], SETTLE_MS, `the world did not settle with the arch ${on ? 'on' : 'off'}`)
  await call(page, 'openCard')
  await page.waitForFunction(() => window.mira.build.opened, null, { timeout: 15000 })
}

/** Put the camera back on its place and wait for it and the card to stand still. */
async function stand(page) {
  await call(page, 'hold')
  await until(page, 'held', [], 30000, 'the camera did not come to rest')
  await call(page, 'hide')
  await call(page, 'still')
}

/** The cursor on the middle of the opening's floor: moved there with a mouse, tapped there on a phone. */
async function aim(page, size) {
  for (let tries = 0; tries < 3; tries++) {
    const at = await call(page, 'aim')
    if (!at?.free) throw new Error(`the opening's floor is not in the free part of the screen: ${JSON.stringify(at)}`)
    if (size === 'phone') await page.touchscreen.tap(at.x, at.y)
    else { await page.mouse.move(at.x + 5, at.y + 5); await page.mouse.move(at.x, at.y) }
    await sleep(400)
    if (await call(page, 'aimedOff') < 2) return at
  }
  throw new Error(`the cursor is ${(await call(page, 'aimedOff')).toFixed(1)} m from the opening's floor`)
}
/** Press what the card offers: a click where the cursor is, or the card's own button on a phone. */
async function press(page, size, at) {
  if (size === 'phone') await call(page, 'act')
  else await page.mouse.click(at.x, at.y)
}
const pieces = (page, count, what) => page.waitForFunction(count => window.mira.build.pieces.length === count, count, { timeout: 8000 }).catch(() => { throw new Error(what) })

/** The angle between two turns, degrees. */
const turnBetween = (p, q) => 2 * Math.acos(Math.min(1, Math.abs(p.reduce((sum, v, i) => sum + v * q[i], 0)))) * 180 / Math.PI
const apart = (p, q) => Math.hypot(...p.map((v, i) => v - q[i]))

/** The hour the desktop page found, for the phone's. */
let hour = null

async function run(size) {
  const ctx = await browser.newContext(SIZES[size].page), page = await ctx.newPage()
  page.setDefaultTimeout(60000)
  /** What each frame needs to be true, as reasons it is not. */
  const wrong = (now, LINE, needs) => [
    [now.open, 'the card is not open'], [!now.strays.length, `also drawn: ${now.strays.join(', ')}`], [!now.veiled, 'the game is still preparing its picture'],
    [now.cars === 0, `${now.cars} vehicles in front`], [now.ring?.inside, `the ring is not in the free part of the screen: ${JSON.stringify(now.ring)}`], [now.hour === hour, `the hour is ${now.hour}, not ${hour}`],
    [now.stands !== null && now.solid !== null, 'cannot read what stands'], ...needs(now, LINE),
  ].filter(([holds]) => !holds).map(([, why]) => why)
  /** One picture, looked over before and after it is taken. */
  const picture = async needs => {
    const LINE = await page.evaluate(() => window.buildWay.LINE)
    const before = await call(page, 'look'), png = await page.screenshot({ timeout: 30000 }), after = await call(page, 'look')
    return { png, now: after, why: [...new Set([...wrong(before, LINE, needs), ...wrong(after, LINE, needs)])] }
  }
  const frame = async (id, make) => {
    let taken
    try { taken = await make() } catch (e) { taken = { why: [first200(e)], png: await page.screenshot({ timeout: 30000 }).catch(() => null), now: null } }
    owed.delete(`${size} ${id}`)
    const bad = taken.why.length > 0, file = `way-${size}-${id}${bad ? '-FAILED' : ''}.png`
    if (taken.png) await writeFile(path.join(out, file), taken.png)
    if (bad) failures++
    const n = taken.now, r = n?.ring
    console.log(`${bad ? `FAIL ${size} ${id}: ${taken.why.join('; ')}` : `PASS ${size} ${id}`}${n ? ` | says "${n.hint}", tool ${n.tool}, arch ${n.arch ? 'up' : 'off'}${n.arch ? `, another world ${n.picture ? 'shows' : 'does not show'} in it` : ''}, built ${n.pieces.join(' ') || 'nothing'}, standing ${n.stands}, solid ${n.solid}${r ? `, ring at ${[r.x0, r.y0, r.x1, r.y1].map(Math.round).join(' ')}` : ''}` : ''}${taken.png ? ` | ${file}` : ''} (${clock()})`)
    return taken
  }

  try {
    await page.goto(`${base}/?planet=${world}&seed=${SEEDS[world]}&room=archway${world}${size}${Date.now().toString(36)}&vehicle=buggy&autoplay=1&daydream=0`, { timeout: 60000 })
    await page.waitForFunction(() => window.mira?.shell?.playing === true && !window.mira.shell.transitioning && !!window.mira.worldArch && !!window.mira.player && !!window.mira.build, null, { timeout: ENTER_MS })
    const is = await page.evaluate(async () => ({ profile: (await import('/src/core/quality.ts')).resolvedQualityProfile(), agent: /Mobile/.test(navigator.userAgent), touches: navigator.maxTouchPoints, coarse: matchMedia('(pointer: coarse)').matches }))
    if ((is.profile === 'mobile') !== (size === 'phone') || (size === 'phone' && !(is.agent && is.touches && is.coarse))) throw new Error(`the ${size} page is ${JSON.stringify(is)}`)
    const resolved = await page.evaluate(async recipe => {
      const mira = window.mira, { canonicalSeed } = await import('/shared/publicWorldIdentity.ts')
      mira.params.set('bots.count', 0)
      mira.params.set('world.spaceBases', 2)
      return { seed: mira.params.get('world.seed')?.value, wanted: canonicalSeed(recipe), bases: mira.params.get('world.spaceBases')?.value, recipe: mira.planets?.currentPlanet?.()?.id ?? null }
    }, world)
    if (resolved.seed !== resolved.wanted || resolved.bases !== 2 || resolved.recipe !== world) throw new Error(`the world is not ${world}: ${JSON.stringify(resolved)}`)
    const page0 = await page.evaluate(install)
    if (!page0.keeps || !page0.key || !page0.curved) throw new Error(`the page cannot keep a build or has no curve: ${JSON.stringify(page0)}`)
    console.log(`PAGE ${size}: profile ${is.profile}, ${world}, in a room ${page0.live} (${clock()})`)
    // The arch once, to learn where it stands; then off, for the camera and the first frame.
    await archTo(page, true)
    if (!await call(page, 'site')) throw new Error('no arch in this world')
    await archTo(page, false)
    await call(page, 'still')
    const chosen = await call(page, 'choose', [SIZES[size].fov, SIZES[size].fill], 90000)
    if (!chosen) throw new Error('nowhere to stand with the whole ring in sight')
    console.log(`CAMERA ${size}: ${JSON.stringify(chosen)} (${clock()})`)
    await stand(page)
    const day = await call(page, 'hour', [hour], 120000)
    if (!(day?.up > 10)) throw new Error(`no hour with the sun up: ${JSON.stringify(day)}`)
    hour = day.hour
    console.log(`HOUR ${size}: ${day.hour}, the sun ${day.up.toFixed(0)} degrees up (${clock()})`)
  } catch (e) {
    const file = `way-${size}-entry-FAILED.png`
    await page.screenshot({ path: path.join(out, file), timeout: 30000 }).catch(() => {})
    for (const id of FRAMES) { owed.delete(`${size} ${id}`); failures++; console.log(`FAIL ${size} ${id}: ${first200(e)} | ${file} (${clock()})`) }
    await ctx.close().catch(() => {})
    return
  }

  const before = await frame('b-before', async () => {
    const got = await call(page, 'pick', [BLOCK])
    if (got !== `place ${BLOCK}`) throw new Error(`could not take the dome in hand: ${got}`)
    await stand(page)
    const at = await aim(page, size)
    await page.waitForFunction(() => !!window.mira.build.candidate, null, { timeout: 8000 }).catch(async () => { throw new Error(`the dome cannot be built here: ${(await call(page, 'look')).hint}`) })
    await press(page, size, at)
    await pieces(page, 1, 'the dome was not built')
    // The same button puts it down again.
    await call(page, 'pick', [BLOCK])
    // Its arrival plays out, and the ground's detail and the eye's adaptation settle.
    await sleep(6000)
    await stand(page)
    return picture((now, LINE) => [
      [!now.arch, 'the arch is up'], [now.tool === 'none', `${now.tool} in hand`], [now.hint !== LINE, 'the card speaks of the arch'],
      [now.pieces.join() === BLOCK && now.kept.join() === BLOCK, `built ${now.pieces}, saved ${now.kept}`], [now.stands === 1, `standing ${now.stands}`],
    ])
  })

  await frame('c-after', async () => {
    await archTo(page, true)
    const moved = await call(page, 'moved')
    if (!(moved < 0.05)) throw new Error(`the arch stands ${moved} m from where it was`)
    await stand(page)
    // The other world in the ring is made while someone looks at it. The frame says whether it came.
    await page.waitForFunction(() => window.mira.worldArch.pictureSite?.() !== null, null, { timeout: PICTURE_MS, polling: 250 }).catch(() => {})
    await sleep(5000)
    const was = before.now?.camera
    let taken
    // The card says it for four and a half seconds each time it is opened. A picture that comes late is taken again.
    for (let tries = 0; tries < 5; tries++) {
      await call(page, 'pressHead')
      await page.waitForFunction(() => !window.mira.build.opened, null, { timeout: 8000 }).catch(() => { throw new Error('the card did not close') })
      await sleep(500)
      await call(page, 'openCard')
      await page.waitForFunction(() => window.mira.build.opened && window.mira.build.hint.textContent === window.buildWay.LINE, null, { timeout: 15000 }).catch(() => {})
      await call(page, 'hide')
      await call(page, 'still')
      taken = await picture((now, LINE) => [
        [now.arch, 'the arch is not up'], [now.tool === 'none', `${now.tool} in hand`], [now.hint === LINE, `the card says "${now.hint}"`], [!now.unread, now.unread],
        [now.pieces.join() === BLOCK && now.kept.join() === BLOCK, `built ${now.pieces}, saved ${now.kept}`], [now.stands === 0 && now.solid === 0, `standing ${now.stands}, solid ${now.solid}`],
        [was && apart(was.p, now.camera.p) < 0.1 && turnBetween(was.q, now.camera.q) < 0.1 && Math.abs(was.fov - now.camera.fov) < 0.1, 'the camera is not where it was in b-before'],
      ])
      if (!taken.why.length) break
    }
    return taken
  })

  const place = await frame('d-place', async () => {
    const tool = await call(page, 'erase')
    if (tool !== 'erase') throw new Error(`${tool} in hand, not the remove tool`)
    await stand(page)
    await aim(page, size)
    // The line the card opened with has to be over: this one is the tool's own.
    await page.waitForFunction(() => { const b = window.mira.build; return !b.notice && !!b.target && String(b.shownShape).startsWith('place|') }, null, { timeout: 15000 }).catch(() => {})
    await sleep(1500)
    const taken = await picture((now, LINE) => [
      [now.arch, 'the arch is not up'], [now.tool === 'erase' && now.target === BLOCK, `${now.tool} on ${now.target}`], [now.hint.includes(LINE) && now.hint.includes('remove the') && !now.notice, `the card says "${now.hint}"`], [!now.unread, now.unread],
      [now.action === 'Remove' && now.may, 'the Remove button rests'], [now.kept.join() === BLOCK && now.stands === 0, `saved ${now.kept}, standing ${now.stands}`],
      [now.marker?.visible, 'no lit ring on its place'], [now.marker?.clear >= 0.5, `${Math.round((now.marker?.clear ?? 0) * 100)} percent of the lit ring is over the floor`],
    ])
    const lit = taken.now.marker
    if (lit) console.log(`MARKER ${size}: ${lit.radius} m round, ${lit.over.toFixed(2)} m over the arch's floor, ${Math.round(lit.clear * 100)} percent of it over the ground and that floor`)
    return taken
  })

  // And it can be taken away, which also clears the ground for the last frame.
  try {
    if (!place.now?.target) throw new Error('nothing under the remove tool')
    await press(page, size, await aim(page, size))
    await pieces(page, 0, 'the dome was not removed')
    const now = await call(page, 'look')
    if (now.kept.length || now.marker) throw new Error(`still saved ${now.kept}, lit ring ${!!now.marker}`)
    console.log(`PASS ${size} removed: the dome is out of the build and the save (${clock()})`)
  } catch (e) { failures++; console.log(`FAIL ${size} removed: ${first200(e)} (${clock()})`) }

  await frame('a-refusal', async () => {
    if (!(await call(page, 'look')).arch) await archTo(page, true)
    const got = await call(page, 'pick', [IN_HAND])
    if (got !== `place ${IN_HAND}`) throw new Error(`could not take the landing pad in hand: ${got}`)
    await stand(page)
    await aim(page, size)
    await page.waitForFunction(() => !window.mira.build.notice && window.mira.build.hint.textContent === window.buildWay.LINE, null, { timeout: 15000 }).catch(() => {})
    await sleep(1500)
    return picture((now, LINE) => [
      [now.arch, 'the arch is not up'], [now.tool === 'place' && now.kind === IN_HAND, `${now.tool} ${now.kind} in hand`], [now.rule === LINE && now.hint === LINE && !now.notice, `the card says "${now.hint}"`], [!now.unread, now.unread],
      [!now.proposed && !now.may, 'it can be built here'],
    ])
  })
  await ctx.close().catch(() => {})
}

for (const size of sizes) {
  try { await run(size) } catch (e) { failures++; console.log(`FAIL ${size}: ${first200(e)} (${clock()})`) }
}
await finish('not made')
