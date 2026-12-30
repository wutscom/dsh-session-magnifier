/**
 * 会话放大镜（Session magnifier）· 左栏金色放大镜（Client 半边）
 *
 * 形态：官方 `sidebar.footer.action` 一个金色放大镜按钮 + 官方 `shell.overlay` 一层面板。
 * 面板是**原生 React 界面**，数据来自本包宿主半边（index.js）注册的同源路由
 * `dsh-session-magnifier/api/*`——所以没有 iframe、没有外部服务、没有新端口：
 *
 *   宿主半边：扫 $DSH_HOME/sessions 多帧 zstd 解码 → 内存全文索引 → webServer 路由
 *   浏览器半边：按钮 + 面板 + 输入即搜（260ms 防抖）+ 命中高亮 + 点条目复制会话 id
 *
 * 打包格式：`window.__ModuleLoader__.load({ id, factory })`（预编译 bundle 格式），
 * factory 里只 `require('react')`；样式用自注入 `<style>`，随 ctx 效果回收。
 */

window.__ModuleLoader__.load({
	id: "dsh-session-magnifier",

	factory(require) {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const React = require("react");
		const h = React.createElement;

		/** 宿主半边注册的路由前缀（相对当前页面；官方 host 路由同款写法）。 */
		const API = "dsh-session-magnifier/api/";
		/** 面板上显示的版本号：出问题时先看它，确认浏览器半边到底是哪一版在跑。 */
		const VERSION = "0.7.15";
		/** 输入防抖。 */
		const DEBOUNCE_MS = 260;
		/** 索引未就绪时的重试间隔。 */
		const RETRY_MS = 900;
		/** 搜索结果每次显示的条数与单次请求上限。 */
		const SEARCH_PAGE = 40;
		const SEARCH_MAX_LIMIT = 200;
		/** 搜索历史的 localStorage 键与条数上限；输入停顿这么久才记为一次搜索。 */
		const HISTORY_KEY = "dsh-session-magnifier:history-v1";
		const HISTORY_LIMIT = 30;
		const HISTORY_IDLE_MS = 1500;
		function normalizeHistoryTerm(term) {
			return String(term || "").trim().replace(/\s+/g, " ");
		}
		function loadHistory() {
			try {
				const raw = typeof localStorage !== "undefined" ? localStorage.getItem(HISTORY_KEY) : null;
				if (!raw) return [];
				const parsed = JSON.parse(raw);
				if (!Array.isArray(parsed)) return [];
				const out = [];
				const seen = new Set();
				for (const item of parsed) {
					let term = "";
					let at = 0;
					if (typeof item === "string") {
						term = normalizeHistoryTerm(item);
					} else if (item !== null && typeof item === "object" && typeof item.term === "string") {
						term = normalizeHistoryTerm(item.term);
						at = typeof item.at === "number" ? item.at : 0;
					}
					if (term === "") continue;
					const lower = term.toLowerCase();
					if (seen.has(lower)) continue;
					seen.add(lower);
					out.push({ term, at });
				}
				return out.slice(0, HISTORY_LIMIT);
			} catch {
				return [];
			}
		}
		function saveHistory(list) {
			try {
				if (typeof localStorage !== "undefined") localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
			} catch {
				/* localStorage 不可用时只是不持久化 */
			}
		}

		// #region 状态
		/**
		 * 极小的外部 store：按钮与面板分别挂在两个座位里，必须是同一份开关状态。
		 * 不用 `useSyncExternalStore`，因为客户端 React 版本由宿主定，useState + 订阅在任何版本都对。
		 */
		const listeners = new Set();
		/** 插件根 ctx（apply 时赋值）：打开会话要按需 `ctx.get('uiWorkspace')`。 */
		let clientCtx = null;
		let open = false;

		function subscribe(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		}

		function setOpen(next) {
			if (open === next) return;
			open = next;
			for (const listener of Array.from(listeners)) {
				try {
					listener();
				} catch (error) {
					// 一个订阅者坏了不该拖垮其余订阅者。
				}
			}
		}

		function useOpen() {
			const [value, setValue] = React.useState(open);
			React.useEffect(() => {
				const sync = () => setValue(open);
				const unsubscribe = subscribe(sync);
				sync();
				return unsubscribe;
			}, []);
			return value;
		}
		// #endregion

		// #region 国际化（跟随 DSH 界面语言）
		/** 注册到宿主 locale 服务的命名空间。 */
		const I18N_NS = "dsh-session-magnifier-ui";
		const TEXTS = {
			zh: {
				panelTitle: "会话放大镜",
				panelAria: "会话放大镜",
				btnCloseTitle: "关闭会话放大镜",
				btnOpenTitle: "会话放大镜 · 全库内容搜索（含子代理会话）",
				btnAria: "会话放大镜",
				hint: "{v} · 点结果直接打开会话（⧉ 复制 id）",
				hintTitle: "会话放大镜 v{v}",
				rebuild: "重建索引",
				rebuildTitle: "重建索引（增量：只重解析变更过的会话）",
				close: "关闭",
				closeTitle: "关闭（Esc）",
				placeholder: "搜索所有会话内容（空格分词＝同时包含）…",
				inputAria: "搜索所有会话内容",
				kbd: "↑↓ 选择 · Esc",
				barProgress: "正在索引：{done}/{total} 个会话（{pct}%）",
				metaIndexing: "索引还在建，先查已就绪的部分…",
				metaSearching: "搜索中…",
				metaPrompt: "输入关键词开始搜索（中文/英文均可）",
				metaHits: "命中 {total} 个会话",
				metaHitsTook: "命中 {total} 个会话 · {took}ms",
				loadMore: "显示更多（已显示 {shown} / {total}）",
				loadMoreTitle: "继续加载，每次多显示 40 条",
				limitReached: "已显示前 {shown} 条，共 {total} 条；请输入更具体的关键词缩小范围。",
				statsNotReady: "宿主检索服务未就绪（{err}）——改过宿主半边后需重启一次 DSH",
				statsReading: "正在读取索引状态…",
				statsDone: "{sessions} 个会话 / {docs} 条消息 · {mode} {ms}ms{extra} · 快照 {at}",
				modeIncremental: "增量对账",
				modeFull: "全量建索引",
				reuse: "（复用 {reused} 个未变更 · {updated} 个有更新）",
				statsFailed: "索引失败：{err}",
				unknown: "未知原因",
				statsBuildingInc: "增量对账中 · 已有 {sessions} 个会话可搜",
				statsBuildingFull: "全量建索引中 · 已有 {sessions} 个会话可搜",
				emptyPrompt: "输入关键词，回车或停手即搜",
				emptyIndexing: "索引还在建，稍等自动重试…",
				emptySearching: "搜索中…",
				searchError: "检索失败：{err}（宿主路由未就绪时，重启一次 DSH 即可加载宿主半边）",
				noResult: "没有命中。",
				noResultHintMulti: "空格分词＝要求同时包含，可以先减少关键词。",
				noResultHintSingle: "换个说法、去掉限定词，或确认内容是在这次索引快照之后才写的。",
				onlyFirstTitle: "只保留第一个关键词再搜",
				onlyFirst: "只搜「{term}」",
				rebuildIncrementalTitle: "重新扫盘对账（未变更会话零读取）",
				rowOpenTitle: "打开这个会话（右侧 ⧉ 复制会话 id；Shift+Enter 也可复制）",
				untitled: "(未命名会话)",
				copyBtn: "⧉ 复制 id",
				copyTitle: "复制这个会话的 id",
				metaRow: "{id} · {cwd} · {time} · {docs} 条",
				noticeReindex: "已触发重建索引…",
				noticeReindexFail: "重建索引失败：{err}",
				noticeCopied: "已复制会话 id：{id}",
				noticeManualCopy: "会话 id（请手动复制）：{id}",
				noticeOpenFail: "打开会话失败，已复制 id：{id}",
				noticeNoWorkspace: "宿主未提供 uiWorkspace.openSession，已复制 id：{id}",
				whereUser: "用户",
				whereAssistant: "助理",
				whereTitle: "标题",
				whereWorkspace: "工作区",
				today: "今天",
				historyTitle: "搜索历史",
				historyEdit: "编辑",
				historyDone: "编辑完成",
				historyClearAll: "全部删除",
				historyEditTitle: "编辑搜索历史",
				historyRemoveTitle: "删除这条搜索历史",
				historyReuseTitle: "再次搜索：{term}",
			},
			en: {
				panelTitle: "Session magnifier",
				panelAria: "Session magnifier",
				btnCloseTitle: "Close session magnifier",
				btnOpenTitle: "Session magnifier · full-text search across all sessions (incl. subagent sessions)",
				btnAria: "Session magnifier",
				hint: "{v} · click a result to open the session (⧉ copy id)",
				hintTitle: "Session magnifier v{v}",
				rebuild: "Rebuild index",
				rebuildTitle: "Rebuild index (incremental: only changed sessions)",
				close: "Close",
				closeTitle: "Close (Esc)",
				placeholder: "Search all sessions (space-separated terms are all required)…",
				inputAria: "Search all sessions",
				kbd: "↑↓ select · Esc",
				barProgress: "Indexing: {done}/{total} sessions ({pct}%)",
				metaIndexing: "Index is still building; showing the ready part…",
				metaSearching: "Searching…",
				metaPrompt: "Type a keyword to search (Chinese or English)",
				metaHits: "{total} sessions hit",
				metaHitsTook: "{total} sessions hit · {took}ms",
				loadMore: "Show more ({shown} of {total} shown)",
				loadMoreTitle: "Load more results, 40 at a time",
				limitReached: "Showing the first {shown} of {total} results; refine the keywords to narrow it down.",
				statsNotReady: "Host search service is not ready ({err}) — restart DSH after changing the host half",
				statsReading: "Reading index status…",
				statsDone: "{sessions} sessions / {docs} messages · {mode} {ms}ms{extra} · snapshot {at}",
				modeIncremental: "incremental reconcile",
				modeFull: "full build",
				reuse: "(reused {reused} unchanged · updated {updated})",
				statsFailed: "Index failed: {err}",
				unknown: "unknown reason",
				statsBuildingInc: "Incremental reconcile in progress · {sessions} sessions searchable",
				statsBuildingFull: "Full index build in progress · {sessions} sessions searchable",
				emptyPrompt: "Type a keyword; press Enter or pause to search",
				emptyIndexing: "Index is still building; retrying automatically…",
				emptySearching: "Searching…",
				searchError: "Search failed: {err} (if the host route is not ready, restart DSH to load the host half)",
				noResult: "No matches.",
				noResultHintMulti: "Space separates required terms; try fewer keywords.",
				noResultHintSingle: "Try different words, remove qualifiers, or check that the content was written after this index snapshot.",
				onlyFirstTitle: "Keep only the first keyword and search again",
				onlyFirst: "Search only “{term}”",
				rebuildIncrementalTitle: "Re-scan and reconcile (unchanged sessions are not read)",
				rowOpenTitle: "Open this session (right-side ⧉ copies the id; Shift+Enter also copies)",
				untitled: "(Untitled session)",
				copyBtn: "⧉ Copy id",
				copyTitle: "Copy this session's id",
				metaRow: "{id} · {cwd} · {time} · {docs} messages",
				noticeReindex: "Rebuild triggered…",
				noticeReindexFail: "Rebuild failed: {err}",
				noticeCopied: "Copied session id: {id}",
				noticeManualCopy: "Session id (copy manually): {id}",
				noticeOpenFail: "Failed to open session; copied id: {id}",
				noticeNoWorkspace: "Host has no uiWorkspace.openSession; copied id: {id}",
				whereUser: "User",
				whereAssistant: "Assistant",
				whereTitle: "Title",
				whereWorkspace: "Workspace",
				today: "Today",
				historyTitle: "Search history",
				historyEdit: "Edit",
				historyDone: "Done",
				historyClearAll: "Clear all",
				historyEditTitle: "Edit search history",
				historyRemoveTitle: "Remove this history entry",
				historyReuseTitle: "Search again: {term}",
			},
		};
		/** 读当前界面语言：优先宿主 locale 服务，其次 document.lang / navigator.language。 */
		function activeLang() {
			try {
				if (clientCtx !== null) {
					const locale = clientCtx.get("locale");
					if (locale !== undefined && locale !== null) {
						const snapshot = typeof locale.getSnapshot === "function" ? locale.getSnapshot() : typeof locale.getLocale === "function" ? locale.getLocale() : null;
						const active = String((snapshot && snapshot.active) || "").toLowerCase();
						if (active !== "") return active.startsWith("zh") ? "zh" : "en";
					}
				}
			} catch {
				/* 读不到 locale 时落到浏览器语言 */
			}
			const docLang = typeof document !== "undefined" && document.documentElement ? document.documentElement.lang : "";
			const navLang = typeof navigator !== "undefined" ? navigator.language : "";
			return String(docLang || navLang || "en").toLowerCase().startsWith("zh") ? "zh" : "en";
		}
		/** 取词典文案并做 {name} 插值。 */
		function tr(key, params) {
			const dict = TEXTS[activeLang()] || TEXTS.en;
			let text = dict[key];
			if (text === undefined) text = TEXTS.en[key];
			if (text === undefined) return String(key);
			if (params !== undefined && params !== null) {
				for (const name of Object.keys(params)) {
					text = text.split("{" + name + "}").join(String(params[name]));
				}
			}
			return text;
		}
		/** 订阅宿主 locale 变化：语言切换时让按钮/面板即时重渲染。 */
		function useLocaleTick() {
			const [, setTick] = React.useState(0);
			React.useEffect(() => {
				let locale;
				try {
					locale = clientCtx === null ? undefined : clientCtx.get("locale");
				} catch {
					locale = undefined;
				}
				if (locale === undefined || locale === null || typeof locale.subscribe !== "function") return undefined;
				return locale.subscribe(() => setTick((value) => value + 1));
			}, []);
		}
		/** 命中类型/角色的本地化标签（宿主返回 match 字段；旧字段 where 做兜底）。 */
		const WHERE_KEYS = {
			user: "whereUser",
			assistant: "whereAssistant",
			title: "whereTitle",
			cwd: "whereWorkspace",
			用户: "whereUser",
			助理: "whereAssistant",
			标题: "whereTitle",
			工作区: "whereWorkspace",
		};
		function whereLabel(hit) {
			const kind = hit && hit.match !== undefined ? hit.match : hit ? hit.where : "";
			if (kind === "cwd" && hit && hit.workspaceTitle) return tr("whereWorkspace") + " · " + hit.workspaceTitle;
			const key = WHERE_KEYS[kind];
			if (key !== undefined) return tr(key);
			return hit && hit.where ? hit.where : "";
		}
		// #endregion

		// #region 样式
		/**
		 * 全部样式。容器与控件走官方主题 token 并带硬回退（明暗主题自动跟随）；
		 * 「金色」是插件自己的识别色，按设计写死一组金（#d9a520 / #f2c85f / #f7d774）。
		 */
		const CSS = [
			// 左栏脚部按钮：与 Settings 同排，28×28，默认就是金色。
			".t01e_footBtn{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:1px solid transparent;border-radius:8px;background:transparent;color:#d9a520;cursor:pointer;transition:color .12s ease,background .12s ease,border-color .12s ease,box-shadow .12s ease}",
			".t01e_footBtn:hover{color:#e9bb42;background:rgba(217,165,32,.14);border-color:rgba(217,165,32,.38)}",
			".t01e_footBtn:focus-visible{outline:2px solid #d9a520;outline-offset:1px}",
			".t01e_footBtn[data-open=true]{color:#f2c85f;border-color:rgba(217,165,32,.62);background:rgba(217,165,32,.18);box-shadow:0 0 0 1px rgba(217,165,32,.18) inset}",
			// 全屏层：官方 shell.overlay 是 click-through 的，条目自己认领指针事件。
			".t01e_backdrop{position:fixed;inset:0;z-index:2147482000;display:flex;align-items:center;justify-content:center;padding:3vh 2vw;box-sizing:border-box;background:rgba(12,10,4,.55);pointer-events:auto}",
			".t01e_panel{display:flex;flex-direction:column;width:min(1040px,92vw);height:min(780px,86vh);border:1px solid rgba(217,165,32,.55);border-radius:12px;overflow:hidden;background:var(--dsw-alias-bg-overlay,#fff);box-shadow:0 24px 70px rgba(0,0,0,.45),0 0 0 1px rgba(217,165,32,.18) inset;font-size:13px;color:var(--dsw-alias-label-primary,#222)}",
			".t01e_head{display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.2));background:var(--dsw-alias-bg-layer-1,#faf7ef);flex:none}",
			".t01e_headIcon{display:inline-flex;color:#d9a520;flex:none}",
			".t01e_title{font-weight:600;font-size:13px;flex:none}",
			".t01e_hint{font-size:12px;color:var(--dsw-alias-label-secondary,#7a7164);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}",
			".t01e_spacer{flex:1 1 auto;min-width:8px}",
			".t01e_btn{flex:none;display:inline-flex;align-items:center;height:24px;padding:0 9px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28));border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#666);font:inherit;font-size:12px;line-height:1;cursor:pointer;white-space:nowrap}",
			".t01e_btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));color:var(--dsw-alias-label-primary,#222)}",
			".t01e_btn:disabled{opacity:.5;cursor:default}",
			".t01e_btn:focus-visible{outline:2px solid #d9a520;outline-offset:1px}",
			".t01e_btn[data-primary=true]{border-color:rgba(217,165,32,.6);color:#b8871a}",
			// 搜索行
			".t01e_searchRow{display:flex;align-items:center;gap:8px;margin:12px 14px 0;padding:8px 12px;border:1px solid rgba(217,165,32,.36);border-radius:12px;background:rgba(217,165,32,.05);flex:none}",
			".t01e_searchRow:focus-within{border-color:#d9a520;box-shadow:0 0 0 3px rgba(217,165,32,.14)}",
			".t01e_searchIcon{display:inline-flex;color:#d9a520;flex:none}",
			".t01e_input{flex:1 1 auto;min-width:0;border:0;outline:0;background:transparent;color:var(--dsw-alias-label-primary,#222);font:inherit;font-size:14px}",
			".t01e_input::placeholder{color:var(--dsw-alias-label-secondary,#9a8a6d)}",
			".t01e_kbd{flex:none;font:11px ui-monospace,Consolas,monospace;color:var(--dsw-alias-label-secondary,#9a8a6d);border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.24));border-radius:5px;padding:0 5px;line-height:16px}",
			// 进度条
			".t01e_barWrap{margin:10px 14px 0;flex:none}",
			".t01e_bar{height:6px;border-radius:99px;background:rgba(127,127,127,.16);overflow:hidden}",
			".t01e_bar>i{display:block;height:100%;border-radius:99px;background:linear-gradient(90deg,#8a6410,#d9a520,#f7d774);transition:width .25s ease}",
			".t01e_barTxt{margin-top:5px;font-size:11px;color:var(--dsw-alias-label-secondary,#8d7c60)}",
			// 元信息 + 结果
			".t01e_meta{margin:10px 16px 0;color:var(--dsw-alias-label-secondary,#8d7c60);font-size:12px;display:flex;gap:12px;flex-wrap:wrap;flex:none}",
			".t01e_list{flex:1 1 auto;min-height:0;overflow:auto;padding:6px 14px 14px}",
			".t01e_hit{border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.18));border-left:3px solid #d9a520;border-radius:10px;padding:10px 12px;margin:8px 0;cursor:pointer;transition:background .14s ease,border-color .14s ease;background:var(--dsw-alias-bg-layer-1,rgba(127,127,127,.03))}",
			".t01e_hit:hover{background:rgba(217,165,32,.08);border-color:rgba(217,165,32,.5)}",
			".t01e_hit[data-active=true]{background:rgba(217,165,32,.16);border-color:rgba(217,165,32,.7);box-shadow:0 0 0 1px rgba(217,165,32,.45) inset}",
			".t01e_hit:focus-visible{outline:2px solid #d9a520;outline-offset:1px}",
			".t01e_hitTitle{margin:0 0 3px;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,#222);display:flex;align-items:center;gap:6px;min-width:0}",
			".t01e_hitTitle>span.t{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}",
			".t01e_badge{flex:none;font-size:11px;padding:0 7px;border-radius:999px;background:rgba(217,165,32,.16);color:#a9760c;line-height:17px}",
			".t01e_hitMeta{display:flex;align-items:center;gap:6px;font:11px ui-monospace,Consolas,monospace;color:var(--dsw-alias-label-secondary,#8d7c60);min-width:0}",
			".t01e_metaText{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
			".t01e_copyBtn{flex:none;display:inline-flex;align-items:center;justify-content:center;height:18px;padding:0 6px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28));border-radius:5px;background:transparent;color:var(--dsw-alias-label-secondary,#8d7c60);font:inherit;font-size:11px;line-height:1;cursor:pointer}",
			".t01e_copyBtn:hover{color:#b8871a;border-color:rgba(217,165,32,.6);background:rgba(217,165,32,.12)}",
			".t01e_snippet{margin:6px 0 0;color:var(--dsw-alias-label-secondary,#6b6153);font-size:12.5px;line-height:1.55;word-break:break-word}",
			".t01e_mark{background:rgba(247,215,116,.42);color:inherit;border-radius:3px;padding:0 1px}",
			// 打开会话后给命中的那一轮闪一下（官方对话行带 data-chat-turn）
			".t01e_flashRow{animation:t01eFlashRow 1.8s ease-out 1}",
			"@keyframes t01eFlashRow{0%{box-shadow:0 0 0 3px rgba(217,165,32,.95),0 0 24px rgba(217,165,32,.45);background-color:rgba(217,165,32,.22)}70%{box-shadow:0 0 0 2px rgba(217,165,32,.4);background-color:rgba(217,165,32,.08)}100%{box-shadow:none;background-color:transparent}}",
			".t01e_empty{color:var(--dsw-alias-label-secondary,#8d7c60);text-align:center;padding:34px 0}",
			".t01e_noResult{display:flex;flex-direction:column;gap:8px;align-items:center}",
			".t01e_noResultHint{font-size:12px;line-height:1.5;max-width:46em}",
			".t01e_noResultActions{display:flex;gap:8px;flex-wrap:wrap;justify-content:center}",
			".t01e_moreWrap{display:flex;justify-content:center;padding:12px 0 4px}",
			".t01e_moreNote{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary,#8d7c60);text-align:center}",
			// 搜索历史
			".t01e_history{padding:16px 4px 8px}",
			".t01e_historyHead{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px}",
			".t01e_historyTitle{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary,#8d7c60)}",
			".t01e_historyActions{display:flex;gap:6px;flex-wrap:wrap}",
			".t01e_historyList{display:flex;flex-wrap:wrap;gap:8px}",
			".t01e_historyChip{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28));border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary,#6b6153);font:inherit;font-size:12px;line-height:1.4;cursor:pointer}",
			".t01e_historyChip:hover{border-color:rgba(217,165,32,.6);color:#b8871a;background:rgba(217,165,32,.1)}",
			".t01e_historyChip:focus-visible{outline:2px solid #d9a520;outline-offset:1px}",
			".t01e_historyChipEdit{cursor:default;padding-right:6px}",
			".t01e_histRemove{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;padding:0;border:0;border-radius:50%;background:rgba(127,127,127,.14);color:var(--dsw-alias-label-secondary,#6b6153);font:inherit;font-size:13px;line-height:1;cursor:pointer}",
			".t01e_histRemove:hover{background:#b3261e;color:#fff}",
			".t01e_historyClear{color:#b3261e;border-color:rgba(179,38,30,.45)}",
			".t01e_historyClear:hover{background:rgba(179,38,30,.1);color:#b3261e}",
			".t01e_foot{flex:none;padding:5px 10px;border-top:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.2));font-size:11px;line-height:1.35;color:var(--dsw-alias-label-secondary,#807a6c);background:var(--dsw-alias-bg-layer-1,#faf7ef);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
		].join("");
		// #endregion

		// #region 小工具
		const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

		/**
		 * 在当前可见的对话里找某一轮的 DOM 行：官方 ChatView 的 flowItem 带 `data-chat-turn`。
		 * 隐藏的后台会话子树没有尺寸，用宽高过滤掉。
		 */
		function findTurnRow(turn) {
			if (!turn) return null;
			try {
				const rows = document.querySelectorAll('[data-chat-turn="' + turn + '"]');
				for (const row of rows) {
					const rect = row.getBoundingClientRect();
					if (rect.width > 0 && rect.height > 0) return row;
				}
			} catch {
				/* DOM 查询失败就当没找到 */
			}
			return null;
		}

		/**
		 * 打开会话后落到"命中那一轮"：
		 *   1) 等这个会话挂载、拿到 SessionFace（`sessions.binding(id)`）；
		 *   2) `loadThrough(seq)` 把更早的历史翻出来（几百轮的会话必须走这一步）；
		 *   3) 轮询 `[data-chat-turn="N"]`，滚到视口中间并闪一下。
		 * 任何一步超时都安静放弃——会话已经打开，只是不定位（不会打断用户）。
		 */
		async function focusHit(hit) {
			if (clientCtx === null || hit === undefined || hit === null) return;
			if (!hit.turn) return;
			const sessionId = hit.id;
			let binding;
			for (let i = 0; i < 40; i += 1) {
				try {
					const sessions = clientCtx.get("sessions");
					binding = sessions !== undefined && sessions !== null && typeof sessions.binding === "function" ? sessions.binding(sessionId) : undefined;
				} catch {
					binding = undefined;
				}
				if (binding !== undefined && binding !== null && binding.session !== undefined) break;
				await sleep(100);
			}
			if (binding !== undefined && binding !== null && binding.session && typeof binding.session.loadThrough === "function" && hit.seq) {
				try {
					await binding.session.loadThrough(hit.seq);
				} catch {
					/* 翻页失败也继续尝试按轮次找行 */
				}
			}
			for (let i = 0; i < 60; i += 1) {
				const row = findTurnRow(hit.turn);
				if (row !== null) {
					try {
						row.scrollIntoView({ block: "center" });
					} catch {
						/* 某些行可能不可滚动 */
					}
					row.classList.add("t01e_flashRow");
					setTimeout(() => row.classList.remove("t01e_flashRow"), 1900);
					return;
				}
				await sleep(100);
			}
		}

		/** 金色放大镜图标（插件自有识别图形；描边跟随 currentColor）。 */
		function MagnifierIcon(props) {
			const size = props !== null && props !== undefined && typeof props.size === "number" ? props.size : 18;
			return h(
				"svg",
				{
					width: size,
					height: size,
					viewBox: "0 0 24 24",
					fill: "none",
					"aria-hidden": true,
					focusable: "false",
					style: { display: "block" },
				},
				h("circle", { cx: 10.5, cy: 10.5, r: 6.6, stroke: "currentColor", strokeWidth: 2 }),
				h("circle", { cx: 10.5, cy: 10.5, r: 2.4, fill: "currentColor", opacity: 0.35 }),
				h("path", { d: "M15.5 15.5 21 21", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" }),
			);
		}

		/** GET JSON；非 2xx 抛错，便于界面把失败说出来。 */
		async function getJson(route, signal) {
			const response = await fetch(API + route, { cache: "no-store", signal });
			if (!response.ok) throw new Error("HTTP " + response.status);
			return await response.json();
		}

		/** 查询分词：空格分隔、小写（与宿主半边 search 的分词保持一致）。 */
		function termsOf(query) {
			return String(query || "")
				.trim()
				.toLowerCase()
				.split(/\s+/)
				.filter(Boolean);
		}

		/** 把所有命中词都高亮成若干节点（多词、重叠都处理）。 */
		function highlight(text, query) {
			if (typeof text !== "string" || text === "") return text === "" ? null : text;
			const terms = termsOf(query);
			if (!terms.length) return text;
			const haystack = text.toLowerCase();
			const spans = [];
			for (const term of terms) {
				let from = 0;
				let at = haystack.indexOf(term, from);
				while (at !== -1) {
					spans.push([at, at + term.length]);
					from = at + term.length;
					at = haystack.indexOf(term, from);
				}
			}
			if (!spans.length) return text;
			spans.sort((a, b) => a[0] - b[0]);
			const merged = [];
			for (const [start, end] of spans) {
				const last = merged[merged.length - 1];
				if (last !== undefined && start <= last[1]) last[1] = Math.max(last[1], end);
				else merged.push([start, end]);
			}
			const nodes = [];
			let cursor = 0;
			let key = 0;
			for (const [start, end] of merged) {
				if (start > cursor) nodes.push(text.slice(cursor, start));
				nodes.push(h("mark", { key: "m" + key, className: "t01e_mark" }, text.slice(start, end)));
				key += 1;
				cursor = end;
			}
			if (cursor < text.length) nodes.push(text.slice(cursor));
			return nodes;
		}

		/** 时间显示：近 7 天用「今天 14:05 / 周三 14:05」，更早用日期。 */
		function whenOf(ms) {
			if (!ms) return "";
			const date = new Date(ms);
			if (Number.isNaN(date.getTime())) return "";
			const locale = activeLang() === "zh" ? "zh-CN" : "en-US";
			const now = new Date();
			const sameDay = date.toDateString() === now.toDateString();
			const time = date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
			if (sameDay) return tr("today") + " " + time;
			const ageDays = (now.getTime() - date.getTime()) / 86400000;
			if (ageDays >= 0 && ageDays < 7) return date.toLocaleDateString(locale, { weekday: "short" }) + " " + time;
			return date.toLocaleDateString(locale);
		}
		// #endregion

		// #region 组件
		/** 左栏脚部按钮：官方 `sidebar.footer.action`，与 Settings 同排。 */
		function MagnifierButton() {
			const isOpen = useOpen();
			useLocaleTick();
			return h(
				"button",
				{
					type: "button",
					className: "t01e_footBtn",
					"data-open": isOpen ? "true" : "false",
					title: isOpen ? tr("btnCloseTitle") : tr("btnOpenTitle"),
					"aria-label": tr("btnAria"),
					"aria-expanded": isOpen,
					onClick: () => setOpen(!open),
				},
				h(MagnifierIcon, { size: 18 }),
			);
		}

		/** 检索面板：挂在 `shell.overlay`（整帧之上、各列滚动容器之外）。 */
		function SearchOverlay() {
			const isOpen = useOpen();
			useLocaleTick();
			const [query, setQuery] = React.useState("");
			const [hits, setHits] = React.useState([]);
			const [total, setTotal] = React.useState(0);
			const [limit, setLimit] = React.useState(SEARCH_PAGE);
			const [took, setTook] = React.useState(0);
			const [stats, setStats] = React.useState(null);
			const [statsError, setStatsError] = React.useState("");
			const [status, setStatus] = React.useState("idle"); // idle | searching | indexing | error
			const [error, setError] = React.useState("");
			const [notice, setNotice] = React.useState("");
			const [active, setActive] = React.useState(-1);
			const [history, setHistory] = React.useState(loadHistory);
			const [editingHistory, setEditingHistory] = React.useState(false);
			const inputRef = React.useRef(null);
			const composingRef = React.useRef(false);
			/** 回退键连续删字时，中间前缀不是一次新的搜索；链结束只提交最后停留的词。 */
			const lastQueryRef = React.useRef("");
			const backspaceChainRef = React.useRef(false);
			const seq = React.useRef(0);
			const rowRefs = React.useRef([]);
			/** 对账冷却：同一秒内反复开关面板不重复扫盘。 */
			const lastRefresh = React.useRef(0);
			/** 索引状态变化计数：对账完成后用它触发一次"用新索引重搜"。 */
			const [refreshNonce, setRefreshNonce] = React.useState(0);
			const lastProgress = React.useRef("");
			/** 换查询时把结果页大小复位，避免上一查询的"显示更多"状态带到新结果。 */
			const setQueryAndResetLimit = (next) => {
				setLimit(SEARCH_PAGE);
				setQuery(next);
			};
			const recordHistory = (term) => {
				const normalized = normalizeHistoryTerm(term);
				if (normalized === "") return;
				const now = Date.now();
				const lower = normalized.toLowerCase();
				setHistory((prev) => {
					// 只去重同名词并把当前词置顶；不自动删除任何已有的不同搜索词。
					// （旧版"前缀消解"会把先搜过的 dsh、金色 在后来搜 dshws / 金色放大镜 时悄悄删掉。）
					const kept = prev.filter((entry) => entry.term.toLowerCase() !== lower);
					const next = [{ term: normalized, at: now }, ...kept].slice(0, HISTORY_LIMIT);
					saveHistory(next);
					return next;
				});
			};
			const removeHistory = (term) => {
				setHistory((prev) => {
					const next = prev.filter((item) => item.term !== term);
					saveHistory(next);
					return next;
				});
			};
			const clearHistory = () => {
				setHistory(() => {
					saveHistory([]);
					return [];
				});
				setEditingHistory(false);
			};
			React.useEffect(() => {
				if (history.length === 0 && editingHistory) setEditingHistory(false);
			}, [history, editingHistory]);

			// 打开时聚焦输入框；关闭时清掉提示；**并做一次增量对账**（不是全量）。
			React.useEffect(() => {
				if (!isOpen) return undefined;
				setNotice("");
				setHistory(loadHistory());
				setEditingHistory(false);
				const now = Date.now();
				if (now - lastRefresh.current > 3000) {
					lastRefresh.current = now;
					// 打开面板就扫一遍变更：未变文件零读取、变长文件只读尾部，常几十到几百毫秒。
					getJson("refresh").catch(() => {
						/* 失败不打断面板，下面的 stats 会报出来 */
					});
				}
				const timer = setTimeout(() => {
					if (inputRef.current && typeof inputRef.current.focus === "function") inputRef.current.focus();
				}, 30);
				return () => clearTimeout(timer);
			}, [isOpen]);

			// Esc 关闭（capture：官方快捷键服务也听 keydown，浮层的 Esc 优先）。
			React.useEffect(() => {
				if (!isOpen) return undefined;
				const onKeyDown = (event) => {
					if (event.key === "Escape") {
						event.stopPropagation();
						setOpen(false);
					}
				};
				window.addEventListener("keydown", onKeyDown, true);
				return () => window.removeEventListener("keydown", onKeyDown, true);
			}, [isOpen]);

			// 打开期间持续读索引状态：构建中 700ms 一次，空闲 1200ms 一次（单次失败继续重试，别停住）。
			// 打开时会先触发一次增量对账，必须持续轮询才能看到"对账中→完成"的转身，从而重搜一次。
			React.useEffect(() => {
				if (!isOpen) return undefined;
				let alive = true;
				let timer = null;
				const tick = async () => {
					try {
						const next = await getJson("stats");
						if (!alive) return;
						setStats(next);
						setStatsError("");
						const busy = next.progress !== "完成" && next.progress !== "失败";
						timer = setTimeout(tick, busy ? 700 : 1200);
					} catch (caught) {
						if (!alive) return;
						setStatsError(String((caught && caught.message) || caught));
						timer = setTimeout(tick, 1500);
					}
				};
				tick();
				return () => {
					alive = false;
					if (timer !== null) clearTimeout(timer);
				};
			}, [isOpen]);

			// 对账从"进行中/未开始"变成"完成"时，让当前关键词用新索引重搜一次。
			React.useEffect(() => {
				const current = stats === null ? "" : String(stats.progress || "");
				const finished = current === "完成" && lastProgress.current !== "" && lastProgress.current !== "完成";
				lastProgress.current = current;
				if (finished) setRefreshNonce((value) => value + 1);
			}, [stats]);

			// 输入即搜（防抖）。
			React.useEffect(() => {
				const current = query.trim();
				const previous = lastQueryRef.current;
				const shrinking =
					current !== "" &&
					previous !== "" &&
					current.length < previous.length &&
					previous.startsWith(current);
				const growingFromPrefix =
					current !== "" &&
					previous !== "" &&
					current.length > previous.length &&
					current.startsWith(previous);
				if (shrinking) {
					backspaceChainRef.current = true;
				} else if (backspaceChainRef.current) {
					// 回退链结束：继续正向打字时旧前缀只是中间态，不记；清空/换词/关闭时，
					// 只把至少 2 个字符的停留词提交为最终词，避免把回退到第一个字也记进历史。
					if (!growingFromPrefix && previous.length >= 2) recordHistory(previous);
					backspaceChainRef.current = false;
				}
				lastQueryRef.current = current;
			}, [query, isOpen]);

			React.useEffect(() => {
				if (!isOpen) return undefined;
				const needle = query.trim();
				if (needle === "") {
					setHits([]);
					setTotal(0);
					setTook(0);
					setStatus("idle");
					return undefined;
				}
				// 关键词一变就先把旧结果清掉：列表任何时候都只可能显示"当前关键词"的结果，
				// 不会出现"上一次的 25 条占着位置、新结果接在后面"这种混合状态。
				setHits([]);
				setTotal(0);
				setStatus("searching");
				const mine = ++seq.current;
				const controller = new AbortController();
				let retry = null;
				let recordTimer = null;
				const run = async () => {
					const started = performance.now();
					try {
						// `_` 时间戳：即使中间有一层缓存也别把上一个关键词的结果当成新的。
						const payload = await getJson(
							"search?q=" + encodeURIComponent(needle) + "&limit=" + limit + "&_=" + Date.now(),
							controller.signal,
						);
						if (mine !== seq.current) return;
						if (payload.indexing) {
							setStatus("indexing");
							retry = setTimeout(run, RETRY_MS);
							return;
						}
						// 按 id 去重：宿主索引若因多格式副本出现同一会话多次，重复 id 会让 React key 撞车，
						// 列表会卡在旧数据上（2026-11-07 实测事故），这里再兜一层。
						const raw = Array.isArray(payload.hits) ? payload.hits : [];
						const seen = new Set();
						const unique = [];
						for (const hit of raw) {
							if (hit === null || hit === undefined || seen.has(hit.id)) continue;
							seen.add(hit.id);
							unique.push(hit);
						}
						setHits(unique);
						setTotal(
							typeof payload.total === "number"
								? Math.max(unique.length, payload.total - (raw.length - unique.length))
								: unique.length,
						);
						setTook(Math.round(performance.now() - started));
						setStatus("idle");
						setError("");
						// 不在每次按键后立刻记历史：等输入停顿 1.5s 且确有结果才记一次，
						// 避免"五 / 五中 / 五中全 / 五中全会"这类中间前缀全部成为标签。
						if (unique.length > 0 && !backspaceChainRef.current) {
							if (recordTimer !== null) clearTimeout(recordTimer);
							recordTimer = setTimeout(() => {
								recordTimer = null;
								if (mine === seq.current && !composingRef.current) recordHistory(needle);
							}, HISTORY_IDLE_MS);
						}
					} catch (caught) {
						if (caught && caught.name === "AbortError") return;
						if (mine !== seq.current) return;
						setStatus("error");
						setError(String((caught && caught.message) || caught));
					}
				};
				const timer = setTimeout(run, DEBOUNCE_MS);
				return () => {
					clearTimeout(timer);
					if (retry !== null) clearTimeout(retry);
					if (recordTimer !== null) clearTimeout(recordTimer);
					controller.abort();
				};
			}, [query, isOpen, refreshNonce]);

			// 结果换了就把键盘游标复位到"未选中"（避免 Enter 误触上一条结果）。
			React.useEffect(() => {
				setActive(-1);
			}, [hits]);

			// 游标移动时把它滚进可视区（用 nearest，不跳动整个列表）。
			React.useEffect(() => {
				if (active < 0) return;
				const element = rowRefs.current[active];
				if (element && typeof element.scrollIntoView === "function") element.scrollIntoView({ block: "nearest" });
			}, [active]);

			const onInputKeyDown = (event) => {
				if (event.nativeEvent && event.nativeEvent.isComposing) return;
				if (event.key === "ArrowDown") {
					event.preventDefault();
					setActive((current) => Math.min(hits.length - 1, current + 1));
					return;
				}
				if (event.key === "ArrowUp") {
					event.preventDefault();
					setActive((current) => Math.max(0, current - 1));
					return;
				}
				if (event.key === "Enter") {
					event.preventDefault();
					if (query.trim() !== "") recordHistory(query);
					if (active >= 0 && hits[active]) {
						if (event.shiftKey) copyId(hits[active].id);
						else openHit(hits[active]);
					}
				}
			};

			/**
			 * “显示更多”直接请求下一页，不依赖 effect 因 limit 变化重新执行。
			 * 结果到达后一次性替换为完整前缀（1..nextLimit），避免旧结果和新结果混排。
			 */
			const loadMore = async () => {
				const needle = query.trim();
				if (needle === "" || status === "searching" || status === "indexing") return;
				const nextLimit = Math.min(SEARCH_MAX_LIMIT, Math.max(SEARCH_PAGE, limit, hits.length) + SEARCH_PAGE);
				if (nextLimit <= hits.length) return;
				const mine = ++seq.current;
				setStatus("searching");
				try {
					const payload = await getJson(
						"search?q=" + encodeURIComponent(needle) + "&limit=" + nextLimit + "&_=" + Date.now(),
					);
					if (mine !== seq.current) return;
					if (payload.indexing) {
						setStatus("indexing");
						return;
					}
					const raw = Array.isArray(payload.hits) ? payload.hits : [];
					const seen = new Set();
					const unique = [];
					for (const hit of raw) {
						if (hit === null || hit === undefined || seen.has(hit.id)) continue;
						seen.add(hit.id);
						unique.push(hit);
					}
					setHits(unique);
					setTotal(
						typeof payload.total === "number"
							? Math.max(unique.length, payload.total - (raw.length - unique.length))
							: unique.length,
					);
					setTook(0);
					setStatus("idle");
					setError("");
					setLimit(nextLimit);
				} catch (caught) {
					if (mine !== seq.current) return;
					setStatus("error");
					setError(String((caught && caught.message) || caught));
				}
			};

			const reindex = async () => {
				setNotice(tr("noticeReindex"));
				try {
					await getJson("reindex");
					setStats(null);
					const started = Date.now();
					const poll = async () => {
						try {
							const next = await getJson("stats");
							setStats(next);
							if (next.progress !== "完成" && Date.now() - started < 180000) setTimeout(poll, 700);
						} catch (caught) {
							/* 轮询失败继续试 */
						}
					};
					poll();
				} catch (caught) {
					setNotice(tr("noticeReindexFail", { err: String((caught && caught.message) || caught) }));
				}
			};

			const copyId = async (id) => {
				recordHistory(query);
				try {
					if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
						await navigator.clipboard.writeText(id);
						setNotice(tr("noticeCopied", { id }));
						return;
					}
				} catch {
					/* 落到下面的兜底 */
				}
				setNotice(tr("noticeManualCopy", { id }));
			};

			/**
			 * 点结果 = 直接打开那个会话（官方 uiWorkspace.openSession(SessionId)）。
			 * 打不开（老宿主没这个服务 / 会话已归档 / 子代理会话）才退回"复制 id"。
			 */
			const openHit = (hit) => {
				recordHistory(query);
				const uiWorkspace = clientCtx === null ? undefined : clientCtx.get("uiWorkspace");
				if (uiWorkspace !== undefined && uiWorkspace !== null && typeof uiWorkspace.openSession === "function") {
					try {
						uiWorkspace.openSession(hit.id);
						setOpen(false);
						// 落到命中的那一轮（不 await：导航已经发生，定位是尽力而为）。
						void focusHit(hit);
						return;
					} catch (caught) {
						setNotice(tr("noticeOpenFail", { id: hit.id }));
					}
				} else {
					setNotice(tr("noticeNoWorkspace", { id: hit.id }));
				}
				copyId(hit.id);
			};

			if (!isOpen) return null;

			const building = stats !== null && stats.progress !== "完成" && stats.progress !== "失败";
			const pct = stats !== null && stats.total > 0 ? Math.min(100, Math.round((stats.done / stats.total) * 100)) : 0;
			const statsText =
				stats === null
					? statsError !== ""
						? tr("statsNotReady", { err: statsError })
						: tr("statsReading")
					: stats.progress === "完成"
						? tr("statsDone", {
								sessions: stats.sessions,
								docs: stats.docs,
								mode: stats.cacheLoaded ? tr("modeIncremental") : tr("modeFull"),
								ms: stats.ms,
								extra: stats.reused || stats.updated
									? tr("reuse", { reused: stats.reused || 0, updated: stats.updated || 0 })
									: "",
								at: stats.at,
							})
						: stats.progress === "失败"
							? tr("statsFailed", { err: stats.error || tr("unknown") })
							: tr(stats.cacheLoaded ? "statsBuildingInc" : "statsBuildingFull", { sessions: stats.sessions });

			const metaText =
				status === "indexing"
					? tr("metaIndexing")
					: status === "searching"
						? tr("metaSearching")
						: query.trim() === ""
							? tr("metaPrompt")
							: took
								? tr("metaHitsTook", { total, took })
								: tr("metaHits", { total });

			const terms = termsOf(query);

			const rows = hits.map((hit, index) =>
				h(
					"div",
					{
						key: hit.id + "#" + index,
						ref: (element) => {
							rowRefs.current[index] = element;
						},
						className: "t01e_hit",
						"data-active": index === active ? "true" : "false",
						role: "button",
						tabIndex: 0,
						title: tr("rowOpenTitle"),
						onClick: () => openHit(hit),
						onMouseEnter: () => setActive(index),
						onKeyDown: (event) => {
							if (event.key === "Enter" || event.key === " ") {
								event.preventDefault();
								if (event.shiftKey) copyId(hit.id);
								else openHit(hit);
							}
						},
					},
					h(
						"div",
						{ className: "t01e_hitTitle" },
						h("span", { className: "t" }, highlight(hit.title || tr("untitled"), query)),
						hit.where || hit.match
							? h(
									"span",
									{ className: "t01e_badge" },
									(hit.match !== undefined ? hit.match : hit.where) === "cwd" && hit.workspaceTitle
										? h(React.Fragment, null, tr("whereWorkspace") + " · ", highlight(hit.workspaceTitle, query))
										: whereLabel(hit),
								)
							: null,
					),
					h(
						"div",
						{ className: "t01e_hitMeta", title: hit.id + " · " + (hit.cwd || "") },
						h(
							"span",
							{ className: "t01e_metaText" },
							tr("metaRow", { id: hit.id, cwd: hit.cwd || "", time: whenOf(hit.updatedAt), docs: hit.docs }),
						),
						h(
							"button",
							{
								type: "button",
								className: "t01e_copyBtn",
								title: tr("copyTitle"),
								onClick: (event) => {
									event.stopPropagation();
									copyId(hit.id);
								},
							},
							tr("copyBtn"),
						),
					),
					hit.snippet ? h("p", { className: "t01e_snippet" }, highlight(hit.snippet, query)) : null,
				),
			);

			return h(
				"div",
				{
					className: "t01e_backdrop",
					"data-t01e": "1",
					onMouseDown: (event) => {
						if (event.target === event.currentTarget) setOpen(false);
					},
				},
				h(
					"div",
					{
						className: "t01e_panel",
						role: "dialog",
						"aria-modal": "true",
						"aria-label": tr("panelAria"),
					},
					h(
						"div",
						{ className: "t01e_head" },
						h("span", { className: "t01e_headIcon" }, h(MagnifierIcon, { size: 16 })),
						h("span", { className: "t01e_title" }, tr("panelTitle")),
						h("span", { className: "t01e_hint", title: tr("hintTitle", { v: VERSION }) }, tr("hint", { v: VERSION })),
						h("span", { className: "t01e_spacer" }),
						h(
							"button",
							{
								type: "button",
								className: "t01e_btn",
								title: tr("rebuildTitle"),
								onClick: reindex,
							},
							tr("rebuild"),
						),
						h(
							"button",
							{
								type: "button",
								className: "t01e_btn",
								"data-primary": "true",
								title: tr("closeTitle"),
								onClick: () => setOpen(false),
							},
							tr("close"),
						),
					),
					h(
						"div",
						{ className: "t01e_searchRow" },
						h("span", { className: "t01e_searchIcon" }, h(MagnifierIcon, { size: 16 })),
						h("input", {
							ref: inputRef,
							className: "t01e_input",
							type: "text",
							value: query,
							placeholder: tr("placeholder"),
							"aria-label": tr("inputAria"),
							autoComplete: "off",
							spellCheck: false,
							onChange: (event) => { setQueryAndResetLimit(event.target.value); },
							onCompositionStart: () => {
								composingRef.current = true;
							},
							onCompositionEnd: (event) => {
								composingRef.current = false;
								setQueryAndResetLimit(event.target.value);
							},
							onKeyDown: onInputKeyDown,
						}),
						h("span", { className: "t01e_kbd" }, tr("kbd")),
					),
					building
						? h(
								"div",
								{ className: "t01e_barWrap" },
								h("div", { className: "t01e_bar" }, h("i", { style: { width: pct + "%" } })),
								h("div", { className: "t01e_barTxt" }, tr("barProgress", { done: stats.done, total: stats.total, pct })),
							)
						: null,
					h("div", { className: "t01e_meta" }, metaText),
					h(
						"div",
						{
							className: "t01e_list",
							// 关键词一变就整块重建列表容器：哪怕上一批行因为 key 冲突没被正确回收，
							// 旧 DOM 也会随容器一起扔掉，不会出现「旧结果占着前 N 个位置、新结果接在后面」。
							key: "list:" + query,
						},
						status === "error"
							? h("div", { className: "t01e_empty" }, tr("searchError", { err: error }))
							: rows.length === 0
								? h(
										"div",
										{ className: "t01e_empty" },
										query.trim() === ""
											? history.length > 0
												? h(
														"div",
														{ className: "t01e_history" },
														h(
															"div",
															{ className: "t01e_historyHead" },
															h("span", { className: "t01e_historyTitle" }, tr("historyTitle")),
															h(
																"div",
																{ className: "t01e_historyActions" },
																editingHistory
																	? [
																			h(
																				"button",
																				{
																					key: "clear",
																					type: "button",
																					className: "t01e_btn t01e_historyClear",
																					title: tr("historyClearAll"),
																					onClick: clearHistory,
																				},
																				tr("historyClearAll"),
																			),
																			h(
																				"button",
																				{
																					key: "done",
																					type: "button",
																					className: "t01e_btn",
																					"data-primary": "true",
																					title: tr("historyDone"),
																					onClick: () => setEditingHistory(false),
																				},
																				tr("historyDone"),
																			),
																		]
																	: h(
																			"button",
																			{
																				type: "button",
																				className: "t01e_btn",
																				title: tr("historyEditTitle"),
																				onClick: () => setEditingHistory(true),
																			},
																			tr("historyEdit"),
																		),
															),
														),
														h(
															"div",
															{ className: "t01e_historyList" },
															history.map((entry) => {
																const term = entry.term;
																if (editingHistory) {
																	return h(
																		"span",
																		{ key: entry.term, className: "t01e_historyChip t01e_historyChipEdit" },
																		h("span", { className: "t01e_historyTerm" }, term),
																		h(
																			"button",
																			{
																				type: "button",
																				className: "t01e_histRemove",
																				title: tr("historyRemoveTitle"),
																				"aria-label": tr("historyRemoveTitle"),
																				onClick: (event) => {
																					event.stopPropagation();
																					removeHistory(term);
																				},
																			},
																			"×",
																		),
																	);
																}
																return h(
																	"button",
																	{
																		key: entry.term,
																		type: "button",
																		className: "t01e_historyChip",
																		title: tr("historyReuseTitle", { term }),
																		onClick: () => setQueryAndResetLimit(term),
																	},
																	term,
																);
															}),
														),
													)
												: tr("emptyPrompt")
											: status === "indexing"
												? tr("emptyIndexing")
												: status === "searching"
													? tr("emptySearching")
													: h(
															"div",
															{ className: "t01e_noResult" },
															h("div", null, tr("noResult")),
															h("div", { className: "t01e_noResultHint" },
																terms.length > 1
																	? tr("noResultHintMulti")
																	: tr("noResultHintSingle"),
															),
															h(
																"div",
																{ className: "t01e_noResultActions" },
																terms.length > 1
																	? h(
																			"button",
																			{
																				type: "button",
																				className: "t01e_btn",
																				title: tr("onlyFirstTitle"),
																				onClick: () => setQueryAndResetLimit(terms[0]),
																			},
																			tr("onlyFirst", { term: terms[0] }),
																		)
																	: null,
																h(
																	"button",
																	{
																		type: "button",
																		className: "t01e_btn",
																		title: tr("rebuildIncrementalTitle"),
																		onClick: reindex,
																	},
																	tr("rebuild"),
																),
															),
														),
									)
								: h(
										React.Fragment,
										null,
										rows,
										total > hits.length
											? h(
													"div",
													{ className: "t01e_moreWrap" },
													limit < SEARCH_MAX_LIMIT
														? h(
																"button",
																{
																	type: "button",
																	className: "t01e_btn",
																	title: tr("loadMoreTitle"),
																	disabled: status === "searching" || status === "indexing",
																	onClick: loadMore,
																},
																tr("loadMore", { shown: hits.length, total }),
															)
														: h("div", { className: "t01e_moreNote" }, tr("limitReached", { shown: hits.length, total })),
												)
											: null,
									),
					),
					h("div", { className: "t01e_foot", title: statsText }, notice !== "" ? notice : statsText),
				),
			);
		}
		// #endregion

		// #region plugin
		/** 必需服务：座位总账。宿主半边另行 inject webServer（见 index.js）。 */
		const inject = ["slots"];

		/**
		 * 挂一个座位，失败只影响它自己：`inject` 按名字解析声明，形状对不上会 throw，
		 * 顺排注册会让一处失败拖垮后面所有座位（partitioned-view 在真机踩过）。
		 */
		function mountSeat(ctx, name, registration, Component, state) {
			try {
				ctx.slots.inject(name, () => {
					try {
						const disposer = ctx.slots.register(registration, Component);
						state.registered += 1;
						return disposer;
					} catch (error) {
						state.failed.push(name);
						console.warn("[dsh-session-magnifier] 座位注册失败（宿主声明形状可能变了）：" + name, error);
						return undefined;
					}
				});
				state.injected += 1;
				return true;
			} catch (error) {
				state.failed.push(name);
				console.warn("[dsh-session-magnifier] 座位注入失败：" + name, error);
				return false;
			}
		}

		function apply(ctx) {
			clientCtx = ctx;
			// 注册插件词典（宿主 locale 服务）：语言切换时按钮/面板即时重渲染。
			try {
				const locale = ctx.get("locale");
				if (locale !== undefined && locale !== null && typeof locale.register === "function") {
					ctx.effect(() => locale.register(I18N_NS, "zh", TEXTS.zh), "dsh-session-magnifier: locale zh");
					ctx.effect(() => locale.register(I18N_NS, "en", TEXTS.en), "dsh-session-magnifier: locale en");
				}
			} catch (error) {
				console.warn("[dsh-session-magnifier] locale 注册失败", error);
			}
			// 样式随插件卸载一起回收。
			try {
				ctx.effect(() => {
					const style = document.createElement("style");
					style.setAttribute("data-dsh-session-magnifier", "1");
					style.textContent = CSS;
					document.head.appendChild(style);
					return () => {
						style.remove();
					};
				}, "dsh-session-magnifier: styles");
			} catch (error) {
				console.warn("[dsh-session-magnifier] 样式注入失败", error);
			}

			const seats = [
				["sidebar.footer.action", { name: "sidebar.footer.action", id: "dsh-session-magnifier:btn", order: 20 }, MagnifierButton],
				["shell.overlay", { name: "shell.overlay", id: "dsh-session-magnifier:overlay", order: 80 }, SearchOverlay],
			];
			const state = { injected: 0, registered: 0, failed: [] };
			for (const seat of seats) mountSeat(ctx, seat[0], seat[1], seat[2], state);

			// 「活着没」自己说出来：注入成功 ≠ 注册成功。
			try {
				const pending = state.injected - state.registered - state.failed.length;
				console.info(
					"[dsh-session-magnifier] 座位注册 " +
						state.registered +
						"/" +
						seats.length +
						(state.failed.length > 0 ? "（失败：" + state.failed.join("、") + "）" : "") +
						(pending > 0 ? "（还有 " + pending + " 个在等宿主声明）" : "") +
						"；数据源＝宿主半边 " + API,
				);
			} catch (error) {
				// 日志失败不影响功能。
			}
		}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	},
});
