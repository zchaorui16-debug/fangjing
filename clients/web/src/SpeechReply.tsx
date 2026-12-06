import { useEffect, useRef, useState } from 'react';

type Speech = { id: string; status: string; voice: string; url?: string; durationMs?: number; error?: string };
type Request = (path: string, options?: RequestInit) => Promise<any>;

export function SpeechReply({ messageId, request }: { messageId: string; request: Request }) {
  const [voice, setVoice] = useState('tide');
  const [speech, setSpeech] = useState<Speech | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [notice, setNotice] = useState('');
  const api = useRef(request); api.current = request;
  const generation = useRef(0);
  useEffect(() => {
    const current = ++generation.current; setSpeech(null); setPreviewing(false); setNotice('');
    // Read-only lookup restores cached or automatically requested speech without billing.
    api.current(`/v1/messages/${encodeURIComponent(messageId)}/speech?voice=${voice}`)
      .then(result => { if (generation.current === current) { setSpeech(result.speech || null); setEnabled(result.enabled !== false); if (result.enabled === false) setNotice('语音合成尚未启用，请先完成电脑端费用授权与配置。'); } }).catch(() => {});
    return () => { generation.current++; };
  }, [messageId, voice]);
  useEffect(() => {
    if (!speech || !['pending', 'queued', 'generating', 'synthesizing', 'processing'].includes(speech.status)) return;
    let stopped = false; let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const result = await api.current(`/v1/speech/${encodeURIComponent(speech!.id)}/status`);
        if (!stopped) setSpeech(result.speech || null);
      } catch { if (!stopped) setNotice('连接暂时中断，语音任务会保留；可稍后重新查看。'); }
      if (!stopped) timer = setTimeout(refresh, 2000);
    }
    timer = setTimeout(refresh, 1500);
    return () => { stopped = true; clearTimeout(timer); };
  }, [speech?.id, speech?.status]);
  async function synthesize(preview = false) {
    if (busy || !enabled) return;
    setBusy(true); setNotice(''); const current = generation.current;
    try {
      const result = await api.current(preview ? '/v1/speech/preview' : `/v1/messages/${encodeURIComponent(messageId)}/speech`,
        { method: 'POST', body: JSON.stringify({ voice }) });
      if (generation.current === current) { setSpeech(result.speech || null); setPreviewing(preview); }
    } catch (error) {
      if (generation.current === current) {
        const message = (error as Error).message;
        setNotice(/billing|authorized|enabled|凭据|未启用/.test(message) ? '语音合成尚未启用，请先完成电脑端费用授权与配置。' : '语音合成暂未完成，原文字已保留。请稍后查看状态再重试。');
      }
    } finally { setBusy(false); }
  }
  const active = !!speech && ['pending', 'queued', 'generating', 'synthesizing', 'processing'].includes(speech.status);
  const audioUrl = speech ? `/v1/speech/${encodeURIComponent(speech.id)}/audio` : '';
  return <section className="speech-reply" aria-label="角色语音">
    {speech && ['ready', 'completed'].includes(speech.status) && <div className="speech-audio"><span>{previewing ? '音色试听 · 固定短句' : '角色语音'}{speech.durationMs ? ` · ${Math.ceil(speech.durationMs / 1000)}秒` : ''}</span><audio controls preload="metadata" src={audioUrl} /></div>}
    {active && <p role="status">正在生成语音，文字可以先看。</p>}
    {speech?.status === 'failed' && <p role="status">语音合成失败，文字已保留。</p>}
    {speech?.status === 'unknown' && <p role="status">上次合成结果待核对，为避免重复计费，不自动重试。</p>}
    <details><summary>朗读与音色</summary><div className="speech-controls">
      <label>音色 <select aria-label="语音音色" value={voice} disabled={busy || active} onChange={event => setVoice(event.target.value)}><option value="tide">暗潮 · tide</option><option value="stella">海星 · stella</option></select></label>
      <button type="button" disabled={!enabled || busy || active || speech?.status === 'unknown'} onClick={() => void synthesize()}>{busy ? '正在请求…' : speech?.status === 'failed' ? '重试朗读' : '朗读这条消息'}</button>
      <button type="button" disabled={!enabled || busy || active} onClick={() => void synthesize(true)}>试听音色</button>
    </div><small>首次合成按官方用量计费；再次播放使用已有音频。</small>{notice && <p role="status">{notice}</p>}</details>
  </section>;
}
