> Alpha补充：默认完整模式入口已改为scripts/framework.mjs，使用6280/6281/6283与6181；旧6180/6181说明仅适用于dev:core。新DSH/手机/人格教程优先参见README。

# 架构与职责

现有目录保持稳定，没有为形式将文件大规模重命名。

| 职责 | 实际源码 |
| --- | --- |
| 原始证据/版本/事务 | engine/store.ts、types.ts |
| 结构化提取与候选 | extract.ts、semantic.ts、understanding-v37.ts |
| 原文召回 | original-index.ts、pretrained.ts、retrieval-policy.ts |
| 上下文预算/摘要 | context.ts、context-contract.ts |
| 成长与版本 | growth.ts、state-v39.ts |
| API与演示聊天 | http.ts、v1-api.ts、unified-runtime.ts、unified-server.ts |
| 可视化 | src/Scene.tsx、cosmos.ts、layout.ts、main.tsx |

```mermaid
sequenceDiagram
 participant U as 演示用户
 participant H as Unified HTTP
 participant C as ContextManager
 participant E as MemoryEngine
 participant M as Mock
 U->>H: 稳定消息ID
 H->>E: 保存原始输入
 H->>C: 组织人格、近期层与证据
 C->>E: 相关原文/当前版本
 C->>M: 有界上下文
 M-->>C: 标明模拟的回复
 C->>E: 保存实际输出/整理任务
 H-->>U: 消息状态与结果
 U->>E: 星图读取revision
```

公开目录不包含私人DSH运行目录。通用模型接口ChatTransport可以替换；外部聊天端只依赖API，不直接访问SQLite。所有默认服务回环监听，公开Mock身份不适合公网部署。
