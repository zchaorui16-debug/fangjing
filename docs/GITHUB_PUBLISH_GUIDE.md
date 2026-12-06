# 第一次将项目交给GitHub

Git是本地版本工具，GitHub是托管平台。不要把私人运行仓库当成待上传目录，也不要认为.gitignore能删除旧历史。本目录是新建的干净准备目录，没有复制私人.git；当前并未自动上传。

## 发布前

先读[最终清单](RELEASE_CHECKLIST.md)、[公开范围](RELEASE_SCOPE.md)、LICENSE_STATUS、THIRD_PARTY_NOTICES和VALIDATION。确认项目自有代码许可、署名及自定义插件权利，再决定放行。运行npm run audit:release、git status --short及git diff --cached。数据库、.env、截图、压缩包和导出的请求最容易泄露隐私；公开图片必须能证明是合成示例。

## 网页/图形界面方式

登录GitHub，右上角加号选择New repository，填写memory-star-map及简介，**先选Private**。若准备推送现有本地提交，远端不要同时初始化另一份README以免制造分叉。操作参考[GitHub创建仓库](https://docs.github.com/en/repositories/creating-and-managing-repositories/creating-a-new-repository)。不要因此接受额外服务或创建公开仓库，本任务没有代为执行。

小型项目可在网页Add file → Upload files选择代码，但不要上传整个电脑项目文件夹或node_modules；网页上传不自动执行本地.gitignore。更推荐GitHub Desktop：Add local repository只选本干净目录，检查Changes列表再Commit；Publish repository时保留Private。具体按钮可能随版本变化，发布前核对可见性。

在Settings/安全检查和Files中做最终人工复核。决定许可证后，通过Add file创建相应LICENSE，保留第三方通知；不要复制未知作者署名。确认没有秘密后才由所有者决定是否转Public。

## Git命令方式

以下命令必须在本干净目录中执行；不要在私人运行目录照抄。USERNAME是你自己的GitHub名，不是本项目已配置的账号。

```sh
git init -b codex/public-prep
git status --short
git add README.md README_EN.md package.json package-lock.json src engine docs examples scripts desktop .gitignore .env.example CHANGELOG.md CONTRIBUTING.md SECURITY.md THIRD_PARTY_NOTICES.md LICENSE_STATUS.md tsconfig.json vite.config.ts index.html
git diff --cached --stat
git diff --cached
# 在Git中配置自己的署名；建议使用GitHub提供的隐私noreply邮箱，别把令牌当密码写在命令里。
git commit -m "Prepare clean Memory Star Map core"
git remote add origin https://github.com/USERNAME/memory-star-map.git
git remote -v
git push -u origin codex/public-prep
```

本准备工作不会代你执行remote add或push。认证使用GitHub官方/系统凭据流程，不将PAT写入URL、脚本或日志。不要在教程中粘贴实际token。

## 简介、Topics和Release

仓库首页About可写“Evidence-first local memory research core with a 3D map”。Topics可选long-term-memory、sqlite、threejs、rag、typescript；不要写未实现的自主成长承诺。

完成许可与验证后再创建版本：`git tag v0.1.0`，确认要发布的提交后由所有者push tag；Releases → Draft a new release选择tag，列出实测环境、已实现、未完成、已知限制。不要把私人备份/模型权重当Release附件。

## 后续更新和协作

先创建分支，只改一个问题，跑相关测试和扫描；Commit后push并开Pull Request，描述问题、变化、验证及风险。Issue请用合成最小复现，不贴真实聊天。审核PR时核对数据来源、候选和费用边界，而不仅是界面截图。

未提交的错误先`git diff`查看，可以对明确文件使用`git restore path`；已共享提交用`git revert COMMIT`形成可审计撤销，不用强推改历史。不要对私人数据目录使用git clean -fdx。

若真实Key已经公开：立即在供应商侧由所有者撤销/更换，检查影响，再处理Git历史；删除最新文件不等于删除历史，也不能保证已被克隆的副本消失。先保持仓库私有，完成检查再决定公开。
