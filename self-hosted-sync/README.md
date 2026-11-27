# Bedtime 私人同步 · 给部署 AI 的说明（v1）

一人一实例，部署在用户自己的服务器。先核现有同步实例、磁盘、端口、HTTPS 代理及运行环境。有域名就核解析，只有公网 IP 也可以。已有实例就复用原服务和数据目录，不再开一套。把服务名、数据目录、备份位置和拟用 HTTPS 地址告诉用户，新增公网放行前让用户确认。不接收 SSH 私钥，不修改现有网站，不在 AI 聊天中读取或输出配对链接和密钥。

1. 没有现成实例时，检出 Bedtime 网页指定的 Git 提交，进入 `self-hosted-sync/`，确认宿主机端口空闲后运行 `docker compose up -d --build`。默认仅绑定 `127.0.0.1:7341`。若占用，可在同目录的 `.env` 设置 `SYNC_HOST_PORT=17341`（任选空闲端口），容器内端口仍为 `7341`。命名卷 `space` 存储 SQLite。无 Docker 可选 Node 22.13+ 的 22.x，使用独立非 root 服务账号、专用可写的绝对目录 `SYNC_DATA` 和进程管理器，运行 `node server.mjs`，用 `SYNC_PORT` 改监听端口。一个实例只运行一个服务进程。
2. `curl -fsS http://127.0.0.1:7341/v1/health` 应返回 `bedtime-sync`、版本 1。用已有反向代理和可信证书，把 HTTPS 地址转到回环服务。没有可复用的入口时，先用 `ss -ltn` 查空闲端口，再按下方示例配置。不要直接公开回环服务，不要记录认证头或请求正文，不要覆盖现有虚拟主机。网页来源默认只允许 `https://ai.tobenot.top`。如自托管网页，可显式配置 `WEB_ORIGIN`，服务与 pair 命令使用同一值。
3. 从服务器外按下方命令复测，再把配对命令交给**主人自己**在终端执行。Docker 用 `docker compose exec -T sync node server.mjs pair "$SYNC_URL"`，原生部署以服务账号、同一 `SYNC_DATA` 和 `WEB_ORIGIN` 执行 `node server.mjs pair "$SYNC_URL"`。`SYNC_URL` 换成实际 HTTPS 地址，保留非默认端口，不带路径和尾斜线。AI 不读取输出。主人打开五分钟有效的一次性入口，核对服务器地址并连接。设备在浏览器内生成内容密钥。初始化后再运行只能签发恢复入口，需要原内容恢复密钥。
4. 已配对设备点「添加设备」，新设备扫码或私下打开链接，核对两端的配对码后在原设备确认。电脑写一条测试对话，手机读到并续写，电脑应读到续写。测试时保留两端不同的纯本地旧对话。

## 配置或更换端口

- **对外 HTTPS 端口**：复制 [Nginx 示例](nginx.conf.example)，填域名或公网 IP、证书路径及空闲端口。`listen 8443 ssl;` 里的 `8443` 是示例，可换成别的端口。运行 `nginx -t`，通过后 reload。只放行获准的端口，配对命令用实际地址（如 `https://sync.example.com:8443`）。如果用了 `443`，配对地址省略 `:443`。
- **宿主机内部端口**：Docker 改 `SYNC_HOST_PORT`，原生部署改 `SYNC_PORT`。同时更新代理的 `proxy_pass` 和本机健康检查地址，仍然只监听 `127.0.0.1`。只改内部端口时，原配对地址不变。
- **只有公网 IP**：配对地址用 `https://公网IP:端口`，证书必须覆盖该 IP。可用支持 IP 标识的 ACME 客户端申请 [Let’s Encrypt 短期 IP 证书](https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability)。如果走 [HTTP-01](https://letsencrypt.org/docs/challenge-types/)，先获准开放 TCP `80`，为该 IP 仅提供 `/.well-known/acme-challenge/`，其他路径返回 `404`。从外网确认能取到验证文件，再签发、配置自动续期，并在续期成功后重载代理。应用另用获准的 HTTPS 端口，实测时不要跳过证书验证。只改 HTTPS 端口不必重签。
- **已有设备**：设备记住了旧 HTTPS 地址。换对外端口时，尽量保留旧入口到各设备连上新地址。保留原数据目录，用原空间恢复密钥连到新地址，不要另建空空间。

在服务器以外运行。替换实际地址，如自托管网页也替换 `WEB_ORIGIN`。预期健康检查返回 `bedtime-sync`、版本 1，配对预检返回 `204` 并允许指定的站点来源，未配对读请求返回 `401`。

```bash
SYNC_URL='https://203.0.113.10:8443'
WEB_ORIGIN='https://ai.tobenot.top'
curl -fsS --connect-timeout 5 --max-time 10 "$SYNC_URL/v1/health"
curl -fsS -i --connect-timeout 5 --max-time 10 -X OPTIONS \
  -H "Origin: $WEB_ORIGIN" -H 'Access-Control-Request-Method: POST' \
  -H 'Access-Control-Request-Headers: authorization,content-type' "$SYNC_URL/v1/claim"
curl -sS -i --connect-timeout 5 --max-time 10 \
  -H "Origin: $WEB_ORIGIN" -H 'Content-Type: application/json' \
  --data '{}' "$SYNC_URL/v1/heads"
```

## 恢复与更新

把恢复密钥存入自己的密码管理器，不贴给 AI。丢失所有设备且无恢复密钥时不能解密。撤销设备只阻止它之后同步，不能远程擦除已经下载的数据，也不轮换内容密钥。服务只能读取记录 ID、版本、分区和密文长度等元数据，不能读取标题或正文。设备本地缓存未另外加密，网页代码及浏览器需受信任。

备份时短暂停止服务再复制整个数据卷或整个 `SYNC_DATA`（含 SQLite 附属文件），另存内容恢复密钥。升级前备份，固定 Git 版本并以相同 Compose 项目名和数据目录重建。回退使用原版本及匹配的备份。不要执行 `docker compose down -v`，不要拿空数据库冒充原空间。单条密文上限 32 MiB。
