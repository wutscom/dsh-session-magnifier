/**
 * 会话放大镜（Session magnifier）· 索引核心（与宿主无关的纯 Node 模块）
 *
 * 宿主插件 `../index.js`（Cordis 装配 + webServer 同源路由）与可选的独立 HTTP 服务
 * （非宿主进程 / 其它窗口 / 调度器用；不包含在本包内）可复用同一份实现。
 *
 * 能力：扫 `$DSH_HOME/sessions` 多帧 zstd 解码 → 内存全文索引；
 * 索引持久化到 `$DSH_HOME/cache/dsh-session-magnifier/index-v3.json.gz`（两个入口共用同一份缓存），
 * 重启后先加载缓存再逐文件对账：未变零读取、变长只读尾部、变短/新文件整份重解析。
 *
 * 检索语义：空格分词 AND；相关度排序（标题 > 用户消息 > 助理消息 > 仅工作区，同档按命中词数、再按最近活动）。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

/** 会话文件的帧魔数（zstd）。 */
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
/** 持久化缓存格式版本：改了索引结构就 +1（两个入口共用，必须一致）。 */
export const CACHE_SCHEMA = 3;

const ROLE_TITLE = 3;
const ROLE_USER = 2;
const ROLE_ASSISTANT = 1;
const ROLE_CWD = 0;

const yieldToLoop = () => new Promise((resolve) => setImmediate(resolve));

/** 默认会话根目录：DSH_MAGNIFIER_SESSIONS_ROOT > $DSH_HOME/sessions。 */
function defaultSessionsRoot() {
	if (process.env.DSH_MAGNIFIER_SESSIONS_ROOT) return process.env.DSH_MAGNIFIER_SESSIONS_ROOT;
	const home = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
	return path.join(home, "sessions");
}

/** 默认缓存目录：DSH_MAGNIFIER_CACHE_DIR > $DSH_HOME/cache/dsh-session-magnifier。 */
function defaultCacheDir() {
	if (process.env.DSH_MAGNIFIER_CACHE_DIR) return process.env.DSH_MAGNIFIER_CACHE_DIR;
	const home = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
	return path.join(home, "cache", "dsh-session-magnifier");
}

/**
 * 从缓冲区开头解多帧 zstd，逐帧解析成记录，返回记录与已消费到的字节偏移。
 *
 * 逐帧解析而不是先拼成一个巨大字符串再 split：几十 MB 的会话文件拼串再切会产生上 GB 的瞬时内存，
 * 而且"判断累计文本是否以换行结尾"要对整个串做 endsWith（V8 会为此展平 rope，等于 O(n²)）。
 *
 * 只把"整行都已解析"的位置记为已消费：尾部写到一半的帧（或半行）留到下次读，不会吞掉半条记录。
 */
export function readFrames(buf) {
	const positions = [];
	let at = buf.indexOf(ZSTD_MAGIC);
	while (at !== -1) {
		positions.push(at);
		at = buf.indexOf(ZSTD_MAGIC, at + 1);
	}
	const records = [];
	if (positions.length === 0) return { records, consumed: 0 };
	let carry = "";
	let consumed = 0;
	let lastEnd = 0;
	for (let i = 0; i < positions.length; i += 1) {
		const start = positions[i];
		const end = i + 1 < positions.length ? positions[i + 1] : buf.length;
		let chunkText;
		try {
			chunkText = zlib.zstdDecompressSync(buf.subarray(start, end)).toString("utf8");
		} catch {
			// 尾部半截帧（正在写入）——留到下次。
			break;
		}
		lastEnd = end;
		const combined = carry === "" ? chunkText : carry + chunkText;
		const lines = combined.split("\n");
		carry = lines.pop();
		for (const line of lines) {
			if (!line) continue;
			try {
				records.push(JSON.parse(line));
			} catch {
				// 坏行跳过。
			}
		}
		if (carry === "") consumed = end;
	}
	if (carry !== "") {
		// 文件结尾没有换行：整行能解析就算完整并消费，解析不了就是半行，留给下次。
		try {
			records.push(JSON.parse(carry));
			consumed = lastEnd;
		} catch {
			// 半行，保留未消费状态。
		}
	}
	return { records, consumed };
}

