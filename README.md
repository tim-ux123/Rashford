# 🎧 Rashford

> 个人自用的网页音乐播放器。

> ⚠️ **来源声明**：本项目基于开源项目 [Solara（akudamatata/Solara）](https://github.com/akudamatata/Solara) 二次开发，遵循其 **CC BY-NC-SA 4.0** 协议（署名 / 非商业 / 相同方式共享）。上游基础与本仓库二次开发贡献的完整划分见 [UPSTREAM.md](./UPSTREAM.md)。仅供个人学习研究，请支持正版音乐。

## ✨ 主要功能

- **多用户账号**：注册 / 登录，每个账号独立保存播放列表、收藏与设置；密码使用 scrypt 加盐存储，数据存于本地 SQLite
- **多音源与实时搜索**：支持 网易云音乐 / 酷我音乐 / JOOX / 哔哩哔哩；边输入边出结果（350ms 防抖、中文输入法合成保护、过期响应丢弃），结果显示封面、时长、关键词高亮与搜索历史
- **直连快路径**：relay 内置网易云、酷我、哔哩哔哩官方接口直连，绕过慢速浏览器中转；搜索 / 歌词 / 音频直链约 0.2~0.6 秒，结果缓存 15 分钟
- **切歌流畅优化**：下一首的歌词 / 封面 / 整曲音频提前预热（relay `/warm` 落盘缓存），封面交叉淡入，歌词即时定位
- **探索雷达 2.0**：扩大候选池随机抽样（每榜前 60 首）、跨榜配额混搭、推荐过的歌轮换避开、结合常听歌手的口味推荐、预览弹窗（勾选 / 换一批 / 加入播放列表 / 播放选中）、来源标签与可选的自动电台续播
- **收藏增强**：收藏内搜索、多种排序（收藏时间 / 歌名 / 歌手）、收藏时间显示、批量管理（删除 / 移动分组 / 加入播放列表）、自定义分组标签、删除撤销、拖拽排序、拖到分组标签即移入、分组内「添加歌曲」（从播放列表 / 在线搜索 / 其他分组选择）
- **播放体验**：倍速播放（0.8x~2.0x）、睡眠定时（含自定义时长）、电台模式（播完自动续播相似歌曲）、全屏歌词、快捷键、列表 / 单曲 / 随机播放
- **其他**：歌曲列表封面图标自动补全、浏览器原生下载（Blob 转存，不新开页面播放）、歌单 / 收藏 JSON 导入导出

## 🧭 项目结构

```
.
├── index.html / login.html / css/ / js/   # 网页播放器前端
├── server/      # Express 服务（8787）：认证、账号、SQLite 存储、/proxy /stream /warm 代理
├── relay/       # 中转服务（8788）：无头 Chrome 过盾 + 官方接口快路径 + 音频磁盘缓存
├── Dockerfile / docker-compose.yml
└── data/        # 运行后生成（SQLite 数据库与密钥），已在 .gitignore 中忽略
```

## 🚀 本地运行

前置条件：Node.js 18+，本机已安装 Chrome 或 Edge。

**1. 启动中转 relay（8788）**

```bash
cd relay
npm install
npm start
```

**2. 启动主服务（8787）**

```bash
cd server
npm install
# Windows PowerShell 先执行：
# $env:API_BASE_URL='http://localhost:8788/api'
API_BASE_URL=http://localhost:8788/api npm start
```

**3. 打开浏览器** 访问 <http://localhost:8787>，注册账号即可使用。

## ⚙️ 环境变量

| 服务 | 变量 | 说明 |
| --- | --- | --- |
| server | `PORT` | 监听端口，默认 `8787` |
| server | `HOST` | 监听地址，默认 `0.0.0.0` |
| server | `PASSWORD` | 可选口令；不设置则开放游客模式 |
| server | `API_BASE_URL` | 上游 API 地址，默认 `http://localhost:8788/api` |
| server | `RELAY_URL` | relay 地址，默认 `http://127.0.0.1:8788` |
| relay | `PORT` | 监听端口，默认 `8788` |
| relay | `CHROME_PATH` | 可选，手动指定 Chrome / Edge 可执行文件路径 |

## 📄 说明

本项目仅供学习与个人使用，音乐版权归各音乐平台所有，请支持正版音乐。
