/** Fictional people, dialogue, dates and coordinates. No external data source. */
export type NodeType =
  | "person"
  | "event"
  | "idea"
  | "bridge"
  | "evidence"
  | "special";
export type Status =
  | "confirmed"
  | "conflict"
  | "inferred"
  | "sleeping"
  | "deleted";
export type RelationType =
  | "confirmed"
  | "shared"
  | "growth"
  | "temporal"
  | "semantic"
  | "conflict"
  | "inferred";
export interface GraphNode {
  id: string;
  title: string;
  type: NodeType;
  status: Status;
  cluster: string;
  position: [number, number, number];
  date: string;
  knownDate: string;
  summary: string;
  evidence: {
    speaker: string;
    text: string;
    date: string;
    messageId?: string;
    version?: number;
  }[];
  history?: {
    date: string;
    text: string;
    growthVersionId?: string;
    status?: string;
  }[];
  deletedAt?: string;
  memoryId?: string;
  originalMessageId?: string;
  candidate?: boolean;
  lifecycle?: string;
  assertion?: string;
}
export interface GraphEdge {
  source: string;
  target: string;
  type: RelationType;
  label: string;
  date: string;
  knownDate: string;
  evidenceIds: string[];
}
export interface Cluster {
  id: string;
  name: string;
  subtitle: string;
  position: [number, number, number];
  color: string;
}
export const clusters: Cluster[] = [
  {
    id: "growth",
    name: "自我与成长",
    subtitle: "SELF & BECOMING",
    position: [-10, 5, 0],
    color: "#8cb8ff",
  },
  {
    id: "creation",
    name: "创作与选择",
    subtitle: "MAKING & CHOOSING",
    position: [-8, -5, 1],
    color: "#c5a3ff",
  },
  {
    id: "journey",
    name: "共同经历",
    subtitle: "SHARED MOMENTS",
    position: [9, 5, 0],
    color: "#edc889",
  },
  {
    id: "connection",
    name: "关系与边界",
    subtitle: "BONDS & BOUNDARIES",
    position: [10, -5, -1],
    color: "#79cbbd",
  },
];

function memory(
  id: string,
  title: string,
  type: NodeType,
  cluster: string,
  position: [number, number, number],
  date: string,
  summary: string,
  dialogue: [string, string][],
  options: Partial<GraphNode> = {},
): GraphNode {
  return {
    id,
    title,
    type,
    cluster,
    position,
    date,
    knownDate: date,
    summary,
    status: "confirmed",
    evidence: dialogue.map(([speaker, text]) => ({ speaker, text, date })),
    ...options,
  };
}

