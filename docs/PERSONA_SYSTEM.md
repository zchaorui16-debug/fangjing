# 人格系统实现与边界

当前alpha默认角色、人格正文和行为预设均为空，不会自动加载examples/persona.md。示例只有在用户明确选择时使用；具体操作以PERSONA_GUIDE及DSH_INTEGRATION_GUIDE为准。

已分发的通用实现位于persona/management.mjs、persona/shared及integrations/dsh/runtime.mjs：随机本机管理凭据、角色选择、按模式发布正文、行为预设保存/应用、备份恢复及实际SYSTEM检查。MIT页面/helper保留原许可。普通聊天没有管理接口权限，选中核心受保护。

默认运行是独立官方DSH SDK组合与Mock传输。外部DSH包由用户自行安装；旧自定义角色/readiness/抽取状态卡未分发，不能声称继承私人安装的全部功能。远程DSH Web客户端源码可供高级用户配置，但没有在本alpha对新Web服务完成全链路实测。

成长由原记忆引擎提供候选、来源、版本和回滚。AI的历史表达不等于现实证据，可靠自然成熟、自动压缩与工具执行均不作生产承诺。真实模型需显式配置、授权预算和Token校准，不通过复制.env自动开启。
