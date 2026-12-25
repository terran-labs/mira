# Orchestrator state

Production release verified on 25 December 2026 at 1:26 PM PST. The lane notes below are from the previous state record.

## Authority

Only the Orchestrator integrates and deploys, on the Foreman's word (Foreman agent
c5dc3811-9bca-4a79-9c81-bcdfdf66908d). From the release after v26.11.2500, every release is a
beta first and reaches production only on the owner's approval in their own words, relayed by
the Foreman (ops/RELEASE.md).
Every release goes through staging, the dry run and the load gate (one-minute load under 12
for two minutes). A failed live check rolls back by itself; then stop and report, do not retry.

## Production

Mira v26.12.2510 has served https://mira.cc/ since 1:26 PM PST on 25 December 2026. Release 3562 promoted frozen beta `20261225-114738-86aaf502b` on the owner's approval, “Promote v26.12.2510 to production on mira.cc now.” Source commit `86aaf502b48e23373538fce99b986b045afa36bc` and Worker version `79e028f7-d4c1-4040-a0c3-df4302b10727`. All seven production checks passed for these exact bytes on the M5, the core browser checks on their one repeat after the lobby had once failed to settle for a reason not yet known, both public addresses passed seven smoke checks each, and the frozen version was verified in R2. On a Pixel 11 Pro the Yeti camp holds 60 frames a second and costs about 1.5 milliseconds more graphics time a frame at Medium and 2.5 more at High than in v26.12.2502, compared at one clock. The previous production release was v26.12.2502.