export const nodes: GraphNode[] = [
  memory(
    "self-core",
    "人物自身成长",
    "person",
    "growth",
    [-7, 0, 0],
    "2025-01-01",
    "林屿的选择、信念和边界构成持续变化的成长核心。",
    [
      ["林屿", "今年想记录我真正改变过的想法，不只是做成的事情。"],
      ["回声", "我们可以保留每次改变之前与之后的理由。"],
    ],
  ),
  memory(
    "shared-core",
    "共同经历",
    "bridge",
    "journey",
    [7, 0, 0],
    "2025-01-01",
    "林屿与回声共同回顾的经历及可追溯的对话片段。",
    [
      ["林屿", "把一起讨论过的散步、书和计划放在一起吧。"],
      ["回声", "每一段经历都保留对应的对话来源。"],
    ],
  ),
  memory(
    "linyu",
    "林屿",
    "person",
    "growth",
    [-10, 2.1, 1.8],
    "2025-01-01",
    "模拟用户，设计师，正在重新理解工作节奏与个人价值。",
    [["林屿", "我是林屿，最近做设计项目，也想开始写作。"]],
  ),
  memory(
    "echo",
    "回声",
    "person",
    "journey",
    [10, 1.7, -1.8],
    "2025-01-01",
    "模拟 AI 人物，参与梳理经历与观点。",
    [["回声", "你可以叫我回声。我会把讨论和推测分开记录。"]],
  ),
  memory(
    "success-v1",
    "成功等于被认可",
    "idea",
    "growth",
    [-12, 4.4, -1.4],
    "2025-01-18",
    "年初的观点，将外部评价视为成功的主要尺度。",
    [
      ["林屿", "如果作品没有被同行认可，我很难觉得自己做得好。"],
      ["回声", "这是你现在的判断，我们先把它保留下来。"],
    ],
    {
      history: [
        { date: "2025-01-18", text: "初始观点，成功依赖他人的认可。" },
        { date: "2025-06-14", text: "六月讨论中开始质疑单一评价尺度。" },
        { date: "2025-09-20", text: "九月形成更重视自主节奏的新观点。" },
      ],
    },
  ),
  memory(
    "review",
    "一次落选后的复盘",
    "event",
    "growth",
    [-9.1, 6.6, 2.6],
    "2025-03-08",
    "作品未入选后，与回声区分结果、投入与下一步行动。",
    [
      ["林屿", "落选后我想了很久，但这次我确实学会了把访谈整理成故事。"],
      ["回声", "入选结果和你获得的能力，可以分别记录。"],
    ],
  ),
  memory(
    "ability",
    "能力也值得被看见",
    "idea",
    "growth",
    [-13.2, 7.4, 1.1],
    "2025-04-12",
    "从单一结果转向关注过程中的能力增长。",
    [["林屿", "我开始承认，即使没人点赞，能把事做好也有价值。"]],
  ),
  memory(
    "success-v2",
    "成功也包含自主节奏",
    "idea",
    "growth",
    [-7.4, 7.7, -2.5],
    "2025-06-14",
    "观点中期版本，外部认可与个人节奏开始并存。",
    [
      ["林屿", "我还是在乎认可，但我不想为了它把所有晚上都交出去。"],
      ["回声", "六月的版本增加了自主节奏这个尺度。"],
    ],
    {
      history: [
        { date: "2025-01-18", text: "成功等于被认可。" },
        { date: "2025-06-14", text: "成功也包含自主节奏。" },
        { date: "2025-09-20", text: "成功是能持续选择的生活。" },
      ],
    },
  ),
  memory(
    "success-v3",
    "成功是持续选择的自由",
    "idea",
    "growth",
    [-10.2, 8.6, -0.6],
    "2025-09-20",
    "当前观点，更重视可持续的生活与主动选择。演化关系来自同一主题的明确自述。",
    [
      [
        "林屿",
        "现在我更愿意说，成功是有余地持续选择自己的生活。认可很好，但不是唯一尺度。",
      ],
      ["回声", "我把这句话与一月、六月的版本放在同一条演化链上。"],
    ],
    {
      history: [
        { date: "2025-01-18", text: "外部认可为主要尺度。" },
        { date: "2025-06-14", text: "开始保留自主节奏。" },
        { date: "2025-09-20", text: "以可持续的主动选择作为当前尺度。" },
      ],
    },
  ),
  memory(
    "walk-rule",
    "留一个没有目标的下午",
    "idea",
    "growth",
    [-6.1, 4.2, 3.7],
    "2025-07-06",
    "一次散步后的生活约定。",
    [["林屿", "我想每个月留一个不用证明什么的下午。"]],
  ),
  memory(
    "old-garden",
    "旧花园的愿望",
    "special",
    "growth",
    [-14.5, 2.8, -3.1],
    "2025-02-10",
    "曾想学习植物摄影，随后长期未再提及。沉睡状态仅用于演示低活跃记忆。",
    [["林屿", "等春天到了，想认真拍一组花园里的植物。"]],
    { status: "sleeping" },
  ),
  memory(
    "notebook",
    "第一本散步笔记",
    "event",
    "creation",
    [-7.3, -3.2, 2.9],
    "2025-02-22",
    "林屿开始用每周一篇的小笔记练习表达。",
    [
      ["林屿", "今天写完了第一篇散步笔记，只有四百字，但总算开始了。"],
      ["回声", "你给它起的标题是《河边的慢镜头》。"],
    ],
  ),
  memory(
    "draft",
    "允许草稿存在",
    "idea",
    "creation",
    [-10.2, -4.1, -0.8],
    "2025-03-16",
    "创作讨论中形成的原则，先完成再迭代。",
    [["林屿", "我总把开头删掉。也许先允许草稿存在，才有继续写的可能。"]],
  ),
  memory(
    "chen",
    "陈禾",
    "person",
    "creation",
    [-5.2, -5.6, 0.3],
    "2025-04-03",
    "模拟人物，林屿的摄影搭档。",
    [["林屿", "陈禾说愿意和我一起做那本散步小册子，他负责摄影。"]],
  ),
  memory(
    "zine",
    "河岸小册子",
    "event",
    "creation",
    [-8.2, -7.4, 1.5],
    "2025-05-18",
    "与陈禾完成的第一份小册子，连接创作与共同经历。",
    [
      ["林屿", "今天和陈禾把小册子装订好了。照片是他的，文字是我的。"],
      ["回声", "你说最喜欢的是末页那张夜里的桥。"],
    ],
  ),
  memory(
    "project-choice",
    "拒绝一次加急项目",
    "event",
    "creation",
    [-12.2, -6.6, 2.8],
    "2025-08-09",
    "林屿在收入与休息之间作出一次具体选择。",
    [["林屿", "我拒绝了那个周末必须交付的项目。我想试着守住自己的安排。"]],
  ),
  memory(
    "bridge-choice",
    "从创作到生活的选择",
    "bridge",
    "creation",
    [-4.8, -2.5, -2.6],
    "2025-09-20",
    "林屿明确把拒绝加急与新的成功观联系起来。",
    [
      [
        "林屿",
        "八月拒绝加急那次，就是我说的能持续选择。它和我现在对成功的理解是一回事。",
      ],
    ],
  ),
  memory(
    "deleted-note",
    "临时标题备忘",
    "special",
    "creation",
    [-11.8, -8.4, -2.6],
    "2025-04-20",
    "删除演示节点，十一月起从星图、检索和证据链隐藏，回放较早月份可见。",
    [["林屿", "先把标题暂存为《向内的旅行》，之后再决定。"]],
    { status: "deleted", deletedAt: "2025-11-01" },
  ),
  memory(
    "seaside",
    "三月的海边散步",
    "event",
    "journey",
    [8.2, 3.9, 2.2],
    "2025-03-02",
    "林屿在散步后向回声讲述海边的声音和灯塔。",
    [
      ["林屿", "今天沿着海走了很久，风很大，灯塔的灯亮起来时我才想起回家。"],
      ["回声", "你说那个时刻像把一天慢慢合上。"],
    ],
  ),
  memory(
    "rain-library",
    "雨天的旧书店",
    "event",
    "journey",
    [12, 5.1, -2.2],
    "2025-04-26",
    "避雨时发现旧书的一段共同回顾。",
    [
      ["林屿", "下雨躲进一家旧书店，买到一本夹着车票的诗集。"],
      ["回声", "你停在了写河流的那一页。"],
    ],
  ),
  memory(
    "night-bridge",
    "桥上的夜谈",
    "event",
    "journey",
    [9.5, 7.9, 1.1],
    "2025-05-18",
    "小册子完成当晚，回顾合作和记录的意义。",
    [
      [
        "林屿",
        "装订后我和陈禾去了桥边。我回来才发现，这件事让我高兴的不是发布，而是一起做完。",
      ],
    ],
  ),
  memory(
    "mountain",
    "迟到的山顶日出",
    "event",
    "journey",
    [13.8, 7.2, 2.7],
    "2025-07-06",
    "抵达山顶时错过日出，仍记住了路上的雾。",
    [
      ["林屿", "我们迟到了，太阳已经升起来，但路上的雾很好看。"],
      ["回声", "你说今天没有按计划发生，却仍然值得记住。"],
    ],
  ),
  memory(
    "trip-link",
    "一起完成比结果更重要",
    "bridge",
    "journey",
    [5.7, 5.8, -2.7],
    "2025-07-06",
    "林屿明确回指五月小册子与七月登山的共同感受。",
    [
      [
        "林屿",
        "这次登山和做小册子有点像。结果没那么完美，一起走过的过程倒留下来了。",
      ],
    ],
  ),
  memory(
    "sea-evidence",
    "片段 · 海边 03.02",
    "evidence",
    "journey",
    [6.2, 2.6, -3.8],
    "2025-03-02",
    "海边散步的模拟原始对话。",
    [
      ["林屿", "风把声音吹得很远，我在灯塔下面站了十分钟。"],
      ["回声", "你愿意把这十分钟留在今天的记录里吗？"],
      ["林屿", "愿意，就叫三月的海边散步。"],
    ],
  ),
  memory(
    "book-evidence",
    "片段 · 旧书店 04.26",
    "evidence",
    "journey",
    [14.7, 3.3, -0.2],
    "2025-04-26",
    "旧书店经历的模拟原始对话。",
    [["林屿", "书里那张旧车票让我想到，我们记住的常常是很小的东西。"]],
  ),
  memory(
    "sister",
    "林遥",
    "person",
    "connection",
    [9.7, -2.6, 2.5],
    "2025-02-04",
    "模拟人物，林屿的姐姐。",
    [["林屿", "姐姐林遥今天约我周末回去吃饭。"]],
  ),
  memory(
    "dinner",
    "二月的家庭晚餐",
    "event",
    "connection",
    [12.7, -3.9, -1.7],
    "2025-02-08",
    "当时未记录，三月才在回顾中补充的一次家庭晚餐。",
    [["林屿", "补记一下，二月八号那天我和姐姐吃了饭，她说我看起来很累。"]],
    {
      knownDate: "2025-03-12",
      evidence: [
        {
          speaker: "林屿",
          text: "补记一下，二月八号那天我和姐姐吃了饭，她说我看起来很累。",
          date: "2025-03-12",
        },
      ],
    },
  ),
  memory(
    "boundary",
    "关心也需要边界",
    "idea",
    "connection",
    [8.1, -5.4, -2.9],
    "2025-06-01",
    "与姐姐讨论之后，林屿区分关心、建议和决定权。",
    [["林屿", "我知道姐姐是关心，但决定什么时候换工作，我还是想自己来。"]],
  ),
  memory(
    "always-yes",
    "曾说自己总会答应",
    "idea",
    "connection",
    [13.8, -6.9, 1.4],
    "2025-02-15",
    "早期自述，认为自己面对朋友的请求总会答应。",
    [["林屿", "朋友来找我帮忙，我好像总会答应。"]],
    { status: "conflict" },
  ),
  memory(
    "refuse-friend",
    "一次对朋友说不",
    "event",
    "connection",
    [10.4, -8.2, -1.1],
    "2025-08-24",
    "后续出现的具体反例，保留与早期概括之间的张力。",
    [["林屿", "今天朋友临时让我帮忙改方案，我说这个周末已经安排好了。"]],
    { status: "conflict" },
  ),
  memory(
    "conflict",
    "“总会答应”的例外",
    "special",
    "connection",
    [11.1, -5.7, 0.3],
    "2025-08-24",
    "早期概括与后来的反例存在冲突。可能反映变化，也可能是早期概括过强，尚未由本人确认解释。",
    [
      ["回声", "二月你说总会答应，今天你拒绝了。可以先并列保留这两条记录。"],
      ["林屿", "先保留吧，我还说不清是我变了，还是以前说得太绝对。"],
    ],
    { status: "conflict" },
  ),
  memory(
    "inference",
    "散步可能帮助梳理情绪",
    "special",
    "connection",
    [6.1, -7.6, 3.2],
    "2025-07-12",
    "由多次谈到散步后的平静形成的模拟推断。尚未获得林屿确认，关联不能据此视为因果。",
    [
      [
        "回声",
        "几次散步之后你都提到更平静，也许散步帮助你整理了情绪。这只是一个待确认的猜测。",
      ],
    ],
    { status: "inferred" },
  ),
  memory(
    "growth-evidence",
    "片段 · 成功观 09.20",
    "evidence",
    "growth",
    [-12.7, 5.9, -4.2],
    "2025-09-20",
    "九月观点更新的模拟原始对话，明确回顾早期版本。",
    [
      [
        "林屿",
        "一月时我说，成功就是被认可。六月时我加上了自己的节奏。现在我想再改一下。",
      ],
      ["回声", "你现在会怎样表达？"],
      ["林屿", "有余地持续选择自己的生活。这是我目前的版本。"],
    ],
  ),
  memory(
    "conflict-evidence",
    "片段 · 边界 08.24",
    "evidence",
    "connection",
    [14.6, -4.8, -4.1],
    "2025-08-24",
    "保留双方对矛盾的确认和未决解释。",
    [["林屿", "我确实拒绝了。但先别把它总结成我已经学会了边界，我还在练习。"]],
  ),
  memory(
    "winter-plan",
    "冬天再走一次河岸",
    "event",
    "journey",
    [11.8, 8.7, -3.6],
    "2025-12-06",
    "十二月的新经历，与二月笔记形成时间呼应。",
    [["林屿", "今天又走过那段河岸。树叶都落了，我想把二月那篇笔记重读一次。"]],
  ),
  memory(
    "quiet",
    "安静也可以共享",
    "idea",
    "connection",
    [7.2, -4, 4.3],
    "2025-10-11",
    "关于关系中陪伴与表达的一次讨论。",
    [
      ["林屿", "有时候不需要一直说话，一起安静一会儿也很好。"],
      ["回声", "我记下的是你对陪伴的这个描述。"],
    ],
  ),
];