/** 从一条事件记录里抽可检索文本。 */
function textOf(record) {
	const out = [];
	const data = record?.data;
	if (!data) return out;
	const content = data.content;
	if (typeof content === "string") {
		if (content.trim()) out.push(content);
		return out;
	}
	if (Array.isArray(content)) {
		for (const part of content) {
			if (part?.type === "text" && typeof part.text === "string" && part.text.trim()) out.push(part.text);
		}
		return out;
	}
	const message = data.message;
	if (Array.isArray(message?.content)) {
		for (const part of message.content) {
			if (part?.type === "text" && typeof part.text === "string" && part.text.trim()) out.push(part.text);
		}
	}
	return out;
}

/** 从会话文件路径反解工作区路径：--D-DSHws-ThinkingOS-- → D:\DSHws\ThinkingOS（~XXXX~ 为 UTF-16 码点）。 */
function workspaceOf(file) {
	try {
		const dir = path.basename(path.dirname(path.dirname(file)));
		let slug = dir.replace(/^--/, "").replace(/--$/, "");
		slug = slug.replace(/(?:~[0-9A-Fa-f]{4})+~/g, (match) => {
			const codes = match.slice(0, -1).split("~").filter(Boolean);
			return String.fromCharCode(...codes.map((hex) => Number.parseInt(hex, 16)));
		});
		const parts = slug.split("-");
		const drive = parts.shift();
		return drive ? `${drive}:\\${parts.join("\\")}` : "";
	} catch {
		return "";
	}
}

/** DSH 的工作区登记表：会话仅凭 cwd 只能拿到路径，显示名称（title）在这里。 */
function workspaceStoreFile(root) {
	return path.join(path.dirname(root), "storages", "workspace.json");
}

function normalizeSessionKey(id) {
	return String(id || "").replace(/^session-/, "");
}

function normalizeFsPath(dir) {
	return String(dir || "").trim().replace(/[\\/]+$/, "").toLowerCase();
}

function readWorkspaceTitles(root) {
	const byPath = new Map();
	const byId = new Map();
	try {
		const payload = JSON.parse(fs.readFileSync(workspaceStoreFile(root), "utf8"));
		const table = payload?.tables?.workspaces;
		if (table && typeof table === "object") {
			for (const workspace of Object.values(table)) {
				if (!workspace || typeof workspace !== "object") continue;
				const title = typeof workspace.title === "string" ? workspace.title.trim() : "";
				if (title === "") continue;
				if (typeof workspace.path === "string" && workspace.path.trim() !== "") {
					byPath.set(normalizeFsPath(workspace.path), title);
				}
				if (Array.isArray(workspace.sessionIds)) {
					for (const id of workspace.sessionIds) {
						if (typeof id === "string" && id !== "") byId.set(normalizeSessionKey(id), title);
					}
				}
			}
		}
	} catch {
		/* 没有 workspace.json 时退回按 cwd 路径匹配 */
	}
	return { byPath, byId };
}

function workspaceTitleOf(session, maps) {
	if (!maps) return "";
	const byId = maps.byId.get(normalizeSessionKey(session.id));
	if (byId !== undefined) return byId;
	return maps.byPath.get(normalizeFsPath(session.cwd)) || "";
}

function computeSessionLower(session) {
	return (
		[session.title, ...(Array.isArray(session.titleAliases) ? session.titleAliases : [])].join("\n") +
		"\n" +
		(session.workspaceTitle || "") +
		"\n" +
		session.cwd +
		"\n" +
		session.docs.map((doc) => doc.text).join("\n")
	).toLowerCase();
}

/** 新建一个空的会话累积器。 */
function emptySession() {
	return { id: "", title: "", titleAliases: [], workspaceTitle: "", cwd: "", createdAt: 0, updatedAt: 0, turns: 0, maxSeq: -1, docs: [] };
}

