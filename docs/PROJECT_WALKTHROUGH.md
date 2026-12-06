> Alpha补充：默认完整模式入口已改为scripts/framework.mjs，使用6280/6281/6283与6181；旧6180/6181说明仅适用于dev:core。新DSH/手机/人格教程优先参见README。

# 项目源码理解教程：从证据到Agent工程

本教程前面的通用记忆算法示例对应dev:core；完整SDK启动路径参见第10章和DSH_INTEGRATION_GUIDE。完整调用链是clients/web → integration/mobile/gateway/chat.mjs → integrations/dsh/runtime.mjs → 原始证据与星图。所有练习只在合成数据或随机测试库运行；不要求私人角色、旧系统或模型费用。不要把私人DSH的功能描述成公开目录已自带。

## 第1章：项目为什么存在

把“记得”拆成可审计的证据、结构和上下文问题，3D只是访问入口。一个系统可能能画星图，却没有证据支持回答，两者必须分别评价。

实际源码：engine/types.ts；engine/service.ts；src/main.tsx。

关键函数/职责：EvidenceInput、MemoryRecord、MemoryEngine.graph。

调用链：`输入原文 → 保存证据 → 候选与关系 → 图谱/检索`。

例子：合成用户说“我喜欢清晨散步”，这证明他说过，不自动证明永久偏好。

能力边界：原文/图谱已实现；开放式真实记忆质量不是默认保证。

独立练习：画出证据、候选和图形三层；写下哪些结论需要再次确认。

## 第2章：手机发出消息后发生什么

公开目录用现有电脑Mock窗口展示同类后端流程，不带私人APK。外部手机只调用标准HTTP，不碰SQLite和模型Key。稳定消息ID解决网络重连重复提交，但重试不能默默产生第二次收费。

实际源码：src/ContextPanel.tsx；engine/unified-server.ts；engine/unified-runtime.ts。

关键函数/职责：send、unifiedServer、UnifiedRuntime.submit/schedule/read。

调用链：`UI提交ID → 202接受 → 状态轮询 → 后台处理 → 实际结果`。

例子：向同一会话提交同一个id两次，第二次应读取原任务；不同内容复用ID应冲突。

能力边界：Mock消息闭环已接；真实移动公网认证、取消和模型体验需单独验证。

独立练习：用docs/API中的接口发送两次相同ID，观察状态和原文数量。

## 第3章：DeepSeek如何接收人格和记忆

ChatTransport只接收整理后的role/content，不直接让模型扫描数据库。固定人格、已过滤近期、有限原文证据和当前消息各有职责；历史引用不是系统指令。

实际源码：engine/unified-model.ts；engine/unified-runtime.ts。

关键函数/职责：ChatTransport.complete、DeepSeekTransport.complete、loadIndependentPersona。

调用链：`ContextManager → 有限消息数组 → 适配器 → usage/实际文本`。

例子：将fake dispatch记录下来的消息数组分类，核对人格有没有重复出现。

能力边界：DeepSeek适配器代码存在；默认启动器始终Mock，没有自动收费开关。

独立练习：阅读预算预留到dispatch之间的检查，找出密钥回调何时才被调用。

## 第4章：SQLite怎样保存证据

messages保存当前有效原文，message_versions保留版本，records保存派生对象，FTS表提供检索。事务确保输入与状态一起成功或回滚，摘要不覆盖原文。

实际源码：engine/store.ts；engine/history.ts。

关键函数/职责：EvidenceStore.ingest/revise/transaction、historicalMessages。

调用链：`EvidenceInput → 校验路径/角色/时间 → messages + versions → 索引`。

例子：同一消息更正“周四”为“周五”，原版本还在；事件发生日和纠正认知日不同。

能力边界：幂等/版本已实现；isTest/test-private仍是隔离技术契约，不应直接移除守卫上线。

独立练习：运行store.test.ts，在随机测试库查看PRAGMA table_info而不改真实数据库。

## 第5章：FTS5、BGE与RRF

词法适合明确词语，向量用于语义候选，RRF融合名次。它们负责找候选，不负责把候选证明为答案。无证据时允许空结果。

