import { useEffect, useRef } from 'react';
import { AttachmentView, type Attachment } from './AttachmentView';
import { SpeechReply } from './SpeechReply';

type Message = { attachments?: Attachment[]; id: string; role: string; text: string; status: string; createdAt: string; source?: string };

export function ChatMessage({ message, copied, onCopy, onReconcile, speechRequest, highlighted = false }: {
  message: Message; copied: boolean; onCopy: () => void; onReconcile?: () => void; speechRequest?: (path: string, options?: RequestInit) => Promise<any>; highlighted?: boolean;
}) {
  const isUser = message.role === 'user';
  const details = useRef<HTMLDetailsElement>(null);
  const press = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const origin = useRef({ x: 0, y: 0 });
  useEffect(() => () => clearTimeout(press.current), []);
  function stopPress() { clearTimeout(press.current); }
  const displayText = message.source === 'mock' ? message.text.replace(/^模拟回复：/, '') : message.text;
  const status = ({ queued: '已接收', generating: '生成中', completed: '已完成',
    failed: '生成失败', cancelled: '已取消', unknown: '待核对' } as Record<string, string>)[message.status];
  return <article id={`message-${message.id}`} className={`message ${isUser ? 'mine' : ''} ${highlighted ? 'search-highlight' : ''}`}>
    {!isUser && <img className="message-avatar" src="/whale-avatar.svg" alt="" />}
    {!!message.attachments?.length && <AttachmentView attachments={message.attachments} />}
    <div className="bubble-stack" onContextMenu={event => {
      event.preventDefault();
      if (details.current) details.current.open = true;
    }} onPointerDown={event => {
      stopPress();
      origin.current = { x: event.clientX, y: event.clientY };
      press.current = setTimeout(() => { if (details.current) details.current.open = true; }, 550);
    }} onPointerUp={stopPress} onPointerCancel={stopPress} onPointerLeave={stopPress}
      onPointerMove={event => {
        if (Math.abs(event.clientX - origin.current.x) + Math.abs(event.clientY - origin.current.y) > 8) stopPress();
      }}>
      {(displayText ? isUser ? [displayText] : displayText.split(/\n\s*\n/) : []).map((paragraph, index) => <div className="bubble" key={index}>{paragraph}</div>)}
    </div>
    {!isUser && message.source === 'dsh' && message.status === 'completed' && speechRequest && <SpeechReply messageId={message.id} request={speechRequest} />}
    {message.status === 'failed' && <p className="message-alert">这条回复没能完成，可在详情中查看状态。</p>}
    {message.status === 'unknown' && <p className="message-alert">上次回复中断，结果还需确认。{onReconcile && <button onClick={onReconcile}>核对回复</button>}</p>}
    {message.status === 'cancelled' && <p className="message-note">已停止</p>}
    <details className="message-details" ref={details}>
      <summary aria-label="消息详情" title="查看消息详情与复制，也可长按消息">
        <time>{new Date(message.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</time>
        <span className="detail-chevron" aria-hidden="true">⌄</span>
      </summary>
      <div className="message-info">
        <time>{new Date(message.createdAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time>
        <span>{status} · {message.source === 'mock' ? '模拟回复' : message.source === 'dsh' ? '角色回复' : message.source === 'gateway' ? '系统提示' : '用户消息'}</span>
        <button onClick={onCopy} aria-label="复制消息">{copied ? '已复制' : '复制文字'}</button>
      </div>
    </details>
  </article>;
}
