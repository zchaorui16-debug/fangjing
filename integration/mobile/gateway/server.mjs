import { createRequire } from 'node:module';
const require=createRequire(new URL('../../../package.json',import.meta.url));
const Fastify=require('fastify');
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const staticFiles=require('@fastify/static');
import { existsSync } from 'node:fs';
import { registerChat } from './chat.mjs';
import { DatabaseSync } from 'node:sqlite';
import { reply } from '../dsh-adapter/mock.mjs';
import { configuredRuntime } from './runtime.mjs';
import { registerAuth } from './auth.mjs';

export const root = fileURLToPath(new URL('../', import.meta.url));
const defaults = JSON.parse(await readFile(new URL('../config/example.json', import.meta.url)));

export async function buildGateway({ token, port = defaults.port,
  storagePath = path.join(root, '.private', 'chat.sqlite'), adapter, generationTimeoutMs = 30000,
  publicOrigin, memory, memoryToModel = false, secureCookies = Boolean(publicOrigin), authNow, mediaOptions, publicRoot } = {}) {
  if (typeof token !== 'string' || token.length < 32) throw new Error('Local token required');
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid port');
  const app = Fastify({ logger: false, bodyLimit: 32768 });
  const instanceId = randomBytes(16).toString('hex');
  const origins = [`http://127.0.0.1:${port}`, 'http://127.0.0.1:14322'];
  if (publicOrigin) {
    const external = new URL(publicOrigin);
    if (external.protocol !== 'https:' || external.origin !== publicOrigin || external.username || external.password) {
      throw new Error('公网地址必须是精确HTTPS源站');
    }
    origins.push(external.origin);
  }
  const buckets = new Map();
  const auth = registerAuth(app, { token, storagePath: storagePath + '.auth.sqlite', origins,
    secureCookies, ...(authNow ? { now: authNow } : {}) });
  app.addHook('onRequest', async (request, response) => {
    response.header('Cache-Control', 'no-store');
    response.header('X-Content-Type-Options', 'nosniff');
    // Recording belongs to the current MemoryMap document, never a third-party frame.
    // Native image capture uses the Android picker, not the WebRTC camera API.
    response.header('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()');
    response.header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    const origin = request.headers.origin;
    if (origin && !origins.includes(origin)) {
      return response.code(403).send({ error: 'origin_rejected' });
    }
    const now = Date.now();
    const bucket = buckets.get(request.ip) || { start: now, count: 0 };
    if (now - bucket.start > 60000) { bucket.start = now; bucket.count = 0; }
    bucket.count++;
    buckets.set(request.ip, bucket);
    if (bucket.count > 240) return response.code(429).send({ error: 'rate_limited' });
    if (request.method === 'GET' && request.url === '/health') return;
    if (!request.url.startsWith('/v1/') && !request.url.startsWith('/dev/')) return;
    return auth.authenticate(request, response);
  });
  app.get('/v1/runtime', async () => ({ adapter: adapter?.kind || 'mock', memory: memory ? 'read-only' : 'none', memoryToModel,
    media: { images: true, vision: adapter?.supportsImages === true, audio: !!mediaOptions?.ffmpegPath,
      speechRecognition: mediaOptions?.transcriber && await mediaOptions.transcriber.available() ? 'local' : false } }));
  app.post('/v1/memory/recall', { preValidation: async (request, response) => {
    if (request.body && Object.hasOwn(request.body, 'principal')) return response.code(400).send({ error: 'server_owned_identity' });
  }, schema: { body: { type: 'object', additionalProperties: false, required: ['query'],
    properties: { query: { type: 'string', minLength: 1, maxLength: 2000 },
      since: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, until: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } } } } }, async (request, response) => {
    if (!memory) return response.code(503).send({ error: 'memory_not_connected' });
    try { return await memory.recall(request.body.query, { since: request.body.since, until: request.body.until }); }
    catch { return response.code(503).send({ error: 'memory_protection_or_read_unavailable' }); }
  });
  registerChat(app, { storagePath, generationTimeoutMs, mediaOptions, adapter: adapter || {
    async generate(text, { signal }) {
      const { setTimeout } = await import('node:timers/promises');
      await setTimeout(450, undefined, { signal });
      return reply(text);
    }
  } });
  const webRoot = publicRoot || path.join(root, 'frontend', 'dist');
  if (existsSync(webRoot)) await app.register(staticFiles, { root: webRoot });
  app.get('/health', async () => {
    let ready = true;
    if (adapter?.kind === 'dsh' && typeof adapter.health === 'function') {
      try { const state = await adapter.health(); ready = state.connected && state.signedIn; }
      catch { ready = false; }
    }
    return { ready, service: 'memorymap-mobile-dev', instanceId,
      adapter: adapter?.kind || 'mock', productionMemoryAccess: memory ? 'read-only' : false };
  });
  app.post('/dev/echo', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['text'],
      properties: { text: { type: 'string', minLength: 1, maxLength: 2000 } } } }
  }, async (request) => reply(request.body.text));
  return { app, instanceId, port };
}

async function main() {
  const privateDir = path.join(root, '.private');
  await mkdir(privateDir, { recursive: true });
  // SQLite releases this process ownership lock automatically after a crash.
  const ownership = new DatabaseSync(path.join(privateDir, 'gateway-owner.sqlite'));
  ownership.exec('CREATE TABLE IF NOT EXISTS owner(id INTEGER); BEGIN IMMEDIATE');
  let token;
  try {
    token = (await readFile(path.join(privateDir, 'gateway-token'), 'utf8')).trim();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    token = randomBytes(32).toString('hex');
    try { await writeFile(path.join(privateDir, 'gateway-token'), token, { flag: 'wx' }); }
    catch (writeError) {
      if (writeError.code !== 'EEXIST') throw writeError;
      token = (await readFile(path.join(privateDir, 'gateway-token'), 'utf8')).trim();
    }
  }
  const runtime = process.argv.includes('--mock') ? { storagePath: path.join(root, '.private', 'regression.sqlite') } : configuredRuntime(root);
  const { app, instanceId, port } = await buildGateway({ token, ...runtime });
  if (runtime.adapter) app.addHook('onClose', async () => runtime.adapter.close());
  // Exclusive OS listener is the duplicate-start guard. EADDRINUSE never kills an owner.
  await app.listen({ host: '127.0.0.1', port });
  const runtimeDir = path.join(root, '.runtime');
  await mkdir(runtimeDir, { recursive: true });
  await writeFile(path.join(runtimeDir, `gateway-${instanceId}.json`), JSON.stringify({
    pid: process.pid, instanceId, host: '127.0.0.1', port, adapter: runtime.adapter?.kind || 'mock', started: new Date().toISOString()
  }, null, 2));
  console.log(`Ready http://127.0.0.1:${port}/health (${instanceId})`);
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, async () => { await app.close(); process.exit(0); });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
