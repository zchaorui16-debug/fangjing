import { useEffect, useRef, useState } from 'react';

type Session = { id: string; title?: string | null; archivedAt?: string | null };
type SearchMessage = { id: string; text: string; sessionId: string; sessionTitle?: string | null; seq: number; createdAt: string };
type Device = { id: string; deviceName: string; lastSeenAt: number; expiresAt: number; current: boolean };
export type ManagementMode = 'conversations' | 'search' | 'devices';

export function ManagementPanel({ mode, onClose, api, onRefresh, onSelect, onJump, onLogout, onLogoutAll }: {
  mode: ManagementMode; onClose: () => void;
  api: (path: string, init?: RequestInit) => Promise<any>;
  onRefresh: () => Promise<void>; onSelect: (id: string) => void;
  onJump: (message: SearchMessage) => Promise<void>; onLogout: () => Promise<void>; onLogoutAll: () => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [archived, setArchived] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchMessage[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [editing, setEditing] = useState('');
  const [title, setTitle] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  async function load() {
    try {
      if (mode === 'conversations') setSessions((await api('/v1/sessions?archived=all')).sessions);
      if (mode === 'devices') setDevices((await api('/v1/auth/devices')).devices);
    } catch (error) { setNotice((error as Error).message); }
  }
  useEffect(() => {
    dialog.current?.showModal();
    load();
    return () => dialog.current?.close();
  }, [mode]);
  async function update(id: string, body: object) {
    setBusy(true); setNotice('');
    try { await api(`/v1/sessions/${id}`, { method: 'PATCH', body: JSON.stringify(body) }); await load(); await onRefresh(); setEditing(''); }
    catch (error) { setNotice((error as Error).message); }
    finally { setBusy(false); }
  }
  async function search(more = false) {
    if (!query.trim() || busy) return;
    setBusy(true); setNotice('');
    try {
      const data = await api(`/v1/messages/search?q=${encodeURIComponent(query.trim())}&limit=40${more && cursor ? `&before=${cursor}` : ''}`);
      setResults(current => more ? [...current, ...data.messages] : data.messages);
      setCursor(data.nextCursor);
      if (!data.messages.length && !more) setNotice('没有找到相关消息');
    } catch (error) { setNotice((error as Error).message); }
    finally { setBusy(false); }
  }
  async function revoke(device: Device) {
    if (!window.confirm(device.current ? '退出当前设备？再次使用需要重新验证。' : `撤销“${device.deviceName || '这台设备'}”的登录？`)) return;
    setBusy(true);
    try {
      if (device.current) { await onLogout(); onClose(); }
      else { await api(`/v1/auth/devices/${device.id}/revoke`, { method: 'POST', body: '{}' }); await load(); }
    } catch (error) { setNotice((error as Error).message); }
    finally { setBusy(false); }
  }
  return <dialog ref={dialog} className="conversation-menu management-panel" aria-label={mode === 'conversations' ? '管理对话' : mode === 'search' ? '搜索历史' : '登录设备'}
    onCancel={event => { event.preventDefault(); onClose(); }} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="menu-content">
      <div className="menu-heading"><h2>{mode === 'conversations' ? '管理对话' : mode === 'search' ? '搜索历史' : '登录设备'}</h2><button aria-label="关闭管理面板" onClick={onClose}>×</button></div>
      {notice && <p role="status" className="panel-notice">{notice}</p>}
      {mode === 'conversations' && <>
        <div className="panel-tabs"><button aria-pressed={!archived} onClick={() => setArchived(false)}>进行中</button><button aria-pressed={archived} onClick={() => setArchived(true)}>已归档</button></div>
        <p className="panel-hint">归档仅整理列表，消息与长期记忆均保留。</p>
        {sessions.filter(item => !!item.archivedAt === archived).map((session, index) => <section className="management-entry" key={session.id}>
          {editing === session.id ? <form onSubmit={event => { event.preventDefault(); if (title.trim()) void update(session.id, { title: title.trim() }); }}>
            <input aria-label="会话名称" maxLength={80} value={title} onChange={event => setTitle(event.target.value)} autoFocus />
            <button disabled={busy || !title.trim()}>保存名称</button><button type="button" onClick={() => setEditing('')}>取消</button>
          </form> : <><button className="entry-title" onClick={() => { onSelect(session.id); onClose(); }}>{session.title || `对话 ${index + 1}`}</button>
            <div className="entry-actions"><button onClick={() => { setEditing(session.id); setTitle(session.title || ''); }}>重命名</button>
              <button disabled={busy} onClick={() => { if (session.archivedAt || window.confirm('归档这段对话？消息会保留，可随时恢复。')) void update(session.id, { archived: !session.archivedAt }); }}>{session.archivedAt ? '恢复对话' : '归档'}</button></div></>}
        </section>)}
      </>}
      {mode === 'search' && <>
        <form className="history-search" onSubmit={event => { event.preventDefault(); void search(); }}><input aria-label="搜索消息" value={query} maxLength={200} onChange={event => { setQuery(event.target.value); setCursor(null); setResults([]); }} placeholder="搜索聊天中的文字" /><button disabled={busy || !query.trim()}>搜索</button></form>
        {results.map(message => <button className="search-result" key={message.id} onClick={async () => { try { await onJump(message); onClose(); } catch (error) { setNotice((error as Error).message); } }}>
          <span>{message.sessionTitle || '对话'} · {new Date(message.createdAt).toLocaleDateString('zh-CN')}</span><p>{message.text}</p>
        </button>)}
        {cursor !== null && <button disabled={busy} onClick={() => search(true)}>加载更多结果</button>}
      </>}
      {mode === 'devices' && <><p className="panel-hint">撤销登录不会删除聊天或记忆。</p>
        {devices.map(device => <section className="management-entry" key={device.id}><h3>{device.deviceName || '浏览器设备'}{device.current ? ' · 当前设备' : ''}</h3><p>最近使用 {new Date(device.lastSeenAt).toLocaleString('zh-CN')}</p><button disabled={busy} onClick={() => revoke(device)}>{device.current ? '退出当前设备' : '撤销登录'}</button></section>)}
        <button className="disconnect" disabled={busy} onClick={async () => {
          if (!window.confirm('退出所有已登录设备？所有设备再次使用均需重新验证。')) return;
          setBusy(true);
          try { await onLogoutAll(); onClose(); } catch (error) { setNotice((error as Error).message); }
          finally { setBusy(false); }
        }}>退出所有设备</button>
      </>}
    </div>
  </dialog>;
}
