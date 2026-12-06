import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, writeFileSync } from 'node:fs';
import { canonicalTimeZone } from './environment.mjs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { DshProtocolError, DshWebTransport } from './web-transport.mjs';

const textOf = content => (content || []).filter(part => part.type === 'text').map(part => part.text).join('');
const hash = text => createHash('sha256').update(text).digest('hex');

function imageParts(images) {
  if (images === undefined) return [];
  if (!Array.isArray(images) || images.length > 4) throw new DshProtocolError('INVALID_IMAGES');
  return images.map(image => {
    if (!image || image.type !== 'image' || image.mediaType !== 'image/webp' || typeof image.data !== 'string'
        || !image.data.length || image.data.length > 8 * 1024 * 1024 || image.data.length % 4 !== 0
        || !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)
        || Buffer.from(image.data, 'base64').toString('base64') !== image.data
        || image.name !== undefined && (typeof image.name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(image.name))) {
      throw new DshProtocolError('INVALID_IMAGES');
    }
    return Object.freeze({ type: 'image', mediaType: image.mediaType, data: image.data,
      ...(image.name === undefined ? {} : { name: image.name }) });
  });
}

function promptHash(text, images) {
  // Preserve exact fingerprints of every existing text-only receipt.
  return images.length ? hash(JSON.stringify({ text, images })) : hash(text);
}