/** 把一批记录并入会话累积器（幂等：只接受 seq 大于已见最大 seq 的消息记录）。 */
function applyRecords(session, records, docLimit) {
	for (const record of records) {
		if (record === null || typeof record !== "object") continue;
		if (record.type === "session" && record.id && session.id === "") {
			session.id = record.id;
			const created = record.createdAt ? Date.parse(record.createdAt) : 0;
			if (created) session.createdAt = created;
		}
		if (record.type === "session/title" && record.data?.title) {
			// DSH 的标题是事件流：最后一条 session/title 才是界面显示名。
			// 首条常常只是 fallback（用户消息截断），之后还有 user / provider 生成的正式标题。
			session.title = record.data.title;
			if (!Array.isArray(session.titleAliases)) session.titleAliases = [];
			if (!session.titleAliases.includes(record.data.title)) session.titleAliases.push(record.data.title);
		}
		if (typeof record.time === "number") session.updatedAt = Math.max(session.updatedAt, record.time);
		if (record.type === "turn/start") session.turns += 1;
		if (!session.cwd) {
			if (record.data?.cwd) session.cwd = record.data.cwd;
			else if (record.cwd) session.cwd = record.cwd;
		}
		if (record.type !== "user/message" && record.type !== "assistant/message") continue;
		if (record.type === "user/message" && record.data?.source?.kind !== "user") continue;
		const parts = textOf(record);
		if (!parts.length) continue;
		const seq = typeof record.seq === "number" ? record.seq : 0;
		if (seq <= session.maxSeq) continue;
		if (!session.cwd && record.data?.cwd) session.cwd = record.data.cwd;
		const body = parts.join("\n");
		session.docs.push({
			seq,
			type: record.type === "user/message" ? "u" : "a",
			turn: session.turns,
			text: body.length > docLimit ? body.slice(0, docLimit) : body,
		});
		session.maxSeq = seq;
	}
}

/** 收尾：补默认值并算好小写检索串。 */
function finalizeSession(session, file) {
	if (session.id === "") session.id = path.basename(path.dirname(file)).replace(/^session-/, "");
	if (session.title === "") session.title = "(未命名会话)";
	if (!Array.isArray(session.titleAliases)) session.titleAliases = [];
	if (typeof session.workspaceTitle !== "string") session.workspaceTitle = "";
	if (session.cwd === "") session.cwd = workspaceOf(file);
	session.lower = computeSessionLower(session);
	return session;
}

/** 整份解析一个会话文件 → { session, consumed }。 */
function loadSession(file, docLimit) {
	const buf = fs.readFileSync(file);
	const { records, consumed } = readFrames(buf);
	const session = emptySession();
	applyRecords(session, records, docLimit);
	return { session: finalizeSession(session, file), consumed };
}

/** 尾部增量：只读上次偏移之后的新帧并并入（按 seq 幂等，重复读不会重复计数）。 */
function appendTail(file, entry, docLimit) {
	const stat = fs.statSync(file);
	const buf = fs.readFileSync(file);
	const { records, consumed } = readFrames(buf.subarray(entry.consumed));
	if (consumed > 0) {
		applyRecords(entry.session, records, docLimit);
		entry.consumed += consumed;
	}
	entry.mtimeMs = stat.mtimeMs;
	entry.size = stat.size;
	finalizeSession(entry.session, file);
	return entry;
}

/**
 * 收集会话文件：`sessions/<工作区>/<会话目录>/session[.vN].jsonl[.zstd]`。
 * 同一会话目录可能有多份格式副本（id 相同），只取**版本最高**的一份，同版本取 mtime 最新。
 */
function collectFiles(root) {
	const picked = [];
	const pickInSessionDir = (dir) => {
		let entries;
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		let best = null;
		for (const entry of entries) {
			if (!entry.isFile()) continue;
			const match = /^session(?:\.v(\d+))?\.jsonl(?:\.zstd)?$/.exec(entry.name);
			if (match === null) continue;
			const full = path.join(dir, entry.name);
			let stat;
			try {
				stat = fs.statSync(full);
			} catch {
				continue;
			}
			const version = Number(match[1] || 0);
			if (best === null || version > best.version || (version === best.version && stat.mtimeMs > best.mtimeMs)) {
				best = { file: full, version, mtimeMs: stat.mtimeMs };
			}
		}
		if (best !== null) picked.push(best.file);
	};
	const walk = (dir, depth) => {
		let entries;
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		if (depth === 2) {
			pickInSessionDir(dir);
			return;
		}
		for (const entry of entries) {
			if (!entry.isDirectory()) continue;
			walk(path.join(dir, entry.name), depth + 1);
		}
	};
	walk(root, 0);
	return picked;
}

