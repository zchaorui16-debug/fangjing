import { useEffect, useRef, useState } from 'react';

export type Attachment = {
  id: string; kind: 'image' | 'audio' | 'file'; filename?: string; parserState?: string; pages?: number; textTruncated?: boolean; mime: string; bytes: number;
  width?: number; height?: number; duration?: number; durationMs?: number; url?: string;
};

export function AttachmentView({ attachments }: { attachments: Attachment[] }) {
  const [selected, setSelected] = useState<Attachment | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (selected) dialog.current?.showModal(); else dialog.current?.close(); }, [selected]);
  const source = (item: Attachment) => `/v1/attachments/${encodeURIComponent(item.id)}`;
  return <>
    <div className="message-attachments">{attachments.map(item => item.kind === 'image' ?
      <button type="button" className="message-image" key={item.id} aria-label="查看图片" onClick={() => setSelected(item)}>
        <img src={source(item)} alt="聊天图片" loading="lazy" width={item.width} height={item.height} />
      </button> : item.kind === 'file' ? <div className="message-file" key={item.id}><span aria-hidden="true">▤</span><div><a href={source(item)} download={item.filename || '文件'}>{item.filename || '文件'}</a><small>{Math.ceil(item.bytes / 1024)} KB{item.pages ? ` · ${item.pages}页` : ''} · {item.parserState === 'failed' ? '处理失败' : item.parserState === 'processing' ? '处理中' : '已读取'}{item.textTruncated ? ' · 内容已截取' : ''}</small></div></div> : <div className="message-audio" key={item.id}>
        <span>语音消息{item.durationMs || item.duration ? ` · ${Math.ceil(item.durationMs ? item.durationMs / 1000 : item.duration!)}秒` : ''}</span>
        <audio controls preload="none" src={source(item)}>当前设备暂不支持播放此录音。</audio>
      </div>)}</div>
    <dialog className="image-viewer" ref={dialog} aria-label="图片查看" onCancel={event => { event.preventDefault(); setSelected(null); }}
      onClick={event => { if (event.target === event.currentTarget) setSelected(null); }}>
      <button className="image-viewer-close" aria-label="关闭图片" onClick={() => setSelected(null)}>×</button>
      {selected && <img src={source(selected)} alt="聊天原图" />}
    </dialog>
  </>;
}
