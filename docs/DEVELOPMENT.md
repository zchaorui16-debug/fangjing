> Alpha补充：默认完整模式入口已改为scripts/framework.mjs，使用6280/6281/6283与6181；旧6180/6181说明仅适用于dev:core。新DSH/手机/人格教程优先参见README。

# 开发环境和真实模型注入

安装后`npm run dev`启动已有UnifiedRuntime与Vite，改src观察图形；改engine运行对应测试。`npm test`是所选独立可复现的核心回归，不引用私人评测报告。新增源码应说明输入契约、证据依赖、失败和回滚。

模型接口在engine/unified-model.ts：ChatTransport.complete接收role/content数组、输出预留和AbortSignal，返回实际交付文本及usage。DeepSeekTransport需要config、持久ledger、dispatch三个参数；默认Mock不接收外部Key，不运行真实调用。

真实适配配置必须明确：model、key回调、capacity、count、approved、maxCalls、budgetNano、输入/输出单Token费率和timeoutMs。ledger必须持久化calls/spentNano/pending及save事务；不能用演示内存变量承诺长期费用上限。新消息失败占尝试次数；结果不明保留pending，禁止自动重试或换ID清账。count必须采用目标Tokenizer或经校准的安全估计，不把字节当Token。

接入步骤：先给依赖注入fake dispatch运行预算边界测试；在独立开发服务中构造DeepSeekTransport并传入new UnifiedRuntime(path,{personaPath,transport})；核对官方价格及使用范围；最后由所有者单独批准实际预算后才调用。`.env.example`不自动启用任何这些步骤，当前公开启动器没有生产付费一键开关。

API路由默认paidEnabled=false对应演示启动器；开发者改为真实适配时需要同时正确更新状态接口，不能保留误导标记。不要向公开Issue上传原始请求、凭据、WAL、截图或真实账单。

BGE路径cache-only，只有明确调用initialize({allowDownload:true})才允许下载；本目录未分发权重。自定义模型与可选Cross-Encoder都需实测质量/延迟/许可，不因名字或分值直接进入事实层。

## 收费与Token边界：启用前必须确认

DeepSeekTransport的限额依赖调用者提供的count和费率。它在请求前增加calls、预留估算费用并保存pending；没有自动重试。HTTP失败、超时、取消、流中断、usage缺失或超预留时保留未决状态。应由所有者核对后处理，不能清空账本、换budgetId或重发请求绕过。

**未校准计数器不能保证绝对费用上限。** 如果真实输入Token比count返回值多，程序是在请求后读取usage才发现超预留；此前供应商可能已计费。这个检测能阻止继续调用，不能追回已经发生的费用。默认conservativeCounter明确是按Unicode码点估计，既不是UTF-8字节计数，也不是DeepSeek精确Tokenizer。ContextManager使用的估算与真实传输计数还需要分别校准。

校准应覆盖完整role/content装配、中文、英文、emoji、长引用和消息包装开销；以目标模型官方计数或已批准请求的usage比较误差。校准未完成时默认保持Mock；不可用另一模型的Tokenizer或调小计数来宣称容量/费用已获严格保证。本轮没有收费校准结果。

公开适配器不自带私人部署的DPAPI配置界面、进程锁或账本存储实现。调用者必须提供原子且持久的ledger.save、独立账本锁和崩溃恢复；多个进程不能各自读取旧账本后同时扣同一预算。不要用测试内存ledger作日常费用承诺。

密钥通过后端key回调提供，不进入浏览器、响应、数据库或请求日志。.env示例不触发读取或收费；模型服务URL固定为官方HTTPS，重定向关闭。真实模型启用之前，需要所有者另行确认数据传输、当前费率、金额/次数、输出预留和未决费用处理。当前代码的流式支持也不代表演示HTTP已经逐Token交付，见API。