实际源码：engine/original-index.ts；engine/pretrained.ts；engine/retrieval-policy.ts；engine/semantic.ts。

关键函数/职责：originalTerms、PretrainedRetriever.initialize、recallEvidence、semanticScores。

调用链：`问题 → 授权原文集合 → FTS/可选BGE → 融合 → 有效版本过滤`。

例子：问“那次改到哪里”只有相似主题不够；还需正确人物、事件和修订。

能力边界：BGE代码可选缓存加载；公开默认没有权重。semanticScores概念辅助不是预训练BGE。

独立练习：先做词法查询，再记录无模型缓存时backend状态；不要把fallback写成语义模型已运行。

## 第6章：上下文如何选择和限额

模型容量是所有层加输出预留的总和。固定层不能因普通历史变长被挤掉。压缩不是删除；失败时不能抹原文或不断压缩已压缩摘要制造漂移。

实际源码：engine/context.ts；engine/context-contract.ts；engine/unified-runtime.ts；engine/unified-model.ts。

关键函数/职责：ContextManager.createSession/submit、ModelProfile、conservativeCounter。

调用链：`容量 → 固定/近期/摘要/长期/工具预算 → 组装 → 输出和安全余量`。

例子：4096容量不能把4096全用来放历史，还要扣回复和安全空间。

能力边界：ContextManager有实际测试；示例计数是估计，私人手机路径与公开路径接线不能混为一谈。

独立练习：调小隔离测试profile容量，观察警告与超限拒绝，不要改核心人格来凑预算。

## 第7章：证据、跨度、纠错与删除

sourceSpanId是本轮允许引用的原文位置，和messageId/claimId不是一套ID。引用存在还不证明语义支持；版本、权限、删除和否定范围都要校验。

实际源码：engine/evidence-v39.ts；engine/evidence-verifier.ts；engine/privacy.ts。

关键函数/职责：evidenceCatalog39、allowedSource39、PrivacyController.excludedIds。

调用链：`候选原文 → 当前版本/授权过滤 → span目录 → 引用复核`。

例子：旧原文只说买过卡，不能用这个引用回答价格。源被删除后旧span不能通过。

能力边界：跨度/版本边界已实现；自动语义充分性仍有局限，不能只看ID有效就断言事实。

独立练习：运行evidence-verifier及privacy测试，比较hidden和no-recall的不同结果。

## 第8章：成长与共同经历

角色观点历史、用户事实、线上共同讨论和现实共同参与不同。AI说过一件事，只能证明表达过，不能独立证明现实发生。重复摘要不能增加证据份数。

实际源码：engine/growth.ts；engine/state-v39.ts；engine/service.ts。

关键函数/职责：reconcileGrowth、rollbackGrowth、resolveProperties39。

调用链：`原文 → 非核心候选 → 独立来源验证 → 版本 → 撤回/回滚`。

例子：用户独自旅行后告诉角色，是共同讨论，不是AI也去过旅行。

能力边界：双核心、版本和保护已实现；可靠自然成熟未验收，候选不伪装成熟。

独立练习：在合成库重复同一来源多次，确认不能因此产生更高成长可信度。

## 第9章：节点如何映射到空间

稳定ID和主题中心决定相对位置，重要性影响大小，关系类型控制线条。颜色相近与空间靠近都不是因果证明，不能为好看造关联。

实际源码：src/Scene.tsx；src/layout.ts；src/graph.ts；src/cosmos.ts；engine/service.ts。

关键函数/职责：Scene、getGalaxyLayout、getSnapshot、createCosmos、MemoryEngine.graph。

调用链：`记忆/证据/关系 → GraphNode/GraphEdge → 稳定坐标 → Three.js`。

例子：新增一个同主题合成节点，应靠近主题区域，已有核心不随机翻新。

能力边界：既有3D视觉保留；超大档案性能和所有桌面GPU尚无普遍保证。

独立练习：切换视角与时间，再回总览，记录哪些坐标依赖ID而非Math.random。

## 第10章：控制台与DSH如何协作

