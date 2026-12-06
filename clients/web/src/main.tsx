import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { ChatMessage } from './ChatMessage';
import { AttachmentView, type Attachment } from './AttachmentView';
import { MediaComposer, type SelectedMedia } from './MediaComposer';
import { ConversationMenu } from './ConversationMenu';
import { ManagementPanel, type ManagementMode } from './ManagementPanel';
import { readLocal, saveLocal, readTextMap, readPositionMap, readValue, saveValue, removeValue } from './local-state';
import { ApiError, connectionFailure, connectionLabels, retryDelay, type ConnectionState } from './connection';

type Message = { attachments?: Attachment[]; partialText?: string; id: string; role: string; text: string; status: string; seq: number; createdAt: string; source?: string };
type Session = { id: string; title?: string | null; archivedAt?: string | null };
type Pending = { id: string; text: string; error: string; sessionId: string; attachments?: Attachment[] };

function App() {
  const [authState, setAuthState] = useState<'checking' | 'authenticated' | 'unauthenticated'>('checking');
  const authenticated = authState === 'authenticated';
  const authRef = useRef({ authenticated: false, csrfToken: '' });
  const authRenewedAt = useRef(0);
  const authGeneration = useRef(0);
  const [connection, setConnection] = useState<ConnectionState>('reconnecting');
  const [loginBusy, setLoginBusy] = useState(false);
  const [credential, setCredential] = useState('');
  const [sessionId, setSessionId] = useState(readValue('memorymap-session'));
  const [sessions, setSessions] = useState<Session[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [pending, setPending] = useState<Pending[]>(() => { const stored = readLocal<unknown>('memorymap-pending-v1', []); return Array.isArray(stored) ? stored.filter(item => item && typeof item.id === 'string' && typeof item.sessionId === 'string' && typeof item.text === 'string' && item.text.length <= 2000).map(item => ({ ...item, error: '等待核对送达状态' })) : []; });
  const [initialDrafts] = useState(() => readTextMap('memorymap-drafts-v1'));
  const [initialPositions] = useState(() => readPositionMap('memorymap-reading-v1'));
  const drafts = useRef(initialDrafts);
  const readingPositions = useRef(initialPositions);
  const restoringPosition = useRef<{ id: string; top?: number; loaded: boolean } | null>(
    sessionId ? { id: sessionId, top: initialPositions[sessionId], loaded: false } : null);
  const [text, setText] = useState(() => typeof drafts.current[sessionId] === 'string' ? drafts.current[sessionId] : '');
  const [managementMode, setManagementMode] = useState<ManagementMode | null>(null);
  const [highlighted, setHighlighted] = useState('');
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [notice, setNotice] = useState('');
  const [media, setMedia] = useState<SelectedMedia[]>([]);
  const [recording, setRecording] = useState(false);
  const [uploading, setUploading] = useState('');
  const sendingRef = useRef(false);
  const textRef = useRef(text);
  textRef.current = text;
  const [online, setOnline] = useState(false);
  const [theme, setTheme] = useState(() => {
    const saved = readValue('memorymap-appearance-v2');
    return ['midnight', 'companion', 'light'].includes(saved || '') ? saved! : 'midnight';
  });
  const [menuOpen, setMenuOpen] = useState(false);
  const [copied, setCopied] = useState('');
  const [loading, setLoading] = useState(false);
  const [runtime, setRuntime] = useState<{ adapter: string; memory: string; media?: { speechRecognition?: string } }>({ adapter: 'mock', memory: 'none' });
  const [historyCursor, setHistoryCursor] = useState<number | null>(null);
  const loadedOlder = useRef(false);
  const list = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);
  const activeSession = useRef(sessionId);
  activeSession.current = sessionId;
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const visiblePending = pending.filter(item => item.sessionId === sessionId && !messages.some(message => message.id === item.id));
  const currentArchived = !!sessions.find(session => session.id === sessionId)?.archivedAt;
  function commitPending(update: (items: Pending[]) => Pending[]) {
    const next = update(pendingRef.current);
    if (!saveLocal('memorymap-pending-v1', next)) { setNotice('本机存储不可用，待确认记录仍保留'); return false; }
    pendingRef.current = next; setPending(next); return true;
  }

  function acceptAuthentication(value: { authenticated?: boolean; csrfToken?: string }) {
    if (value.authenticated === true && typeof value.csrfToken === 'string') {
      authRef.current = { authenticated: true, csrfToken: value.csrfToken };
      authRenewedAt.current = Date.now();
      saveValue('memorymap-device-seen', 'true');
      setAuthState('authenticated');
      return true;
    }
    if (value.authenticated !== false) throw new ApiError('auth-service', '登录状态暂时无法确认');
    authRef.current = { authenticated: false, csrfToken: '' };
    setAuthState('unauthenticated');
    return false;
  }
  async function checkAuthentication(signal?: AbortSignal) {
    const generation = authGeneration.current;
    const response = await fetch('/v1/auth/session', { credentials: 'same-origin', cache: 'no-store',
      signal: signal || AbortSignal.timeout(10000) });
    if (generation !== authGeneration.current) return authRef.current.authenticated;
    if (response.status === 401) {
      const rejected = await response.json().catch(() => null);
      if (generation !== authGeneration.current) return authRef.current.authenticated;
      if (rejected?.authenticated === false || rejected?.error === 'unauthorized') {
        acceptAuthentication({ authenticated: false }); return false;
      }
      throw new ApiError('auth-service', '登录状态暂时无法确认', 503);
    }
    if (!response.ok) throw new ApiError('auth-service', '登录服务暂时不可用', response.status);
    const value = await response.json();
    if (generation !== authGeneration.current) return authRef.current.authenticated;
    return acceptAuthentication(value);
  }
  async function api(path: string, init: RequestInit = {}) {
    const timeout = AbortSignal.timeout(path.endsWith('/transcribe') ? 120000 : path.includes('/attachments') ? 60000 : path.includes('/events') ? 30000 : 10000);
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    const method = (init.method || 'GET').toUpperCase();
    const headers = new Headers(init.headers);
    if (typeof init.body === 'string' && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && authRef.current.csrfToken) headers.set('x-csrf-token', authRef.current.csrfToken);
    const response = await fetch(path, { ...init, method, credentials: 'same-origin', cache: 'no-store', signal, headers });
    if (response.status === 401) {
      const generation = authGeneration.current;
      const valid = await checkAuthentication(signal);
      if (generation !== authGeneration.current) throw new ApiError('auth-service', '正在更新登录状态', 503);
      if (!valid) {
        setConnection('auth-expired'); setNotice('登录已失效，请重新验证当前设备');
        throw new ApiError('auth-expired', '登录已失效，请重新连接', 401);
      }
      throw new ApiError('auth-service', '正在核对登录状态', 503);
    }
    if ([502, 504].includes(response.status)) throw new ApiError('tunnel-error', '通信通道暂时异常', response.status);
    if (response.status === 503) {
      const unavailable = await response.json().catch(() => null);
      throw new ApiError(unavailable?.error === 'auth_unavailable' ? 'auth-service' : 'reconnecting', unavailable?.error === 'auth_unavailable' ? '登录服务暂时不可用' : '服务暂时不可用', response.status);
    }
    if (!response.ok) {
      if (response.status === 404) throw new Error('未找到记录');
      const detail = await response.json().catch(() => null);
      if (response.status === 413) throw new Error('附件过大，请缩小后再试');
      if (response.status === 415) throw new Error('文件格式暂不支持，请使用PDF、DOCX、TXT、Markdown或支持的图片、音频格式');
      const safeErrors: Record<string, string> = {
        billing_not_authorized: '语音合成费用尚未授权，功能未启用', speech_disabled: '语音合成尚未启用',
        deepseek_api_key_missing: '电脑端尚未配置语音服务凭据', budget_exceeded: '本次或今日费用已达上限，文字仍可正常阅读',
        document_parse_failed: '文件读取失败，请检查格式或换一个文件', document_encrypted: '暂不支持加密文件',
      };
      throw new Error(safeErrors[detail?.error] || detail?.message || `请求失败（${response.status}）`);
    }
    return response.json();
  }
  async function login(event: React.FormEvent) {
    event.preventDefault();
    if (loginBusy) return;
    authGeneration.current++;
    setLoginBusy(true); setNotice('');
    try {
      const response = await fetch('/v1/auth/login', { method: 'POST', credentials: 'same-origin', cache: 'no-store',
        signal: AbortSignal.timeout(10000), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ credential: credential.trim() }) });
      if (response.status === 401) throw new Error('访问凭据无效，请核对后重试');
      if (!response.ok) throw new Error(response.status === 429 ? '验证次数过多，请稍后再试' : '连接暂不可用，请稍后重试');
      const value = await response.json();
      if (!acceptAuthentication(value)) throw new Error('登录确认失败，请重试');
      removeValue('memorymap-explicit-logout');
      setCredential(''); setConnection('reconnecting');
    } catch (error) { setNotice((error as Error).message); }
    finally { setLoginBusy(false); }
  }
  async function logout() {
    try {
      await api('/v1/auth/logout', { method: 'POST', body: '{}' });
      authGeneration.current++;
      saveValue('memorymap-explicit-logout', 'true');
      acceptAuthentication({ authenticated: false });
      setMessages([]); setOnline(false); setNotice('');
    } catch { setNotice('暂时无法退出，请恢复连接后重试'); }
  }
  async function logoutAll() {
    await api('/v1/auth/logout-all', { method: 'POST', body: '{}' });
    authGeneration.current++;
    saveValue('memorymap-explicit-logout', 'true');
    acceptAuthentication({ authenticated: false });
    setMessages([]); setOnline(false); setNotice('');
  }
  async function load(id: string) {
    const result = await api(`/v1/sessions/${encodeURIComponent(id)}/messages`);
    if (activeSession.current === id) {
      if (restoringPosition.current?.id === id) restoringPosition.current.loaded = true;
      setMessages(current => [...new Map([...current, ...result.messages].map((message: Message) => [message.id, message])).values()].sort((a, b) => a.seq - b.seq));
      if (!loadedOlder.current) setHistoryCursor(result.nextCursor);
    }
  }
  function select(id: string) {
    if (sendingRef.current || recording) { setNotice('请先完成上传或结束录音，再切换对话'); return; }
    if (media.length && id !== activeSession.current) {
      if (!window.confirm('切换对话并放弃本页尚未发送的附件？')) return;
      setMedia([]);
    }
    if (list.current && activeSession.current) readingPositions.current[activeSession.current] = list.current.scrollTop;
    activeSession.current = id;
    restoringPosition.current = { id, top: readingPositions.current[id], loaded: false };
    nearBottom.current = readingPositions.current[id] === undefined;
    loadedOlder.current = false; setHistoryCursor(null);
    setMessages([]); setSessionId(id);
    setText(typeof drafts.current[id] === 'string' ? drafts.current[id] : '');
    saveValue('memorymap-session', id);
  }
  async function refreshSessions() {
    const items: Session[] = (await api('/v1/sessions?archived=all')).sessions;
    setSessions(items);
  }
  async function jumpToMessage(message: { id: string; sessionId: string; seq: number }) {
    await refreshSessions();
    select(message.sessionId);
    const result = await api(`/v1/sessions/${message.sessionId}/messages?around=${message.seq}&limit=100`);
    if (activeSession.current !== message.sessionId) return;
    nearBottom.current = false; loadedOlder.current = true;
    restoringPosition.current = null;
    setMessages(result.messages); setHistoryCursor(result.nextCursor); setHighlighted(message.id);
    clearTimeout(highlightTimer.current);
    highlightTimer.current = setTimeout(() => setHighlighted(''), 4000);
    requestAnimationFrame(() => document.getElementById(`message-${message.id}`)?.scrollIntoView({ block: 'center' }));
  }
  useEffect(() => () => clearTimeout(highlightTimer.current), []);
  useEffect(() => {
    if (sessionId) {
      drafts.current[sessionId] = text;
      if (!saveLocal('memorymap-drafts-v1', drafts.current)) setNotice('本机存储不足，草稿暂未保存');
    }
  }, [text, sessionId]);
  useEffect(() => {
    if (!saveLocal('memorymap-pending-v1', pending)) setNotice('本机存储不足，待确认消息暂未保存');
  }, [pending]);
  useEffect(() => {
    if (!authenticated || !sessionId) return;
    let stopped = false;
    async function verifyPending() {
      for (const item of pendingRef.current.filter(item => item.sessionId === sessionId)) {
        try {
          await api(`/v1/messages/${encodeURIComponent(item.id)}`);
          if (!stopped) { commitPending(current => current.filter(row => row.id !== item.id)); await load(sessionId); }
        } catch {
          if (!stopped) commitPending(current => current.map(row => row.id === item.id ? { ...row, error: '尚未确认送达，可核对并重试' } : row));
        }
      }
    }
    verifyPending();
    return () => { stopped = true; };
  }, [authenticated, sessionId]);
  async function olderMessages() {
    if (!historyCursor || !list.current) return;
    const target = sessionId;
    const previousHeight = list.current.scrollHeight;
    try {
      const result = await api(`/v1/sessions/${target}/messages?before=${historyCursor}`);
      if (activeSession.current !== target) return;
      loadedOlder.current = true;
      setHistoryCursor(result.nextCursor);
      setMessages(current => [...new Map([...result.messages, ...current].map((message: Message) => [message.id, message])).values()].sort((a, b) => a.seq - b.seq));
      requestAnimationFrame(() => { if (list.current) list.current.scrollTop += list.current.scrollHeight - previousHeight; });
    } catch (error) { setNotice((error as Error).message); }
  }
  async function newSession() {
    try { const session = await api('/v1/sessions', { method: 'POST', body: '{}' });
      const id = session.id ?? session.session?.id;
      select(id); setSessions(current => [...current, { id }]);
    } catch (error) { setNotice((error as Error).message); }
  }
  useEffect(() => {
    document.documentElement.dataset.authenticated = authState === 'checking' ? 'pending' : authenticated ? 'true' : 'false';
  }, [authState]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    saveValue('memorymap-appearance-v2', theme);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#f5f3ed' : theme === 'companion' ? '#102624' : '#0b171a');
  }, [theme]);
  useEffect(() => {
    let disposed = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout>;
    let controller: AbortController | undefined;
    let running = false;
    let resumePending = false;
    async function restore() {
      if (disposed || running || document.hidden) return;
      running = true;
      controller = new AbortController();
      try {
        await checkAuthentication(AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]));
        failures = 0;
      } catch (error) {
        if (!disposed && !controller.signal.aborted) {
          setConnection(connectionFailure(error));
          setNotice('暂时无法连接电脑，正在恢复连接');
          timer = setTimeout(restore, retryDelay(++failures));
        }
      } finally {
        running = false;
        if (resumePending && !disposed && !document.hidden) timer = setTimeout(restore, 0);
        resumePending = false;
      }
    }
    const resume = () => {
      clearTimeout(timer);
      if (document.hidden) controller?.abort();
      else if (!authRef.current.authenticated) {
        if (running) resumePending = true;
        else void restore();
      }
    };
    restore();
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    return () => { disposed = true; clearTimeout(timer); controller?.abort(); document.removeEventListener('visibilitychange', resume); window.removeEventListener('online', resume); };
  }, []);
  useEffect(() => {
    if (!authenticated) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    let controller: AbortController | undefined;
    let failures = 0;
    let running = false;
    let resumePending = false;
    async function bootstrap() {
      if (disposed || running || document.hidden) return;
      running = true;
      controller = new AbortController();
      setLoading(true);
      try {
        const result = await api('/v1/sessions', { signal: controller.signal });
        if (disposed) return;
        const items: Session[] = result.sessions;
        setSessions(items);
        const metadata = await api('/v1/runtime', { signal: controller.signal });
        if (disposed) return;
        if (metadata?.adapter === 'dsh' || metadata?.adapter === 'mock') setRuntime(metadata);
        if (activeSession.current && items.some(item => item.id === activeSession.current)) return;
        if (items.length) select(items[0].id);
        else {
          const created = await api('/v1/sessions', { method: 'POST', body: '{}', signal: controller.signal });
          if (!disposed) { select(created.id); setSessions([created]); }
        }
      } catch (error) {
        if (!disposed && !controller.signal.aborted) {
          setOnline(false); setConnection(connectionFailure(error));
          setNotice((error as Error).message);
          if (!(error instanceof ApiError && error.kind === 'auth-expired')) timer = setTimeout(bootstrap, retryDelay(++failures));
        }
      } finally {
        running = false;
        if (!disposed) setLoading(false);
        if (resumePending && !disposed && !document.hidden) timer = setTimeout(bootstrap, 0);
        resumePending = false;
      }
    }
    const resume = () => {
      clearTimeout(timer);
      if (document.hidden) controller?.abort();
      else if (running) resumePending = true;
      else void bootstrap();
    };
    bootstrap();
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    return () => { disposed = true; clearTimeout(timer); controller?.abort(); document.removeEventListener('visibilitychange', resume); window.removeEventListener('online', resume); };
  }, [authenticated]);
  useEffect(() => {
    if (!authenticated || !sessionId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let eventCursor = 0;
    let initialized = false;
    let lastHistorySync = 0;
    let failures = 0;
    let running = false;
    let controller: AbortController | undefined;
    let immediatePending = false;
    async function poll() {
      if (stopped || running || document.hidden) return;
      running = true;
      controller = new AbortController();
      let nextDelay = 500;
      try {
        if (Date.now() - authRenewedAt.current >= 12 * 60 * 60 * 1000) await checkAuthentication(controller.signal);
        const update = await api(`/v1/sessions/${encodeURIComponent(sessionId)}/events?after=${eventCursor}&wait=${initialized ? 25000 : 0}`, { signal: controller.signal });
        if (stopped) return;
        for (const event of update.events || []) eventCursor = Math.max(eventCursor, event.seq || 0);
        if (update.messages && activeSession.current === sessionId) {
          if (restoringPosition.current?.id === sessionId) restoringPosition.current.loaded = true;
          lastHistorySync = Date.now();
          setMessages(current => [...new Map([...current, ...update.messages].map((message: Message) => [message.id, message])).values()].sort((a, b) => a.seq - b.seq));
        } else if (!initialized || Date.now() - lastHistorySync > 30000) {
          await load(sessionId);
          lastHistorySync = Date.now();
        }
        initialized = true;
        const health = await api('/health', { signal: controller.signal });
        if (health.ready === false) throw new ApiError('dsh-unavailable', '角色暂时不可用');
        if (!stopped) { failures = 0; setOnline(true); setConnection('connected'); setNotice(''); }
      } catch (error) {
        if (!stopped && !controller.signal.aborted) {
          setOnline(false);
          let state = connectionFailure(error);
          if (state === 'reconnecting' && failures >= 2 && navigator.onLine !== false) state = 'computer-offline';
          setConnection(state);
          setNotice(connectionLabels[state]);
          nextDelay = state === 'auth-expired' ? -1 : retryDelay(++failures);
        }
      } finally {
        running = false;
        if (!stopped && !document.hidden && nextDelay >= 0) timer = setTimeout(poll, immediatePending ? 0 : nextDelay);
        immediatePending = false;
      }
    }
    const resume = () => {
      clearTimeout(timer);
      if (document.hidden) { controller?.abort(); return; }
      initialized = false; lastHistorySync = 0;
      if (Date.now() - authRenewedAt.current >= 60 * 60 * 1000) authRenewedAt.current = 0;
      if (running) { immediatePending = true; controller?.abort(); }
      else void poll();
    };
    poll();
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    window.addEventListener('offline', resume);
    return () => { stopped = true; clearTimeout(timer); controller?.abort(); document.removeEventListener('visibilitychange', resume); window.removeEventListener('online', resume); window.removeEventListener('offline', resume); };
  }, [authenticated, sessionId]);
  useEffect(() => {
    const restoration = restoringPosition.current;
    if (restoration?.id === sessionId) {
      if (!restoration.loaded || !list.current) return;
      requestAnimationFrame(() => {
        if (restoringPosition.current !== restoration || !list.current) return;
        list.current.scrollTop = restoration.top ?? list.current.scrollHeight;
        readingPositions.current[sessionId] = list.current.scrollTop;
        nearBottom.current = list.current.scrollHeight - list.current.scrollTop - list.current.clientHeight < 90;
        requestAnimationFrame(() => { if (restoringPosition.current === restoration) restoringPosition.current = null; });
      });
      return;
    }
    if (nearBottom.current && list.current) list.current.scrollTop = list.current.scrollHeight;
    if (!nearBottom.current && list.current && readingPositions.current[sessionId] !== undefined && !highlighted) list.current.scrollTop = readingPositions.current[sessionId];
  }, [messages, pending]);

  async function submit(id: string, content: string, retry = false, attachments: Attachment[] = []) {
    const stored = pendingRef.current.find(item => item.id === id);
    const target = stored?.sessionId || sessionId;
    const attached = stored?.attachments || attachments;
    try {
      if (retry) {
        try {
          await api(`/v1/messages/${encodeURIComponent(id)}`);
          commitPending(current => current.filter(item => item.id !== id));
          await load(target); return;
        } catch (error) {
          if ((error as Error).message !== '未找到记录') throw error;
        }
      }
      await api(`/v1/sessions/${encodeURIComponent(target)}/messages`, {
        method: 'POST', body: JSON.stringify({ clientMessageId: id, text: content, attachmentIds: attached.map(item => item.id),
          clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || undefined }) });
      commitPending(current => current.filter(item => item.id !== id));
      await load(target);
    } catch (error) {
      if (activeSession.current === target) commitPending(current => current.map(item => item.id === id ? { ...item, error: (error as Error).message } : item));
    }
  }
  async function uploadSelected(item: SelectedMedia, target: string): Promise<Attachment> {
    if (item.uploaded) return item.uploaded;
    const response = await api(`/v1/attachments?sessionId=${encodeURIComponent(target)}&uploadId=${item.uploadId}`, {
      method: 'POST', headers: { 'Content-Type': item.file.type.split(';')[0] || 'application/octet-stream', ...(item.kind === 'file' ? { 'x-file-name': encodeURIComponent(item.filename || '文件') } : {}) }, body: item.file
    });
    if (!response.attachment?.id) throw new Error('附件上传未确认，请重试');
    const uploaded: Attachment = response.attachment;
    setMedia(current => current.map(file => file.uploadId === item.uploadId ? { ...file, uploaded } : file));
    return uploaded;
  }
  async function transcribe(item: SelectedMedia) {
    if (sendingRef.current || recording || !sessionId || item.kind !== 'audio' || currentArchived) return;
    sendingRef.current = true;
    const target = sessionId;
    const generation = authGeneration.current;
    setUploading('正在电脑本机转文字…');
    try {
      const uploaded = await uploadSelected(item, target);
      const result = await api(`/v1/attachments/${encodeURIComponent(uploaded.id)}/transcribe`, { method: 'POST', body: '{}' });
      if (result.engine !== 'vosk-local' || result.needsConfirmation !== true || result.audioUploadedToCloud !== false || typeof result.text !== 'string') {
        throw new Error('本机识别结果未确认，请稍后重试');
      }
      if (generation !== authGeneration.current || activeSession.current !== target || !authRef.current.authenticated) return;
      const recognized = result.text.trim();
      if (!recognized) { setNotice('暂未识别到清晰文字，录音已保留，可试听后重试'); return; }
      const next = [textRef.current.trim(), recognized].filter(Boolean).join('\n');
      if (next.length > 2000) { setNotice('识别文字与当前草稿超过2000字，请先整理草稿后重试'); return; }
      setText(next);
      setNotice('本机识别完成，请核对文字后再发送');
    } catch (error) { setNotice((error as Error).message || '本机转文字失败，录音已保留'); }
    finally { sendingRef.current = false; setUploading(''); }
  }
  async function send() {
    if ((!text.trim() && !media.length) || !sessionId || currentArchived || recording || sendingRef.current) return;
    const target = sessionId;
    const content = text.trim();
    const selected = [...media];
    const generation = authGeneration.current;
    const id = crypto.randomUUID();
    sendingRef.current = true;
    try {
      const attachments: Attachment[] = [];
      for (let index = 0; index < selected.length; index++) {
        const item = selected[index];
        setUploading(`正在上传附件 ${index + 1}/${selected.length}…`);
        attachments.push(await uploadSelected(item, target));
      }
      if (generation !== authGeneration.current || !authRef.current.authenticated) return;
      if (!commitPending(current => [...current, { id, text: content, error: '', sessionId: target, attachments }])) return;
      drafts.current[target] = '';
      if (!saveLocal('memorymap-drafts-v1', drafts.current)) {
        drafts.current[target] = content;
        commitPending(current => current.map(item => item.id === id ? { ...item, error: '消息尚未发送，请核对后重试' } : item));
        setNotice('本机存储不可用，草稿仍保留'); return;
      }
      setText(''); setMedia([]); nearBottom.current = true;
      await submit(id, content, false, attachments);
    } catch (error) { setNotice((error as Error).message || '附件上传失败，请重试'); }
    finally { sendingRef.current = false; setUploading(''); }
  }
  const generating = messages.some(message => ['queued', 'generating'].includes(message.status));
  const connectionText = authState === 'unauthenticated' ? '等你连接' : connection !== 'connected' ? connectionLabels[connection] : generating ? '正在回复' : '本地连接正常';
  return <main className="app">
    <header className="topbar">
      <div className="avatar" aria-hidden="true"><span className="whale" /></div>
      <div className="heading"><h1>角色</h1><p role="status"><span className={online ? 'dot live' : 'dot'} />{connectionText}</p></div>
      {authenticated && <button className="icon menu-trigger" aria-label="打开菜单" aria-haspopup="dialog" onClick={() => setMenuOpen(true)}><span aria-hidden="true">···</span></button>}
    </header>
    {authState === 'checking' ? <section className="connect"><h2>正在恢复连接</h2><p role="status">{notice || '正在安全核对这台设备的登录状态…'}</p></section> : !authenticated ? <section className="connect">
      <div className="empty-mark" aria-hidden="true"><span className="whale" /></div>
      <h2>留一点时间，给自己。</h2><p>连接这台电脑，继续和角色的对话。</p>
      <form onSubmit={login}>
        <label htmlFor="credential">访问凭据</label><input id="credential" type="password" autoComplete="off" placeholder="粘贴电脑端的访问凭据" value={credential} onChange={event => setCredential(event.target.value)} required minLength={32}/>
        <button className="primary" disabled={loginBusy}>{loginBusy ? '正在连接…' : '连接'}</button>
      </form><p className="connect-note">首次连接后记住当前设备。请在电脑端查看访问凭据。</p>{notice && <p role="status">{notice}</p>}
    </section> : <>
      <ConversationMenu open={menuOpen} onClose={() => setMenuOpen(false)} sessions={sessions} sessionId={sessionId}
        select={select} create={newSession} theme={theme} setTheme={setTheme} adapter={runtime.adapter} memoryState={runtime.memory} onManage={mode => { setMenuOpen(false); setManagementMode(mode); }}
        disconnect={logout} />
      {managementMode && <ManagementPanel mode={managementMode} onClose={() => setManagementMode(null)} api={api} onRefresh={refreshSessions} onSelect={select} onJump={jumpToMessage} onLogout={logout} onLogoutAll={logoutAll} />}
      {currentArchived && <div className="notice">此对话已归档，历史保留。<button onClick={async () => {
        try { await api(`/v1/sessions/${sessionId}`, { method: 'PATCH', body: JSON.stringify({ archived: false }) }); await refreshSessions(); }
        catch (error) { setNotice((error as Error).message); }
      }}>恢复对话</button></div>}
      {notice && <div role="status" className="notice"><span>{notice}</span><small>{connection === 'auth-expired' ? '请重新验证当前设备。' : '已保存的对话会保留。'}</small></div>}
      <div className="messages" ref={list} aria-label="聊天记录" onScroll={() => { if (restoringPosition.current?.id === sessionId) return; const element = list.current!; nearBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 90; readingPositions.current[sessionId] = element.scrollTop; saveLocal('memorymap-reading-v1', readingPositions.current); }}>
        {historyCursor !== null && <button className="history-button" onClick={olderMessages}>更早的对话</button>}
        {!messages.length && !visiblePending.length && <div className="empty"><div className="empty-mark" aria-hidden="true"><span className="whale" /></div><h2>{loading ? '正在找回这段对话…' : '今天，想聊些什么？'}</h2><p>{loading ? '稍等片刻。' : '从一句话开始就好。'}</p></div>}
        {!!messages.length && <p className="date-marker">{new Date(messages[0].createdAt).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' })}</p>}
        {messages.map(message => <React.Fragment key={message.id}><ChatMessage message={message} speechRequest={api} copied={copied === message.id} highlighted={highlighted === message.id} onCopy={async () => {
          try { await navigator.clipboard.writeText(message.text); setCopied(message.id); }
          catch { setNotice('复制失败，请长按文字复制'); }
        }} onReconcile={async () => {
          try { await api(`/v1/messages/${message.id}/reconcile`, { method: 'POST', body: '{}' }); await load(sessionId); }
          catch (error) { setNotice((error as Error).message); }
        }} />
        {message.partialText && message.status === 'generating' && <ChatMessage message={{ ...message, id: `stream-${message.id}`, role: 'assistant', text: message.partialText, source: 'dsh' }} copied={false} onCopy={() => navigator.clipboard.writeText(message.partialText!)} />}
        </React.Fragment>)}
        {visiblePending.map(item => <article key={item.id} className="message mine"><div className="bubble">{item.text}</div>{!!item.attachments?.length && <AttachmentView attachments={item.attachments} />}<div className="pending-note">{item.error ? <><span>这条消息还未确认送达</span><button onClick={() => submit(item.id, item.text, true)}>核对并重试</button></> : '发送中…'}</div></article>)}
        {generating && <div className="generating" role="status"><span className="typing-dots" aria-hidden="true"><i /><i /><i /></span>角色正在回复<button onClick={async () => { try { await api(`/v1/sessions/${sessionId}/cancel`, { method: 'POST', body: '{}' }); await load(sessionId); } catch (error) { setNotice((error as Error).message); } }}>停止生成</button></div>}
      </div>
      <div className="input-dock"><MediaComposer files={media} onFiles={setMedia} disabled={!!uploading || currentArchived} uploading={uploading} onNotice={setNotice} onRecording={setRecording} onTranscribe={transcribe} localSpeechRecognition={runtime.media?.speechRecognition === 'local'} /><form className="composer" onSubmit={event => { event.preventDefault(); send(); }}>
        <textarea aria-label="消息" placeholder="说点什么…" rows={1} maxLength={2000} value={text} onChange={event => setText(event.target.value)} onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !matchMedia('(pointer: coarse)').matches) { event.preventDefault(); send(); }
        }}/><button className="send" aria-label="发送消息" disabled={(!text.trim() && !media.length) || !sessionId || currentArchived || recording || !!uploading} type="submit"><span aria-hidden="true"><svg viewBox="0 0 24 24" fill="none"><path d="m4 10 16-6-6 16-3-7-7-3Z" fill="currentColor"/><path d="m11 13 5-5" stroke="var(--accent)" strokeWidth="1.5" strokeLinecap="round"/></svg></span></button>
      </form><footer>{runtime.adapter === 'dsh' ? '角色 · 轻点时间或长按消息查看操作' : '演示对话 · 轻点时间或长按消息查看操作'}</footer></div>
    </>}
  </main>;
}
createRoot(document.getElementById('root')!).render(<App />);
if (import.meta.env.PROD && 'serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
