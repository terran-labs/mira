#!/usr/bin/env node
/** Serve a frozen client and its matching room protocol in one process.
 * node tools/serve-stable.mjs --dir ../Syn3h-stable/current --port "$PASEO_PORT"
 * Restart explicitly after promoting. The current symlink is resolved only once.
 */
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { resolve, join, relative, extname, isAbsolute } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { pipeline } from 'node:stream/promises';

const mime = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.mjs':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.json':'application/json', '.map':'application/json', '.wasm':'application/wasm', '.svg':'image/svg+xml', '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.webp':'image/webp', '.ico':'image/x-icon', '.mp3':'audio/mpeg', '.ogg':'audio/ogg', '.wav':'audio/wav', '.woff':'font/woff', '.woff2':'font/woff2', '.ttf':'font/ttf', '.glb':'model/gltf-binary', '.ktx2':'image/ktx2', '.txt':'text/plain; charset=utf-8', '.webmanifest':'application/manifest+json' };
const inside = (root, file) => { const p = relative(root, file); return p !== '..' && !p.startsWith('../') && !isAbsolute(p); };

async function exists(filePath) {
  try { await access(filePath); return true; }
  catch { return false; }
}

export async function serveStable({ dir, port, channel: namedChannel }) {
  const snapshot = await realpath(resolve(dir));
  const root = await realpath(join(snapshot, 'dist'));
  const snapshotRequire = createRequire(join(snapshot, 'package.json'));
  const fallbackRequire = createRequire(import.meta.url);
  // Snapshot node_modules symlinks made from removed temporary worktrees can dangle; fall back to this repo's installed tools while keeping server/room code pinned to the snapshot.
  const loadDep = name => {
    try { return snapshotRequire(name); }
    catch (err) { if (err?.code !== 'MODULE_NOT_FOUND') throw err; return fallbackRequire(name); }
  };
  const { tsImport } = loadDep('tsx/esm/api');
  const options = { parentURL: pathToFileURL(join(snapshot, 'package.json')).href, tsconfig: join(snapshot, 'tsconfig.json') };
  const loadSnapshotModule = rel => tsImport(pathToFileURL(join(snapshot, rel)).href, options);
  const loadOptionalSnapshotModule = async rel => (await exists(join(snapshot, rel))) ? loadSnapshotModule(rel) : null;

  // Never import protocol/room/registry classes from the live checkout: a mismatch can corrupt a room.
  const roomMod = await loadSnapshotModule('server/room.ts');
  const protocolMod = await loadSnapshotModule('shared/protocol.ts');
  const utilMod = await loadSnapshotModule('server/util.ts');
  const registryMod = await loadOptionalSnapshotModule('server/registry.ts');
  const presenceReporterMod = await loadOptionalSnapshotModule('server/presenceReporter.ts');
  const lobbyPopulationMod = await loadOptionalSnapshotModule('server/lobbyPopulation.ts');
  const publicSearchMod = await loadOptionalSnapshotModule('server/publicSearch.ts');
  const publicWorldCreationMod = await loadOptionalSnapshotModule('server/publicWorldCreation.ts');
  const sharedPublicRoomsMod = await loadOptionalSnapshotModule('shared/publicRooms.ts');
  const sharedPublicSearchMod = await loadOptionalSnapshotModule('shared/publicSearch.ts');
  const sharedVanityAliasesMod = await loadOptionalSnapshotModule('shared/vanityAliases.ts');
  const { channelOf } = await tsImport(new URL('../shared/channel.ts', import.meta.url).href, options);
  // Load the shared Node HTTP/WS room wiring from the snapshot when available, falling back to
  // this repo's helper for snapshots frozen before server/nodeRoomServer.ts existed; every room,
  // registry, and protocol class passed into it remains strictly pinned to the snapshot.
  const nodeRoomServerMod = (await loadOptionalSnapshotModule('server/nodeRoomServer.ts'))
    ?? await tsImport(new URL('../server/nodeRoomServer.ts', import.meta.url).href, options);
  const { WebSocketServer, WebSocket } = loadDep('ws');

  const service = nodeRoomServerMod.createNodeRoomService({
    Room: roomMod.Room,
    CLOCK_MS: roomMod.CLOCK_MS,
    WebSocketServer,
    WebSocket,
    roomName: utilMod.roomName,
    parseRequestUrl: utilMod.parseRequestUrl,
    maxClientFrameBytes: protocolMod.maxClientFrameBytes,
    CLOSE_BUSY: protocolMod.CLOSE_BUSY,
    CLOSE_ROOM_UNAVAILABLE: protocolMod.CLOSE_ROOM_UNAVAILABLE,
    MAX_ROOM_PLAYERS: protocolMod.MAX_ROOM_PLAYERS,
    PROTOCOL_VERSION: protocolMod.PROTOCOL_VERSION,
    parseJson: protocolMod.parseJson,
    RoomRegistry: registryMod?.RoomRegistry,
    isPublicBase: registryMod?.isPublicBase,
    PRESENCE_TTL_MS: registryMod?.PRESENCE_TTL_MS,
    PresenceReporter: presenceReporterMod?.PresenceReporter,
    LobbyPopulation: lobbyPopulationMod?.LobbyPopulation,
    PublicWorldClaims: publicWorldCreationMod?.PublicWorldClaims,
    cleanPublicWorldProposal: publicWorldCreationMod?.cleanPublicWorldProposal,
    publicWorldReservation: publicWorldCreationMod?.publicWorldReservation,
    createdPublicRoom: sharedPublicRoomsMod?.createdPublicRoom,
    exactPublicBase: sharedPublicRoomsMod?.exactPublicBase,
    exactPublicRoom: sharedPublicRoomsMod?.exactPublicRoom,
    MEET_ROOM_SOFT_CAP: sharedPublicRoomsMod?.MEET_ROOM_SOFT_CAP,
    PUBLIC_SEARCH_BODY_MAX: sharedPublicSearchMod?.PUBLIC_SEARCH_BODY_MAX,
    allowPublicSearch: publicSearchMod?.allowPublicSearch,
    publicSearchResponse: publicSearchMod?.publicSearchResponse,
    readSearchQuery: publicSearchMod?.readSearchQuery,
  }, {
    // Match the Worker's request channel so a beta playtest keeps its advertised sky on welcome.
    // A caller that names a channel gets it whatever the host (tools/hitch-bench.mjs).
    resolveChannel: req => namedChannel ?? channelOf((req.headers.host ?? '').replace(/:\d+$/, '')),
  });

  const server = createServer(async (req, res) => {
    try {
      if (service.handleHttp(req, res)) return;
      const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405, { Allow: 'GET, HEAD' }).end(); return; }
      // Who is serving (tools/cinema.mjs, issue 619): a page can confirm it came from this process and
      // not from another server that answered the same port on the other loopback address.
      if (pathname === '/__served') { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ pid: process.pid, root })); return; }
      if (pathname.includes('\0') || pathname.includes('\\')) { res.writeHead(400).end(); return; }
      const isVanity = Boolean(sharedVanityAliasesMod?.isVanityAliasPath?.(pathname));
      const isForge = pathname === '/forge' || pathname === '/forge/';
      const mappedPath = pathname === '/' || isVanity
        ? '/index.html'
        : isForge && await exists(join(root, 'forge.html'))
          ? '/forge.html'
          : pathname;
      const requested = resolve(root, '.' + mappedPath);
      if (!inside(root, requested)) { res.writeHead(403).end(); return; }
      const file = await realpath(requested);
      if (!inside(root, file)) { res.writeHead(403).end(); return; }
      const info = await stat(file);
      if (!info.isFile()) { res.writeHead(404).end(); return; }
      const fresh = ['index.html', 'forge.html', 'build.json'].includes(relative(root, file));
      // Both hashed names the Worker marks immutable (isHashedPath, server/worker.ts): name-HASH.ext, and name.HASH.ktx2 or .glb.
      const hashed = /^\/assets\/.*-[\w-]{8,}\.[\w.]+$/.test(pathname) || /^\/assets\/(?:vehicles|terrain)\/.*\.[\w-]{8,}\.(?:glb|ktx2)$/.test(pathname);
      res.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream', 'Content-Length': info.size, 'Cache-Control': fresh ? 'no-store' : hashed ? 'public, max-age=31536000, immutable' : 'no-cache', 'X-Content-Type-Options': 'nosniff' });
      if (req.method === 'HEAD') res.end();
      else await pipeline(createReadStream(file), res);
    } catch (error) {
      if (!res.headersSent) res.writeHead(error instanceof URIError ? 400 : ['ENOENT', 'ENOTDIR'].includes(error.code) ? 404 : 500).end();
      else res.destroy();
    }
  });
  server.on('upgrade', (req, socket, head) => {
    service.handleUpgrade(req, socket, head);
  });
  await new Promise((done, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', done); });
  return { server, snapshot, close: async () => { await service.close(); await new Promise(done => server.close(done)); } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2);
    const value = key => args[args.indexOf(key) + 1];
    const dir = args.includes('--dir') ? value('--dir') : undefined;
    const port = Number(args.includes('--port') ? value('--port') : process.env.PASEO_PORT);
    if (!dir || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Usage: node tools/serve-stable.mjs --dir SNAPSHOT --port PORT');
    const app = await serveStable({ dir, port });
    console.log(`Stable snapshot ${app.snapshot} listening on 127.0.0.1:${port}`);
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => { await app.close(); process.exit(0); });
  } catch (error) { console.error('Stable server failed to start. Snapshot must include dist, server, shared, src and dependencies.\n', error); process.exitCode = 1; }
}
