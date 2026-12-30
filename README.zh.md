# dsh-session-magnifier · 会话放大镜

[English](README.md) | 中文

DeepSeek Harness（DSH）的左栏金色放大镜：点开即可全文搜索本机**全部会话**（所有工作区 + 子代理会话），
命中高亮、按相关度排序，点击结果直接打开对应会话并**跳到命中的那一轮**。

只读本机会话目录，不联网、不外发数据、不需要另起服务或端口。

## 功能

- **左栏脚部按钮**：挂在官方 `sidebar.footer.action`，与设置同排；点开为全屏检索面板（`shell.overlay`）。
- **输入即搜**：260ms 防抖；空格分词、默认 AND（`金色 放大镜` 与 `金色放大镜` 等价）。
- **相关度排序**：标题命中 > 用户消息命中 > 助理消息命中 > 仅工作区命中；同档按同一条消息的命中词数、
  再按最近活动。
- **分页结果**：列表每次显示 40 条；超过时显示「显示更多」，每次再加载 40 条（最多 200 条）；
  超过 200 条会提示输入更具体的关键词。
- **会话标题与工作区名称**：索引最新会话标题、历史标题别名、工作区显示名（来自
  `$DSH_HOME/storages/workspace.json`）与工作区路径。
- **命中高亮**：多词、重叠匹配全部高亮（正文摘要、会话标题、工作区显示名）。
- **点结果 = 打开会话并定位到那一轮**：调用官方 `uiWorkspace.openSession`，再按命中轮次滚动到位并
  金色闪一下；长会话会自动加载更早的历史（`loadThrough`）。
- **复制会话 id**：行右侧「⧉ 复制 id」或 `Shift+Enter`。
- **键盘**：输入框内 `↑`/`↓` 移动游标、`Enter` 打开、`Shift+Enter` 复制 id、`Esc` 关闭。
- **跟随 DSH 界面语言**：插件注册了 zh/en 词典，面板、按钮、提示、命中类型（用户/助理/标题/工作区）
  与时间格式随 DSH 的界面语言切换即时变化（中文 ↔ English）。
- **搜索历史**：面板输入为空时显示最近的搜索词（localStorage，最多 30 条，自动去重置顶）；
  点词可再次搜索；点「编辑」进入编辑状态，每条词出现 × 可单独删除，并提供「全部删除」和「编辑完成」。
  只记录"有意义"的词：输入停顿 1.5 秒且确有结果才记一次，按回车或点击结果时立即记；**不会自动删除
  已有词条**——先搜「金色」再搜「金色放大镜」两个都会保留；同名词去重并置顶；IME 组合输入期间不记录历史。
  连续按回退键删字时，中间前缀不算新搜索、不记入历史：起始词保留，删到最终停留的词后按 Enter、
  点击结果、清空输入框或关闭面板时只提交最终词；只有至少 2 个字的停留词会自动提交，回退到单字
  或再清空不会留下单字历史（显式按 Enter 搜索除外）。
- **零结果引导**：多词时提供「只搜第一个词」，并提示重建索引。
- **增量索引**：
  - 首次构建会扫描 `$DSH_HOME/sessions`，按帧解码多帧 zstd（宿主 Node 自带 `node:zlib`）；
  - 索引连同每个文件的读取偏移、最后 seq、轮次计数持久化到
    `$DSH_HOME/cache/dsh-session-magnifier/index-v3.json.gz`；
  - 重启后只对账：未变文件零读取，变长文件只读尾部新帧，变短或新文件整份重解析；
  - 每次**打开面板自动做一次增量对账**（3 秒冷却），对账完成后自动重搜当前关键词；
  - 面板底栏区分「全量建索引 / 增量对账」，并显示复用量、更新量。

## 安装

需要 **DSH 0.3.x（`engines.dsh: ^0.3.0-rc.2`）**，宿主 Node 需带 `zlib.zstd*`（DSH 0.2.x 起的
会话持久化本身就用它）。

仓库：<https://github.com/wutscom/dsh-session-magnifier>

