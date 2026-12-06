# 手机与电脑连接

先按QUICK_START启动，电脑浏览器使用6280聊天。它就是手机WebView加载的网站，不需要手机直接接触模型Key或SQLite。

## 三种地址不能混用

手机填写你自己的网关HTTPS网址；DSH SDK是本机独立运行组件；DeepSeek API是模型供应商地址。当前SDK模式没有MSM_DSH_ADDRESS配置项，不能虚构一个DSH发送接口。

## 安全远程配置

先取得自己的固定HTTPS域名/账号资源，只反向代理127.0.0.1:6280。不要公开6281记忆API、6283控制台或6181开发星图。Windows启动前设置$env:MSM_PUBLIC_ORIGIN='https://your-domain.example'；该字段必须与你的精确HTTPS源一致，网关将启用Secure Cookie和原有CSRF检查。示例域名不能直接使用。

本框架不安装、不扫描Cloudflare或ngrok凭据。使用者自行按服务官方文档开通通道，勿购买不需要的套餐。Quick Tunnel是临时测试入口，不承诺固定或可用性；ngrok免费账号分配域名可固定，但有额度、浏览器确认页和服务限制。初次页面若提示Visit Site，需进入后再完成应用登录；程序健康检查不能替代实体手机体验。

局域网同样需要自己配置可信HTTPS反向代理及防火墙，只公开网关。默认只监听回环，Android不接受明文HTTP，不通过关闭证书验证绕过。没有配置HTTPS时，直接填写电脑内网HTTP地址不能工作。

## 手机构建（源码，无APK/工具/密钥分发）

需要用户自行安装JDK17、Android SDK platform android-35和build-tools 35.0.0。Windows设置JAVA_HOME及ANDROID_SDK_ROOT后执行：

```sh
python clients/mobile/scripts/build-android.py
```

非标准SDK布局可显式设置ANDROID_JAR和ANDROID_BUILD_TOOLS_DIR。构建脚本使用现有aapt2、javac、d8、zipalign与apksigner；不下载SDK、不代接受许可。生成的测试签名及密码仅在clients/mobile/.private，APK在clients/mobile/dist，均不提交。不要使用这个自生成测试身份冒充正式签名。

安装自己的APK后先输入自己的HTTPS网关。初始地址为空，没有私人网址或预置登录。管理凭据与手机配对凭据不同，使用archive/pairing-token登录；设备Cookie及CSRF保持后端校验。不要在手机填模型API Key。

## 历史、重启和断网

重启保留同一个dev-data/framework档案与配对文件，勿每次生成新的配对密钥，否则会注销已有设备。网站端有最近消息/事件恢复和online/visibility重连逻辑；仍需在自己的手机Wi-Fi、移动数据、断网、电脑重启后分别验收。固定域名不变不等于服务永不离线。

Ctrl+C或desktop/stop.cmd关闭现有启动子进程；再次npm run dev继续同一档案。默认没有后台付费请求或系统服务。外部通道由用户自己的工具管理，不会停止其他项目。对错误区分：401凭据、403 origin/CSRF、证书错误、域名离线或通道额度；不要靠删除历史、放宽来源或取消TLS验证恢复。

可选通道管理源码在integrations/tunnels/mobile-tunnel.mjs，复用已有单进程/独立重连/网关instanceId核对实现，端口固定为本alpha的6280。默认启动不加载任何账号配置。使用者显式提供自己的程序路径、程序SHA256、配置文件路径和固定HTTPS origin；令牌仅放自己的后台工具配置，不放仓库。该模块不附ngrok二进制或账号，也不承诺此alpha自动建立公网。