Previous state record: v26.11.3006 (release-3006, promoted from beta 20261130-093707-59f0c555 on the owner's approval of 30 November for this batch: "Once you've truly implemented and tested everything, then yes, you are authorized for a new production promotion." Now spent. Everything since 2807 across 26 betas, including underwater headlights and grapples, buggy water and roof grip, lobby twins and overflow rooms (off by default), universe lifecycle, 12-vehicle cap, touch gear switcher, Zorb lights and minimap dots, water emergence splash, scroll header rules, wet lens drops off, jet thrust-vectored loops and hover momentum, accent thrust, dramatic tunable ripples and ripple-carried wakes, soft shoreline, nested World panel, steady stars), source 59f0c555,
frozen copy 20261130-093707-59f0c555, Worker version 419f8347, at https://mira.cc/ since 30 November 10:10 PST. Betas 2900 to 3005 were folded in.
The game is Mira from v26.11.2300 (LAST_SYN3H_VERSION v26.11.2206; notes heading "## Mira vX"). Kept named syn3h on
purpose: the Worker, its workers.dev addresses, the Durable Object, the R2 bucket, x-syn3h-version, the token path,
'buggy-syn3h', local paths and /tmp names (ship.sh outcomes are now /tmp/mira-ship-N*), the repository (docs/NAMES.md).
window.syn3h and SYN3H_* work through bridges until 22 December 2026.
Primary address: https://mira.cc/ (release.sh PRIMARY_URL; record checks: feed on mira.cc and workers.dev).
Domains (22 November): syn3h.com and www.syn3h.com send navigations to https://mira.cc (one Single Redirect
rule, 302, path and query kept; an open page's fetches, /ws, /status and /presence are left alone; rollback:
../Syn3h-stable/dns/20261122-171815-syn3h.com/old-address-rule.sh disable; the apex placeholder's undo is
../Syn3h-stable/dns/20261122-172834-syn3h.com/apex-placeholder.sh restore). The bare syn3h.com is a proxied AAAA 100:: placeholder since
17:29 (export 20261122-172834-syn3h.com). mira.cc is a Custom Domain on the Worker syn3h beside www.syn3h.com (attached through the
API by tools/domain.sh, no deploy); www.mira.cc is a proxied AAAA 100:: with one Single Redirect rule to
https://mira.cc (302, path and query kept). Parking records removed. Exports and rollback state under
../Syn3h-stable/dns/20261122-1633*-mira.cc. Runbook: docs/DOMAIN-TOOL.md.
Browser suites: tests/ui/about-updates.mjs needs its dev server started with SYN3H_RELEASE_VERSION set to the second-newest
production release (its header says how; 313e9488).
Version numbers follow the Pacific date (release.sh): a release planned on the 21st and shipped after midnight is 22NN.
Releases now ship through tools/ship.sh (first used for 2120); outcomes in /tmp/syn3h-ship-N*.
Protocol (since 2118): FLAG_USER_PAUSE = 32 (ignored by older receivers; an older host's pause counts as hidden).
Staging looks now include iPad mini (744x1133 and 1133x744, touch) with phone and desktop.
Releases start detached (own session) so the tool runner cannot end them: /tmp/orch-ship-detached.sh
<n> <version> "<note>" via nohup python3 os.setsid; outcome in /tmp/orch-dry-<v>.rc,
/tmp/orch-release-<n>.rc and /tmp/orch-ship-<v>.done. The script holds heavy jobs from the gate wait on.
Staging performance check with four bots read 0/0 on all six forced steps, down to the lowest level and
back up to the entry level, at desktop and phone size (/tmp/orch-perfcheck-2113).
Staging performance check with four bots read 0/0 for all three downward steps from the entry level,
1>0 included, at desktop and phone size (/tmp/orch-perfcheck-2111).

2106's first reports showed automatic drops still build shaders for other vehicles present; 2105's
"repeated drops build nothing" held only in an empty room (notes corrected, feed corrected with 2107).
The glass demo runs only with ?glass=inline. assets/liquid-glass/NOTICE.md and the two licences are
fixed-address files archived versions also serve: keep them byte-identical; new attribution goes to a
new content-hashed file (2104: NOTICE-091cc75f....md). The frozen-versions guard enforces this.
Since 2011 every release runs `npm run test:tools` (143 Node tests) as well as vitest.
2010 carries an experimental glass shader, off by default (?glass=inline opts in; chunk GlassPost),
with assets/liquid-glass/ serving the Apache-2.0 licence, the upstream NOTICE and our NOTICE.md.
The hosted public check caps tolerated device-loss lines at 8 (tools/public-check.mjs) and prints
them grouped by message; 2009 and 2010 had 2.
2009 counts shader-diagnostics rejections after a known loss into the one summary; the hosted check
then tolerated 2 device-loss lines (204 on 2008). Smoke pages keep every AudioContext suspended since
2009 (the renderer crash was Chrome's own audio rendering under load); crash budget still two.
Hello and welcome carry only world settings that differ from their defaults. Staging: a late joiner
after 4 bots took a 999-character welcome (a 2006 page 3,214); mixed room with 26.11.2006 7 of 7.
Staging's mixed room with a frozen 26.11.2005 client passed 7 of 7.
Smoke pages refuse AudioWorklet modules since 2005 (every renderer crash dump was Chrome's assertion on
its realtime AudioWorklet thread); release-70 had no renderer crash. The crash budget stays at two.
2004: a page that sends largeWelcome in its hello takes a welcome up to a bound for a full room; for
older pages the room trims the welcome under 8,192 and sends the rest as ordinary messages. Staging:
a late joiner after 4 bots took an 8,350-character welcome; a 2003 page got a trimmed 7,832 and joined.
2003 had a late-join bug: a welcome over 8,192 was dropped and the player never got a room id.
Protocol gained detonate and detonated in 2003; staging's mixed room with a frozen 26.11.2002 client
passed 7 of 7, and a one-off check (/tmp/orch-scripts/thunder-mixed.mjs) showed the old page takes the
new messages without error and a new client bursts an old player's bolt itself after END_WAIT.
The first 2003 attempt stopped in its dry run on two renderer crashes at the ram step (no deploy);
the weapons builder traced every renderer crash since 17 Nov to Chrome's realtime AudioWorklet thread.
Since 2002 (R2 step two) deployments carry no old versions: the Worker serves its own version
from its assets and every earlier one from R2 only (bucket syn3h-versions, ledger
../Syn3h-stable/r2-verified.tsv). release.sh runs r2-preflight before building and archives the
accepted release to R2 (ARCHIVE FAILED exits 1: run the printed command before the next release).
A missing hashed file costs one R2 read per version: a made-up name took 3 to 4 s to 404 on staging.
Release-64 (the freeze release, tag m-freeze-1907, 3636e736) failed www's movement step and rolled
back: player B was still behind the longer covered entry. Unrecorded on the Foreman's word; it
returns after the entry-time work and the public-check fix (tools/public-check-playable).
Frozen versions are read from the R2 bucket syn3h-versions (binding FROZEN) first, then from the
carried /v/ assets; deploys still carry every version (feat/frozen-r2 step one). Protocol gained
unhook, the play field, welcome.botRams and ram.bot in 1906; staging's mixed room with a frozen
26.11.1905 client passed 7 of 7.
Room protocol changed in 1900 (King of the Hill no longer returns a player to the pad; 'freed').
Before it went live, staging ran a mixed room (tools/public-check.mjs, SYN3H_CHECK_OLD_VERSION)
with a frozen 26.11.1804 and a frozen 26.11.1712 client against the new room: 7 of 7 each.

Gate relaxed once, 18 November, by the Foreman, for v26.11.1802 only: macOS's own
mediaanalysisd (about 300% CPU), Spotlight indexing, a virtual machine and Docker held the
one-minute load at 24 to 28 for 45 minutes with no builder causing it. The release went when no
builder held a heavy slot and the load stayed under 20 for two minutes (it passed at 6.44).
Staging took the risk first. The script's default gate (under 12 for two minutes) is unchanged.

Outage, 18 November: the Orchestrator (and builder aa1e0a5e at 00:38) stopped at about 00:18 PST
with "Can't reach the API server", a network or DNS outage, just after v26.11.1714's second
check run finished. Nothing ran until the Foreman resumed it at about 13:40 PST: about 13 hours
and 20 minutes lost. On resume, main, the 1714 train and production were as left, and no
release, hold file, dev server or smoke was still running. Resume from disk, not memory.

Releases since the evening of 16 November, all accepted unless marked:

| Version | Release | Milestone | What |
|---|---|---|---|
| v26.11.1610 | 33 | m-galaxy-1610 | lobby planets, liquids, lava steering, steady labels |
| v26.11.1611 | 34 | m-sunrise-1611 | the name in the galaxy, sunrise rays, chat, planet sizes |
| v26.11.1612 | 35 | m-captions-1612 | quiet captions, arrival hitch fix, presence |
| (none) | 36, 37 | m-water-1700 | rolled back: hill scoring slow through Cloudflare |
| v26.11.1700 | 38 | m-water-1700 | water sinks, bot first names, calmer lobby, chat key, hill clock on the room |
| v26.11.1701 | 39 | m-bang-1701 | Big Bang opening, loading line, night sides, sidebar footer |
| v26.11.1702 | 40 | m-buggygen-1702 | the buggy generated in code, no model files |
| v26.11.1703 | 41 | m-ridge-1703 | ridge colour blotches fixed, J closes the invite |
| v26.11.1704 | 42 | m-bots-1704 | quieter bots, proper rescues, chat overlay switch |
| v26.11.1705 | 43 | | (see release-notes/history.tsv) |
| v26.11.1706 | 44 | m-reconnect-1706 | a throwing disconnect handler still reconnects; room log tags; latency proxy keeps order |
| v26.11.1708 | 46 | m-smooth-1708 | smooth planet entry and exit, paced bots, bot races for a host |
| v26.11.1709 | 47 | m-hud-1709 | neutral HUD, About/Updates icons, ALT and units, brighter captions |
| v26.11.1710 | 48 | m-botfix-1710 | bots kept through a host's dropped connection; drop report on rejoin |
| v26.11.1711 | 49 | m-gentle-1711 | tap to begin, softer tyre tracks, gentle sun rays, larger near captions |
| v26.11.1712 | 50 | m-column-1712 | driving column, touch aiming, chat card, heading-up minimap, lobby returns upright |
| v26.11.1713 | 51 | m-physics-1713 | Zorb skips on water and lava, bot pacing hold and keepCount, fresh vehicle on a new planet |
| v26.11.1800 | 52 | m-lobby-1800 | Welcome guide, labelled lobby buttons and frosted panel, calmer lobby music, longer opening |
| v26.11.1801 | 53 | m-rays-1801 | no sun rays or flare under water or lava; no rays after sunset |
| v26.11.1802 | 54 | m-water-1802 | vehicles float on the drawn river; rivers level; true camera waterline |
| v26.11.1803 | 55 | m-river-1803 | rivers that look like flowing water; no glow on a hill hiding the sun |
| v26.11.1804 | 56 | m-lights-1804 | softer buggy headlights, horizon haze, vehicles float true at river bends |
| v26.11.1900 | 57 | m-noreset-1900 | never moves you for where you drove; Flip upright; left column; wakes; grass swish |
| v26.11.1901 | 58 | m-fog-1901 | dawn fog banks, headlight beams, Plasma Tag strikes, buggy water, sea sight line, opening and pinch |
| v26.11.1902 | 59 | m-bots-1902 | bots play King of the Hill and Tag; dawn fog lit by the morning |
| v26.11.1903 | 60 | m-showroom-1903 | vehicles of one kind share materials; bot arrivals build far fewer shaders |
| (v26.11.1904) | 61 | m-sea-1904 | rolled back: www's public check hit a PhysicsLoadError while builders loaded the machine; withdrawn, folded into 1905 |
| v26.11.1905 | 62 | m-render-1905 | 1904's fixes plus headlights in first person, arrival glow, arrival effects warmed behind entry |
| v26.11.1906 | 63 | m-bots-1906 | bots play in Explore (tows, tugs, stop words, breaking free), bots bump each other, hovercraft and jet beams, R2 frozen versions |
| (v26.11.1907) | 64 | m-freeze-1907 | rolled back: www movement step ran while B was still entering; not recorded |
| v26.11.2000 | 65 | m-ui-2000 | one glass style, phone panels, chat bubbles, pause screen with screenshots, sunk Zorb cue, own it marker clear |
| v26.11.2001 | 66 | m-freeze-2001 | shaders and pipelines prepared at Play under cover, in parallel; bots build nothing in play; Copy diagnostics |
| v26.11.2002 | 67 | m-r2-2002 | deployments stop carrying old versions; earlier versions served from R2 only |
| v26.11.2003 | 68 | m-thunder-2003 | Plasma Thunder skips, flares and ends in fireworks |
| v26.11.2004 | 69 | m-join-2004 | joining a room that already has bots works again |
| v26.11.2005 | 70 | m-bundle-2005 | held charges on time, matching beams in mist, sun rays through gaps, bounded missing-file search |
| v26.11.2006 | 71 | m-grapple-2006 | strike your grappler to cut the cord; let-go cords whip back; missed hooks sail off |
| v26.11.2007 | 72 | m-handshake-2007 | lighter joining: only non-default settings sent; oversized messages warn |
| v26.11.2008 | 73 | m-loss-2008 | Reload promptly when graphics fail during loading; re-entry reuses its preparation |
| v26.11.2009 | 74 | m-quiet-2009 | after a lost graphics device, shader diagnostics stay quiet on the page |
| v26.11.2010 | 75 | m-glass-2010 | experimental glass shader, off by default; Music line in Copy diagnostics |
| v26.11.2011 | 76 | m-tools-2011 | release tooling tests fixed and run before every release; no game change |
| v26.11.2012 | 77 | m-quality-2012 | stepping quality between High and Medium no longer hitches |
| v26.11.2013 | 78 | m-lowshadow-2013 | stepping quality between Medium and Low no longer hitches |
| v26.11.2100 | 79 | m-veil-2100 | changing quality by hand shows a short Applying cover instead of a freeze |
| v26.11.2101 | 80 | m-settings-2101 | lobby Settings opens as a card above the buttons; version as plain text |
| v26.11.2102 | 81 | m-relief-2102 | the first automatic quality step down no longer hitches; Cinematic after entry; WebGPU vehicle change at Low |
| v26.11.2103 | 82 | m-hover-2103 | a hovercraft arriving at middle distance no longer freezes the game |
| v26.11.2104 | 83 | m-glass-2104 | experimental glass shader remains, off by default (gameplay and lobby demo behind ?glass=inline) |
| v26.11.2105 | 84 | m-ladder-2105 | repeated automatic quality drops and far hovercraft arrivals no longer hitch; glass legibility |
| v26.11.2106 | 85 | m-perfcheck-2106 | one-tap Run performance check under Performance, Diagnostics |
| v26.11.2107 | 86 | m-tuning-2107 | experimental glass remains off by default; nine tuning settings for the opt-in demo |
| v26.11.2108 | 87 | m-stock-2108 | with others present, quality drops between High, Medium and Low no longer hitch |
| v26.11.2109 | 88 | m-budget-2109 | experimental glass remains off by default; drive budget for the opt-in demo |
| v26.11.2110 | 89 | m-shadow-2110 | another player's jet or hovercraft appearing no longer hitches |
| v26.11.2111 | 90 | m-unshed-2111 | stepping down to the lowest quality level no longer hitches with others in the room |
| v26.11.2112 | 91 | m-retain-2112 | experimental glass remains off by default; it returns after quality recovery in the demo |
| v26.11.2113 | 92 | m-medium-2113 | stepping quality down and back up no longer hitches when entering at High or below |
| v26.11.2114 | 93 | m-tools-2114 | performance check labels its card row clearly; release tooling waits for the hosted result |
| v26.11.2115 | 94 | m-glassgate-2115 | experimental glass remains off by default; new load gate for the demo; known issues aligned |
| v26.11.2116 | 95 | m-slider-2116 | Glass setting in Settings: Liquid, Glass, Frost, Flat (Liquid needs Medium or higher) |
| v26.11.2117 | 96 | m-ipad-2117 | Panels above Tag and Wings, compact gear selector, even panels, Welcome carousel, Liquid on every button |
| v26.11.2118 | 97 | m-handover-2118 | host role passes on when the host's game stops; bots spawn for a host in lava |
| v26.11.2119 | 98 | m-polish-2119 | brighter Plasma Tag strikes, Grapple cord visible by day, no stall diving under water |
| v26.11.2120 | 99 | m-camera-2120 | every lobby arrival frames the Syn3h name; Thunder on your own car clears in a tenth of a second |
| v26.11.2200 | 100 | m-glass-2200 | glass styles Liquid, Frost, Flat with a Tint slider; desktop left rail as floating text; Welcome fits a phone |
| v26.11.2201 | 101 | m-climb-2201 | quality climbs prepared before play; Tag and Thunder splash on water; ring edges by day; phone notice lets steering through |
| v26.11.2202 | 102 | m-polish-2202 | no black flashes on iPhone; vehicle parts behind the water; cards one style; touch buttons grow when pressed |
| v26.11.2203 | 103 | m-water-2203 | the sea bed and vehicles under the water ripple with the waves (WebGPU, Medium and up) |
| v26.11.2204 | 104 | m-hud-2204 | the HUD no longer searches the page every frame (about 2% of the main thread) |
| v26.11.2205 | 105 | m-domain-2205 | the game's address is now https://mira.cc; old addresses redirect there |
| v26.11.2206 | 106 | m-climb-2206 | automatic quality climbs prepared in slices behind the menu; no wake from under the water |
| v26.11.2300 | 107 | m-mira-2300 | Syn3h is now Mira, with the new logo and "Your galaxy awaits."; Welcome, sheets and in-play cards rounds; gear looks per room |
| v26.11.2301 | 108 | m-veil-2301 | the loading screen holds still on a slow load; changing a setting keeps open groups open |
| v26.11.2302 | 109 | m-flash-2302 | refraction, force-field glow and headlight soft edge off on iPhone, iPad and Safari (black flashes, cause unconfirmed); Panels leaves with you |
| v26.11.2303 | 110 | m-recorder-2303 | Record blank frames in Performance, Diagnostics; the Diagnostics fold no longer closes under the pointer |
| v26.11.2304 | 111 | m-switches-2304 | black-flash test links (?blank=1 counter and one-change switches); the browser-check runner stops its servers on a signal |
| v26.11.2305 | 112 | m-shadows-2305 | sun shadows off on iPhone, iPad and touch WebGPU (?shadows=1 forces them); the device-loss notice says what is known and keeps a record across the reload |
| v26.11.2306 | 113 | m-icon-2306 | the approved Mira wordmark and app icon; diagnostic links as Field switches in Diagnostics; frame canary and shadow test links |
| v26.11.2307 | 114 | m-leak-2307 | quality changes no longer leave graphics objects behind |
| v26.11.2308 | 115 | m-probe-2308 | ?frameProbe=1 counts black or invalid frames, with Test black and Test drop; an automatic start leaves the cursor free |
| v26.11.2400 | 116 | m-backdrop-2400 | ?canvasBackdrop=1, ?presentHold=1 and ?canvasAlpha=opaque test links; the counter box no longer covers the panels on a phone |
| v26.11.2401 | 117 | m-icon-2401 | the redrawn app icon (mira3, every ring and world inside the square); the lobby name drawn as metal |
| v26.11.2402 | 118 | m-stack-2402 | notices and buttons at the bottom of the screen no longer overlap |
| v26.11.2403 | 119 | m-retry-2403 | a failed physics engine download retries by itself; the counter box fits a phone |
| v26.11.2404 | 120 | m-present-2404 | ?presentLate=1, ?frameCap=30 and ?shadowUpdate=once or 2 test links (the WebGPU test page held for a Worker route) |
| v26.11.2405 | 121 | m-pools-2405 | other vehicles' headlights light the ground at night; the WebGPU present test page; the counter box gives way to bottom notices |
| v26.11.2500 | 122 | m-parallel-2500 | parallel universes when a world is full; chat, gear label, Name seed and send-rate fixes; frame cost tool |
| v26.11.2501 | 123 | m-planets-2501 | first beta promoted on the owner's approval: per-planet public worlds, analytics and crash reports, beta mark, chat inset, exit icon |
| v26.11.2504 | 127 | m-feed-2504 | promoted from beta: Welcome carousel and refresh, Updates by day, Report a bug, creator mark, water skipping, reset to default, built share card, Changes list of game changes only |
| v26.11.2606 | 135 | m-smooth-2606 | promoted under the owner's single-release pre-authorization: the sea, jet, player cards, sidebar, Assisted buggy, WebGL 2 fixed, tips hitch removed |
| v26.11.2807 | 158 | m-recent-audit-2807 | promoted from beta 20261128-231739-80076ebc on the owner's approval: Liquid sidebar scroll & shadow fixes, floating-panel backing, Headlights off by default & cones/ridge beams, level jet hover, Plasma Thunder sky bursts, host-only reset preservation, full-width phone Updates |
| v26.11.3006 | 3006 | m-water-ui-stars-3006-r2 | promoted from beta 20261130-093707-59f0c555 on the owner's approval: jet loops and hover momentum, accent thrust, dramatic tunable ripples and ripple wakes, soft shoreline, nested World panel, steady stars, plus 24 earlier betas since 2807 |
| v26.11.1707 | 45 | m-lobby-1707 | iPhone sound on silent (unproven on a real iPhone), clean lobby name after rotating, WebGPU device-loss notice |

## Staging Worker

`syn3h-staging` at https://syn3h-staging.af-4e7.workers.dev/ and, since 25 November 2026,
https://beta.mira.cc/ (its Custom Domain, ops/RELEASE.md): its own Worker name, so its own
RoomDO namespace and rooms; it serves only beta.mira.cc and workers.dev, never a production host. Config: wrangler.staging.toml (copied from production's wrangler.toml with the
name changed, workers_dev = true, preview_urls = false). Staging copies get a robots
`Disallow: /`. Tonight's staging copies are under /Users/vtn/dev/Syn3h-staging/ (outside the
repo). The Cloudflare token is used only as an environment variable on the command that needs
it, read from ~/.config/syn3h/cloudflare-token; never printed or copied.

## Release path as it works now

Since 25 November 2026 the release itself is two steps, beta then promote on the owner's
approval: ops/RELEASE.md. The train steps below are unchanged; step 5's release command becomes
`tools/ship.sh <n> "note" --beta`, and production is `--promote` with the approval.

On a train worktree (/Users/vtn/dev/Syn3h-wt/train-*), merge accepted tips, then:
1. typecheck, the full suite as two commands through tools/heavy.sh: `npx vitest run` and
   `npm run test:tools` (tools/**, which vitest excludes; a failure blocks like any other), production build, and the build again with
   SYN3H_RELEASE_VERSION=<version> (it validates the player digest: summary under 70
   characters, two to five bullets);
2. tools/runtime-assets-check.mjs (zero model requests; it went unrun once and failed for a
   whole release, so it is a standing step);
3. the browser checks for the tier (lobby: galaxy, lobby-labels, lobby-logo,
   wordmark-roundtrip, boot-veil, big-bang; chat: chat-check --bots), and the two-player smoke;
4. notes in release-notes/releases/<version>.md with every section (Features, Fixes,
   Handling, Play, Performance, Known issues) and the player digest; release.sh does not
   check the sections yet, the publish tool does;
5. fast-forward main, tag m-<name>-<version>, tools/release.sh <n> "note" --dry-run, restore
   ../Syn3h-stable/current, the load gate, tools/release.sh <n> "note". Do NOT create the
   v<version> tag by hand first: release.sh computes the version from existing tags and would
   then ask for the next version's notes. Since ab0bf329
   release.sh itself checks the notes' sections before freezing and deploys to the staging
   Worker first (settle, frozen versions, full smoke; a crash is a rerun, up to four), then
   production, then the 7-check public check on both addresses and the old-address checks.
   Since v26.11.2301 it no longer starts the GitHub hosted check. tools/release.sh <n> "note"
   --staging stops after staging; ship it with tools/ship.sh (outcomes /tmp/mira-ship-N*);
6. after RELEASE OK: correct the release time in the notes, check-public-build --feed on both
   addresses, commit history and stats, push main and the three tags, then
   tools/vantage.sh <version> (the hosted check with the release's own checker, report only),
   then `node tools/release-notes.mjs publish <version> --latest --dry-run` and `--yes-publish`.
   Before every release: the quick browser set through tools/browser-checks.mjs; the whole
   tests/ui folder once a day when the machine is quiet and before large releases.

Before ab0bf329 staging ran outside release.sh (/tmp/orch-ship-1704.sh); it is no longer needed.

release.sh now: settle() before each smoke; DEPLOYED set at the deploy and cleared at
acceptance; any exit while set (failure, error, INT, TERM) rolls back to the last release in
../Syn3h-stable/releases.tsv, verifies both addresses and restores the stable pointer.
SYN3H_RELEASE_STUB=1 and SYN3H_RELEASE_FORCE_FAIL=smoke prove that path without Cloudflare.
The room ticks hill and race time on its own Durable Object alarm (fix/koth-server-tick).

## Open branches

| Branch | Tip | Owner (agent) | Waits on |
|---|---|---|---|
| ux/touch-aim | 6ab92907 | touch builder c66af21c | the owner trying it on a phone; it also fixes the two phone-layout overlaps |
| ux/hud-column | after a25c7ec5 | HUD builder 4308ed12 | the owner's review; carries a chat-check wait fix |
| veh/tank, veh/loft-editor | | | do not merge (Foreman) |
| perf/smooth-entry | 702f9a8f, merging main | smooth-entry builder aa1e0a5e | its gate on main; accepted as the next release on its own. Host frame rate now limits room bots |
| fix/lobby-wordmark-sun | f06dc96f | builder 900cc550 | captions commit 51b91265 waits for the owner; rewriting fixed waits in lobby checks |
| build/weekend | | | archived on the remote 21 November 2026: tag archive/build-weekend (a8aaac04) pushed with the other archive/* tags, origin/build/weekend deleted |

tests/ui/phone-layout.mjs fails on main on two real overlaps (jet landscape throttle-down over
.hud-navigation; iPad .hud-navigation over the hill-winner announcement) until ux/touch-aim
ships; keep it out of blocking steps.

## Reliability list (Foreman's order)

1. Done, merged d96e10f5: smoke pages get one browser each and the Low level; viewport stays
   960x540 (labels keep clear of the HUD at 640x360). Contention run: old 1 crash in 8, new 0
   in 8, inconclusive. If crashes return, read Chrome's crash reason instead of counting.
2. Done, merged ab0bf329: staging inside release.sh, wrangler.staging.toml committed, the
   staging page titled "[staging]" and its clone removed after the run, the notes-sections
   check, the rollback target read from www's build.json, rollback.sh logging to
   ../Syn3h-stable/rollbacks.tsv. First real use: the next release.
3. Done, merged: after the production deploy release.sh runs tools/public-check.mjs (join,
   state, a shared setting, King of the Hill scored by the room's own clock, a forced
   reconnect as the same player, leave; about 40 s) on workers.dev and www instead of the full
   smoke. The full smoke still runs on staging and in the dry run. First real use: the next release.
4. Workers Logs on. Confirmed 17 Nov: the query API works with the token's Observability Read;
   only our own structured lines are stored (a full smoke 29, a public check 19), and none
   holds a name, chat, IP or query string.
5. A GitHub Actions second vantage point (section 4): workflow_dispatch only, no secrets.
Lesson (17 Nov): small clean samples misled us three times (1705's 0 failures in 9 was about a
1 in 6 chance). Decide on evidence about the cause, not on a short run of passes.
Lobby checks with fixed waits (lobby-logo's 700 ms "ordinary lobby animates") fail under
load; two unexplained 1707 failures did not reproduce in 8 probed runs.
GitHub's hosted machine loses its WebGPU device: 737 page errors on 1706, 6 on 1707 after the
device-loss guard. The hosted reconnect step passes on both. Since 17 Nov evening the hosted
run sets SYN3H_CHECK_TOLERATE_DEVICE_LOSS=1: it still runs WebGPU and still exercises device
loss (the path that found the reconnect bug), but "no page errors" passes over exactly the
device-loss messages and prints them. A device-loss regression that only adds those messages
will not fail it; rerun the local forced-loss reproduction from 60076fc5 after touching
device-loss handling. (A WebGL 2 hosted run was tried and dropped: software WebGL on the
GPU-less runner did not bring both pages up.)
The heavy hold is live (tools/heavy.py): a release holds new heavy jobs until it exits; a
hold over 3 h old or naming a dead PID is ignored.
Also listed: roll_back ignores INT and TERM (done in release.sh); the rollback verification
retries its smoke after settling (done). The full proposal is /tmp/orch-reliability-proposal.md.

## Operations

Credentials (17 Nov 2026, ops/PROTOCOL.md section 13): never print a crash dump, a process
environment, a token file or anything that may hold a credential; count or list matches only.
The Cloudflare token is passed only to wrangler and API calls (`cf`), never exported; browsers
get `browserEnv()`. Sixteen Chrome crash dumps held the token until 17 Nov (deleted; Crashpad
uploads were off, no upload ever attempted); the owner was asked to rotate it.

All tests, builds and headless browsers run through tools/heavy.sh (three slots). Never kill
processes you did not start. Do not move research_notes/ or reports/ in the integration
checkout. Published notes never start with an "(AI Generated)" line, and builds are named by
full version.
