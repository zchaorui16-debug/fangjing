import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Search,
  Orbit,
  GitBranch,
  History,
  ArrowUpRight,
  ChevronRight,
  X,
  Play,
  Pause,
  RotateCcw,
  Sun,
  Moon,
  Info,
  Trash2,
  Sparkles,
  Scan,
  ArrowLeft,
  Focus,
} from "lucide-react";
import { Scene, colors, relationColors, type SceneFocus } from "./Scene";
import {
  getGalaxyLayout,
  galaxyCenters,
  getActiveSecondaryClusters,
} from "./layout";
import { clusterColors } from "./cosmos";
import { clusters, type GraphNode, type RelationType } from "./data";
import "./styles.css";
import { getSnapshot } from "./graph";
import {
  api,
  useEngineArchive,
  emptyGraph,
  type EngineGraph,
} from "./engine-client";
import { EnginePanel } from "./EnginePanel";
import { ContextPanel } from "./ContextPanel";
import type { ContextResult } from "../engine/context-contract";

const typeNames = {
  person: "人物",
  event: "事件",
  idea: "观点",
  bridge: "关系桥接",
  evidence: "证据",
  special: "特殊状态",
};
const statusNames = {
  confirmed: "已确认",
  conflict: "存在冲突",
  inferred: "待证实推断",
  sleeping: "沉睡记忆",
  deleted: "已删除",
};
const relationNames: Record<RelationType, string> = {
  confirmed: "已确认关联",
  shared: "共同经历",
  growth: "观点影响 / 成长",
  temporal: "时间延续",
  semantic: "语义相关",
  conflict: "冲突 / 矛盾",
  inferred: "推断未证实",
};
type Mode = "explore" | "search" | "time";
interface NavigationEntry {
  selectedId: string | null;
  clusterFilter: string | null;
  focus: SceneFocus;
  query: string;
}

