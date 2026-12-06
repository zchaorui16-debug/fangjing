import { randomUUID } from 'node:crypto';

export class DshProtocolError extends Error {
  constructor(code, message = code, details = {}) {
    super(message);
    this.code = code;
    if (/^[A-Z][A-Z0-9_]{0,99}$/.test(details.reason || '')) this.reason = details.reason;
    if (Number.isInteger(details.httpStatus) && details.httpStatus >= 100 && details.httpStatus <= 599) this.httpStatus = details.httpStatus;
  }
}

/** Fixed DSH 0.2.1-rc.2 wire protocol. Authentication stays on loopback. */
export class DshWebTransport {
  constructor({ baseUrl, launchToken, timeoutMs = 10000, fetchImpl = fetch, socketFactory }) {
    const url = new URL(baseUrl);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port ||
        ['13080', '13100', '5099'].includes(url.port) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
      throw new DshProtocolError('UNSAFE_DSH_ADDRESS');
    }
    if (typeof launchToken !== 'function') throw new DshProtocolError('TOKEN_PROVIDER_REQUIRED');
    this.baseUrl = url.origin;
    this.launchToken = launchToken;
    this.timeoutMs = timeoutMs;
    this.fetch = fetchImpl;
    this.socketFactory = socketFactory;
  }

  async authenticate(signal) {
    if (this.cookie) return this.cookie;
    const token = await this.launchToken();
    if (typeof token !== 'string' || token.length < 16) throw new DshProtocolError('DSH_CREDENTIAL_UNAVAILABLE');
    const url = new URL(this.baseUrl);
    url.searchParams.set('token', token);
    const response = await this.fetch(url, { redirect: 'manual', signal: this.signal(signal) });
    const cookie = response.headers.get('set-cookie');
    await response.body?.cancel();
    if (!cookie || response.status === 401) throw new DshProtocolError('DSH_AUTH_FAILED');
    this.cookie = cookie.split(';')[0];
    return this.cookie;
  }

  signal(signal) {
    return signal ? AbortSignal.any([signal, AbortSignal.timeout(this.timeoutMs)]) : AbortSignal.timeout(this.timeoutMs);
  }

  async rpc(method, request, signal, directArgs = false) {
    const cookie = await this.authenticate(signal);
    const rpcId = randomUUID();
    const response = await this.fetch(`${this.baseUrl}/api/${method}`, {
      method: 'POST', redirect: 'error', signal: this.signal(signal),
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args: directArgs ? request : { request } } })
    });
    if (response.status === 401) this.cookie = undefined;
    if (!response.ok) throw new DshProtocolError('DSH_HTTP_ERROR', undefined, { httpStatus: response.status });
    const envelope = await response.json();
    if (envelope?.type !== 'server-response' || envelope.rpcId !== rpcId || !envelope.result) {
      throw new DshProtocolError('INVALID_DSH_ENVELOPE');
    }
    if (!envelope.result.ok) {
      const reported = envelope.result.error;
      const code = typeof reported?.code === 'string' && /^[A-Za-z0-9_./-]{1,100}$/.test(reported.code)
        ? reported.code : 'DSH_RPC_REJECTED';
      throw new DshProtocolError(code, undefined, { reason: reported?.details?.reason });
    }
    return envelope.result.value;
  }

  async *follow(sessionId, signal) {
    const cookie = await this.authenticate(signal);
    const factory = this.socketFactory || ((url, options) => new this.WebSocket(url, options));
    if (!this.socketFactory) this.WebSocket = (await import('ws')).default;
    const socket = factory(`${this.baseUrl.replace('http:', 'ws:')}/api/remote.mux`, { headers: { cookie } });
    const streamId = randomUUID();
    const queue = [];
    let wake;
    let ended = false;
    let failure;
    const notify = () => { wake?.(); wake = undefined; };
    const stop = error => { failure = error; ended = true; notify(); };
    const opened = () => socket.send(JSON.stringify({ type: 'open', streamId, endpoint: 'session/follow',
      payload: { args: { request: { address: { kind: 'session', sessionId }, maxMessages: 200, assistantStream: true } } } }));
    const message = data => {
      try {
        const frame = JSON.parse(String(data));
        if (frame.streamId !== streamId) return;
        if (frame.type === 'item') { queue.push(frame.value); notify(); }
        else if (frame.type === 'error') stop(new DshProtocolError(frame.error?.code || 'DSH_STREAM_ERROR'));
        else if (frame.type === 'end') stop(new DshProtocolError('DSH_STREAM_ENDED'));
      } catch { stop(new DshProtocolError('INVALID_DSH_STREAM')); }
    };
    const closed = () => { this.cookie = undefined; stop(new DshProtocolError('DSH_DISCONNECTED')); };
    const failed = () => stop(new DshProtocolError('DSH_DISCONNECTED'));
    const aborted = () => stop(signal.reason || new DshProtocolError('ABORTED'));
    const timer = setTimeout(() => stop(new DshProtocolError('DSH_STREAM_TIMEOUT')), this.timeoutMs);
    socket.on('open', opened);
    socket.on('message', message);
    socket.on('close', closed);
    socket.on('error', failed);
    signal?.addEventListener('abort', aborted, { once: true });
    if (signal?.aborted) aborted();
    try {
      while (!ended || queue.length) {
        while (queue.length) { clearTimeout(timer); yield queue.shift(); }
        if (!ended) await new Promise(resolve => { wake = resolve; });
      }
      throw failure || new DshProtocolError('DSH_STREAM_ENDED');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', aborted);
      socket.off('open', opened);
      socket.off('message', message);
      socket.off('close', closed);
      // Keep a harmless error handler until the connecting socket has terminated.
      socket.off('error', failed);
      socket.on('error', () => {});
      socket.terminate();
    }
  }
}
