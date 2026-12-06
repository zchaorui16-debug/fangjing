# 快速开始

1. 安装Node.js 24+，运行node --version与npm --version。把本源码放在有写权限的独立目录。
2. 执行README的四条安装/网页构建命令。DSH版本锁在integrations/dsh/package-lock.json，不会沿用电脑其他安装或模型Key。
3. npm run dev；等待三个本机入口出现。先打开6283控制台，从dev-data/framework/console-token取得本次随机管理凭据。
4. 新建你自己的角色正文（默认没有任何角色），选择应用。行为预设可留空或显式填写。管理操作与普通聊天权限隔离。
5. 打开6280，使用archive/pairing-token登录。发一条自己明确标记的合成消息，收到的Mock回复不是真实模型。
6. 打开6181观察同一个archive/memory.sqlite。Ctrl+C或npm run stop停止；再次启动仍用同一档案，不删库、不重新初始化。

需仅验证记忆核心：npm run dev:core。该路径的公开Mock凭据仅供本机演示，不得用于公网。合成示例人格需显式运行node --experimental-strip-types engine/unified-dev.ts --example-persona，默认不会加载。

模型、远程HTTPS和Android构建需要进一步配置；不是零配置生产软件。
