# PortMaster Website 镜像部署（NAS / 自托管）

把网站打包成 Docker 镜像，方便部署到群晖 / QNAP / 绿联等 NAS。

## 镜像说明

- 镜像里只有**网站本体**（Node + `serve.js` + `docs/` + 依赖 `ssh2`），约 100 MB。
- **不含 46 GB 的游戏源**（`PortMaster-New/ports`）。通过卷挂载进容器：
  `/app/PortMaster-New/ports`。
- 未挂载游戏源时：网站可正常浏览（用内置静态索引 235 个 port），但"导入"需要游戏源。

## 构建

```bash
cd PortMaster-Website
docker build -t portmaster-website:latest .
```

## 运行（docker run）

```bash
docker run -d --name portmaster-website -p 8080:8080 \
  -v /path/to/PortMaster-New/ports:/app/PortMaster-New/ports:ro \
  --restart unless-stopped \
  portmaster-website:latest
```

## 运行（docker compose，推荐 NAS 用）

```bash
cd PortMaster-Website
docker compose up -d --build
```

`docker-compose.yml` 已默认挂载 `../PortMaster-New/ports`（只读）。按需修改路径。

## NAS 部署要点

- **端口**：默认 8080，可改映射（如 `-p 18080:8080`）。
- **游戏源**：把 NAS 上的 `PortMaster-New/ports` 映射到 `/app/PortMaster-New/ports`（建议 `:ro` 只读）。
  有了它才是完整的 1536 个游戏，并且"导入 / 已安装管理"可用。
- **离线导入（SD 卡）**：把 SD 卡挂进容器（如 `-v /volume1/usbshare:/media/sdcard`），在页面里选择对应 ports 目录。
- **在线导入 / 管理**：容器需能访问掌机 IP（同一局域网）。SSH 默认 `ark/ark`，可在页面修改。
- 群晖：Container Manager → 项目 → 添加本项目目录的 compose；或 SSH 执行 `docker compose up -d`。

## 使用

- 浏览器打开 `http://<NAS-IP>:8080/games.html`
- 勾选卡片 → 顶部「导入游戏到掌机」（右侧滑出侧边栏）
- 已安装管理：`http://<NAS-IP>:8080/manage.html`

## 常见问题

- **列表只有 235 个游戏**：说明没挂载游戏源，只用了内置静态索引。挂载后重启容器即变为完整列表。
- **导入报"游戏源未挂载"**：同上，需挂载 `PortMaster-New/ports`。
- **导入后游戏能进但没封面/跑不起来**：新版本的导入逻辑已自动处理 LF 行尾、shebang 和封面；若仍异常，确认游戏源是最新的。
