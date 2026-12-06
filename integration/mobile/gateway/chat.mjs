import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { registerAttachments } from './attachments.mjs';
import { canonicalTimeZone } from '../dsh-adapter/environment.mjs';

export function registerChat(app, { storagePath, adapter, generationTimeoutMs, mediaOptions = {} }) {
  mkdirSync(path.dirname(storagePath), { recursive: true });
  const db = new DatabaseSync(storagePath);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, owner TEXT, createdAt TEXT);
    CREATE TABLE IF NOT EXISTS messages(id TEXT UNIQUE, sessionId TEXT, role TEXT, text TEXT,
      status TEXT, seq INTEGER PRIMARY KEY AUTOINCREMENT, createdAt TEXT, source TEXT, error TEXT);`);
  db.exec('CREATE TABLE IF NOT EXISTS session_meta(id TEXT PRIMARY KEY,title TEXT,archivedAt TEXT)');
  const owner = 'mobile-dev-owner';
  const active = new Map();
  let closing = false;
  const get = id => db.prepare('SELECT * FROM messages WHERE id=?').get(id);
  const session = id => db.prepare('SELECT * FROM sessions WHERE id=? AND owner=?').get(id, owner);
  const media = registerAttachments(app, { ...mediaOptions, database: db,
    filesRoot: mediaOptions.filesRoot || path.join(path.dirname(storagePath), 'attachments'), sessionExists: id => !!session(id), owner });
  const describeMessage = row => row && ({ ...(adapter.sanitizeMessage?.(row) || row), attachments: media.getForMessage(row.id) });
  const describeMessages = rows => rows.map(describeMessage);
  const events = (id, type) => db.prepare('INSERT INTO events(sessionId,messageId,type,createdAt) VALUES(?,?,?,?)')
    .run(id, type.id, type.status, new Date().toISOString());
  db.exec('CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT,sessionId TEXT,messageId TEXT,type TEXT,createdAt TEXT)');
  const columns = new Set(db.prepare('PRAGMA table_info(messages)').all().map(row => row.name));
  for (const column of ['partialText', 'usageJson', 'replyTo']) {
    if (!columns.has(column)) db.exec(`ALTER TABLE messages ADD COLUMN ${column} TEXT`);
  }
  if (!columns.has('clientTimeZone')) db.exec('ALTER TABLE messages ADD COLUMN clientTimeZone TEXT');
  db.prepare("UPDATE messages SET error=NULL WHERE status='completed' AND error IS NOT NULL").run();
  adapter.install?.(db);
  function complete(row, result) {
    if (typeof result?.text !== 'string') throw new Error('适配器回复无效');
    if (!['mock', 'dsh', 'gateway', 'deepseek'].includes(result.source)) throw new Error('适配器来源无效');
    db.exec('BEGIN IMMEDIATE');
    try {
      const alreadyStored = db.prepare('SELECT id FROM messages WHERE replyTo=?').get(row.id);
      if (!alreadyStored) {
        db.prepare('INSERT INTO messages(id,sessionId,role,text,status,createdAt,source,usageJson,replyTo) VALUES(?,?,?,?,?,?,?,?,?)')
          .run(randomUUID(), row.sessionId, 'assistant', result.text, 'completed', new Date().toISOString(),
            result.source, result.usage ? JSON.stringify(result.usage) : null, row.id);
      }
      db.prepare("UPDATE messages SET status='completed',partialText=NULL,error=NULL WHERE id=?").run(row.id);
      adapter.enqueueDelivered?.(db,row,db.prepare('SELECT * FROM messages WHERE replyTo=?').get(row.id));
      events(row.sessionId, { id: row.id, status: 'completed' });
      db.exec('COMMIT');
      adapter.afterCommit?.();
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function status(id, state, error = null) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('UPDATE messages SET status=?,error=? WHERE id=?').run(state, error, id);
      const row = get(id);
      events(row.sessionId, { id, status: state });
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  for (const row of db.prepare("SELECT id FROM messages WHERE status='generating'").all()) {
    status(row.id, 'unknown', '服务中断，结果待核对；不会自动重新执行');
  }
  async function drain(id) {
    if (closing || active.has(id)) return;
    // A turn whose external outcome is unknown must be reconciled before continuing its context.
    if (db.prepare("SELECT id FROM messages WHERE sessionId=? AND status='unknown' LIMIT 1").get(id)) return;
    const row = db.prepare("SELECT * FROM messages WHERE sessionId=? AND status='queued' ORDER BY seq LIMIT 1").get(id);
    if (!row) return;
    const controller = new AbortController();
    active.set(id, { controller, messageId: row.id });
    status(row.id, 'generating');
    const timeout = setTimeout(() => controller.abort(new Error('生成超时')), generationTimeoutMs);
    let abortFallback;
    try {
      const files = media.getForMessage(row.id);
      const images = files.filter(item => item.kind === 'image');
      const audio = files.filter(item => item.kind === 'audio');
      if ((images.length && adapter.supportsImages !== true) || (!row.text.trim() && !images.length && audio.length)) {
        complete(row, { source: 'gateway', text: images.length ? '图片已收到。当前图片理解尚未完成验证，请补充文字说明。' :
          '语音已收到，可以播放。这条消息还没有经过确认的文字，请补充文字让我回应。录音后也可先本机转文字，校对后再发送。' });
        return;
      }
      const imageParts = images.map(item => {
        const { buffer } = media.readForModel(item.id, row.sessionId);
        return { type: 'image', mediaType: item.mime, data: buffer.toString('base64'), name: 'image.webp' };
      });
      let modelText = row.text;
      if (!modelText.trim() && images.length) modelText = '请查看这张图片。';
      if (audio.length) modelText = `[语音附件保存在本机，模型未收到音频。请仅依据以下文字回复。]\n${modelText}`;
      const result = await Promise.race([
        adapter.generate(modelText, { signal: controller.signal, sessionId: id, requestId: row.id,
          images: imageParts,
          environment: { userTimeZone: row.clientTimeZone, timeZoneSource: 'device-settings',
            lastInteractionAt: db.prepare(`SELECT m.createdAt FROM messages m JOIN sessions s ON s.id=m.sessionId
              WHERE s.owner=? AND m.seq<? AND m.status='completed' AND ((m.role='user' AND m.source='mobile-dev') OR (m.role='assistant' AND m.source='dsh'))
              ORDER BY m.seq DESC LIMIT 1`).get(owner, row.seq)?.createdAt || null },
          onEvent(event) {
            if (closing || controller.signal.aborted || get(row.id)?.status !== 'generating') return;
            const current = get(row.id).partialText || '';
            if (!['delta', 'snapshot'].includes(event.type) || typeof event.text !== 'string') return;
            const text = event.type === 'delta' ? current + event.text : event.text;
            db.prepare('UPDATE messages SET partialText=? WHERE id=?').run(text, row.id);
            events(id, { id: row.id, status: 'delta' });
          }
        }),
        new Promise((resolve, reject) => controller.signal.addEventListener('abort', () => {
          if (adapter.kind !== 'dsh') return reject(controller.signal.reason);
          abortFallback = setTimeout(() => {
            const error = new Error('DSH取消结果尚未确认');
            error.code = 'DSH_OUTCOME_UNKNOWN';
            reject(error);
          }, 7000);
        }, { once: true }))
      ]);
      complete(row, result);
    } catch (error) {
      status(row.id, error?.code === 'DSH_OUTCOME_UNKNOWN' ? 'unknown' :
        controller.signal.aborted && controller.signal.reason === 'cancelled' ? 'cancelled' : 'failed',
        ['EXPERIMENT_CLOSED','EXPERIMENT_INPUT_REQUIRED','DAILY_REQUEST_BLOCKED'].includes(error?.code) ? error.message : controller.signal.aborted && controller.signal.reason !== 'cancelled' ? '生成超时或服务关闭' : '生成未完成');
    } finally {
      clearTimeout(timeout);
      clearTimeout(abortFallback);
      active.delete(id);
      if (!closing) setImmediate(() => drain(id));
    }
  }
  const idSchema = { type: 'string', pattern: '^[a-zA-Z0-9_-]{1,100}$' };
  app.get('/v1/sessions', async request => ({ sessions: db.prepare(`SELECT s.*,m.title,m.archivedAt FROM sessions s
    LEFT JOIN session_meta m ON m.id=s.id WHERE s.owner=? ${request.query.archived === 'all' ? '' : 'AND m.archivedAt IS NULL'} ORDER BY s.createdAt DESC`).all(owner) }));
  app.patch('/v1/sessions/:id', { schema: { body: { type: 'object', additionalProperties: false, minProperties: 1,
    properties: { title: { type: 'string', minLength: 1, maxLength: 80 }, archived: { type: 'boolean' } } } } }, async (request, response) => {
    if (!session(request.params.id)) return response.code(404).send({ error: 'session_not_found' });
    const previous = db.prepare('SELECT * FROM session_meta WHERE id=?').get(request.params.id);
    const title = request.body.title === undefined ? previous?.title || null : request.body.title.trim();
    if (title === '') return response.code(400).send({ error: 'empty_title' });
    const archivedAt = request.body.archived === undefined ? previous?.archivedAt || null : request.body.archived ? new Date().toISOString() : null;
    db.prepare('INSERT INTO session_meta VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,archivedAt=excluded.archivedAt')
      .run(request.params.id, title, archivedAt);
    return { ...session(request.params.id), title, archivedAt };
  });
  app.get('/v1/messages/search', async (request, response) => {
    const query = String(request.query.q || '').trim();
    const before = Number(request.query.before || Number.MAX_SAFE_INTEGER);
    const limit = Number(request.query.limit || 20);
    if (!query || query.length > 200 || !Number.isSafeInteger(before) || before < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
      return response.code(400).send({ error: 'invalid_search' });
    }
    const pattern = '%' + query.replace(/[\\%_]/g, value => '\\' + value) + '%';
    const sessionId = request.query.sessionId ? String(request.query.sessionId) : null;
    const rows = db.prepare(`SELECT messages.*,session_meta.title AS sessionTitle FROM messages JOIN sessions ON sessions.id=messages.sessionId
      LEFT JOIN session_meta ON session_meta.id=sessions.id WHERE sessions.owner=? AND messages.seq<?
      AND messages.text LIKE ? ESCAPE '\\' ${sessionId ? 'AND messages.sessionId=?' : ''} ORDER BY messages.seq DESC LIMIT ?`)
      .all(...(sessionId ? [owner, before, pattern, sessionId, limit] : [owner, before, pattern, limit]));
    return { messages: describeMessages(rows), nextCursor: rows.length === limit ? rows.at(-1).seq : null };
  });
  app.post('/v1/sessions', async () => {
    const row = { id: randomUUID(), owner, createdAt: new Date().toISOString() };
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(row.id, owner, row.createdAt);
    return row;
  });
  app.post('/v1/sessions/:id/messages', { schema: { body: { type: 'object', additionalProperties: false,
    required: ['clientMessageId', 'text'], properties: { clientMessageId: idSchema, text: { type: 'string', maxLength: 8000 },
      clientTimeZone: { type: 'string', maxLength: 80 },
      attachmentIds: { type: 'array', maxItems: 4, uniqueItems: true, items: { type: 'string', maxLength: 100 } } } } } }, async (req, res) => {
    if (!session(req.params.id)) return res.code(404).send({ error: 'session_not_found' });
    const { clientMessageId, text } = req.body;
    const clientTimeZone = canonicalTimeZone(req.body.clientTimeZone);
    if (req.body.clientTimeZone !== undefined && !clientTimeZone) return res.code(400).send({ error: 'invalid_time_zone' });
    const attachmentIds = req.body.attachmentIds || [];
    if (!text.trim() && !attachmentIds.length) return res.code(400).send({ error: 'empty_message' });
    const existing = get(clientMessageId);
    if (existing) {
      const previousIds = media.getForMessage(existing.id).map(item => item.id).sort();
      if (existing.sessionId !== req.params.id || existing.text !== text || JSON.stringify(previousIds) !== JSON.stringify([...attachmentIds].sort())) return res.code(409).send({ error: 'message_id_conflict' });
      return describeMessage(existing);
    }
    try {
      const files = media.validateForMessage(attachmentIds, req.params.id, clientMessageId);
      if (files.filter(item => item.kind === 'image').reduce((sum, item) => sum + item.bytes, 0) > 8 * 1024 * 1024) return res.code(413).send({ error: 'image_batch_too_large' });
    } catch (error) { return res.code(error.statusCode || 400).send({ error: error.code || 'attachment_rejected' }); }
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('INSERT INTO messages(id,sessionId,role,text,status,createdAt,source) VALUES(?,?,?,?,?,?,?)')
        .run(clientMessageId, req.params.id, 'user', text, 'queued', new Date().toISOString(), 'mobile-dev');
      media.linkMessage(attachmentIds, clientMessageId, req.params.id);
      db.prepare('UPDATE messages SET clientTimeZone=? WHERE id=?').run(clientTimeZone, clientMessageId);
      adapter.enqueueUser?.(db,get(clientMessageId));
      events(req.params.id, { id: clientMessageId, status: 'queued' });
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    adapter.afterCommit?.();
    const accepted = describeMessage(get(clientMessageId));
    setImmediate(() => drain(req.params.id));
    return res.code(202).send(accepted);
  });
  app.get('/v1/sessions/:id/messages', async (req, res) => {
    if (!session(req.params.id)) return res.code(404).send({ error: 'session_not_found' });
    const before = Number(req.query.before || Number.MAX_SAFE_INTEGER);
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
    if (!Number.isSafeInteger(before)) return res.code(400).send({ error: 'invalid_cursor' });
    if (req.query.around !== undefined) {
      const around = Number(req.query.around);
      if (!Number.isSafeInteger(around) || around < 1 || !Number.isInteger(limit)) return res.code(400).send({ error: 'invalid_cursor' });
      const left = db.prepare('SELECT * FROM messages WHERE sessionId=? AND seq<=? ORDER BY seq DESC LIMIT ?')
        .all(req.params.id, around, Math.ceil(limit / 2)).reverse();
      const right = db.prepare('SELECT * FROM messages WHERE sessionId=? AND seq>? ORDER BY seq LIMIT ?')
        .all(req.params.id, around, limit - left.length);
      const messages = [...left, ...right];
      const earlier = messages.length && db.prepare('SELECT seq FROM messages WHERE sessionId=? AND seq<? LIMIT 1').get(req.params.id, messages[0].seq);
      return { messages: describeMessages(messages), nextCursor: earlier ? messages[0].seq : null };
    }
    const rows = db.prepare('SELECT * FROM messages WHERE sessionId=? AND seq<? ORDER BY seq DESC LIMIT ?').all(req.params.id, before, limit).reverse();
    return { messages: describeMessages(rows), nextCursor: rows.length === limit ? rows[0].seq : null };
  });
  app.get('/v1/sessions/:id/events', async (req, res) => {
    if (!session(req.params.id)) return res.code(404).send({ error: 'session_not_found' });
    const after = Number(req.query.after || 0);
    if (!Number.isSafeInteger(after) || after < 0) return res.code(400).send({ error: 'invalid_cursor' });
    const wait = Number(req.query.wait || 0);
    if (!Number.isSafeInteger(wait) || wait < 0 || wait > 25000) return res.code(400).send({ error: 'invalid_wait' });
    const readEvents = () => db.prepare('SELECT * FROM events WHERE sessionId=? AND seq>? ORDER BY seq LIMIT 200').all(req.params.id, after);
    let updates = readEvents();
    const deadline = Date.now() + wait;
    while (!updates.length && Date.now() < deadline && !closing && !req.raw.aborted) {
      await new Promise(resolve => setTimeout(resolve, 150));
      updates = readEvents();
    }
    return { events: updates, ...(updates.length || after === 0 ? {
      messages: describeMessages(db.prepare('SELECT * FROM messages WHERE sessionId=? ORDER BY seq DESC LIMIT 100').all(req.params.id).reverse())
    } : {}) };
  });
  app.get('/v1/messages/:id', async (req, res) => {
    const row = get(req.params.id);
    if (!row || !session(row.sessionId)) return res.code(404).send({ error: 'message_not_found' });
    return describeMessage(row);
  });
  app.post('/v1/messages/:id/reconcile', async (req, res) => {
    const row = get(req.params.id);
    if (!row || !session(row.sessionId)) return res.code(404).send({ error: 'message_not_found' });
    if (row.status !== 'unknown' || typeof adapter.reconcile !== 'function') return describeMessage(row);
    const result = await adapter.reconcile({ sessionId: row.sessionId, requestId: row.id });
    if (result.status === 'completed') complete(row, result);
    if (['failed', 'cancelled'].includes(result.status)) status(row.id, result.status);
    setImmediate(() => drain(row.sessionId));
    return describeMessage(get(row.id));
  });
  app.post('/v1/sessions/:id/cancel', async (req, res) => {
    if (!session(req.params.id)) return res.code(404).send({ error: 'session_not_found' });
    if (req.body?.messageId) {
      const row = get(req.body.messageId);
      if (!row || row.sessionId !== req.params.id) return res.code(404).send({ error: 'message_not_found' });
      if (row.status !== 'queued') return res.code(409).send({ error: 'only_queued_message_can_be_removed' });
      status(row.id, 'cancelled');
      return describeMessage(get(row.id));
    }
    const running = active.get(req.params.id);
    if (running) running.controller.abort('cancelled');
    return { cancelled: !!running, scope: 'active' };
  });
  app.addHook('onClose', async () => {
    closing = true;
    for (const { controller } of active.values()) controller.abort(new Error('shutdown'));
    while (active.size) await new Promise(resolve => setTimeout(resolve, 5));
    await adapter.flush?.();
    db.close();
  });
  app.addHook('onReady', async () => {
    if (typeof adapter.reconcile === 'function') {
      for (const row of db.prepare("SELECT * FROM messages WHERE status='unknown'").all()) {
        try {
          const result = await adapter.reconcile({ sessionId: row.sessionId, requestId: row.id });
          if (result.status === 'completed') complete(row, result);
          if (['failed', 'cancelled'].includes(result.status)) status(row.id, result.status);
        } catch { /* Retain unknown and its durable data until an explicit successful query. */ }
      }
    }
    for (const row of db.prepare("SELECT DISTINCT sessionId FROM messages WHERE status='queued'").all()) setImmediate(() => drain(row.sessionId));
  });
  return { media };
}
