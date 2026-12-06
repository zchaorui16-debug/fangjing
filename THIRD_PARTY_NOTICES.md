# 第三方依赖与分发边界

本目录没有打包node_modules、模型权重、Node可执行文件、手机APK或通信二进制。精确版本由package-lock.json锁定；安装后仍应保留各包原许可证与版权通知。

| 依赖 | 已安装版本 | 元数据许可 | 获取/分发 |
| --- | --- | --- | --- |
| @huggingface/transformers | 3.8.1 | Apache-2.0 | npm安装，不打包node_modules |
| js-tiktoken | 1.0.21 | MIT | npm安装，不打包node_modules |
| lucide-react | 0.468.0 | ISC | npm安装，不打包node_modules |
| react | 19.2.0 | MIT | npm安装，不打包node_modules |
| react-dom | 19.2.0 | MIT | npm安装，不打包node_modules |
| three | 0.181.1 | MIT | npm安装，不打包node_modules |
| @types/node | 24.19.2 | MIT | npm安装，不打包node_modules |
| @types/react | 19.2.2 | MIT | npm安装，不打包node_modules |
| @types/react-dom | 19.2.2 | MIT | npm安装，不打包node_modules |
| @types/three | 0.181.0 | MIT | npm安装，不打包node_modules |
| typescript | 5.9.3 | Apache-2.0 | npm安装，不打包node_modules |
| vite | 7.2.2 | MIT | npm安装，不打包node_modules |

完整已安装依赖清单见docs/DEPENDENCY_LICENSES.json。先前核心的86个包均有license元数据，但这不等于逐个二进制再分发条件均已解决；这些包不作为仓库源文件再分发，若未来打包应用或Release二进制必须重新审计每个实际分发文件、原LICENSE及NOTICE。

## 不能忽略的间接原生依赖

@huggingface/transformers通过sharp带入@img/sharp-win32-x64 0.34.5；其元数据为**Apache-2.0 AND LGPL-3.0-or-later**，安装包包含libvips DLL及sharp原生模块。不是所有依赖都为MIT。当前仓库不分发这些文件，不能据此直接批准以后发布含依赖的EXE、Docker镜像或node_modules压缩包。

该包顶层LICENSE读到Apache-2.0文本，不能替代对libvips及其所含库的完整许可/源码与通知义务核查。若以后分发原生包，需单独核查LGPL及各组件条件；本次只放行不含二进制的源代码候选。其他实际声明包括BSD-3-Clause、ISC、BlueOak-1.0.0及MIT OR CC0-1.0。依赖由使用者依锁文件独立获取，原通知需保留。参考[sharp安装说明](https://sharp.pixelplumbing.com/install/)。

本机86个安装条目的进一步检查中，有9个条目未在包顶层发现标准命名的LICENSE/COPYING/NOTICE：esbuild和Rollup的Windows平台包、guid-typescript、js-tiktoken及onnxruntime相关包（含两个版本的onnxruntime-common）。这不等于它们没有上游许可，但说明仅靠顶层文件检查不够；需分发这些包时继续核对嵌套通知及官方对应版本许可。本次没有复制这些包到Git暂存内容，不把这项未完成检查描述为二进制分发已获完全放行。

## 可选/未分发组件

- DSH：私人运行使用@deepseek-ai/dsh 0.2.1-rc.2，已核安装包LICENSE为MIT、版权DeepSeek。公开核心未安装或分发DSH；自定义角色插件和状态模块的分发授权尚未确认，不带入。不能把上游MIT自动扩展到所有私人修改。
- 原qq-bridge页面及纯辅助模块：已查原QQ包MIT，版权Derpyu520及QSH贡献者。私人独立运行副本保留原通知；本公开核心没有复制这些文件，不将未知来源扩展一并授权。
- BGE：BAAI/bge-small-zh-v1.5模型卡MIT已核实；当前Xenova ONNX转换仓未从可读模型卡单独核实许可，不据原模型自动推定完整权利。权重不随包提供，需使用者先核对转换仓授权再明确自行获取并保留通知。https://huggingface.co/BAAI/bge-small-zh-v1.5 和 https://huggingface.co/Xenova/bge-small-zh-v1.5 。模型许可不能证明记忆质量已通过。
- Cloudflared：上游Apache-2.0，本目录不含可执行文件、不启动公网隧道。需公网部署者自行合法安装和设计认证。https://github.com/cloudflare/cloudflared 。
- SnowLuma/OneBot：没有复制、打包、安装或启动；不依赖它们。尤其不把可能含专有许可的SnowLuma原生组件随仓库分发。
- SQLite：通过Node内置node:sqlite使用。Node发行包及所含SQLite依其自身通知，当前目录不分发Node或SQLite二进制。

项目自有LICENSE已由所有者确认MIT，见LICENSE及LICENSE_STATUS.md。以上是按实际包元数据及上游原文核查的工程清单，不是所有未来分发形式的法律保证。

## Alpha模块补充

本alpha复用qq-bridge原MIT角色/预设helper与console页面，完整原声明在persona/shared/QQ_BRIDGE_LICENSE；管理服务和接线按本项目MIT分发。未分发旧自定义角色插件、readiness及抽取状态卡。DSH通过integrations/dsh锁文件外部安装，不复制整个上游源码。

新增Fastify、@fastify/static、js-yaml、sharp及手机React/Vite等按各自包许可独立安装；模型/原生包/编译器/签名和APK不分发。未确认依赖二进制的完整再分发义务，不发布打包安装器或镜像。

最终alpha登记793个安装条目（根包、DSH和网页各自作用域，存在重复）；均有许可声明。DSH 0.2.1-rc.2通过npm独立获取，不作为仓库vendored代码分发。只有persona/shared中的原MIT页面/helper作为源文件分发并保留其完整原许可。
