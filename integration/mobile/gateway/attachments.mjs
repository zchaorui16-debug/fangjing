import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, realpathSync, readFileSync, writeFileSync, unlinkSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';

const MAX_UPLOAD = 10 * 1024 * 1024;
const MAX_OUTPUT = 6 * 1024 * 1024;
const DAY = 86400000;
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp']);
const audioTypes = new Set(['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/wav', 'audio/x-wav']);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const rejected = (code, statusCode = 400) => Object.assign(new Error(code), { statusCode, code });

export function detectMediaType(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12) return null;
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE') return 'audio/wav';
  if (bytes.toString('ascii', 0, 4) === 'OggS') return 'audio/ogg';
  if (bytes.readUInt32BE(0) === 0x1a45dfa3) return 'audio/webm';
  if (bytes.toString('ascii', 4, 8) === 'ftyp') return 'audio/mp4';
  return null;
}

export async function normalizeImage(bytes) {
  const { createRequire } = await import('node:module');
  const sharp = createRequire(new URL('../../../package.json',import.meta.url))('sharp');
  try {
    const decoder = sharp(bytes, { limitInputPixels: 20000000, failOn: 'warning', animated: false });
    const metadata = await decoder.metadata();
    if (!metadata.width || !metadata.height || metadata.width * metadata.height > 20000000 || (metadata.pages || 1) > 1) {
      throw rejected('image_dimensions_rejected', 413);
    }
    const { data, info } = await decoder.rotate().resize({ width: 3072, height: 3072, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 88, effort: 4 }).toBuffer({ resolveWithObject: true });
    if (data.length > MAX_OUTPUT) throw rejected('normalized_image_too_large', 413);
    return { data, mime: 'image/webp', extension: 'webp', width: info.width, height: info.height, durationMs: null };
  } catch (error) {
    if (error.statusCode) throw error;
    throw rejected('image_decode_rejected');
  }
}

/** Decode a bounded audio track and emit only normalized Opus audio without source metadata. */
export async function normalizeAudio(bytes, ffmpegPath, { spawnImpl = spawn } = {}) {
  if (!ffmpegPath || !path.isAbsolute(ffmpegPath)) throw rejected('audio_decoder_unavailable', 503);
  return new Promise((resolve, reject) => {
    const child = spawnImpl(ffmpegPath, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'pipe',
      '-i', 'pipe:0', '-map', '0:a:0', '-vn', '-map_metadata', '-1', '-t', '120.1', '-ac', '1', '-ar', '24000',
      '-c:a', 'libopus', '-b:a', '32k', '-progress', 'pipe:2', '-f', 'ogg', 'pipe:1'],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let failure;
    let size = 0;
    let durationMs = 0;
    let progress = '';
    const output = [];
    const timer = setTimeout(() => { failure = rejected('audio_decode_timeout', 422); child.kill(); }, 15000);
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_OUTPUT) { failure = rejected('audio_output_too_large', 413); child.kill(); }
      else output.push(chunk);
    });
    child.stderr.on('data', chunk => {
      progress += chunk.toString('utf8');
      const lines = progress.split('\n');
      progress = lines.pop().slice(-512);
      for (const line of lines) {
        const match = line.match(/^out_time_us=(\d+)$/);
        if (match) durationMs = Math.max(durationMs, Number(match[1]) / 1000);
      }
    });
    child.once('error', () => { clearTimeout(timer); reject(rejected('audio_decoder_unavailable', 503)); });
    child.once('close', code => {
      clearTimeout(timer);
      if (failure) return reject(failure);
      if (durationMs > 120000) return reject(rejected('audio_duration_too_long', 413));
      const data = Buffer.concat(output);
      if (code !== 0 || !durationMs || detectMediaType(data) !== 'audio/ogg') return reject(rejected('audio_decode_rejected', 422));
      resolve({ data, mime: 'audio/ogg', extension: 'ogg', width: null, height: null, durationMs: Math.round(durationMs) });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(bytes);
  });
}