function App() {
  const { archive, refresh, connectionError } = useEngineArchive();
  const nodes = archive.nodes;
  const timelineDates = archive.timelineDates;
  const lastMonth = timelineDates.length - 1;
  useEffect(() => {
    if (mode !== "time") setMonth(lastMonth);
  }, [lastMonth]);
  const layoutCache = useRef<ReturnType<typeof getGalaxyLayout>>(new Map());
  const galaxyLayout = useMemo(() => {
    const next = getGalaxyLayout(nodes, archive.edges, clusters);
    next.forEach((node, id) => {
      const prior = layoutCache.current.get(id);
      if (prior) node.position = prior.position;
    });
    layoutCache.current = next;
    return next;
  }, [archive]);
  const detailRef = useRef<HTMLElement>(null);
  const [contextOpen, setContextOpen] = useState(false);
  const [contextResult, setContextResult] = useState<Pick<
    ContextResult,
    "usage" | "retrieval" | "compression" | "status"
  > | null>(null);
  useEffect(() => {
    void api<
      Partial<
        Pick<ContextResult, "usage" | "retrieval" | "compression" | "status">
      >
    >("/v1/context/status")
      .then((result) => {
        if (
          result.usage &&
          result.retrieval &&
          result.compression &&
          result.status
        )
          setContextResult({
            usage: result.usage,
            retrieval: result.retrieval,
            compression: result.compression,
            status: result.status,
          });
      })
      .catch(() => {});
  }, []);
  const [mode, setMode] = useState<Mode>("explore");
  const [theme, setTheme] = useState("space");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [month, setMonth] = useState(11);
  const [basis, setBasis] = useState<"date" | "knownDate">("date");
  const [playing, setPlaying] = useState(false);
  const [clusterFilter, setClusterFilter] = useState<string | null>(null);
  const [enginePanel, setEnginePanel] = useState<{ messageId?: string } | null>(
    null,
  );
  const [temporal, setTemporal] = useState<EngineGraph | null>(null);
  const [searchRanking, setSearchRanking] = useState<{
    query: string;
    ids: string[];
  }>({ query: "", ids: [] });
  const [showInfo, setShowInfo] = useState(false);
  const [showLegend, setShowLegend] = useState(false);
  const [quality, setQuality] = useState<"high" | "low">("high");
  const [navigation, setNavigation] = useState<NavigationEntry[]>([]);
  const [notice, setNotice] = useState("");
  const [focus, setFocus] = useState<SceneFocus>({
    position: [0, 0, 0],
    overview: true,
    key: 0,
  });
  const cutoff =
    mode === "time" ? timelineDates[Math.min(month, lastMonth)] : "9999-12-31";
  useEffect(() => {
    if (mode !== "time" || archive.revision < 0) return;
    const controller = new AbortController();
    void api<EngineGraph>(`/graph?at=${cutoff}&basis=${basis}`, {
      signal: controller.signal,
    })
      .then(setTemporal)
      .catch((error) => {
        if (error.name !== "AbortError") setNotice(error.message);
      });
    return () => controller.abort();
  }, [mode, cutoff, basis, archive.revision]);
  const currentArchive =
    mode === "time"
      ? temporal?.at === cutoff &&
        temporal.basis === basis &&
        temporal.revision === archive.revision
        ? temporal
        : emptyGraph
      : archive;
  const { visible, visibleIds, visibleEdges } = useMemo(
    () => getSnapshot(cutoff, basis, new Set(), currentArchive),
    [cutoff, basis, currentArchive],
  );
  useEffect(() => {
    if (!query.trim() || archive.revision < 0) return;
    const controller = new AbortController();
    const parameters = new URLSearchParams({
      q: query,
      limit: "100",
      tokenBudget: "100000",
      includeCandidates: "true",
      includeInvalid: "true",
    });
    if (mode === "time")
      parameters.set(basis === "knownDate" ? "knownBefore" : "to", cutoff);
    void api<{ results: { memory: { id: string } }[] }>(
      `/search?${parameters}`,
      { signal: controller.signal },
    )
      .then((result) =>
        setSearchRanking({
          query,
          ids: result.results.map((item) => item.memory.id),
        }),
      )
      .catch((error) => {
        if (error.name !== "AbortError") setNotice(error.message);
      });
    return () => controller.abort();
  }, [query, cutoff, basis, mode, archive.revision]);
  const results = useMemo(
    () =>
      query.trim()
        ? visible
            .filter(
              (n) =>
                `${n.title} ${n.summary} ${n.evidence.map((e) => e.text).join(" ")} ${clusters.find((c) => c.id === n.cluster)?.name || ""} ${
                  n.history
                    ?.filter((h) => h.date <= cutoff)
                    .map((h) => h.text)
                    .join(" ") || ""
                }`
                  .toLowerCase()
                  .includes(query.trim().toLowerCase()) ||
                (searchRanking.query === query &&
                  !!n.memoryId &&
                  searchRanking.ids.includes(n.memoryId)),
            )
            .sort((left, right) => {
              const rank = (node: GraphNode) =>
                searchRanking.query === query &&
                node.memoryId &&
                searchRanking.ids.includes(node.memoryId)
                  ? searchRanking.ids.indexOf(node.memoryId)
                  : 10000;
              return rank(left) - rank(right);
            })
        : [],
    [query, visible, cutoff, searchRanking],
  );
  const selected = visible.find((n) => n.id === selectedId);
  const relations = visibleEdges.filter(
    (e) => e.source === selectedId || e.target === selectedId,
  );
  const highlighted = useMemo(() => {
    const set = new Set<string>();
    if (query.trim()) results.forEach((n) => set.add(n.id));
    if (clusterFilter)
      visible
        .filter((n) => n.cluster === clusterFilter)
        .forEach((n) => set.add(n.id));
    if (selectedId && visibleIds.has(selectedId)) {
      set.add(selectedId);
      visibleEdges
        .filter((e) => e.source === selectedId || e.target === selectedId)
        .forEach((e) => {
          set.add(e.source);
          set.add(e.target);
        });
    }
    return set;
  }, [
    query,
    results,
    clusterFilter,
    visible,
    selectedId,
    visibleIds,
    visibleEdges,
  ]);
  function rememberView() {
    setNavigation((previous) => [
      ...previous.slice(-29),
      { selectedId, clusterFilter, focus, query },
    ]);
  }
  function select(id: string, deep = false) {
    const node = visible.find((n) => n.id === id);
    if (!node) return;
    if (id !== selectedId || deep !== !!focus.deep) rememberView();
    setSelectedId(id);
    setClusterFilter(null);
    setFocus({
      position: galaxyLayout.get(id)!.position,
      deep,
      key: Date.now(),
    });
  }
  function clearSelection() {
    setSelectedId(null);
    setQuery("");
  }
  function goBack() {
    const previous = navigation.at(-1);
    if (!previous) {
      overview();
      return;
    }
    setNavigation(navigation.slice(0, -1));
    setSelectedId(
      previous.selectedId && visibleIds.has(previous.selectedId)
        ? previous.selectedId
        : null,
    );
    setClusterFilter(previous.clusterFilter);
    setQuery(previous.query);
    setFocus({ ...previous.focus, key: Date.now() });
  }
  function overview() {
    setNavigation([]);
    setSelectedId(null);
    setQuery("");
    setClusterFilter(null);
    setFocus({ position: [0, 0, 0], overview: true, key: Date.now() });
  }
  function changeMode(next: Mode) {
    setMode(next);
    setPlaying(false);
    if (next !== "search") setQuery("");
  }
  function locateCluster(id: string) {
    const cluster = clusters.find((c) => c.id === id)!;
    rememberView();
    setClusterFilter(id);
    setSelectedId(null);
    setQuery("");
    setFocus({
      position: galaxyCenters[cluster.id],
      cluster: cluster.id,
      key: Date.now(),
    });
  }
  function search(value: string) {
    setQuery(value);
    setSelectedId(null);
    setClusterFilter(null);
    const match = visible.find((n) =>
      `${n.title} ${n.summary} ${clusters.find((c) => c.id === n.cluster)?.name || ""}`
        .toLowerCase()
        .includes(value.toLowerCase()),
    );
    if (value.trim() && match)
      setFocus({
        position: galaxyLayout.get(match.id)!.position,
        key: Date.now(),
      });
  }
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(
      () =>
        setMonth((value) => {
          if (value >= lastMonth) {
            setPlaying(false);
            return lastMonth;
          }
          return value + 1;
        }),
      1500,
    );
    return () => clearInterval(timer);
  }, [playing, lastMonth]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    if (
      selectedId &&
      (mode !== "time" || currentArchive !== emptyGraph) &&
      !visibleIds.has(selectedId)
    )
      setSelectedId(null);
  }, [selectedId, visibleIds, mode, currentArchive]);
  async function deleteEvidence(id: string) {
    try {
      await api(`/messages/${encodeURIComponent(id)}`, { method: "DELETE" });
      await refresh();
      setSelectedId(null);
      setNotice(
        "原始证据已软删除，相关记忆、关系与成长已重评。可在引擎面板恢复。",
      );
    } catch (error) {
      setNotice((error as Error).message);
    }
  }
  useEffect(() => {
    if (detailRef.current) detailRef.current.scrollTop = 0;
  }, [selectedId]);
  const histories = selected?.history?.filter((h) => h.date <= cutoff) || [];
  const evidenceNodes = Array.from(
    new Set(relations.flatMap((e) => e.evidenceIds)),
  )
    .map((id) => visible.find((n) => n.id === id))
    .filter((n): n is GraphNode => !!n && n.id !== selectedId);

  return (
    <div className={`app ${theme}`}>
      <header className="topbar">
        <a
          className="brand"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            overview();
          }}
        >
          <span className="brand-symbol">
            <Orbit size={25} />
          </span>
          <div>
            <strong>记忆星图</strong>
            <span>MEMORY ATLAS</span>
          </div>
          <small>V2.0</small>
        </a>
        <nav className="mode-tabs" aria-label="探索模式">
          {(
            [
              { id: "explore", label: "自由探索", Icon: Orbit },
              { id: "search", label: "检索追溯", Icon: GitBranch },
              { id: "time", label: "时间演化", Icon: History },
            ] as const
          ).map(({ id, label, Icon }) => (
            <button
              key={id}
              className={mode === id ? "active" : ""}
              onClick={() => changeMode(id)}
            >
              <Icon size={16} />
              {label}
            </button>
          ))}
        </nav>
        <div className="header-actions">
          <button className="engine-open" onClick={() => setContextOpen(true)}>
            上下文{contextResult ? ` ${contextResult.usage.inputTokens}` : ""}
          </button>
          <button className="engine-open" onClick={() => setEnginePanel({})}>
            测试证据与成长
          </button>
          <select
            aria-label="渲染质量"
            className="quality-select"
            value={quality}
            onChange={(event) =>
              setQuality(event.target.value as "high" | "low")
            }
          >
            <option value="high">精细星尘</option>
            <option value="low">轻量星尘</option>
          </select>
          <span className="local-badge">
            <i />
            {connectionError
              ? "引擎离线 · 缓存视图"
              : archive.revision < 0
                ? "正在连接测试引擎"
                : "测试引擎在线"}
          </span>
          <button
            title="切换视觉方案"
            aria-label="切换视觉方案"
            onClick={() => setTheme((v) => (v === "space" ? "paper" : "space"))}
          >
            {theme === "space" ? <Sun size={17} /> : <Moon size={17} />}
          </button>
          <button
            title="原型说明"
            aria-label="原型说明"
            onClick={() => setShowInfo(true)}
          >
            <Info size={18} />
          </button>
        </div>
      </header>
      <div className="workspace">
        <aside className="sidebar">
          <div className="section-overline">MEMORY NAVIGATOR</div>
          <h1>探索记忆</h1>
          <label className="searchbox">
            <Search size={16} />
            <input
              aria-label="搜索记忆"
              placeholder="搜索人物、经历、观点"
              value={query}
              onFocus={() => changeMode("search")}
              onChange={(e) => search(e.target.value)}
            />
            {query && (
              <button aria-label="清除搜索" onClick={() => search("")}>
                <X size={14} />
              </button>
            )}
            <kbd>⌕</kbd>
          </label>
          {query ? (
            <div className="search-results">
              <div className="section-label">
                检索结果 <span>{results.length}</span>
              </div>
              {results.length ? (
                results.map((n) => (
                  <button key={n.id} onClick={() => select(n.id)}>
                    <i style={{ background: colors[n.type] }} />
                    <div>
                      {n.title}
                      <small>
                        {typeNames[n.type]} · {n.date}
                      </small>
                    </div>
                    <ChevronRight size={14} />
                  </button>
                ))
              ) : (
                <p className="muted">
                  此时间范围没有匹配的记忆。试试“创作”“旅行”或切回总览。
                </p>
              )}
            </div>
          ) : (
            <>
              <div className="section-label">
                双核心 <span>2</span>
              </div>
              <button
                className={`core-item blue ${selectedId === "self-core" ? "chosen" : ""}`}
                onClick={() => select("self-core")}
              >
                <span className="core-orb" />
                <div>
                  <strong>自身成长</strong>
                  <small>SELF & GROWTH</small>
                </div>
                <ArrowUpRight size={15} />
              </button>
              <button
                className={`core-item gold ${selectedId === "shared-core" ? "chosen" : ""}`}
                onClick={() => select("shared-core")}
              >
                <span className="core-orb" />
                <div>
                  <strong>共同经历</strong>
                  <small>SHARED MOMENTS</small>
                </div>
                <ArrowUpRight size={15} />
              </button>
              <div className="section-label cluster-heading">
                主题星团 <span>{clusters.length}</span>
              </div>
              <div className="cluster-list">
                {clusters.map((c) => (
                  <button
                    key={c.id}
                    className={clusterFilter === c.id ? "chosen" : ""}
                    onClick={() => locateCluster(c.id)}
                  >
                    <span className="cluster-icon" style={{ color: c.color }}>
                      ✣
                    </span>
                    <span>{c.name}</span>
                    <small>
                      {visible
                        .filter((n) => n.cluster === c.id)
                        .length.toString()
                        .padStart(2, "0")}
                    </small>
                    <ChevronRight size={13} />
                  </button>
                ))}
              </div>
              {clusterFilter && (
                <div className="cluster-members">
                  {visible
                    .filter((n) => n.cluster === clusterFilter)
                    .map((n) => (
                      <button key={n.id} onClick={() => select(n.id)}>
                        {n.title}
                        <ChevronRight size={12} />
                      </button>
                    ))}
                </div>
              )}
            </>
          )}
          <div className="sidebar-bottom">
            {contextResult && (
              <p>
                {contextResult.retrieval.queried
                  ? `最近召回 ${contextResult.retrieval.citationIds.length} 条依据`
                  : "最近闲聊未检索"}
              </p>
            )}
            <p>
              {visible.length} 个记忆节点 <b>·</b> {visibleEdges.length} 条关联
            </p>
            <small>SQLite 测试档案 / 修订 {archive.revision}</small>
          </div>
        </aside>

        <main
          className={`map-area ${selected || (mode === "search" && query) ? "has-panel" : ""}`}
        >
          <Scene
            nodes={archive.nodes}
            edges={archive.edges}
            layout={galaxyLayout}
            visible={visible}
            visibleEdges={visibleEdges}
            selected={selectedId}
            highlighted={highlighted}
            focus={focus}
            theme={theme}
            quality={quality}
            onSelect={select}
            onClear={clearSelection}
            onCluster={locateCluster}
          />
          {(archive.revision < 0 || connectionError) && (
            <div className="engine-connection" role="status">
              {connectionError
                ? `本地引擎连接失败。${connectionError}。服务恢复后自动重试。`
                : "正在加载独立测试数据库…"}
            </div>
          )}
          <div className="map-heading">
            <div className="section-overline">
              {theme === "space"
                ? "DEEP SPACE OBSERVATORY"
                : "CELESTIAL RESEARCH STUDIO"}
            </div>
            <div>
              <span>记忆宇宙</span>
              <ChevronRight size={13} />
              <strong>
                {selected?.title ||
                  clusters.find((c) => c.id === clusterFilter)?.name ||
                  "总览"}
              </strong>
            </div>
          </div>
          <div className="map-meta">
            <i />
            {mode === "time"
              ? `${cutoff.slice(0, 7).replace("-", ".")} · 时间切片`
              : `${timelineDates[0].slice(0, 7)} — ${timelineDates[lastMonth].slice(0, 7)}`}
            <span>固定空间坐标</span>
          </div>
          <div className="map-tools">
            <button
              onClick={goBack}
              title="返回上一级"
              disabled={!navigation.length}
            >
              <ArrowLeft size={17} />
              <span>返回上一级</span>
            </button>
            {selected && (
              <button
                onClick={() => select(selected.id, true)}
                title="深度聚焦"
              >
                <Focus size={17} />
                <span>深度聚焦</span>
              </button>
            )}
            <button onClick={overview} title="回到总览">
              <Scan size={17} />
              <span>回到总览</span>
            </button>
            <button
              onClick={() => setShowLegend((v) => !v)}
              title="显示或隐藏图例"
            >
              <Info size={17} />
            </button>
          </div>
          <div className="coordinate">
            X {focus.position[0].toFixed(1)} <span>/</span> Y{" "}
            {focus.position[1].toFixed(1)} <span>/</span> Z{" "}
            {focus.position[2].toFixed(1)}
            <small>聚焦坐标 · LOCAL FRAME</small>
          </div>
          {showLegend && (
            <div className="legend">
              <div className="legend-title">
                图谱图例{" "}
                <button
                  aria-label="关闭图例"
                  onClick={() => setShowLegend(false)}
                >
                  <X size={12} />
                </button>
              </div>
              <div className="node-legend">
                {clusters.map((cluster) => (
                  <span key={cluster.id}>
                    <i style={{ background: clusterColors[cluster.id] }} />
                    {cluster.name}
                  </span>
                ))}
              </div>
              <div className="line-legend">
                {Object.entries(relationNames).map(([type, title]) => (
                  <span key={type}>
                    <i
                      style={{
                        borderColor: relationColors[type as RelationType],
                        borderStyle: ["confirmed", "shared", "growth"].includes(
                          type,
                        )
                          ? "solid"
                          : type === "semantic"
                            ? "dotted"
                            : "dashed",
                      }}
                    />
                    {title}
                  </span>
                ))}
              </div>
              <p>
                颜色表示主主题，伴星表示次级关联。位置邻近与语义相关均不代表因果。
              </p>
              <p>实环表示冲突，断环表示推断，暗星表示沉睡。节点类型见档案。</p>
            </div>
          )}
          <div className="map-instruction">
            <span>左键拖动旋转</span>
            <b>·</b>
            <span>滚轮缩放</span>
            <b>·</b>
            <span>右键平移</span>
            <b>·</b>
            <span>单击查看 · 双击深入 · 空白取消</span>
          </div>
        </main>

        {(selected || (mode === "search" && query)) && (
          <aside ref={detailRef} className="details">
            <div className="detail-top">
              <span>{selected ? "记忆档案" : "检索追溯"}</span>
              <button
                aria-label="关闭详情"
                onClick={() => {
                  setSelectedId(null);
                  if (!selected) setQuery("");
                }}
              >
                <X size={17} />
              </button>
            </div>
            {selected ? (
              <>
                <div
                  className="detail-type"
                  style={{ color: colors[selected.type] }}
                >
                  <i style={{ background: colors[selected.type] }} />
                  {typeNames[selected.type]}
                  <span>
                    {selected.status === "deleted"
                      ? "历史记录 · 待删除"
                      : statusNames[selected.status]}
                  </span>
                </div>
                <h2>{selected.title}</h2>
                <p className="detail-summary">{selected.summary}</p>
                <div className="topic-membership">
                  <span
                    style={{ borderColor: clusterColors[selected.cluster] }}
                  >
                    {
                      clusters.find(
                        (cluster) => cluster.id === selected.cluster,
                      )?.name
                    }{" "}
                    · 主主题
                  </span>
                  {getActiveSecondaryClusters(
                    selected,
                    visible,
                    visibleEdges,
                  ).map((id) => (
                    <span key={id} style={{ borderColor: clusterColors[id] }}>
                      {clusters.find((cluster) => cluster.id === id)?.name} ·
                      关联
                    </span>
                  ))}
                </div>
                <div className="dates">
                  <div>
                    <small>事件发生时间</small>
                    <span>{selected.date.replaceAll("-", ".")}</span>
                  </div>
                  <div>
                    <small>系统认知时间</small>
                    <span>{selected.knownDate.replaceAll("-", ".")}</span>
                  </div>
                </div>
                {histories.length > 0 && (
                  <section>
                    <h3>
                      <History size={14} />
                      观点演化 <small>{histories.length} 个版本</small>
                    </h3>
                    <div className="history-list">
                      {histories.map((h, i) => (
                        <div key={h.date}>
                          <i />
                          <small>
                            {h.date}{" "}
                            {i === histories.length - 1 ? "· 当前版本" : ""}
                          </small>
                          <p>{h.text}</p>
                        </div>
                      ))}
                    </div>
                  </section>
                )}
                <section>
                  <h3>
                    <GitBranch size={14} />
                    相关关系 <small>{relations.length}</small>
                  </h3>
                  <div className="relations">
                    {relations.map((e, i) => {
                      const other = nodes.find(
                        (n) =>
                          n.id ===
                          (e.source === selected.id ? e.target : e.source),
                      )!;
                      return (
                        <button key={i} onClick={() => select(other.id)}>
                          <i
                            style={{
                              borderColor: relationColors[e.type],
                              borderStyle:
                                e.evidenceIds.length &&
                                ["confirmed", "shared", "growth"].includes(
                                  e.type,
                                )
                                  ? "solid"
                                  : "dashed",
                            }}
                          />
                          <div>
                            <span>{other.title}</span>
                            <small>
                              {relationNames[e.type]} · {e.label}
                            </small>
                          </div>
                          <ChevronRight size={13} />
                        </button>
                      );
                    })}
                  </div>
                  {!relations.length && (
                    <p className="muted">当前时间切片尚无可见关系。</p>
                  )}
                </section>
                <section>
                  <h3>
                    <Sparkles size={14} />
                    原始证据 <small>模拟对话</small>
                  </h3>
                  <div className="evidence">
                    {selected.evidence
                      .filter((e) => e.date <= cutoff)
                      .map((e, i) => (
                        <article key={i}>
                          <div>
                            <strong>{e.speaker}</strong>
                            <time>{e.date}</time>
                          </div>
                          <p>“{e.text}”</p>
                          <small>
                            测试原始记录 · {e.messageId || selected.id} · V
                            {e.version || 1}
                          </small>
                          {e.messageId && (
                            <div className="evidence-actions">
                              <button
                                onClick={() =>
                                  setEnginePanel({ messageId: e.messageId })
                                }
                              >
                                查看版本 / 纠错
                              </button>
                              <button
                                onClick={() =>
                                  void deleteEvidence(e.messageId!)
                                }
                              >
                                删除这条证据
                              </button>
                            </div>
                          )}
                        </article>
                      ))}
                  </div>
                  {selected.evidence.filter((e) => e.date <= cutoff).length ===
                    0 && (
                    <p className="muted">
                      当前没有直接证据，此节点保留待核实状态。
                    </p>
                  )}
                  {evidenceNodes.length > 0 && (
                    <div className="evidence-chain">
                      <small>沿关联追溯证据</small>
                      {evidenceNodes.map((n) => (
                        <button key={n.id} onClick={() => select(n.id)}>
                          {n.title}
                          <ArrowUpRight size={12} />
                        </button>
                      ))}
                    </div>
                  )}
                </section>
                {selected.deletedAt && (
                  <div className="delete-schedule">
                    <Info size={13} />
                    该条模拟记忆于 {selected.deletedAt}{" "}
                    删除，到达该日期后从图谱及检索中移除。
                  </div>
                )}
                {selected.originalMessageId && (
                  <button
                    className="delete-button"
                    onClick={() =>
                      void deleteEvidence(selected.originalMessageId!)
                    }
                  >
                    <Trash2 size={14} />
                    删除原始证据并重评依赖
                  </button>
                )}
              </>
            ) : (
              <>
                <h2>沿着线索，回到记忆。</h2>
                <p className="detail-summary">
                  找到 {results.length}{" "}
                  个相关节点，点击左侧结果，查看关系与原始证据。
                </p>
                <div className="trace-note">
                  <GitBranch size={28} />
                  <p>
                    {results.length
                      ? "检索结果已在星图中高亮。"
                      : "当前没有匹配的可见记录，证据不足。"}
                    <br />
                    选择节点后展开一跳关系及证据链。
                  </p>
                </div>
              </>
            )}
          </aside>
        )}
      </div>

      <footer className={`timeline ${mode === "time" ? "time-active" : ""}`}>
        <div className="timeline-label">
          <span className="section-overline">MEMORY THROUGH TIME</span>
          <button onClick={() => changeMode("time")}>
            <History size={16} />
            <strong>时间演化</strong>
            <ChevronRight size={13} />
          </button>
        </div>
        <button
          className="play-button"
          aria-label={playing ? "暂停时间回放" : "播放时间回放"}
          onClick={() => {
            setMode("time");
            if (month >= lastMonth) setMonth(0);
            setPlaying((v) => !v);
          }}
        >
          {playing ? <Pause size={17} /> : <Play size={17} />}
        </button>
        <div className="timeline-track">
          <div className="track-caption">
            <span>
              {mode === "time" ? "正在回看" : "全部记忆"}{" "}
              <strong>
                {timelineDates[Math.min(month, lastMonth)]
                  .slice(0, 7)
                  .replace("-", ".")}
              </strong>
            </span>
            <label className="basis">
              时间依据{" "}
              <select
                aria-label="时间依据"
                value={basis}
                onChange={(e) =>
                  setBasis(e.target.value as "date" | "knownDate")
                }
              >
                <option value="date">事件发生</option>
                <option value="knownDate">系统认知</option>
              </select>
            </label>
          </div>
          <input
            aria-label="时间轴月份"
            type="range"
            min="0"
            max={lastMonth}
            value={month}
            onChange={(e) => {
              setMode("time");
              setPlaying(false);
              setMonth(Number(e.target.value));
            }}
            style={
              {
                "--progress": `${(month / Math.max(lastMonth, 1)) * 100}%`,
              } as React.CSSProperties
            }
          />
          <div className="month-labels">
            {timelineDates.map((d, i) => (
              <button
                key={d}
                className={month === i ? "active" : ""}
                onClick={() => {
                  setMode("time");
                  setMonth(i);
                  setPlaying(false);
                }}
              >
                {timelineDates[0].slice(0, 4) !==
                timelineDates[lastMonth].slice(0, 4)
                  ? d.slice(2, 7).replace("-", ".")
                  : `${d.slice(5, 7)}月`}
              </button>
            ))}
          </div>
        </div>
        <div className="timeline-end">
          <button
            onClick={() => {
              changeMode("explore");
              setMonth(lastMonth);
              overview();
            }}
          >
            <RotateCcw size={13} />
            回到现在
          </button>
          <small>结构化测试记忆</small>
        </div>
      </footer>
      {enginePanel && (
        <EnginePanel
          revision={archive.revision}
          messageId={enginePanel.messageId}
          onChanged={refresh}
          onClose={() => setEnginePanel(null)}
        />
      )}
      {contextOpen && (
        <ContextPanel
          onClose={() => setContextOpen(false)}
          onResult={(result) => {
            setContextResult(result);
            void refresh();
          }}
        />
      )}
      {notice && (
        <div role="status" className="toast">
          {notice}
        </div>
      )}
      {mode === "time" && (
        <div className="time-note">
          {basis === "date" ? "事件发生时间" : "系统认知时间"}决定当前切片 ·
          按当时可见原始证据重建记忆与成长
        </div>
      )}
      {showInfo && (
        <div className="modal-backdrop" onClick={() => setShowInfo(false)}>
          <div
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-label="原型说明"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              className="modal-close"
              onClick={() => setShowInfo(false)}
              aria-label="关闭说明"
            >
              <X size={20} />
            </button>
            <Orbit size={32} />
            <div className="section-overline">MEMORY ATLAS / V2.0</div>
            <h2>让记忆成为可探索的空间。</h2>
            <p>
              所有人物、对话、关系及时间均由本地模拟数据构成。原型独立运行。
            </p>
            <h3>两种观察方式</h3>
            <p>
              右上角太阳按钮切换「深空观测站」与「星图研究室」。两套方案使用相同的固定空间结构。
            </p>
            <p>
              单击星体查看关联，双击深度聚焦，点击空白取消选中。使用返回上一级沿探索路径回退，一键总览恢复全局。颜色表示主主题，小伴星表示有证据的跨主题关联，空间邻近表示结构关联。
            </p>
            <h3>两种时间</h3>
            <p>
              事件时间指经历实际发生的日期，认知时间指系统获知或整理该信息的日期。底部切换依据，可观察信息延迟进入图谱的过程。
            </p>
            <h3>快速体验</h3>
            <p>
              搜索「创作」查看测试观点及版本，搜索「焦虑」查看临时情绪。通过“测试证据与成长”写入、纠错、回滚和恢复测试记录。删除为保留恢复副本的软删除。
            </p>
            <button
              className="primary-button"
              onClick={() => setShowInfo(false)}
            >
              开始探索 <ArrowUpRight size={15} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
