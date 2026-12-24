// nexus-serve.mjs: the dev server for a capture. Run in the worktree, with the port as its argument or in NEXUS_PORT.
// The same as `npx vite --port $NEXUS_PORT --strictPort --host 127.0.0.1`, but it watches no files. The worktree is
// seconds old, and macOS can report its own files as changed only after the server is up. Vite then restarts under the
// page (ERR_CONNECTION_RESET) or tells it to reload, which shows the "New build available" notice in the picture.
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
const { createServer } = await import(pathToFileURL(createRequire(process.cwd() + '/package.json').resolve('vite')).href)
const server = await createServer({
  server: { port: Number(process.argv[2] ?? process.env.NEXUS_PORT), strictPort: true, host: '127.0.0.1' },
  plugins: [{ name: 'nexus-no-watching', configResolved(config) { config.server.watch = null } }],
})
await server.listen()
server.printUrls()