export function registerAttachments(app, { database, storagePath, filesRoot, sessionExists, ffmpegPath, normalizeMedia, transcriber,
  owner = 'mobile-dev-owner', now = Date.now }) {
  if (!path.isAbsolute(filesRoot) || typeof sessionExists !== 'function' || (!database && !path.isAbsolute(storagePath || ''))) {
    throw new Error('Explicit independent attachment configuration required');
  }
  mkdirSync(filesRoot, { recursive: true });
  const root = realpathSync(filesRoot);
  const db = database || new DatabaseSync(storagePath);
  db.exec(`CREATE TABLE IF NOT EXISTS media_attachments(id TEXT PRIMARY KEY,owner TEXT,sessionId TEXT,messageId TEXT,
    kind TEXT,mime TEXT,filename TEXT,bytes INTEGER,width INTEGER,height INTEGER,durationMs INTEGER,
    sha256 TEXT,inputHash TEXT,uploadId TEXT,createdAt INTEGER);
    CREATE UNIQUE INDEX IF NOT EXISTS media_upload_id ON media_attachments(owner,uploadId) WHERE uploadId IS NOT NULL;
    CREATE INDEX IF NOT EXISTS media_message ON media_attachments(messageId);`);
  if (!database) app.addHook('onClose', async () => db.close());
  const lookup = id => db.prepare('SELECT * FROM media_attachments WHERE id=? AND owner=?').get(id, owner);
  const describe = row => ({ id: row.id, kind: row.kind, mime: row.mime, bytes: row.bytes, width: row.width,
    height: row.height, durationMs: row.durationMs, sha256: row.sha256, url: `/v1/attachments/${row.id}` });
  function authorized(row, sessionId) {
    if (!row || !sessionExists(row.sessionId) || sessionId && row.sessionId !== sessionId) throw rejected('attachment_not_found', 404);
    if (!row.messageId && now() - row.createdAt >= DAY) throw rejected('temporary_attachment_expired', 410);
    return row;
  }
  function filePath(row) {
    if (!/^[a-f0-9-]{36}\.(webp|ogg)$/.test(row.filename)) throw rejected('attachment_storage_invalid', 503);
    const file = realpathSync(path.join(root, row.filename));
    if (path.dirname(file) !== root) throw rejected('attachment_storage_invalid', 503);
    return file;
  }
  function read(row) {
    const bytes = readFileSync(filePath(row));
    if (bytes.length !== row.bytes || digest(bytes) !== row.sha256) throw rejected('attachment_integrity_failed', 503);
    return bytes;
  }
  function cleanup() {
    const stale = db.prepare('SELECT * FROM media_attachments WHERE owner=? AND messageId IS NULL AND createdAt<?').all(owner, now() - DAY);
    for (const row of stale) {
      try { unlinkSync(filePath(row)); }
      catch (error) { if (error.code !== 'ENOENT') continue; }
      db.prepare('DELETE FROM media_attachments WHERE id=? AND messageId IS NULL').run(row.id);
    }
    // Recover orphaned files from a crash between atomic file creation and the DB insert.
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isFile() || !/^[a-f0-9-]{36}\.(webp|ogg)$/.test(entry.name)) continue;
      if (db.prepare('SELECT id FROM media_attachments WHERE filename=?').get(entry.name)) continue;
      const file = path.join(root, entry.name);
      if (realpathSync(file) === file && statSync(file).mtimeMs < now() - DAY) unlinkSync(file);
    }
  }
  let processing = 0;
  let cleanupTimer;
  app.addHook('onReady', async () => {
    cleanup();
    cleanupTimer = setInterval(() => { try { cleanup(); } catch {} }, 3600000);
    cleanupTimer.unref();
  });
  app.addHook('onClose', async () => clearInterval(cleanupTimer));
  for (const type of [...imageTypes, ...audioTypes]) {
    app.addContentTypeParser(type, { parseAs: 'buffer', bodyLimit: MAX_UPLOAD }, (request, body, done) => done(null, body));
  }
  app.post('/v1/attachments', { bodyLimit: MAX_UPLOAD }, async (request, response) => {
    const sessionId = request.query.sessionId;
    const uploadId = request.query.uploadId;
    if (typeof sessionId !== 'string' || !sessionExists(sessionId)) return response.code(404).send({ error: 'session_not_found' });
    if (uploadId !== undefined && (typeof uploadId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(uploadId))) return response.code(400).send({ error: 'invalid_upload_id' });
    const bytes = request.body;
    const declared = String(request.headers['content-type'] || '').split(';')[0].toLowerCase();
    const detected = detectMediaType(bytes);
    if (!detected || (declared === 'audio/x-wav' ? 'audio/wav' : declared) !== detected) return response.code(415).send({ error: 'attachment_type_mismatch' });
    const inputHash = digest(bytes);
    if (uploadId) {
      const existing = db.prepare('SELECT * FROM media_attachments WHERE owner=? AND uploadId=?').get(owner, uploadId);
      if (existing) {
        if (existing.inputHash !== inputHash || existing.sessionId !== sessionId) return response.code(409).send({ error: 'upload_id_conflict' });
        return { attachment: describe(existing) };
      }
    }
    if (processing >= 2) return response.code(429).send({ error: 'attachment_processing_busy' });
    processing++;
    let written;
    try {
      const media = normalizeMedia ? await normalizeMedia(bytes, detected) :
        imageTypes.has(detected) ? await normalizeImage(bytes) : await normalizeAudio(bytes, ffmpegPath);
      const image = imageTypes.has(detected);
      if (!media || !Buffer.isBuffer(media.data) || !media.data.length || media.data.length > MAX_OUTPUT
          || media.extension !== (image ? 'webp' : 'ogg') || media.mime !== (image ? 'image/webp' : 'audio/ogg')
          || detectMediaType(media.data) !== media.mime) throw rejected('normalized_media_invalid', 422);
      if (image && (!Number.isSafeInteger(media.width) || !Number.isSafeInteger(media.height) || media.width < 1
          || media.height < 1 || media.width > 3072 || media.height > 3072)) throw rejected('normalized_media_invalid', 422);
      if (!image && (!Number.isSafeInteger(media.durationMs) || media.durationMs < 1 || media.durationMs > 120000)) {
        throw rejected('normalized_media_invalid', 422);
      }
      // Decoding yields to the event loop, so another copy of the same upload may finish first.
      if (uploadId) {
        const winner = db.prepare('SELECT * FROM media_attachments WHERE owner=? AND uploadId=?').get(owner, uploadId);
        if (winner) {
          if (winner.inputHash !== inputHash || winner.sessionId !== sessionId) throw rejected('upload_id_conflict', 409);
          return { attachment: describe(winner) };
        }
      }
      cleanup();
      const id = randomUUID();
      const filename = `${id}.${media.extension}`;
      written = path.join(root, filename);
      writeFileSync(written, media.data, { flag: 'wx', mode: 0o600 });
      db.prepare('INSERT INTO media_attachments VALUES(?,?,?,NULL,?,?,?,?,?,?,?,?,?,?,?)').run(id, owner, sessionId,
        imageTypes.has(detected) ? 'image' : 'audio', media.mime, filename, media.data.length, media.width, media.height,
        media.durationMs, digest(media.data), inputHash, uploadId || null, now());
      return response.code(201).send({ attachment: describe(lookup(id)) });
    } catch (error) {
      if (written) { try { unlinkSync(written); } catch {} }
      return response.code(error.statusCode || 503).send({ error: error.code || 'attachment_processing_failed' });
    } finally { processing--; }
  });
  app.get('/v1/attachments/:id', async (request, response) => {
    try {
      const row = authorized(lookup(request.params.id));
      const bytes = read(row);
      response.header('X-Content-Type-Options', 'nosniff');
      response.header('Cache-Control', 'no-store');
      response.header('Content-Disposition', `inline; filename="${row.filename}"`);
      return response.type(row.mime).send(bytes);
    } catch (error) { return response.type('application/json').code(error.statusCode || 404).send({ error: error.code || 'attachment_not_found' }); }
  });
  app.post('/v1/attachments/:id/transcribe', async (request, response) => {
    try {
      const row = authorized(lookup(request.params.id));
      if (row.kind !== 'audio') return response.code(400).send({ error: 'audio_attachment_required' });
      if (!transcriber || !await transcriber.available()) return response.code(503).send({ error: 'local_transcription_unavailable' });
      read(row);
      const result = await transcriber.transcribeFile(filePath(row));
      return { text: result.text, engine: 'vosk-local', language: 'zh-CN', needsConfirmation: true,
        audioUploadedToCloud: false, audioSentToRecognitionCloud: false, recognitionLocation: 'computer', durationSeconds: result.durationSeconds };
    } catch (error) { return response.type('application/json').code(error.statusCode || 503).send({ error: error.code || 'local_transcription_failed' }); }
  });
  app.delete('/v1/attachments/:id', async (request, response) => {
    try {
      const row = authorized(lookup(request.params.id));
      if (row.messageId) return response.code(409).send({ error: 'linked_attachment_preserved' });
      unlinkSync(filePath(row));
      db.prepare('DELETE FROM media_attachments WHERE id=? AND messageId IS NULL').run(row.id);
      return { removed: true };
    } catch (error) { return response.type('application/json').code(error.statusCode || 404).send({ error: error.code || 'attachment_not_found' }); }
  });
  return {
    validateForMessage(ids, sessionId, messageId) {
      if (!Array.isArray(ids) || ids.length > 4 || new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string')) throw rejected('invalid_attachments');
      return ids.map(id => {
        const row = authorized(lookup(id), sessionId);
        if (row.messageId && row.messageId !== messageId) throw rejected('attachment_already_linked', 409);
        read(row);
        return describe(row);
      });
    },
    linkMessage(ids, messageId, sessionId) {
      this.validateForMessage(ids, sessionId, messageId);
      for (const id of ids) db.prepare('UPDATE media_attachments SET messageId=? WHERE id=? AND owner=? AND sessionId=?').run(messageId, id, owner, sessionId);
    },
    getForMessage(messageId) {
      return db.prepare('SELECT * FROM media_attachments WHERE messageId=? AND owner=? ORDER BY createdAt,id').all(messageId, owner).map(describe);
    },
    readForModel(id, sessionId) {
      const row = authorized(lookup(id), sessionId);
      return { attachment: describe(row), buffer: read(row) };
    },
    cleanup
  };
}
