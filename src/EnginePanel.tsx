import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { api } from "./engine-client";
import type {
  EvidenceInput,
  EvidenceMessage,
  GrowthVersion,
} from "../engine/types";

interface Props {
  onClose: () => void;
  onChanged: () => Promise<unknown>;
  messageId?: string;
  revision: number;
}
export function EnginePanel({ onClose, onChanged, messageId, revision }: Props) {
  const [tab, setTab] = useState("evidence");
  const [id, setId] = useState(`ui-${crypto.randomUUID()}`);
  const [sessionId, setSessionId] = useState(`ui-session-${Date.now()}`);
  const [role, setRole] = useState<EvidenceInput["role"]>("user");
  const [subject, setSubject] = useState("user:linyu");
  const [sender, setSender] = useState("林屿");
  const [content, setContent] = useState("我完成了天文台观测手记。");
  const [eventDate, setEventDate] = useState("2025-12-15");
  const [knownDate, setKnownDate] = useState("2025-12-15");
  const [reason, setReason] = useState("");
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [deleted, setDeleted] = useState<
    { id: string; sender: string; eventAt: string; version: number }[]
  >([]);
  const [versions, setVersions] = useState<EvidenceMessage[]>([]);
  const [growth, setGrowth] = useState<GrowthVersion[]>([]);
  const [rawQuery, setRawQuery] = useState("");
  const [raw, setRaw] = useState<EvidenceMessage[]>([]);
  const load = async (target: string) => {
    const message = await api<EvidenceMessage>(
      `/messages/${encodeURIComponent(target)}`,
    );
    setId(message.id);
    setSessionId(message.sessionId);
    setRole(message.role);
    setSubject(message.subjectId);
    setSender(message.sender);
    setContent(message.content);
    setEventDate(message.eventAt.slice(0, 10));
    setKnownDate(message.recordedAt.slice(0, 10));
    setEditing(true);
    setVersions(
      (
        await api<{ versions: EvidenceMessage[] }>(
          `/messages/${encodeURIComponent(target)}/versions`,
        )
      ).versions,
    );
  };
  useEffect(() => {
    if (messageId)
      void load(messageId).catch((error) => setNotice(error.message));
  }, [messageId]);
  useEffect(() => {
    if (tab === "deleted")
      void api<{ messages: typeof deleted }>("/messages?deleted=1")
        .then((result) => setDeleted(result.messages))
        .catch((error) => setNotice(error.message));
    if (tab === "growth")
      void api<{ versions: GrowthVersion[] }>("/growth")
        .then((result) => setGrowth(result.versions))
        .catch((error) => setNotice(error.message));
  }, [tab, revision]);
  useEffect(() => {
    setRaw([]);
    if (editing) void load(id).catch(() => {
      setContent(""); setVersions([]); setEditing(false);
      setNotice("该证据已不可见。删除记录可在恢复页管理。");
    });
  }, [revision]);
  async function mutate(operation: () => Promise<unknown>, text: string) {
    setBusy(true);
    setNotice("");
    try {
      await operation();
      await onChanged();
      setNotice(text);
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const input: EvidenceInput = {
      id,
      sessionId,
      sender,
      subjectId: subject,
      role,
      content,
      eventAt: `${eventDate}T10:00:00.000Z`,
      recordedAt: `${knownDate}T10:05:00.000Z`,
      source: "test:star-map-console",
      scope: "test-private",
      isTest: true,
    };
    await mutate(async () => {
      if (editing)
        await api(`/messages/${encodeURIComponent(id)}`, {
          method: "PATCH",
          body: JSON.stringify({
            patch: {
              content,
              eventAt: input.eventAt,
              recordedAt: input.recordedAt,
              role,
              subjectId: subject,
              sender,
            },
            reason,
          }),
        });
      else
        await api("/messages", { method: "POST", body: JSON.stringify(input) });
      await load(id);
    }, "原始证据已持久保存，记忆、关系及成长状态已重算。");
  }
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal engine-panel"
        role="dialog"
        aria-modal="true"
        aria-label="测试记忆引擎"
        onClick={(event) => event.stopPropagation()}
      >
        <button
          className="modal-close"
          aria-label="关闭引擎面板"
          onClick={onClose}
        >
          <X size={20} />
        </button>
        <h2>测试记忆引擎</h2>
        <nav className="engine-tabs">
          {[
            ["evidence", "原始证据"],
            ["growth", "自主成长"],
            ["deleted", "删除与恢复"],
          ].map(([key, title]) => (
            <button
              key={key}
              className={tab === key ? "active" : ""}
              onClick={() => setTab(key)}
            >
              {title}
            </button>
          ))}
        </nav>
        {tab === "evidence" && (
          <>
            <form className="engine-form" onSubmit={submit}>
              <div className="engine-row">
                <label>
                  消息 ID
                  <input
                    aria-label="消息 ID"
                    value={id}
                    readOnly={editing}
                    onChange={(event) => setId(event.target.value)}
                    required
                  />
                </label>
                <label>
                  会话 ID
                  <input
                    aria-label="会话 ID"
                    value={sessionId}
                    readOnly={editing}
                    onChange={(event) => setSessionId(event.target.value)}
                    required
                  />
                </label>
              </div>
              <div className="engine-row">
                <label>
                  角色
                  <select
                    aria-label="证据角色"
                    value={role}
                    onChange={(event) => {
                      const next = event.target.value as EvidenceInput["role"];
                      setRole(next);
                      if (next === "ai") {
                        setSubject("ai:echo");
                        setSender("回声");
                      } else if (next === "participant") {
                        setSubject("participant:chen");
                        setSender("陈禾");
                      } else {
                        setSubject("user:linyu");
                        setSender("林屿");
                      }
                    }}
                  >
                    <option value="user">用户自述</option>
                    <option value="ai">AI 人物自述</option>
                    <option value="participant">其他参与者</option>
                    <option value="quote">引用内容</option>
                    <option value="summary">派生摘要</option>
                  </select>
                </label>
                <label>
                  主体 ID
                  <input
                    aria-label="主体 ID"
                    value={subject}
                    onChange={(event) => setSubject(event.target.value)}
                    required
                  />
                </label>
                <label>
                  发送者
                  <input
                    aria-label="发送者"
                    value={sender}
                    onChange={(event) => setSender(event.target.value)}
                    required
                  />
                </label>
              </div>
              <div className="engine-row">
                <label>
                  事件时间
                  <input
                    type="date"
                    aria-label="证据事件时间"
                    value={eventDate}
                    onChange={(event) => setEventDate(event.target.value)}
                    required
                  />
                </label>
                <label>
                  记录时间
                  <input
                    type="date"
                    aria-label="证据记录时间"
                    value={knownDate}
                    onChange={(event) => setKnownDate(event.target.value)}
                    required
                  />
                </label>
              </div>
              <label>
                原始测试消息
                <textarea
                  aria-label="原始测试消息"
                  value={content}
                  onChange={(event) => setContent(event.target.value)}
                  required
                  rows={3}
                />
              </label>
              {editing && (
                <label>
                  纠错原因
                  <input
                    aria-label="纠错原因"
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    required
                  />
                </label>
              )}
              <div className="engine-row">
                <button
                  className="primary-button"
                  disabled={busy}
                  type="submit"
                >
                  {editing ? "保存新版本" : "写入测试消息"}
                </button>
                {editing && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditing(false);
                      setId(`ui-${crypto.randomUUID()}`);
                      setSessionId(`ui-session-${Date.now()}`);
                      setVersions([]);
                      setReason("");
                    }}
                  >
                    新建消息
                  </button>
                )}
              </div>
            </form>
            <p>
              支持明确自述模板，如“我是一名设计师”“我和回声一起回顾了海边散步”“我认为创作应该关注过程”。未识别的消息仍保留原文，候选与推断单独标记。
            </p>
            {!!versions.length && (
              <details>
                <summary>原始证据版本 ({versions.length})</summary>
                {versions.map((version) => (
                  <article className="engine-record" key={version.version}>
                    <small>
                      V{version.version} · {version.recordedAt}
                    </small>
                    <p>{version.content}</p>
                  </article>
                ))}
              </details>
            )}
            <div className="engine-row">
              <input
                aria-label="原始证据检索词"
                placeholder="检索原始消息"
                value={rawQuery}
                onChange={(event) => setRawQuery(event.target.value)}
              />
              <button
                onClick={() =>
                  void api<{ messages: EvidenceMessage[] }>(
                    `/messages?q=${encodeURIComponent(rawQuery)}`,
                  )
                    .then((result) => setRaw(result.messages))
                    .catch((error) => setNotice(error.message))
                }
              >
                查找证据
              </button>
            </div>
            {raw.map((message) => (
              <button
                className="engine-record"
                key={message.id}
                onClick={() =>
                  void load(message.id).catch((error) =>
                    setNotice(error.message),
                  )
                }
              >
                {message.sender} · {message.id}
                <small>
                  {message.role} · {message.content}
                </small>
              </button>
            ))}
          </>
        )}
        {tab === "growth" && (
          <>
            <p>
              核心人格已锁定。非核心观点依据不同会话、日期和原文的有效 AI
              直接表达形成版本。
            </p>
            {growth.map((version) => (
              <article key={version.id} className="engine-record">
                <strong>
                  V{version.version} · {version.status}
                </strong>
                <p>{version.value || "证据失效，内容已撤回"}</p>
                <small>
                  {version.createdAt} · {version.key} ·{" "}
                  {version.evidenceIds.join("、")}
                </small>
                <p>{version.reason}</p>
                {version.status !== "withdrawn" &&
                  version.status !== "active" && (
                    <button
                      disabled={busy}
                      onClick={() =>
                        void mutate(async () => {
                          const result = await api<{
                            versions: GrowthVersion[];
                          }>(
                            `/growth/${encodeURIComponent(version.id)}/rollback`,
                            { method: "POST" },
                          );
                          setGrowth(result.versions);
                        }, "已创建可追溯的回滚版本。")
                      }
                    >
                      回滚到此版本
                    </button>
                  )}
              </article>
            ))}
          </>
        )}
        {tab === "deleted" && (
          <>
            <p>软删除保留恢复副本。普通检索、星图及成长状态排除已删除证据。</p>
            {!deleted.length && <p>当前没有已删除证据。</p>}
            {deleted.map((message) => (
              <article className="engine-record" key={message.id}>
                {message.sender} · {message.id}
                <small>
                  {message.eventAt} · V{message.version}
                </small>
                <button
                  disabled={busy}
                  onClick={() =>
                    void mutate(async () => {
                      await api(
                        `/messages/${encodeURIComponent(message.id)}/restore`,
                        { method: "POST" },
                      );
                      setDeleted((items) =>
                        items.filter((item) => item.id !== message.id),
                      );
                    }, "证据已恢复并重新索引。")
                  }
                >
                  恢复证据
                </button>
              </article>
            ))}
          </>
        )}
        {notice && (
          <p role="status" className="engine-notice">
            {notice}
          </p>
        )}
      </div>
    </div>
  );
}
