/**
 * 会话放大镜（Session magnifier）· 宿主半边（Host half）
 *
 * 只做 Cordis 装配：把索引内核（`./lib/core.mjs`）挂到宿主**已有的** webServer 上，
 * 提供同源路由 `dsh-session-magnifier/api/{stats,search,reindex}` 给浏览器半边用。
 *
 * 索引/检索/缓存逻辑全部在 core.mjs（可选的独立 HTTP 服务也可复用该内核，但独立服务不包含在本包内）。
 *
 * 不起独立进程、不监听新端口、不嵌 iframe；每个请求先过 composition 的
 * `connection.requestRejection(req)` 信任栅栏（这是官方 host 路由的通用做法）。
 */
import { createSessionsIndex } from "./lib/core.mjs";

/** 插件在网址里的固定前缀（与 client.js 的相对路径一一对应）。 */
const ROUTE_PREFIX = "/dsh-session-magnifier";

/** 索引实例：随宿主进程存活；懒建（第一次查状态/搜索时才扫盘）。 */
const index = createSessionsIndex();

/** JSON 响应（no-store：索引状态是活的事实）。 */
function sendJson(res, status, payload) {
	res.statusCode = status;
	res.setHeader("content-type", "application/json; charset=utf-8");
	res.setHeader("cache-control", "no-store");
	res.end(JSON.stringify(payload));
}

/** 解析 URL（handler 只拿得到 req.url 的相对形式）。 */
function urlOf(req) {
	try {
		return new URL(String(req.url), "http://localhost");
	} catch {
		return null;
	}
}

export const inject = ["webServer", "connection"];

export function apply(ctx) {
	/** 信任栅栏：有 connection 服务就按它的判定拒绝，没有（非 Web 组合）就不拦。 */
	const rejected = (req, res) => {
		const connection = ctx.get("connection");
		if (!connection || typeof connection.requestRejection !== "function") return false;
		let rejection;
		try {
			rejection = connection.requestRejection(req);
		} catch {
			rejection = 500;
		}
		if (rejection === undefined) return false;
		res.statusCode = rejection;
		res.end();
		return true;
	};

	ctx.effect(
		() =>
			ctx.webServer.register({
				kind: "prefix",
				path: ROUTE_PREFIX,
				handler: (req, res) => {
					if (rejected(req, res)) return;
					const url = urlOf(req);
					if (url === null) {
						sendJson(res, 400, { error: "bad url" });
						return;
					}
					const route = url.pathname.slice(ROUTE_PREFIX.length) || "/";
					if (route === "/api/stats") {
						index.ensure();
						sendJson(res, 200, { ...index.stats(), error: index.error() });
						return;
					}
					if (route === "/api/reindex") {
						const force = url.searchParams.get("force") === "1";
						index.build({ force });
						sendJson(res, 200, { ok: true, force });
						return;
					}
					if (route === "/api/refresh") {
						// 打开面板时的**增量**对账：未变文件零读取、变长文件只读尾部。
						// 冷却 3 秒，避免反复开关面板时扫盘抖动。
						index.refresh({ minAgeMs: 3000 });
						sendJson(res, 200, { ok: true, ...index.stats() });
						return;
					}
					if (route === "/api/search") {
						if (index.stats().sessions === 0 && index.stats().progress !== "完成") {
							index.ensure();
							sendJson(res, 200, { total: 0, hits: [], indexing: true, stats: index.stats() });
							return;
						}
						const rawLimit = url.searchParams.get("limit");
						let limit;
						if (rawLimit !== null) {
							const parsed = Number(rawLimit);
							if (Number.isFinite(parsed) && parsed > 0) limit = Math.min(200, Math.floor(parsed));
						}
						sendJson(res, 200, index.search(url.searchParams.get("q") || "", limit));
						return;
					}
					sendJson(res, 404, { error: "not found" });
				},
			}),
		"dsh-session-magnifier: 会话检索路由",
	);
}