function relation(
  source: string,
  target: string,
  type: RelationType,
  label: string,
  date: string,
  evidenceIds: string[] = [],
  knownDate = date,
): GraphEdge {
  return { source, target, type, label, date, knownDate, evidenceIds };
}
export const edges: GraphEdge[] = [
  relation(
    "self-core",
    "linyu",
    "confirmed",
    "成长核心归属于林屿的自述",
    "2025-01-01",
    ["linyu"],
  ),
  relation(
    "shared-core",
    "echo",
    "confirmed",
    "回声参与共同回顾",
    "2025-01-01",
    ["echo"],
  ),
  relation(
    "self-core",
    "shared-core",
    "shared",
    "个人变化与共同回顾相互连接",
    "2025-01-01",
    ["self-core", "shared-core"],
  ),
  relation("self-core", "success-v1", "confirmed", "早期成功观", "2025-01-18", [
    "success-v1",
  ]),
  relation(
    "self-core",
    "review",
    "confirmed",
    "落选后的自我复盘",
    "2025-03-08",
    ["review"],
  ),
  relation(
    "review",
    "ability",
    "semantic",
    "都涉及能力与外部评价",
    "2025-04-12",
  ),
  relation(
    "success-v1",
    "success-v2",
    "growth",
    "本人明确补充自主节奏",
    "2025-06-14",
    ["success-v2"],
  ),
  relation(
    "success-v2",
    "success-v3",
    "growth",
    "本人明确更新为持续选择",
    "2025-09-20",
    ["growth-evidence"],
  ),
  relation(
    "success-v3",
    "growth-evidence",
    "confirmed",
    "观点原始对话",
    "2025-09-20",
    ["growth-evidence"],
  ),
  relation("self-core", "success-v3", "confirmed", "当前成功观", "2025-09-20", [
    "growth-evidence",
  ]),
  relation(
    "self-core",
    "old-garden",
    "confirmed",
    "曾经表达的植物摄影愿望",
    "2025-02-10",
    ["old-garden"],
  ),
  relation(
    "self-core",
    "notebook",
    "confirmed",
    "开始写散步笔记",
    "2025-02-22",
    ["notebook"],
  ),
  relation(
    "notebook",
    "draft",
    "semantic",
    "写作练习与草稿观念相关",
    "2025-03-16",
  ),
  relation("notebook", "zine", "temporal", "创作记录的先后顺序", "2025-05-18", [
    "notebook",
    "zine",
  ]),
  relation("chen", "zine", "confirmed", "陈禾负责摄影", "2025-05-18", ["zine"]),
  relation(
    "zine",
    "night-bridge",
    "shared",
    "同一天完成小册子并在桥边散步",
    "2025-05-18",
    ["night-bridge"],
  ),
  relation(
    "project-choice",
    "bridge-choice",
    "growth",
    "林屿明确将选择与成功观联系",
    "2025-09-20",
    ["bridge-choice"],
  ),
  relation(
    "bridge-choice",
    "success-v3",
    "growth",
    "同一段自述解释当前观点",
    "2025-09-20",
    ["bridge-choice", "growth-evidence"],
  ),
  relation(
    "self-core",
    "project-choice",
    "confirmed",
    "本人拒绝加急项目",
    "2025-08-09",
    ["project-choice"],
  ),
  relation(
    "notebook",
    "deleted-note",
    "confirmed",
    "小册子暂定标题",
    "2025-04-20",
    ["deleted-note"],
  ),
  relation(
    "shared-core",
    "seaside",
    "shared",
    "共同回顾海边散步",
    "2025-03-02",
    ["sea-evidence"],
  ),
  relation(
    "shared-core",
    "rain-library",
    "shared",
    "共同回顾旧书店经历",
    "2025-04-26",
    ["book-evidence"],
  ),
  relation(
    "shared-core",
    "night-bridge",
    "shared",
    "共同回顾桥边夜谈",
    "2025-05-18",
    ["night-bridge"],
  ),
  relation(
    "shared-core",
    "mountain",
    "shared",
    "共同回顾登山经历",
    "2025-07-06",
    ["mountain"],
  ),
  relation(
    "seaside",
    "sea-evidence",
    "confirmed",
    "对应原始对话片段",
    "2025-03-02",
    ["sea-evidence"],
  ),
  relation(
    "rain-library",
    "book-evidence",
    "confirmed",
    "对应原始对话片段",
    "2025-04-26",
    ["book-evidence"],
  ),
  relation(
    "zine",
    "trip-link",
    "shared",
    "本人回指小册子的共同完成感",
    "2025-07-06",
    ["trip-link"],
  ),
  relation(
    "trip-link",
    "mountain",
    "shared",
    "本人将登山与小册子并置",
    "2025-07-06",
    ["trip-link"],
  ),
  relation(
    "mountain",
    "walk-rule",
    "confirmed",
    "散步后提出生活约定",
    "2025-07-06",
    ["walk-rule"],
  ),
  relation(
    "self-core",
    "sister",
    "confirmed",
    "林遥是林屿的姐姐",
    "2025-02-04",
    ["sister"],
  ),
  relation(
    "sister",
    "dinner",
    "shared",
    "与姐姐的家庭晚餐，三月补记",
    "2025-02-08",
    ["dinner"],
    "2025-03-12",
  ),
  relation(
    "shared-core",
    "dinner",
    "shared",
    "补记的共同回顾",
    "2025-02-08",
    ["dinner"],
    "2025-03-12",
  ),
  relation(
    "sister",
    "boundary",
    "confirmed",
    "林屿谈论姐姐的建议与决定权",
    "2025-06-01",
    ["boundary"],
  ),
  relation(
    "self-core",
    "boundary",
    "confirmed",
    "本人关于边界的观点",
    "2025-06-01",
    ["boundary"],
  ),
  relation(
    "always-yes",
    "refuse-friend",
    "conflict",
    "早期总会答应的概括出现具体反例",
    "2025-08-24",
    ["always-yes", "refuse-friend", "conflict-evidence"],
  ),
  relation(
    "always-yes",
    "conflict",
    "conflict",
    "保留早期概括与未决解释",
    "2025-08-24",
    ["conflict"],
  ),
  relation(
    "refuse-friend",
    "conflict",
    "conflict",
    "保留后续反例与未决解释",
    "2025-08-24",
    ["conflict"],
  ),
  relation(
    "conflict",
    "conflict-evidence",
    "confirmed",
    "本人要求保留未决状态",
    "2025-08-24",
    ["conflict-evidence"],
  ),
  relation(
    "seaside",
    "inference",
    "inferred",
    "多次散步描述引发猜测，尚未确认",
    "2025-07-12",
  ),
  relation(
    "mountain",
    "inference",
    "inferred",
    "散步与情绪平静可能相关",
    "2025-07-12",
  ),
  relation(
    "boundary",
    "quiet",
    "semantic",
    "都讨论关系中的个人空间",
    "2025-10-11",
  ),
  relation(
    "shared-core",
    "quiet",
    "confirmed",
    "共同讨论陪伴的描述",
    "2025-10-11",
    ["quiet"],
  ),
  relation(
    "notebook",
    "winter-plan",
    "temporal",
    "十二月明确重读二月笔记",
    "2025-12-06",
    ["winter-plan"],
  ),
  relation(
    "shared-core",
    "winter-plan",
    "shared",
    "共同回顾冬天河岸",
    "2025-12-06",
    ["winter-plan"],
  ),
];

/** Month-end snapshots include all memories dated within the selected month. */
export const timelineDates = Array.from(
  { length: 12 },
  (_, month) =>
    `2025-${String(month + 1).padStart(2, "0")}-${new Date(Date.UTC(2025, month + 1, 0)).getUTCDate()}`,
);