本包**当前未发布到 npm**：请从 [GitHub Release](https://github.com/wutscom/dsh-session-magnifier/releases) 下载 tarball，或 clone 仓库后本地安装。

### 方式一：GitHub Release 的 tarball（推荐）

1. 下载 release 附件 `dsh-session-magnifier-0.7.15.tgz`。
2. **完全退出** DSH Desktop（不是只关窗口；托盘图标也要退出），然后在终端执行：

```powershell
dsh plugin --profile desktop add D:\path\to\dsh-session-magnifier-0.7.15.tgz
```

3. 重新打开 DSH。

（DSH 正在运行时这条命令会被拒绝；提示需要先完全退出。若你的环境没有全局 `dsh` 命令，
用 DSH 安装包自带的 `resources/runtime/cli/bin/dsh.cmd`。）

### 方式二：clone 仓库后按目录安装

```powershell
git clone https://github.com/wutscom/dsh-session-magnifier.git
dsh plugin --profile desktop add D:\path\to\dsh-session-magnifier
```

同样需要先完全退出 DSH。在 DSH 内可用的等价写法（需要会话里的 plugin_manager 工具）：

```
plugin_manager(action: install_bundle, target: "D:\\path\\to\\dsh-session-magnifier")
```

### 方式三：npm（发布后）

待本包发布到 npm 后：

```powershell
dsh plugin --profile desktop add dsh-session-magnifier
```

装完重启一次 DSH（宿主半边是 Node 代码，重启后才加载路由）。

## 使用

1. 左栏脚部点金色放大镜，输入关键词。
2. 点任意结果（或 `↑`/`↓` 选好后 `Enter`）→ 打开对应会话并落到命中的那一轮。
3. 需要会话 id 时点行右侧「⧉ 复制 id」。
4. 面板保持打开期间新写入的内容不会自动冒出来：再打开一次面板，或点「重建索引」。

卸载：

```
plugin_manager(action: remove_bundle, target: "dsh-session-magnifier")
```

随后重启 DSH（移除宿主半边路由）。

## 隐私与安全

- **只读本地数据**：只读取 `$DSH_HOME/sessions` 下的会话日志；不发起网络请求，不上传任何内容。
- **缓存只在本机**：`$DSH_HOME/cache/dsh-session-magnifier/index-v3.json.gz`，删除不影响原始会话。
- **同源路由带信任栅栏**：宿主半边用宿主已有的 `webServer` 注册 `/dsh-session-magnifier/api/*`，
  每个请求先过 composition 的 `connection.requestRejection(req)`。浏览器半边带宿主凭据可以调用；
  脚本/其它进程直调会返回 **401**，这是设计，不是故障。
- **不监听新端口、不起子进程、不嵌 iframe、不改宿主配置**（只插入本包一行 loader 条目）。

## 它是怎么工作的

| 半边 | 文件 | 职责 |
|---|---|---|
| Host | `index.js` + `lib/core.mjs` | 扫 `$DSH_HOME/sessions/**/session[.vN].jsonl[.zstd]`；每个会话目录只取**格式版本最高**的一份（同版本取 mtime 最新），按 id 去重；多帧 zstd 逐帧解码；内存全文索引 + 持久化缓存 + 尾部增量；注册同源路由 `stats / search / refresh / reindex` |
| Client | `client.js` | 注册 `sidebar.footer.action`（金色按钮）与 `shell.overlay`（原生 React 面板）；`fetch` 同源路由并渲染 |

源码只有两个运行文件（`index.js`、`client.js`）+ 一个共享内核（`lib/core.mjs`），无第三方运行时依赖
（仅 Node 内建模块 + 宿主提供的 React）。

## 已知边界

- **快照语义**：每次打开面板做一次增量对账（3 秒冷却）并在对账完成后重搜；面板保持打开期间新写入的
  内容不会自动出现，需再打开一次或点「重建索引」。
- **默认全文索引**：0.7.15 起每条用户/助理消息不再按 4000 字符截断；可配置上限暂时搁置，留待有用户需求
  再开发。索引/缓存/内存随入索引文本线性增长。
- **结果上限**：单次查询最多显示 200 个会话，更多结果需缩小关键词；不支持引号短语、`-` 排除、按工作区/
  角色/时间筛选，空格分词为 AND。
- **索引文本**：仅 `user/message`（source.kind=user）与 `assistant/message` 的文本；工具结果、推理片段、
  图片附件不入索引；没有可索引消息的会话不会列出。
- **多格式日志副本**：同一会话目录可能同时有 `session.jsonl.zstd` 与 `session.v3/v4.jsonl.zstd`（格式迁移
  遗留，id 相同）。只取版本最高的一份；索引/结果/渲染三层都按 id 去重。
- **路由前缀固定**：`/dsh-session-magnifier`；非浏览器进程直调会 401（见上）。
- **不注册全局快捷键**：Esc 仅用于关闭本面板。
- **不依赖独立 HTTP 服务**：早期版本曾用 127.0.0.1:7901 + iframe，现已完全内置，无需另起服务。

## 可选环境变量

| 变量 | 作用 |
|---|---|
| `DSH_MAGNIFIER_SESSIONS_ROOT` | 覆盖会话根目录（默认 `$DSH_HOME/sessions`） |
| `DSH_MAGNIFIER_CACHE_DIR` | 覆盖缓存目录（默认 `$DSH_HOME/cache/dsh-session-magnifier`） |

强制全量：删掉缓存文件，或访问 `/dsh-session-magnifier/api/reindex?force=1`。

## 许可

[MIT](LICENSE)
