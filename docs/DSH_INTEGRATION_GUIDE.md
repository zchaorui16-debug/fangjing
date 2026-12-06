# 从零手动融合自己的DSH

这20步描述实际SDK适配路径。不是所有DSH服务地址都能直接填写接入；未支持的远程Web协议明确保留为未完成。

## 1. DSH与本项目职责

DSH是模型/agent会话运行框架；记忆星图负责证据、检索、版本与可视化。本alpha是SDK组合模式，不是假定存在某个远程REST接口。

## 2. 安装已验证版本

在项目目录执行npm ci --prefix integrations/dsh --ignore-scripts。已验证@deepseek-ai/dsh 0.2.1-rc.2及锁文件所列插件组合；其他版本未验证。源码不包含上游node_modules。

## 3. 配置自己的模型

默认createRuntime使用Mock。要真实模型，复用engine/unified-model.ts的DeepSeekTransport并提供approved、capacity、count、费率、maxCalls、budgetNano、持久ledger.save和后端Key回调。不能把模型Key放到网页或手机。

## 4. 确认DSH本身

node integrations/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js --help可以检查已安装CLI。官方Web运行示例语法是dsh --profile web --port 8080，但前提是用户已初始化该profile并自行授权模型；不要假定SDK安装会替你完成Web登录。

## 5. 区分三种地址

手机网站是你的HTTPS网关，模型地址是供应商API，DSH Web地址是另一个运行实例。SDK组合模式没有必填DSH HTTP地址；不能把DeepSeek网址填成手机服务器。已有DSH Web的具体Cookie/远程协议不在此alpha支持范围。

## 6. 启动记忆星图连接

执行npm run dev。scripts/framework.mjs创建独立DSH_HOME=dev-data/framework/dsh-home、6280网关、6281记忆API、6283控制台和6181星图，不碰其他项目。

## 7. 适配器实际入口

integrations/dsh/runtime.mjs的createRuntime注册dsh-session、dsh-system-prompt、dsh-tools、dsh-agent及loop；GuardedAdapter是模型传输接入点。旧自定义插件未分发，不能照旧QQ插件名称自动加载。

## 8. 创建自己的角色

在6283控制台登录后创建角色，例如MyCharacter。新建时由用户显式输入内容；安装不自动创建示例或加载私人角色。

## 9. 编写核心人格

用自己有权使用的身份、价值边界和表达规则。控制台PersonaManagement.publish把所选正文按模式发布到runtime/roles/selected.md；当前选中的核心受只读保护，不由聊天修改。

## 10. 行为预设与模式

控制台/api/presets列出预设，/api/preset/sim-prompt读取/保存对应内容。模式reserved/reserved2按原角色section规则选择正文，chat使用一代预设槽；它们不自动授予QQ或工具权限。

## 11. 控制台实际生效

保存行为后调用控制台应用/重启配置操作，对应POST /api/instance/restart，它只重置该组合的会话与预设快照。GET /api/persona/inspect查看实际核心、行为、coreCopies及savedMatchesApplied。

## 12. 聊天前自动检索

runtime.adapter(memory).generate用当前文字调用retrieveEvidence，再用evidenceCatalog39构建有限证据包；JSON标记不可信引用。当前最多5条，删除/权限/版本过滤；不是所有历史都发送。

## 13. 聊天后保存

integration/mobile/gateway/chat.mjs通过enqueueUser、enqueueAssistant和afterCommit进入mobile-memory持久spool，再调用原引擎保存。稳定clientMessageId防止重复。模型失败保留输入，不自动重试收费。

## 14. 连接星图

6181代理指向6281，并在后端附加本次随机记忆管理凭据；浏览器不保存模型Key。星图读取同一archive/memory.sqlite，不复制两套事实库。

## 15. 避免重复记忆

本组合不加载旧长期记忆写入/成长插件。接入自建DSH时只选一方负责长期写入；近期会话由DSH维护，记忆包只加一次，旧摘要不能当独立证据。

## 16. 成长与核心

GET /api/growth给出有效版本；核心与非核心候选分开。成长来源/版本/回滚是工程基础，不代表普通交流能可靠成熟。AI表达不能证明现实事件。

## 17. 检查模型请求

在合成环境使用runtime.captures或GET /api/persona/inspect查看实际装配；不要把captures及真实模型日志公开。例子测试见tests/framework.test.mjs，实际DSH loop使用Mock传输。

## 18. 验收融合

运行npm test和npm run test:framework。检查空人格、显式创建、只注入一次、手机消息202到completed以及至少两条原文入库。再用自己的隔离模型环境分预算体验，不把Mock当真人体验。

## 19. 错误与不兼容

ERR_MODULE_NOT_FOUND先检查DSH独立安装；401是设备/管理凭据错误；403先查origin/CSRF；版本变更先在新档案检查systemPrompt接口。不要清空真实数据库来“修复”。

## 20. 更新和回滚

锁定依赖，在新分支/隔离档案测试后更新；只回滚代码或指定版本，不覆盖更新后的历史/账本。若要连接已有远程DSH Web，需要用户提供其已验证协议实现；本alpha不虚构send-message API。

## 最小编程入口（离线Mock）

```js
// 在项目根目录运行，先安装integrations/dsh依赖。
import { PersonaManagement } from './persona/management.mjs';
import { createRuntime } from './integrations/dsh/runtime.mjs';
const manager = new PersonaManagement('dev-data/my-instance');
const runtime = await createRuntime(manager); // 默认Mock，不读取模型Key
// 需要网关和记忆时参照scripts/framework.mjs的openMobileFusion组合。
await runtime.close();
```

已有外部聊天运行中枢不必采用此窗口：聊天前通过MemoryEngine.retrieveEvidence取得原文包，聊天后使用稳定ID调用ingest/HTTP消息接口。具体字段见API；不要自行把证据包当system规则。对已有DSH Web仅提供这种解耦接入契约，不宣称已经完成其远程协议联调。

## 已有DSH Web的原协议源码（高级、非默认）

另附原有DshWebTransport和DshAdapter在integrations/dsh/web，保留DSH 0.2.1-rc.2封包、会话及请求幂等实现。这不是猜测的REST send-message接口。当前alpha未对一个新的外部Web服务执行完整实测，因此默认仍用上面已验证的SDK组合；不能承诺所有DSH Web版本可用。

```js
import { DshAdapter } from '../integrations/dsh/web/dsh.mjs';
import { resolve } from 'node:path';
const adapter = new DshAdapter({
  baseUrl: 'http://127.0.0.1:16280', // 你单独配置并验证的Web实例，不是手机地址
  launchToken: () => yourBackendCredentialProvider(), // 用户自己实现，不放前端
  storagePath: resolve('dev-data/my-web/receipts.sqlite'),
  cwd: resolve('dev-data/my-web/work'),
  agentPreset: 'my-character' // 必须在自己的DSH中真实存在
});
```

yourBackendCredentialProvider是使用者的后端回调，不是内置函数。Web运行者须自行保证该profile的人格注入、模型费用守卫和工具权限；这个客户端不替远程服务控制收费。若要用本控制台动态管理远程人物，需要自己的合法profile适配器读取发布文件，未知自定义插件不随库分发。普通用户优先使用已验收的本地SDK模式。