人格管理与QQ通信不同。合法MIT页面和helper已保留，默认空状态；SDK运行时只注入用户所选角色一次。

实际源码：persona/management.mjs；persona/shared/role-card.js；integrations/dsh/runtime.mjs；scripts/framework.mjs。

关键函数：PersonaManagement.publish生成当前小节；restart应用行为快照；createRuntime注册DSH systemPrompt section；inspectPersona核对实际注入。

调用链：认证管理操作 → 角色/模式/行为保存 → 发布selected.md → DSH装配 → 显式模型传输。

例子：用户主动创建Synthetic角色并选择，coreCopies应为1；保存行为后检查savedMatchesApplied。普通聊天不能访问管理接口。

已实现：原有管理和SDK接线。未交付：旧自定义readiness插件、抽取状态卡和任意远程DSH Web协议，不能把501的旧QQ页面当可用功能。

练习：在空白隔离档案创建角色，检查实际SYSTEM，再备份和恢复一项行为预设。

## 第11章：Harness、Loop和工具

Harness管理会话、工具和运行边界；Loop组织一次次模型/工具步骤。不是每个聊天项目都要重新实现一整套Harness，也不能继承旧框架所有文件/命令权限。

实际源码：engine/unified-runtime.ts；engine/unified-model.ts；engine/context.ts。

关键函数/职责：UnifiedRuntime.schedule、ChatTransport、ContextManager。

调用链：`输入任务 → 上下文 → 模型 → 可选受限工具 → 交付状态`。

例子：普通问候不需要额外验证模型；没有注册的工具不能在回复中假装已经执行。

能力边界：本目录有现有聊天调度，不包含真实工具审批执行面；私人DSH能力边界另见许可说明。

独立练习：画一轮无工具与一轮有工具的区别，标注哪个步骤可能产生费用。

## 第12章：测试和Benchmark怎么看

程序正确性、语言提取质量、检索质量和最终回答体验是不同指标。单元测试全绿不能代替真人体验；暴露过答案的数据集不再是盲测。

实际源码：engine/*.test.ts；docs/TESTING.md。

关键函数/职责：node:test、独立fixtures、fake dispatch。

调用链：`冻结样本 → 预注册指标 → 执行 → 全部分母/失败分析`。

例子：只有一个正确条目的问题不能要求固定五槽P@5≥0.9；应同时报告实际返回精确率。

能力边界：本目录只报告实际执行的公开测试，不复制私人模型账单或历史成绩。

独立练习：给一个无证据问题写测试，确认空结果比编造答案更正确。

## 第13章：如何改模块和定位故障

先定位实际调用路径，读相关依赖，最小修改，再运行对应测试。不要看文件名带legacy就删除，也不要为修UI去改消息和费用数据。

实际源码：engine/unified-dev.ts；engine/unified-server.ts；src/engine-client.ts；vite.config.ts。

关键函数/职责：启动子进程、api、路由错误、revision刷新。

调用链：`页面症状 → HTTP状态 → 实际服务 → 数据/源版本 → 回归`。

例子：页面空框可能是默认选错预设，不一定是人格文件丢失；401和服务离线也不同。

能力边界：故障恢复和部分队列已有实现；网络服务可用性、费用未决仍需明确处理。

独立练习：故意用错误Mock凭据请求隔离API，记录401，恢复后不删数据库。

## 第14章：架构优缺点与下一步

优点是原文优先、稳定契约和可追溯版本；代价是多层状态需一致失效，规则/小模型不能可靠覆盖所有中文表达。空间美术和事实正确性要分别验收。

实际源码：engine/service.ts；engine/privacy.ts；engine/context.ts；docs/ARCHITECTURE.md。

关键函数/职责：revision/证据版本、候选、预算与回滚。

调用链：`新证据/纠错 → 依赖失效 → 有界召回 → 审计`。

例子：一次历史迁移应先只读统计、试库去重和隐私检查，再明确批准写入，不整库覆盖。

能力边界：先提高真实质量和删除一致性，再考虑更多工具；不能以框架数量证明系统更好。

独立练习：向他人用五分钟解释这个项目，再列出三项已实现和三项明确未完成的能力。
