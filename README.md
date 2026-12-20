# LuCI 短信箱

读取 Modem Tools（wwand）的短信，保存到路由器本地磁盘，通过后台服务将新短信转发到邮箱。单个 LuCI 入口包含「短信列表」「发送短信」「邮件转发」三个顶部选项卡。

支持 SIM（SM）与模块内存（ME）、去重、已读与收藏、搜索、长短信、独立后台采集、持久化邮件队列与失败重试。归档删除只作用于本地列表，不删除模块中的原始短信。

SMTP 默认服务器 **mail.smtp2go.com，端口 443，直接 TLS**。也支持 STARTTLS。请在页面填写 SMTP 用户名、密码/授权码、已验证的发件地址及收件地址，保存后发送测试邮件，再开启自动转发。SMTP2GO 的用户名不一定是邮箱地址；发件地址需要符合账号的验证规则。

## 运行环境

OpenWrt/Kwrt、LuCI、rpcd、wwand 与 Python 3 标准库（sqlite3、email、ssl）。数据默认写入 `/mnt/sda4/sms-inbox/inbox.sqlite3`；该路径必须位于已挂载的持久化磁盘，不能使用 `/tmp`。盘未挂载时界面显示错误，服务等待恢复，不会悄悄将短信写到内存盘。

配置保存在 `/etc/sms-inbox/config.json`，仅 root 可读；读 API 不返回密码。初次扫描导入历史短信，默认不批量发送旧短信；页面可选择转发现有短信或手动重试指定短信。SMTP 接受邮件后标记成功；连接中断时服务会重试，因此 SMTP 协议无法保证在「服务器已接受但客户端未收到确认」的极端情形下绝不重复。

## 直接部署

开发电脑安装 `paramiko`，使用 Python 执行：

```powershell
python tools/deploy.py --host 10.0.0.1 --install-python
```

密码在提示中输入，或通过 `SMS_ROUTER_PASSWORD` 环境变量传递；不写入仓库。工具备份被替换的文件，保留现有配置和短信数据库，启用后台服务并重载 rpcd。部署后登录 LuCI 的「服务 → 短信箱」，路径 `/cgi-bin/luci/admin/services/sms-inbox`。

后台默认每 5 秒采集一次；网页关闭后仍继续工作。收件是否成功以 SMTP 队列状态及实际收件箱为准。

## 构建与检查

此插件包含 Python、LuCI JavaScript 和配置文件，可在开发电脑直接生成 `all` 架构的 IPK，无需交叉编译工具链：

```powershell
python tools/build_ipk.py --source-date-epoch ([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())
```

输出文件：`artifacts/luci-app-sms-inbox_1.0.0-r3_all.ipk`，旁边提供 `.ipk.sha256` 校验文件。将 IPK 上传到路由器 `/tmp`，安装：

```sh
opkg install /tmp/luci-app-sms-inbox_1.0.0-r3_all.ipk
```

依赖 `luci-base`、`rpcd`、`wwand`、`python3`、`ca-bundle`。升级保留已修改的 SMTP 配置；卸载保留磁盘短信归档。

若 Kwrt/opkg 报 `cannot find dependency ucode (>= 2026.01.16) for wwand`，先按 [wwand 兼容修复](docs/wwand-opkg-compat.md) 修正软件源中的日期版本声明，再安装。该修复保留 `wwand` 依赖与最低日期，并备份原始索引。安装后可运行包内的修复工具：

```sh
python3 /usr/lib/sms-inbox/opkg_compat.py --apply
```

工具默认只预览，`--apply` 才会写入。上游软件源更新可能重新带回错误声明，可再次执行修复。源码补丁和修正版 `wwand` IPK 的用途与校验信息见上述文档。

将目录置于 OpenWrt SDK 的 `package/luci-app-sms-inbox`，启用该包后执行：

```sh
make package/luci-app-sms-inbox/compile V=s
```

```powershell
python -m unittest discover -s tests -v
python -m compileall root/usr/lib/sms-inbox tools
node --check htdocs/luci-static/resources/view/sms-inbox.js
node tests/test_frontend.js
```

## 界面预览与浏览器检查

界面是原生 LuCI 视图（无构建步骤）。开发电脑可用内置预览服务在浏览器中查看真实页面：

```powershell
node tools/ui-preview/server.js
node tools/ui-preview/server.js --port 8765
```

服务会打印访问地址（默认 `http://127.0.0.1:8765`）。它加载 `htdocs/` 中**真实的** `sms-inbox.js` 与 `style.css`，只把 `luci.sms` RPC 换成 `tools/ui-preview/fixtures.js` 里的合成测试数据，不会显示任何真实短信。按 `Ctrl+C` 停止。

在浏览器中选择场景（场景由地址栏 query 决定，`--scenario` 只影响打印出的链接）：

| 链接 | 内容 |
|---|---|
| `/?scenario=default` | 120 条合成短信 |
| `/?scenario=few` | 3 条合成短信 |
| `/?scenario=empty` | 空列表状态 |
| `/?scenario=error` | RPC 失败与错误提示 |

界面参考 Dr.COM 的顶部选项卡。默认直接显示短信列表，列表上方用标签筛选全部、未读、星标和短信来源。点击短信查看详情。「发送短信」可选择在线模块，填写单个收件号码和正文；邮件设置、归档设置与最近投递记录放在「邮件转发」内。插件内没有侧边栏。

发送号码支持可选的前导 `+` 和 1–20 位数字，正文最多 1,000 个 Unicode 字符。中文和长短信由 wwand 自动编码分段，运营商可能按段计费。发送期间禁止重复提交；失败时保留草稿，确认成功后清空正文并保留号码。切换标签和后台刷新不会清空草稿，模块离线也不会自动改用另一张 SIM。

发送成功表示模块已接受短信，不代表收件人已收到。部分发送或连接超时时页面会明确提示，结果未知时不会自动重发。发送功能通过 `luci.sms.modems` 读取模块、通过仅有写权限的 `luci.sms.send_sms` 提交，不依赖归档磁盘或 SMTP 配置，也不写入收件归档。

用真实 Chromium 自动检查桌面与移动端的交互、无横向溢出和无 JS 报错，并输出截图：

```powershell
node tests/ui-browser.js
node tests/ui-browser.js --headed
```

加 `--headed` 可在可见浏览器窗口中观察交互过程（默认无头运行）。

截图写入 `artifacts/ui-send/`（桌面/移动端的列表、详情、短信发送及各类结果、邮件设置、空态与错误态）。脚本按顺序查找 Playwright：`$env:PLAYWRIGHT_MODULE`、`playwright-core`、`playwright`，最后回退到 `D:/My2KProjects/cnb2api-panel/web/node_modules/playwright-core`；无需向本仓库新增依赖。若报未找到 Playwright，可先安装 `playwright-core` 或设置 `PLAYWRIGHT_MODULE` 指向已安装目录。

设备诊断：`ubus call luci.sms status`、`ubus call luci.sms messages`、`logread -e sms-inbox`、`/etc/init.d/sms-inbox status`。

停止服务：`/etc/init.d/sms-inbox stop`，禁用开机启动：`/etc/init.d/sms-inbox disable`。卸载页面和服务不会自动删除磁盘上的短信数据库。保留数据库、配置与备份时应按私人通信数据管理。
