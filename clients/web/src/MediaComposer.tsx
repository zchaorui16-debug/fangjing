import type { Attachment } from './AttachmentView';
import { useEffect, useRef, useState, type ChangeEvent } from 'react';

export type SelectedMedia = { uploadId: string; file: Blob; kind: 'image' | 'audio' | 'file'; filename?: string; preview: string; duration?: number; uploaded?: Attachment };

export function MediaComposer({ files, onFiles, disabled, uploading, onNotice, onRecording, onTranscribe, localSpeechRecognition }: {
  files: SelectedMedia[]; onFiles: (items: SelectedMedia[]) => void; disabled: boolean; uploading: string;
  onNotice: (message: string) => void; onRecording: (recording: boolean) => void;
  onTranscribe: (item: SelectedMedia) => Promise<void>; localSpeechRecognition: boolean;
}) {
  const [menu, setMenu] = useState(false);
  const [phase, setPhase] = useState<'idle' | 'permission' | 'initializing' | 'recording' | 'stopping' | 'preview' | 'error'>('idle');
  const recording = phase === 'recording';
  const busy = ['permission', 'initializing', 'recording', 'stopping'].includes(phase);
  const [diagnostic, setDiagnostic] = useState('');
  const [level, setLevel] = useState(0);
  const audioContext = useRef<AudioContext | null>(null);
  const analyser = useRef<AnalyserNode | null>(null);
  const generation = useRef(0);
  const [seconds, setSeconds] = useState(0);
  const gallery = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const documents = useRef<HTMLInputElement>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const cancelled = useRef(false);
  const requesting = useRef(false);
  const mounted = useRef(true);
  const started = useRef(0);
  const latestFiles = useRef(files);
  latestFiles.current = files;
  const knownUrls = useRef(new Set<string>());

  useEffect(() => {
    const current = new Set(files.map(item => item.preview));
    for (const url of knownUrls.current) if (!current.has(url)) URL.revokeObjectURL(url);
    knownUrls.current = current;
  }, [files]);
  useEffect(() => { mounted.current = true; return () => {
    mounted.current = false;
    cancelled.current = true; generation.current++;
    void audioContext.current?.close();
    if (recorder.current?.state === 'recording') recorder.current.stop();
    stream.current?.getTracks().forEach(track => track.stop());
    for (const url of knownUrls.current) URL.revokeObjectURL(url);
  }; }, []);
  useEffect(() => {
    onRecording(busy);
    if (!recording) return;
    const timer = setInterval(() => {
      const duration = Math.floor((performance.now() - started.current) / 1000);
      setSeconds(duration);
      if (analyser.current) { const samples = new Uint8Array(analyser.current.fftSize); analyser.current.getByteTimeDomainData(samples); setLevel(Math.min(1, Math.sqrt(samples.reduce((total, value) => total + ((value - 128) / 128) ** 2, 0) / samples.length) * 4)); }
      if (duration >= 119 && recorder.current?.state === 'recording') recorder.current.stop();
    }, 250);
    return () => clearInterval(timer);
  }, [recording, busy]);
  function releaseMicrophone() {
    stream.current?.getTracks().forEach(track => track.stop()); stream.current = null;
    void audioContext.current?.close().catch(() => {}); audioContext.current = null; analyser.current = null; setLevel(0);
  }
  function stopRecording(discard = false) {
    if (discard) cancelled.current = true;
    generation.current++;
    if (requesting.current) { requesting.current = false; setPhase('idle'); }
    const current = recorder.current;
    if (current && current.state !== 'inactive') {
      setPhase('stopping');
      try { current.stop(); } catch { releaseMicrophone(); setPhase('error'); }
    } else { releaseMicrophone(); setPhase('idle'); }
  }
  useEffect(() => {
    const background = () => {
      if (!document.hidden) return;
      if (recorder.current?.state === 'recording') { stopRecording(); onNotice('录音已结束并保留在本页，请试听后发送'); }
      // Android's permission dialog may hide this page. A pending request cannot record;
      // acquired tracks are checked below before initialization. Explicit page/native exit cancels it.
    };
    const nativeBackground = () => {
      if (recorder.current?.state === 'recording') { stopRecording(); onNotice('录音已结束并保留在本页，请试听后发送'); }
      else if (requesting.current) stopRecording(true);
    };
    document.addEventListener('visibilitychange', background);
    window.addEventListener('pagehide', nativeBackground);
    window.addEventListener('memorymap-native-background', nativeBackground);
    return () => { document.removeEventListener('visibilitychange', background); window.removeEventListener('pagehide', nativeBackground); window.removeEventListener('memorymap-native-background', nativeBackground); };
  }, []);
  useEffect(() => {
    const leave = (event: BeforeUnloadEvent) => {
      if (files.length || recording) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('beforeunload', leave);
    return () => window.removeEventListener('beforeunload', leave);
  }, [files.length, recording]);

  async function selectImages(event: ChangeEvent<HTMLInputElement>) {
    const chosen = [...(event.target.files || [])];
    event.target.value = '';
    if (files.length + chosen.length > 4) { onNotice('每条消息最多4个附件'); return; }
    const added: SelectedMedia[] = [];
    try {
      for (const file of chosen) {
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('请选择JPEG、PNG或WebP图片');
        if (file.size > 10 * 1024 * 1024) throw new Error('每张图片请小于10MB');
        const preview = URL.createObjectURL(file);
        try {
          const image = new Image(); image.src = preview; await image.decode();
          if (!image.naturalWidth || image.naturalWidth * image.naturalHeight > 20000000) throw new Error('图片尺寸过大，请缩小后发送');
          added.push({ file, preview, kind: 'image', uploadId: crypto.randomUUID() });
        } catch (error) { URL.revokeObjectURL(preview); throw error; }
      }
      onFiles([...latestFiles.current, ...added]); setMenu(false);
    } catch (error) { for (const item of added) URL.revokeObjectURL(item.preview); onNotice((error as Error).message || '无法读取图片'); }
  }

  async function selectDocuments(event: ChangeEvent<HTMLInputElement>) {
    const selected = [...(event.target.files || [])]; event.target.value = '';
    if (latestFiles.current.length + selected.length > 4) { onNotice('每条消息最多4个附件'); return; }
    if (selected.some(file => !/\.(pdf|docx|txt|md)$/i.test(file.name))) { onNotice('文件支持 PDF、DOCX、TXT 和 Markdown'); return; }
    if (selected.some(file => !file.size || file.size > 10 * 1024 * 1024)) { onNotice('请选择非空且不超过10MB的文件'); return; }
    onFiles([...latestFiles.current, ...selected.map(file => ({ file, filename: file.name, kind: 'file' as const,
      uploadId: crypto.randomUUID(), preview: URL.createObjectURL(file) }))]); setMenu(false);
  }
  function recordingError(error: unknown, stage: string) {
    const name = error instanceof Error ? error.name : 'UnknownError';
    const safeName = /^[A-Za-z]{1,40}$/.test(name) ? name : 'UnknownError';
    const messages: Record<string, string> = {
      NotAllowedError: '麦克风未授权，请在应用权限中允许后重试', SecurityError: '当前页面无法安全使用麦克风，请检查客户端与HTTPS地址',
      NotFoundError: '未找到可用麦克风', DevicesNotFoundError: '未找到可用麦克风',
      NotReadableError: '麦克风暂不可用，可能被其他应用占用', TrackStartError: '麦克风暂不可用，可能被其他应用占用',
      NotSupportedError: '当前客户端不支持可用的录音格式，请更新系统WebView',
      AbortError: '录音初始化被中断，请重试', InvalidStateError: '录音状态已改变，请重新开始',
      EmptyAudioError: '没有录到有效声音文件，请重新录制',
    };
    setDiagnostic(`${stage} / ${safeName}`);
    console.warn('[MemoryMap recording]', { stage, errorType: safeName });
    setPhase('error'); onNotice(messages[name] || '录音未能开始，可展开录音诊断查看原因');
  }
  async function beginRecording() {
    if (disabled || busy || requesting.current) return;
    setMenu(false); setDiagnostic('');
    if (latestFiles.current.length >= 4) { onNotice('每条消息最多4个附件'); return; }
    if (!window.isSecureContext) { recordingError(new DOMException('', 'SecurityError'), 'secure-context'); return; }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') { recordingError(new DOMException('', 'NotSupportedError'), 'capability'); return; }
    requesting.current = true; cancelled.current = false; setPhase('permission');
    const attempt = ++generation.current;
    let stage = 'getUserMedia';
    try {
      const acquired = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mounted.current || document.hidden || attempt !== generation.current) {
        acquired.getTracks().forEach(track => track.stop());
        if (mounted.current && attempt === generation.current) setPhase('idle');
        return;
      }
      stream.current = acquired; setPhase('initializing'); stage = 'MediaRecorder.start';
      const candidates = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm', ''];
      let next: MediaRecorder | null = null;
      const parts: Blob[] = [];
      for (const mime of candidates) {
        if (mime && typeof MediaRecorder.isTypeSupported === 'function' && !MediaRecorder.isTypeSupported(mime)) continue;
        let candidate: MediaRecorder | null = null;
        try {
          candidate = new MediaRecorder(acquired, mime ? { mimeType: mime } : undefined);
          candidate.ondataavailable = event => { if (event.data.size) parts.push(event.data); };
          candidate.start(250); next = candidate; break;
        } catch (error) {
          if (candidate) { candidate.ondataavailable = null; if (candidate.state !== 'inactive') candidate.stop(); }
          if (!(error instanceof Error) || error.name !== 'NotSupportedError') throw error;
        }
      }
      if (!next) throw new DOMException('', 'NotSupportedError');
      const active = next;
      let recordingFailed = false;
      started.current = performance.now(); setSeconds(0);
      active.onstop = () => {
        if (recordingFailed || recorder.current !== active) return;
        releaseMicrophone(); recorder.current = null;
        if (!mounted.current || cancelled.current) { if (mounted.current) setPhase('idle'); return; }
        const duration = Math.min(120, (performance.now() - started.current) / 1000);
        const mimeType = active.mimeType || parts.find(part => part.type)?.type;
        if (!mimeType || !/^(audio\/(webm|mp4|ogg|wav))(;|$)/i.test(mimeType)) { recordingError(new DOMException('', 'NotSupportedError'), 'audio-format'); return; }
        const file = new Blob(parts, { type: mimeType });
        if (!file.size) { recordingError(new DOMException('', 'EmptyAudioError'), 'audio-output'); return; }
        if (duration < 0.3) { setPhase('idle'); onNotice('录音太短，请重新录制'); return; }
        if (file.size > 10 * 1024 * 1024) { setPhase('idle'); onNotice('录音过大，请缩短后发送'); return; }
        if (latestFiles.current.length >= 4) { setPhase('idle'); onNotice('每条消息最多4个附件'); return; }
        onFiles([...latestFiles.current, { file, duration, kind: 'audio', uploadId: crypto.randomUUID(), preview: URL.createObjectURL(file) }]); setPhase('preview');
      };
      active.onerror = event => {
        if (recorder.current !== active) return;
        recordingFailed = true;
        cancelled.current = true; releaseMicrophone(); recorder.current = null;
        if (active.state !== 'inactive') { try { active.stop(); } catch { /* Already stopped by browser. */ } }
        recordingError((event as Event & { error?: DOMException }).error || new DOMException('', 'NotReadableError'), 'MediaRecorder');
      };
      recorder.current = active;
      for (const track of acquired.getAudioTracks()) track.addEventListener('ended', () => { if (active.state === 'recording') stopRecording(); }, { once: true });
      try {
        const context = new AudioContext(); audioContext.current = context;
        analyser.current = context.createAnalyser(); analyser.current.fftSize = 256;
        context.createMediaStreamSource(acquired).connect(analyser.current); void context.resume().catch(() => {});
      } catch { /* Recording is independent of optional local level metering. */ }
      setPhase('recording');
    } catch (error) {
      if (attempt === generation.current) {
        releaseMicrophone(); if (mounted.current) recordingError(error, stage);
      }
    } finally { if (attempt === generation.current) requesting.current = false; }
  }
  return <div className="media-tools">
    <input hidden ref={gallery} type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={selectImages} />
    <input hidden ref={camera} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={selectImages} />
    <input hidden ref={documents} type="file" accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown" multiple onChange={selectDocuments} />
    <div className="media-actions">
      <button className="media-action" type="button" aria-label="添加附件" disabled={disabled || busy} aria-expanded={menu} onClick={() => setMenu(!menu)}>＋</button>
      <button className="media-action" type="button" aria-label="录制语音" disabled={disabled || busy} onClick={beginRecording}><svg aria-hidden="true" viewBox="0 0 24 24" fill="none"><rect x="9" y="3" width="6" height="11" rx="3" stroke="currentColor" strokeWidth="1.6"/><path d="M6 10v1a6 6 0 0 0 12 0v-1M12 17v4M9 21h6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/></svg></button>
      {menu && <div className="attachment-menu"><button type="button" onClick={() => gallery.current?.click()}>相册</button><button type="button" onClick={() => camera.current?.click()}>拍照</button><button type="button" onClick={() => documents.current?.click()}>文件</button><button type="button" onClick={beginRecording}>录制语音</button></div>}
    </div>
    {(phase === 'permission' || phase === 'initializing') && <div className="recording-panel" role="status">{phase === 'permission' ? '正在请求麦克风…' : '正在初始化录音…'}<button type="button" onClick={() => stopRecording(true)}>取消录音</button></div>}
    {recording && <div className="recording-panel" role="status"><span className="recording-dot" /><meter className="recording-level" aria-label="麦克风音量" min="0" max="1" value={level} />正在录音 {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}<button type="button" onClick={() => stopRecording()}>结束录音</button><button type="button" onClick={() => stopRecording(true)}>取消录音</button></div>}
    {!!files.length && <div className="selected-media" aria-label="待发送附件">{files.map(item => <div className="selected-media-item" key={item.uploadId}>
      {item.kind === 'image' ? <img src={item.preview} alt="待发送图片" /> : item.kind === 'file' ? <div className="file-draft"><strong>{item.filename}</strong><small>{Math.ceil(item.file.size / 1024)} KB · {item.uploaded ? '已处理' : '待上传'}</small></div> : <div className="audio-draft"><audio controls src={item.preview} preload="metadata" />{localSpeechRecognition && <button type="button" className="transcribe-button" disabled={disabled || busy} onClick={() => onTranscribe(item)}>本机转文字</button>}</div>}
      <button type="button" aria-label={item.kind === 'image' ? '移除图片' : item.kind === 'file' ? '移除文件' : '移除语音'} disabled={disabled} onClick={() => onFiles(files.filter(file => file.uploadId !== item.uploadId))}>×</button>
    </div>)}<p>附件发送前保留在本页，关闭页面前请先发送或移除。</p></div>}
    {phase === 'stopping' && <p role="status">正在结束录音…</p>}
    {diagnostic && <details className="recording-diagnostic"><summary>录音诊断</summary><code>{diagnostic}</code></details>}
    {uploading && <p className="upload-progress" role="status">{uploading}</p>}
  </div>;
}
