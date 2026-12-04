import type { Plugin } from 'vite'

const CONTACT = 'hi@terranlabs.com'
const pages = [
  { path: 'privacy', title: 'Privacy policy', body: `
<p>No ads, and your data is never sold.</p>
<h2>On your device</h2>
<p>Mira saves your settings and world on this browser so you can pick up where you left off. Clearing Mira’s site data removes your local saves, preferences and random analytics identifier.</p>
<h2>In a shared world</h2>
<p>The room server sends other players your display name, vehicle, movement and device type. Your approximate state or country can appear beside your name. To hide it from other players, turn off “Show my location to other players” under Me.</p>
<p>The room keeps world settings and player state so people can reconnect. If a moderator banishes someone, the room stores their display name, a browser identifier or rejoin token, and the duration of the ban.</p>
<h2>Chat and voice</h2>
<p>The server filters and relays text chat to the room. It counts messages without keeping a chat transcript. Other people can read and copy what you send.</p>
<p>Voice is optional. If you enable your microphone, Cloudflare Realtime carries your audio to listeners in your voice channel. You can mute your microphone or leave voice.</p>
<h2>Usage and diagnostics</h2>
<p>Mira sends usage and diagnostic events to its own server, which writes them to Cloudflare Analytics Engine. They include session duration, world and vehicle types, device and graphics capabilities, country and continent, and crash and performance information. A random identifier stored in your browser lets Mira recognize repeat visits. An entry link can also identify a campaign.</p>
<p>These analytics exclude display names, chat messages and room names. Hiding your location from other players controls what they see. It does not turn off geographic usage counts.</p>` },
  { path: 'terms', title: 'Terms of use', body: `
<h2>Playing together</h2>
<p>You can play Mira in your browser without an account. Follow the <a href="/conduct/">conduct rules</a> in shared worlds and respect the host’s choices about chat, voice and room settings. Moderators can mute or remove players from a room.</p>
<h2>Using Mira’s work</h2>
<p>The source code uses the <a href="https://github.com/terran-labs/mira/blob/main/LICENSE.md">PolyForm Noncommercial License 1.0.0</a>. Mira’s writing, screenshots, videos and vehicle meshes have separate <a href="https://github.com/terran-labs/mira/blob/main/LICENSE-CC-BY-NC-SA.md">Creative Commons terms</a>. The project’s <a href="https://github.com/terran-labs/mira/blob/main/NOTICE.md">licensing notice</a> explains attribution, third-party components and the reserved Mira name and logo.</p>` },
  { path: 'conduct', title: 'Conduct in shared worlds', body: `
<p>Give other players room to explore. A chase in Tag is part of the game. Following someone across sessions to harass them is not.</p>
<h2>Names, chat and voice</h2>
<p>Choose a name you are comfortable sharing. Respect a request to stop. Keep insults, threats, impersonation and spam out of the room. Keep personal contact details and other people’s private information out of chat and voice.</p>
<h2>When someone crosses a line</h2>
<p>Select a name in chat to mute their messages for this visit. Room moderators can mute, eject or banish a player from that room. If you need to report a problem, describe what happened and when. Leave private details out of your message.</p>` },
]

function documentFor(page: typeof pages[number]) {
  const links = pages.map(item => `<a href="/${item.path}/"${item === page ? ' aria-current="page"' : ''}>${item.title}</a>`).join(' ')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${page.title} | Mira</title>
<style>:root{color-scheme:dark;font:17px/1.6 system-ui,sans-serif;background:#090c13;color:#ececf0}body{max-width:41rem;margin:auto;padding:clamp(1.25rem,5vw,4rem)}a{color:#acd5ff;text-underline-offset:.2em}h1,h2{line-height:1.2}h1{font-size:2.1rem}h2{margin:1.6em 0 .4em;font-size:1.25rem}p{margin:.6em 0}footer{margin-top:2rem;border-top:1px solid #414955;padding-top:1rem}nav{display:flex;gap:.4rem 1rem;flex-wrap:wrap}</style></head>
<body><header><a href="/">Mira</a></header><main><h1>${page.title}</h1>${page.body}
<h2>Contact</h2><p><a href="mailto:${CONTACT}">${CONTACT}</a></p></main><footer><nav aria-label="Policies">${links}</nav></footer></body></html>`
}

export function legalPages(): Plugin {
  return {
    name: 'mira-legal-pages',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = req.url?.split('?')[0]
        const page = pages.find(item => path === '/' + item.path || path === '/' + item.path + '/')
        if (!page) return next()
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(documentFor(page))
      })
    },
    generateBundle() {
      for (const page of pages) this.emitFile({ type: 'asset', fileName: page.path + '/index.html', source: documentFor(page) })
    },
  }
}
