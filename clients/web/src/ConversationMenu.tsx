import { useEffect, useRef } from 'react';

export function ConversationMenu({ open, onClose, sessions, sessionId, select, create, disconnect, theme, setTheme, adapter, memoryState, onManage }: {
  open: boolean; onClose: () => void; sessions: { id: string; title?: string | null; archivedAt?: string | null }[]; sessionId: string;
  select: (id: string) => void; create: () => Promise<void>; disconnect: () => void;
  memoryState: string; adapter: string; theme: string; setTheme: (value: string) => void;
  onManage: (mode: 'conversations' | 'search' | 'devices') => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open) dialog.current?.showModal();
    else dialog.current?.close();
  }, [open]);
  return <dialog ref={dialog} className="conversation-menu" aria-label="对话与外观"
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="menu-content">
      <div className="menu-heading"><h2>对话与外观</h2><button aria-label="关闭菜单" onClick={onClose}>×</button></div>
      <label htmlFor="session">继续一段对话</label>
      <select id="session" aria-label="聊天会话" value={sessionId} onChange={event => { select(event.target.value); onClose(); }}>
        {sessions.filter(session => !session.archivedAt || session.id === sessionId).map((session, index) => <option key={session.id} value={session.id}>{session.title || `对话 ${index + 1}`}{session.archivedAt ? ' · 已归档' : ''}</option>)}
      </select>
      <button className="new-conversation" onClick={async () => { await create(); onClose(); }}>＋ 新对话</button>
      <div className="menu-management"><button onClick={() => onManage('conversations')}>管理对话</button><button onClick={() => onManage('search')}>搜索历史</button><button onClick={() => onManage('devices')}>登录设备</button></div>
      <fieldset><legend>聊天氛围</legend><div className="theme-options">
        <button aria-pressed={theme === 'midnight'} onClick={() => setTheme('midnight')}>深夜极简</button>
        <button aria-pressed={theme === 'companion'} onClick={() => setTheme('companion')}>暗色陪伴</button>
      </div></fieldset>
      <button className="text-action" aria-label="切换深浅色" onClick={() => setTheme(theme === 'light' ? 'midnight' : 'light')}>{theme === 'light' ? '切回暗色' : '使用浅色'}</button>
      <div className="environment-note"><p>{adapter === 'dsh' ? '当前为独立 DSH 对话' : '当前为本地模拟对话'}</p><span>{adapter === 'dsh' ? '回复由独立 DSH 实例生成。' : '回复由模拟适配器生成，真实模型与长期记忆尚未接入。'}{adapter === 'dsh' && (memoryState === 'read-only' ? '已连接经授权的只读旧记忆。' : '长期记忆尚未接入。')}消息仅保存在这台电脑。</span></div>
      <button className="text-action disconnect" onClick={() => { disconnect(); onClose(); }}>退出当前设备</button>
    </div>
  </dialog>;
}