/** 同一个会话 id 只保留信息量最大的一份。 */
function dedupeById(sessions) {
	const byId = new Map();
	for (const session of sessions) {
		const prev = byId.get(session.id);
		if (prev === undefined) {
			byId.set(session.id, session);
			continue;
		}
		const better =
			session.docs.length > prev.docs.length ||
			(session.docs.length === prev.docs.length && session.updatedAt > prev.updatedAt);
		if (better) byId.set(session.id, session);
	}
	return [...byId.values()];
}

/** 把一条消息里命中的词都找出来。 */
function matchDoc(lowerText, terms) {
	let matched = 0;
	let firstAt = -1;
	let firstTerm = "";
	for (const term of terms) {
		const at = lowerText.indexOf(term);
		if (at === -1) continue;
		matched += 1;
		if (firstAt === -1 || at < firstAt) {
			firstAt = at;
			firstTerm = term;
		}
	}
	return { matched, firstAt, firstTerm };
}

/**
 * 创建一个索引实例。
 * @param {object} options
 * @param {string} [options.sessionsRoot] 会话根目录（默认按环境变量/DSH_HOME 推断）
 * @param {string} [options.cacheDir] 缓存目录（两个入口共用同一份缓存）
 * @param {number} [options.docLimit] 单条消息入索引的截断长度（默认 Infinity：默认全文不截断）
 * @param {number} [options.hitLimit] 单次搜索最多返回多少条会话
 */
