> Alpha补充：默认完整模式入口已改为scripts/framework.mjs，使用6280/6281/6283与6181；旧6180/6181说明仅适用于dev:core。新DSH/手机/人格教程优先参见README。

# 外部系统API

默认后端http://127.0.0.1:6180，仅限本机合成演示。请求头`Authorization: Bearer mock-admin-local`是公开Mock身份，绝不是生产认证。真实接入要替换IdentityAdapter并校验owner与subject范围；手机端不保存模型Key，不直接操作SQLite。

| 方法/路径 | 作用 |
| --- | --- |
| GET /api/chat/v1/health | 演示聊天健康 |
| GET /api/chat/v1/models | 当前适配器，默认Mock |
| POST /api/chat/v1/sessions | body:{id:"demo-session"} |
| POST /api/chat/v1/sessions/demo-session/messages | body:{id:"unique-message-id",content:"合成消息"} |
| GET /api/chat/v1/messages/unique-message-id | queued/running/completed/failed等状态 |
| GET /api/chat/v1/messages/unique-message-id/events | 完成后缓冲SSE，不是逐Token流式保证 |
| POST /api/chat/v1/messages/unique-message-id/cancel | 取消自有任务 |
| GET /api/chat/v1/sessions/demo-session/history | 权限和隐私过滤后的历史 |
| POST /api/messages | EvidenceInput原始证据，稳定ID去重 |
| PATCH /api/messages/{id} | 按现有patch/reason契约纠错 |
| DELETE /api/messages/{id} | 软删除及依赖重评 |
| GET /api/search?query=... | 结构化记忆检索 |
| POST /api/retrieve | JSON检索条件、limit和tokenBudget |
| GET /api/graph | 图谱及revision |
| GET /api/growth | 成长版本及冻结核心边界 |

原始输入最小例子：

```json
{"id":"example-1","sessionId":"demo","sender":"示例用户","subjectId":"user:linyu","role":"user","content":"合成示例：我喜欢清晨散步。","eventAt":"2025-01-02T10:00:00.000Z","recordedAt":"2025-01-02T10:00:00.000Z","source":"mock:explicit-example","scope":"test-private","isTest":true}
```

scope/isTest/test:目前是隔离技术契约，本目录只给合成数据。不要移除路径/权限守卫强接任意真实数据库。原始接口的字段、错误及权限实现以engine/http.ts、types.ts和v1-api.ts为准。API异常时依据不足应明确返回，不自动重复发出付费生成。

## 完整模式的后端凭据

6281的身份令牌由openMobileFusion生成并以service.memoryToken返回，默认只留在启动进程内，由本机6181代理附加；不写入手机或网页。外部项目可直接复用MemoryEngine或用createApi配置自己的IdentityAdapter。示例核心6180的mock-admin-local绝不是正式部署凭据。手机6280使用自己的设备登录/配对令牌，控制台6283使用独立管理令牌，不能混用。