export class DshAdapter {
  constructor({ storagePath, cwd, agentPreset, transport, reconnectAttempts = 3, supportsImages = false, environmentRoot, ...connection }) {
    if (!path.isAbsolute(storagePath) || !path.isAbsolute(cwd) || !agentPreset) throw new DshProtocolError('ISOLATED_CONFIGURATION_REQUIRED');
    mkdirSync(path.dirname(storagePath), { recursive: true });
    this.db = new DatabaseSync(storagePath);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS dsh_sessions(mobileId TEXT PRIMARY KEY,dshId TEXT UNIQUE,state TEXT);
      CREATE TABLE IF NOT EXISTS dsh_requests(id TEXT PRIMARY KEY,mobileId TEXT,bodyHash TEXT,state TEXT,result TEXT);`);
    const requestColumns = new Set(this.db.prepare('PRAGMA table_info(dsh_requests)').all().map(row => row.name));
    for (const column of ['lastAdmissionErrorCode', 'lastAdmissionErrorReason']) {
      if (!requestColumns.has(column)) this.db.exec(`ALTER TABLE dsh_requests ADD COLUMN ${column} TEXT`);
    }
    this.transport = transport || new DshWebTransport(connection);
    this.cwd = cwd;
    this.agentPreset = agentPreset;
    this.reconnectAttempts = reconnectAttempts;
    this.requests = new Map();
    this.requestBodies = new Map();
    this.sessions = new Map();
    this.name = 'dsh';
    this.kind = 'dsh';
    this.supportsImages = supportsImages === true;
    this.environmentRoot = environmentRoot;
    if (environmentRoot) mkdirSync(environmentRoot, { recursive: true });
  }

  async session(mobileId, signal) {
    let mapping = this.db.prepare('SELECT * FROM dsh_sessions WHERE mobileId=?').get(mobileId);
    if (mapping?.state === 'ready') return mapping.dshId;
    if (mapping) {
      try {
        const snapshot = await this.snapshot(mapping.dshId, signal);
        if (snapshot.header.cwd !== this.cwd || snapshot.header.agentPreset !== this.agentPreset) throw new DshProtocolError('SESSION_IDENTITY_MISMATCH');
        this.db.prepare("UPDATE dsh_sessions SET state='ready' WHERE mobileId=?").run(mobileId);
        return mapping.dshId;
      } catch { throw new DshProtocolError('SESSION_CREATION_UNKNOWN'); }
    }
    const proposed = randomUUID();
    this.db.prepare('INSERT INTO dsh_sessions VALUES(?,?,?)').run(mobileId, proposed, 'creating');
    const created = await this.transport.rpc('session/create', { sessionId: proposed, cwd: this.cwd, agentPreset: this.agentPreset }, signal);
    if (typeof created?.sessionId !== 'string') throw new DshProtocolError('INVALID_DSH_SESSION');
    this.db.prepare("UPDATE dsh_sessions SET dshId=?,state='ready' WHERE mobileId=?").run(created.sessionId, mobileId);
    return created.sessionId;
  }

  async snapshot(dshId, signal) {
    for await (const frame of this.transport.follow(dshId, signal)) {
      if (frame.type !== 'snapshot' || frame.header?.id !== dshId || !Number.isSafeInteger(frame.cursor)) {
        throw new DshProtocolError('INVALID_DSH_SNAPSHOT');
      }
      return frame;
    }
    throw new DshProtocolError('MISSING_DSH_SNAPSHOT');
  }

  async history(dshId, snapshot, signal) {
    const records = [...snapshot.records];
    let more = snapshot.hasMore;
    while (more) {
      const first = records[0]?.event?.seq;
      if (!Number.isSafeInteger(first)) throw new DshProtocolError('INCOMPLETE_DSH_HISTORY');
      const page = await this.transport.rpc('session/page', { address: { kind: 'session', sessionId: dshId },
        throughSeq: snapshot.cursor, beforeSeq: first, maxMessages: 200 }, signal);
      if (!page.records?.length || page.records[0]?.event?.seq >= first) throw new DshProtocolError('INCOMPLETE_DSH_HISTORY');
      records.unshift(...page.records);
      more = page.hasMore;
    }
    return records;
  }

  collect(records, requestId) {
    let turn;
    let currentTurn;
    let accepted = false;
    let text = '';
    const usage = [];
    for (const { event } of records) {
      if (!event) throw new DshProtocolError('INVALID_DSH_RECORD');
      if (event.type === 'turn/start') currentTurn = event.data.turn;
      if (event.type === 'user/message' && event.data.source?.kind === 'user' && event.data.source.rpcId === requestId) {
        accepted = true;
        turn = currentTurn;
      }
      if (accepted && event.type === 'assistant/message' && event.data.turn === turn) {
        text += textOf(event.data.message?.content);
        if (event.data.usage) usage.push(event.data.usage);
      }
      if (accepted && event.type === 'turn/end' && event.data.turn === turn) {
        if (event.data.reason?.kind === 'aborted') throw new DshProtocolError('DSH_CANCELLED');
        if (event.data.reason?.kind !== 'completed') throw new DshProtocolError('DSH_TURN_NOT_COMPLETED');
        return { accepted, result: { text, source: 'dsh', usage: { steps: usage } } };
      }
    }
    return { accepted };
  }

  generate(text, options) {
    const { requestId, sessionId } = options || {};
    let images;
    try { images = imageParts(options?.images); }
    catch (error) { return Promise.reject(error); }
    if (typeof text !== 'string' || !text.trim() && !images.length || !requestId || !sessionId) return Promise.reject(new DshProtocolError('INVALID_PROMPT'));
    if (images.length && !this.supportsImages) return Promise.reject(new DshProtocolError('IMAGE_INPUT_UNAVAILABLE'));
    const bodyHash = promptHash(text, images);
    const previous = this.db.prepare('SELECT * FROM dsh_requests WHERE id=?').get(requestId);
    if (previous && (previous.mobileId !== sessionId || previous.bodyHash !== bodyHash)) return Promise.reject(new DshProtocolError('REQUEST_ID_CONFLICT'));
    if (this.requests.has(requestId)) {
      const active = this.requestBodies.get(requestId);
      if (active.sessionId !== sessionId || active.bodyHash !== bodyHash) return Promise.reject(new DshProtocolError('REQUEST_ID_CONFLICT'));
      return this.requests.get(requestId);
    }
    const last = this.sessions.get(sessionId) || Promise.resolve();
    const work = last.catch(() => {}).then(() => this.run(text, { ...options, images }));
    this.sessions.set(sessionId, work);
    this.requests.set(requestId, work);
    this.requestBodies.set(requestId, { sessionId, bodyHash });
    work.finally(() => {
      this.requests.delete(requestId);
      this.requestBodies.delete(requestId);
      if (this.sessions.get(sessionId) === work) this.sessions.delete(sessionId);
    }).catch(() => {});
    return work;
  }

  async run(text, { requestId, sessionId, signal, onEvent, images = [], environment = {} }) {
    signal?.throwIfAborted();
    let receipt = this.db.prepare('SELECT * FROM dsh_requests WHERE id=?').get(requestId);
    if (receipt?.state === 'completed') return JSON.parse(receipt.result);
    const dshId = await this.session(sessionId, signal);
    const before = await this.snapshot(dshId, signal);
    const records = await this.history(dshId, before, signal);
    const known = this.collect(records, requestId);
    const bodyHash = promptHash(text, images);
    if (known.result) return this.complete(requestId, sessionId, bodyHash, known.result);
    if (!receipt) {
      this.db.prepare('INSERT INTO dsh_requests(id,mobileId,bodyHash,state,result) VALUES(?,?,?,?,NULL)').run(requestId, sessionId, bodyHash, 'prepared');
      receipt = { state: 'prepared' };
    }
    if (known.accepted || this.queued(before, requestId)) {
      this.db.prepare("UPDATE dsh_requests SET state='accepted' WHERE id=?").run(requestId);
      receipt.state = 'accepted';
    }
    if (!known.accepted && !this.queued(before, requestId) && receipt.state === 'prepared') {
      // Commit send intent first. A crash at any subsequent point forbids re-submission.
      this.db.prepare("UPDATE dsh_requests SET state='submitting' WHERE id=?").run(requestId);
      try {
        if (this.environmentRoot) {
          if (!/^[a-f0-9-]{36}$/.test(dshId)) throw new DshProtocolError('INVALID_DSH_SESSION');
          writeFileSync(path.join(this.environmentRoot, dshId + '.json'), JSON.stringify({ requestId,
            userTimeZone: canonicalTimeZone(environment.userTimeZone), timeZoneSource: environment.timeZoneSource,
            lastInteractionAt: environment.lastInteractionAt || null }));
        }
        const accepted = await this.transport.rpc('session/prompt', { requestId, sessionId: dshId, mode: 'queue',
          content: [...(text.trim() ? [{ type: 'text', text }] : []), ...images],
          ...(canonicalTimeZone(environment.userTimeZone) ? { clientTimeZone: canonicalTimeZone(environment.userTimeZone) } : {}) }, signal);
        if (accepted?.accepted !== true) throw new DshProtocolError('INVALID_PROMPT_RECEIPT');
        this.db.prepare("UPDATE dsh_requests SET state='accepted' WHERE id=?").run(requestId);
        receipt.state = 'accepted';
      } catch (error) {
        const code = typeof error.code === 'string' && /^[A-Za-z0-9_./-]{1,100}$/.test(error.code) ? error.code : 'DSH_ADMISSION_OUTCOME_UNKNOWN';
        const reason = typeof error.reason === 'string' && /^[A-Z][A-Z0-9_]{0,99}$/.test(error.reason) ? error.reason : null;
        this.db.prepare("UPDATE dsh_requests SET state='unknown',lastAdmissionErrorCode=?,lastAdmissionErrorReason=? WHERE id=?")
          .run(code, reason, requestId);
        receipt.state = 'unknown';
        // One authoritative read may discover an accepted prompt. No prompt retry.
      }
    }
    let cancellation;
    const cancel = () => { cancellation = this.transport.rpc('session/cancel', { sessionId: dshId }).catch(() => null); };
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    let streamAttempt;
    let nextIndex = 0;
    try {
      for (let attempt = 0; attempt <= this.reconnectAttempts; attempt++) {
        try {
          for await (const frame of this.transport.follow(dshId, signal)) {
            signal?.throwIfAborted();
            if (frame.type === 'snapshot') {
              const state = this.collect(await this.history(dshId, frame, signal), requestId);
              // Acknowledgement may precede the durable user event by one event-loop turn.
              // Continue observing this accepted request without ever sending it again.
              if (!state.accepted && !this.queued(frame, requestId) && receipt.state !== 'accepted') throw new DshProtocolError('DSH_OUTCOME_UNKNOWN');
              if (state.result) return this.complete(requestId, sessionId, bodyHash, state.result);
              const baseline = frame.assistantStream?.activeAttempt;
              onEvent?.({ type: 'snapshot', text: '' });
              if (baseline) {
                streamAttempt = baseline.attemptId;
                nextIndex = baseline.nextIndex;
                onEvent?.({ type: 'snapshot', text: baseline.stream.filter(record => record.type === 'text-chunks').flatMap(record => record.texts).join('') });
              }
            } else if (frame.type === 'event') {
              // Durable history, including turn starts, is reconciled when a turn settles.
              if (frame.event?.type === 'turn/end') {
                const snapshot = await this.snapshot(dshId, signal);
                const state = this.collect(await this.history(dshId, snapshot, signal), requestId);
                if (state.result) return this.complete(requestId, sessionId, bodyHash, state.result);
              }
            } else if (frame.type === 'assistant-stream') {
              const live = frame.frame;
              if (live?.type === 'start') {
                streamAttempt = live.attemptId;
                nextIndex = 0;
                onEvent?.({ type: 'snapshot', text: '' });
              } else if (live?.type === 'chunk' && live.attemptId === streamAttempt && live.index >= nextIndex) {
                if (live.index !== nextIndex) throw new DshProtocolError('DSH_DISCONNECTED');
                nextIndex++;
                if (live.chunk?.type === 'text-delta') onEvent?.({ type: 'delta', text: live.chunk.text });
              }
            }
          }
        } catch (error) {
          if (signal?.aborted) {
            await Promise.race([cancellation, delay(4000)]);
            // A cancel RPC receipt admits cancellation, but does not prove the turn stopped.
            throw new DshProtocolError('DSH_OUTCOME_UNKNOWN');
          }
          if (!['DSH_DISCONNECTED', 'DSH_STREAM_ENDED', 'DSH_STREAM_TIMEOUT'].includes(error.code) || attempt === this.reconnectAttempts) {
            if (['DSH_CANCELLED', 'DSH_TURN_NOT_COMPLETED'].includes(error.code)) throw error;
            throw new DshProtocolError('DSH_OUTCOME_UNKNOWN');
          }
          await delay(200 * (attempt + 1), undefined, { signal });
        }
      }
      throw new DshProtocolError('DSH_OUTCOME_UNKNOWN');
    } finally { signal?.removeEventListener('abort', cancel); }
  }

  queued(frame, requestId) {
    const inbox = frame.projections?.values?.inbox;
    return [...(inbox?.['next-turn'] || []), ...(inbox?.['next-step'] || [])].some(message => message.source?.rpcId === requestId);
  }

  complete(id, sessionId, bodyHash, result) {
    this.db.prepare('INSERT INTO dsh_requests(id,mobileId,bodyHash,state,result) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,result=excluded.result')
      .run(id, sessionId, bodyHash, 'completed', JSON.stringify(result));
    return result;
  }

  async cancel(sessionId) {
    const row = this.db.prepare('SELECT * FROM dsh_sessions WHERE mobileId=?').get(sessionId);
    if (!row || row.state !== 'ready') throw new DshProtocolError('SESSION_NOT_MAPPED');
    return this.transport.rpc('session/cancel', { sessionId: row.dshId });
  }

  async reconcile({ sessionId, requestId, signal }) {
    const row = this.db.prepare('SELECT * FROM dsh_requests WHERE id=? AND mobileId=?').get(requestId, sessionId);
    if (!row) return { status: 'unknown' };
    if (row.state === 'completed') return { status: 'completed', ...JSON.parse(row.result) };
    const mapping = this.db.prepare("SELECT * FROM dsh_sessions WHERE mobileId=? AND state='ready'").get(sessionId);
    if (!mapping) return { status: 'unknown' };
    try {
      const snapshot = await this.snapshot(mapping.dshId, signal);
      const state = this.collect(await this.history(mapping.dshId, snapshot, signal), requestId);
      if (state.result) {
        this.db.prepare("UPDATE dsh_requests SET state='completed',result=? WHERE id=?").run(JSON.stringify(state.result), requestId);
        return { status: 'completed', ...state.result };
      }
      return { status: state.accepted || this.queued(snapshot, requestId) ? 'generating' : 'unknown' };
    } catch (error) {
      return { status: error.code === 'DSH_CANCELLED' ? 'cancelled' : error.code === 'DSH_TURN_NOT_COMPLETED' ? 'failed' : 'unknown' };
    }
  }

  async readHistory(sessionId, signal) {
    const mapping = this.db.prepare("SELECT * FROM dsh_sessions WHERE mobileId=? AND state='ready'").get(sessionId);
    if (!mapping) throw new DshProtocolError('SESSION_NOT_MAPPED');
    const snapshot = await this.snapshot(mapping.dshId, signal);
    return this.history(mapping.dshId, snapshot, signal);
  }

  close() {
    if (this.requests.size) throw new DshProtocolError('ADAPTER_BUSY');
    this.db.close();
  }

  async health() {
    const state = await this.transport.rpc('account/getState', {}, AbortSignal.timeout(3000), true);
    return { connected: true, signedIn: state.status === 'credential-stored' };
  }
}
