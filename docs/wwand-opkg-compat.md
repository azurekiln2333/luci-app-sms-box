# wwand / ucode 的 opkg 兼容修复

本机 `ucode` 版本是 `2026.01.16~85922056-r2`。软件源中的 `wwand 1.8.0_pre14-r82` 把最低版本写成了 `ucode (>=2026.01.16)`。opkg 将同一天的 `~` 快照判为低于不带后缀的版本，因此会输出依赖错误。最低日期应保留，并在 opkg 构建中写成 `2026.01.16~`。

短信插件仍依赖 `wwand`。工具不会改写已安装的 ucode 版本，不会跳过依赖检查，也不会升级或重启调制解调器服务。

## 修复路由器的缓存索引

修复实现在短信插件内。安装插件后，先检查计划，再应用：

```sh
python3 /usr/lib/sms-inbox/opkg_compat.py
python3 /usr/lib/sms-inbox/opkg_compat.py --apply
```

首次安装前也可把仓库中的 `root/usr/lib/sms-inbox/opkg_compat.py` 复制到路由器 `/tmp`，再执行同样的命令。

工具从 `/usr/lib/opkg/status` 读取已安装版本，从 `/etc/opkg.conf` 读取 `lists_dir`。只有 `wwand` 的纯日期 ucode 下限与已安装快照日期相同时，工具才补上 `~`。更早的运行时会被拒绝。更晚的运行时、其他包和已修复的依赖保持原样。

缓存没有 `.gz` 扩展名时，工具仍按 gzip 文件头识别压缩格式。应用时，工具使用与 opkg 相同的 POSIX `lockf` 锁，并在替换前保存原始文件。备份位于 `/root/sms-inbox-backups/wwand-opkg-compat/`。输出 JSON 包含准确的 `backup_manifest` 路径。

恢复前先检查，再应用：

```sh
python3 /usr/lib/sms-inbox/opkg_compat.py --restore /root/sms-inbox-backups/wwand-opkg-compat/某次备份/manifest.json
python3 /usr/lib/sms-inbox/opkg_compat.py --restore /root/sms-inbox-backups/wwand-opkg-compat/某次备份/manifest.json --apply
```

恢复要求当前索引仍与修复后的校验值一致，避免覆盖后续的软件源更新。重复修复或恢复不会再次改写已经符合目标的内容。

缓存修复只解决本地索引的候选包检查。它不会修改远程 IPK 的 control 文件。`opkg update` 可能重新下载有缺陷的索引；上游发布修复前，更新后可重新执行以上工具。工具随短信插件保留，不会劫持 `opkg` 或加入短信采集循环。

## 修正版 wwand 包

已从设备的原始缓存记录验证下载包：

| 项目 | 值 |
| --- | --- |
| 原包 | `wwand_1.8.0_pre14-r82_x86_64.ipk` |
| 原包 SHA256 | `88a02b01fae1c730c036a85d2c76bbee6f0ccc8ad5d1508a6c3c1f2f09f2eea6` |
| 修正版 | `artifacts/wwand-compat/wwand_1.8.0_pre14-r82.1_x86_64.ipk` |
| 修正版 SHA256 | `ba0c6c155c9f9e92711a99c1c6ddfa30ef46d8af141501fd1f0b3e73f136fa8d` |
| `data.tar.gz` SHA256 | `8d888c04be66363dbf49f90acd9ec5ffb2d8bb0483e030ca2d2ba10af68ba1f3` |

修正版仅修改 control 中的最低版本和本地包版本号。`data.tar.gz` 的每个字节保持一致。安装脚本、目录和文件模式、所有者及时间信息都保留。旁边的 `.sha256`、`.provenance.json` 和 `.record` 文件记录来源、原包校验值和修正版索引条目。该包没有自动安装到设备，当前设备继续使用已运行的 wwand。

可用相同实现重新生成：

```powershell
python tools/fix_wwand_opkg.py --package artifacts/wwand-compat/wwand_1.8.0_pre14-r82_x86_64.ipk --feed-index artifacts/device-tabs-compat/kwrt_kiddin9.before.gz --ucode-version 2026.01.16~85922056-r2 --output-dir artifacts/wwand-compat --apply
```

省略 `--apply` 时，重打包命令只显示计划和校验值。`--ucode-version` 用于主机上的离线检查和重打包；路由器缓存修复默认读取真实的安装状态。

## 上游源码修复

`compat/wwand-ucode-floor.patch` 修改上游 `wwand/Makefile`。opkg 构建补上 `~`，APK 构建保留原来的纯日期下限。补丁可在 OpenWrt feed 源码中应用：

```sh
git apply --check /path/to/wwand-ucode-floor.patch
git apply /path/to/wwand-ucode-floor.patch
```

上游构建方应重新生成软件包、索引和签名。该仓库只提供补丁与本地修正产物，没有修改或发布远程软件源。

实现依据的主要源码：

```text
https://github.com/ddimension/openwrt-repo/blob/main/wwand/Makefile
https://github.com/openwrt/opkg-lede/blob/master/libopkg/pkg.c
https://github.com/openwrt/opkg-lede/blob/master/libopkg/opkg_conf.c
https://github.com/openwrt/opkg-lede/blob/master/CMakeLists.txt
```

## 验证

```sh
python -m unittest discover -s tests -p test_wwand_compat.py -v
```

测试覆盖 gzip 缓存、同日快照、早期版本拒绝、其他记录不变、只读检查、锁内读取、原始备份、原子替换失败回滚、恢复冲突、包校验拒绝和原始载荷与安装脚本保留。POSIX 锁冲突测试需在 Linux 上执行。