export function createSessionsIndex(options = {}) {
	const docLimit = options.docLimit ?? Infinity;
	const hitLimit = options.hitLimit ?? 40;
	const rootOf = options.sessionsRoot ? () => options.sessionsRoot : defaultSessionsRoot;
	const cacheDirOf = options.cacheDir ? () => options.cacheDir : defaultCacheDir;

	const state = {
		index: [],
		entries: new Map(),
		workspaces: { byPath: new Map(), byId: new Map() },
		stats: {
			sessions: 0,
			docs: 0,
			ms: 0,
			at: "",
			progress: "待构建",
			done: 0,
			total: 0,
			reused: 0,
			updated: 0,
			cacheLoaded: false,
		},
		error: "",
		building: null,
		root: "",
		/** 上一次完整对账完成的时刻（ms）；用于"打开面板自动增量刷新"的冷却判断。 */
		lastBuiltAt: 0,
	};

	function cacheFile() {
		return path.join(cacheDirOf(), "index-v" + CACHE_SCHEMA + ".json.gz");
	}

	function loadCache(root) {
		let raw;
		try {
			raw = fs.readFileSync(cacheFile());
		} catch {
			return false;
		}
		try {
			const payload = JSON.parse(zlib.gunzipSync(raw).toString("utf8"));
			if (payload.schema !== CACHE_SCHEMA || payload.root !== root) return false;
			const entries = new Map();
			for (const [file, entry] of Object.entries(payload.files || {})) {
				const session = entry.session;
				if (!session || !Array.isArray(session.docs)) continue;
				finalizeSession(session, file);
				entries.set(file, { mtimeMs: entry.mtimeMs || 0, size: entry.size || 0, consumed: entry.consumed || 0, session });
			}
			state.entries = entries;
			state.index = dedupeById([...entries.values()].map((entry) => entry.session));
			return true;
		} catch {
			return false;
		}
	}

	async function saveCache(root) {
		try {
			const files = {};
			for (const [file, entry] of state.entries) {
				files[file] = { mtimeMs: entry.mtimeMs, size: entry.size, consumed: entry.consumed, session: entry.session };
			}
			const payload = { schema: CACHE_SCHEMA, root, builtAt: new Date().toISOString(), files };
			const target = cacheFile();
			fs.mkdirSync(path.dirname(target), { recursive: true });
			const tmp = target + ".tmp";
			const gz = await new Promise((resolve, reject) => {
				zlib.gzip(JSON.stringify(payload), (error, buffer) => error ? reject(error) : resolve(buffer));
			});
			await fs.promises.writeFile(tmp, gz);
			await fs.promises.rename(tmp, target);
		} catch (error) {
			try {
				console.warn("[dsh-session-magnifier] 缓存写入失败：" + String((error && error.message) || error));
			} catch {
				/* ignore */
			}
		}
	}

	function build(buildOptions = {}) {
		if (state.building) return state.building;
		const force = buildOptions.force === true;
		// 注意：**不要在异步体里写 state.building = null**。
		// 小索引（例如只有 1 个文件）会让异步体在"给 state.building 赋值"之前就跑完，
		// 于是这里会留下一个永远 truthy 的已解决 promise，后续 build/refresh 全部空转
		// （2026-12-05 实测：打开面板的增量刷新拿不到新内容，就是这个原因）。
		// 统一用 finally + 身份比较清理，并且赋值发生在创建之后。
		let running;
		running = (async () => {
			const started = Date.now();
			state.root = rootOf();
			const files = collectFiles(state.root);
			if (!force && state.entries.size === 0) {
				state.stats.cacheLoaded = loadCache(state.root);
			}
			if (force) {
				state.entries = new Map();
				state.index = [];
				state.stats.cacheLoaded = false;
			}
			const alive = new Set(files);
			// state.entries 会在循环里被"当前进度"的 next 逐段替换，缓存查找必须用这份固定引用。
			const previous = state.entries;
			for (const key of [...previous.keys()]) if (!alive.has(key)) previous.delete(key);
			state.stats = { ...state.stats, progress: "构建中", done: 0, total: files.length, at: "", reused: 0, updated: 0 };
			const next = new Map();
			let reused = 0;
			let updated = 0;
			let lastYield = Date.now();
			for (let i = 0; i < files.length; i += 1) {
				const file = files[i];
				let stat = null;
				try {
					stat = fs.statSync(file);
				} catch {
					// 文件刚被删除。
				}
				const cached = previous.get(file);
				try {
					if (cached && stat && stat.size === cached.size && stat.mtimeMs === cached.mtimeMs) {
						next.set(file, cached);
						reused += 1;
					} else if (cached && stat && stat.size > cached.size && cached.consumed > 0) {
						next.set(file, appendTail(file, cached, docLimit));
						updated += 1;
					} else {
						const fresh = loadSession(file, docLimit);
						next.set(file, {
							mtimeMs: stat?.mtimeMs ?? 0,
							size: stat?.size ?? 0,
							consumed: fresh.consumed,
							session: fresh.session,
						});
						updated += 1;
					}
				} catch {
					if (cached) next.set(file, cached);
				}
				if (i % 4 === 3 || Date.now() - lastYield > 40) {
					lastYield = Date.now();
					state.entries = next;
					state.index = dedupeById([...next.values()].map((entry) => entry.session).filter((session) => session.docs.length > 0));
					state.stats = { ...state.stats, done: i + 1, sessions: state.index.length, reused, updated };
					await yieldToLoop();
				}
			}
			state.entries = next;
			// 工作区显示名以 workspace.json 为准（目录名/工作区 title 可以不同，例如 ThinkingOS ↔ tOS）；
			// 每次对账都重读，工作区改名不需要重读任何会话文件即可生效。
			state.workspaces = readWorkspaceTitles(state.root);
			for (const entry of state.entries.values()) {
				const session = entry.session;
				session.workspaceTitle = workspaceTitleOf(session, state.workspaces);
				session.lower = computeSessionLower(session);
			}
			state.index = dedupeById([...next.values()].map((entry) => entry.session).filter((session) => session.docs.length > 0));
			state.stats = {
				sessions: state.index.length,
				docs: state.index.reduce((sum, session) => sum + session.docs.length, 0),
				ms: Date.now() - started,
				at: new Date().toLocaleString("zh-CN"),
				progress: "完成",
				done: files.length,
				total: files.length,
				reused,
				updated,
				cacheLoaded: state.stats.cacheLoaded,
			};
			state.error = "";
			await saveCache(state.root);
			state.lastBuiltAt = Date.now();
		})()
			.catch((error) => {
				state.error = String((error && error.message) || error);
				state.stats = { ...state.stats, progress: "失败" };
			})
			.finally(() => {
				if (state.building === running) state.building = null;
			});
		state.building = running;
		return running;
	}

	/** 按需建索引：第一次查询/问状态时才开始扫盘。 */
	function ensure() {
		if (state.building) return;
		if (state.index.length > 0) return;
		if (state.stats.progress === "失败") return;
		build();
	}

	/**
	 * 打开检索面板时做一次增量对账（不是全量）：
	 * 未变文件零读取、变长文件只读尾部，通常几十到几百毫秒。
	 * `minAgeMs` 是冷却：刚建完没多久就不再扫盘，避免反复开关面板时抖动。
	 */
	function refresh(refreshOptions = {}) {
		if (state.building) return state.building;
		const minAgeMs = typeof refreshOptions.minAgeMs === "number" ? refreshOptions.minAgeMs : 0;
		if (state.index.length > 0 && Date.now() - state.lastBuiltAt < minAgeMs) return undefined;
		return build();
	}

	/** 检索：空格分词 AND；标题命中 > 用户消息 > 助理消息 > 仅工作区；同档按命中词数、再按最近活动。 */
	function search(rawQuery, limit = hitLimit) {
		const text = String(rawQuery || "").trim().toLowerCase();
		if (!text) return { total: 0, hits: [] };
		const terms = text.split(/\s+/).filter(Boolean);
		if (terms.length === 0) return { total: 0, hits: [] };
		const hits = [];
		const seen = new Set();
		for (const session of state.index) {
			if (seen.has(session.id)) continue;
			let allTerms = true;
			for (const term of terms) {
				if (session.lower.indexOf(term) === -1) {
					allTerms = false;
					break;
				}
			}
			if (!allTerms) continue;
			seen.add(session.id);

			const titleLower = [session.title, ...(Array.isArray(session.titleAliases) ? session.titleAliases : [])].join("\n").toLowerCase();
			const workspaceLower = ((session.workspaceTitle || "") + "\n" + session.cwd).toLowerCase();
			let titleHit = false;
			let cwdHit = false;
			for (const term of terms) {
				if (titleLower.indexOf(term) !== -1) titleHit = true;
				if (workspaceLower.indexOf(term) !== -1) cwdHit = true;
			}

			let best = null;
			for (const doc of session.docs) {
				const lower = doc.text.toLowerCase();
				const found = matchDoc(lower, terms);
				if (found.matched === 0) continue;
				if (best === null || found.matched > best.matched) {
					best = { doc, lower, ...found };
					if (best.matched === terms.length) break;
				}
			}

			const role = titleHit ? ROLE_TITLE : best !== null ? (best.doc.type === "u" ? ROLE_USER : ROLE_ASSISTANT) : ROLE_CWD;

			let snippet = "";
			if (best !== null) {
				const docText = best.doc.text;
				const from = Math.max(0, best.firstAt - 60);
				const to = Math.min(docText.length, best.firstAt + best.firstTerm.length + 90);
				snippet = (from > 0 ? "…" : "") + docText.slice(from, to).replace(/\s+/g, " ") + (to < docText.length ? "…" : "");
			}
			hits.push({
				id: session.id,
				title: session.title,
				workspaceTitle: session.workspaceTitle || "",
				cwd: session.cwd,
				updatedAt: session.updatedAt,
				docs: session.docs.length,
				snippet,
				// 标题命中优先于正文命中（即使同一条消息里也出现了关键词）。
				where: titleHit ? "标题" : best !== null ? (best.doc.type === "u" ? "用户" : "助理") : "工作区",
				// 稳定的机器可读命中类型（客户端按界面语言本地化；where 保留给旧页面/调用方）。
				match: titleHit ? "title" : best !== null ? (best.doc.type === "u" ? "user" : "assistant") : "cwd",
				// 命中位置：turn 用于打开会话后落到那一轮（官方对话行带 data-chat-turn），
				// seq 用于先 loadThrough(seq) 把更早的历史翻出来。
				turn: best !== null ? best.doc.turn : 0,
				seq: best !== null ? best.doc.seq : 0,
				score: role,
				matched: best !== null ? best.matched : 0,
			});
		}
		hits.sort((a, b) => {
			if (b.score !== a.score) return b.score - a.score;
			if (b.matched !== a.matched) return b.matched - a.matched;
			return b.updatedAt - a.updatedAt;
		});
		return { total: hits.length, hits: hits.slice(0, limit) };
	}

	return {
		build,
		ensure,
		refresh,
		search,
		stats: () => state.stats,
		error: () => state.error,
		lastBuiltAt: () => state.lastBuiltAt,
		sessionsRoot: rootOf,
		cacheFile,
		loadCache,
		saveCache,
	};
}
