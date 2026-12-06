> Alpha补充：默认完整模式入口已改为scripts/framework.mjs，使用6280/6281/6283与6181；旧6180/6181说明仅适用于dev:core。新DSH/手机/人格教程优先参见README。

# 测试与评价边界

`npm test`执行engine/*.test.ts，使用内存库或dev-data下随机隔离SQLite。预算网络测试使用fake dispatch，不读个人Key。测试覆盖证据幂等、版本、权限、候选、成长独立来源、隐私、历史及上下文恢复等。

`npm run check:engine`检查后端类型；`npm run build`检查前端类型及生成资源。端口冲突或受限执行环境的EACCES必须报告真实原因，不能删掉失败样本。修改后优先跑相关文件，例如`node --experimental-strip-types --test engine/store.test.ts`。

单元通过不等于自然聊天通过。提取评测应独立标注、冻结版本与哈希；开发集和盲测分离。检索分别报告实际返回精确率、固定槽位P@5、Recall@5、无证据拒答、分母与失败案例。一个问题只有1个正确条目时，固定5槽P@5最高0.2，不设不可达目标。

公开目录不带私有Benchmark成绩，真实模型用量和历史体验数据也没有复制。当前目录的安装、测试、构建和Mock闭环实测结果见docs/VALIDATION.md；未实测能力明确保持未验证。
