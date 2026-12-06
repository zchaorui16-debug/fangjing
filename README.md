# Memory Star Map / 记忆星图

v0.1.0-alpha：面向AI人格与Agent的长期记忆、上下文工程、人格运行、跨设备聊天及3D记忆可视化实验框架。

**默认免费Mock，首次人格和行为预设为空。没有模型Key、真实聊天、个人网址或固定生产密码。语言记忆质量、可靠自主成长和自动压缩没有全面验收。**

优先阅读：[手动融合自己的DSH（20步）](docs/DSH_INTEGRATION_GUIDE.md) · [手机与电脑连接](docs/MOBILE_DESKTOP_GUIDE.md) · [快速开始](docs/QUICK_START.md) · [人格管理](docs/PERSONA_GUIDE.md)。

![合成档案真实星图截图](docs/images/mock-star-map.png)

## 解决什么问题

保存不能被摘要覆盖的原始证据；以版本、来源、权限组织候选记忆和历史检索；把有限历史交给模型，而不是把所有聊天塞进上下文。3D帮助查看结构，不证明语义推断正确。

## 安装与启动

Node.js 24+、npm、WebGL浏览器。先获取源码：

```sh
git clone https://github.com/zchaorui16-debug/fangjing.git memory-star-map
cd memory-star-map
```

首次安装：

```sh
npm ci --ignore-scripts
npm ci --prefix integrations/dsh --ignore-scripts
npm ci --prefix clients/web --ignore-scripts
npm run build:web
npm run dev
```

打开 http://127.0.0.1:6280 （网页聊天）、http://127.0.0.1:6283 （人格控制台）、http://127.0.0.1:6181 （记忆星图）。所有服务只监听回环。控制台首次为空：新建自己的角色，再选择应用。新生成的本机配对和管理凭据分别在dev-data/framework/archive/pairing-token与dev-data/framework/console-token，不是模型Key，不要上传。

Windows可双击desktop/start.cmd，Ctrl+C停止本次服务。独立核心演示可用npm run dev:core，使用6180/6181，不应与完整模式占用同一星图端口。

## 架构与模块

```mermaid
flowchart LR
 A[Android / Web客户端] --> G[设备认证网关]
 G --> D[独立DSH核心 / Mock传输]
 P[人格控制台] --> D
 D <--> M[证据与长期记忆]
 M --> V[React Three.js星图]
 D --> T[显式配置的模型适配器]
```

engine：SQLite、FTS5、BGE可选适配、RRF、证据/版本/删除、ContextManager和双核心成长基础。persona：可合法复用的角色/模式/行为/备份管理与原MIT页面。integrations/dsh：官方DSH外部安装及已测试SDK组合；integration/mobile：原网关认证、会话、幂等和附件代码。clients/web与clients/mobile：实际使用客户端的通用化源码。src：既有3D，不重做美术。

DSH没有整个复制入仓库。旧自定义角色插件和抽取状态卡的公开权利未确认，未分发；现有适配使用DSH公开systemPrompt接口，旧状态卡显示未分发，而不是假数据。旧QQ发送/群管理等页面历史入口不属于本alpha支持范围。详见[范围](docs/RELEASE_SCOPE.md)。

## 模型、人格与隐私

真实模型必须显式配置并授权；只填.env不会自动收费。DeepSeekTransport要求持久且排他的费用账本、批准金额/次数、当前费率和目标Token校准；未校准估算不能保证绝对费用上限。参见[开发与费用边界](docs/DEVELOPMENT.md)。

原文、结构化候选、AI观点和现实事实分开；相似不是因果。隐藏、禁止召回、软删除和永久受控清理不同，不能保证清除系统外备份。数据在dev-data下，不上传Key、认证、数据库或日志。

图片上传/归一化与图片理解不是同一能力；默认DSH文本路径尚不支持图像理解。音频解码/转录需用户独立配置工具，未默认安装。固定核心不可由普通聊天更改；成长候选/版本/回滚有基础实现，可靠自然成熟没有通过全面验收。

## 文档与验证

[用户指南](docs/USER_GUIDE.md) · [记忆指南](docs/MEMORY_GUIDE.md) · [API](docs/API.md) · [架构](docs/ARCHITECTURE.md) · [源码14章](docs/PROJECT_WALKTHROUGH.md) · [测试](docs/TESTING.md) · [部署](docs/DEPLOYMENT.md) · [排错](docs/TROUBLESHOOTING.md) · [隐私](docs/PRIVACY.md) · [发布清单](docs/RELEASE_CHECKLIST.md) · [GitHub维护](docs/GITHUB_PUBLISH_GUIDE.md)。

已运行的工程测试不代表真实模型效果；手机源码构建与实体手机安装分别报告。[English](README_EN.md)。

MIT，Copyright 2026 zchaorui16-debug。保留[第三方通知](THIRD_PARTY_NOTICES.md)；模型权重、依赖二进制和授权不明扩展不随包分发。欢迎合成最小复现和可审计PR，见CONTRIBUTING与SECURITY。
