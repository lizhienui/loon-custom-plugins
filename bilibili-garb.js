/**
 * bilibiliEx 扩展脚本：本地解锁 B 站个性装扮（独立皮肤 + 独立加载动画）
 * 适配 Loon 3.5.1+
 *
 * 原理：
 * 1. 拦截装扮商城套装详情接口 (/x/garb/v2/mall/suit/detail 或 /x/garb/mall/item/suit/v2)，
 *    自动提取其中的 skin / loading 资源并缓存到 $persistentStore。
 * 2. 拦截客户端皮肤下发接口 (/x/resource/show/skin)，
 *    分别替换 data.user_equip（皮肤）与 data.load_equip（加载动画），支持自由混搭。
 */

const STORE_KEY = "BiliBiliEx.GarbSkin";
const SETTINGS_KEY = "BiliBiliEx.Settings";

function parseBool(val, defaultVal) {
	if (typeof val === "boolean") return val;
	if (typeof val === "number") return val !== 0;
	if (typeof val === "string") {
		const lower = val.trim().toLowerCase();
		if (lower === "true" || lower === "1") return true;
		if (lower === "false" || lower === "0") return false;
	}
	return defaultVal;
}

function getArgs() {
	const raw = typeof $argument === "object" && $argument !== null ? $argument : {};
	let stored = {};
	try {
		const text = $persistentStore.read(SETTINGS_KEY);
		if (text) stored = JSON.parse(text) || {};
	} catch (_) {}
	const skinId =
		"garbSkinId" in stored
			? String(stored.garbSkinId || "").trim()
			: "garbSuitId" in stored
				? String(stored.garbSuitId || "").trim()
				: String(raw["装扮套装ID"] || "").trim();
	const loadingId =
		"garbLoadingId" in stored
			? String(stored.garbLoadingId || "").trim()
			: String(raw["加载动画套装ID"] || "").trim();
	return {
		enable: "garbUnlock" in stored ? parseBool(stored.garbUnlock, true) : parseBool(raw["解锁个性装扮"], true),
		autoCapture: "garbAutoCapture" in stored ? parseBool(stored.garbAutoCapture, true) : parseBool(raw["浏览自动切换装扮"], true),
		skinId,
		loadingId,
	};
}

function buildUserEquip(skinItem) {
	if (!skinItem || typeof skinItem !== "object") return null;
	const props = skinItem.properties || {};
	if (!props.package_url) return null;

	return {
		id: Number(skinItem.item_id) || 0,
		name: skinItem.name || "自定义装扮",
		preview: props.image_preview_small || props.image_cover || "",
		ver: Number(props.ver) || Math.floor(Date.now() / 1000),
		package_url: props.package_url,
		package_md5: props.package_md5 || "",
		data: {
			color_mode: props.color_mode || "light",
			color: props.color || "",
			color_second_page: props.color_second_page || "",
			tail_color: props.tail_color || "",
			tail_color_selected: props.tail_color_selected || "",
			tail_icon_ani: props.tail_icon_ani === "true" || props.tail_icon_ani === true,
			tail_icon_ani_mode: props.tail_icon_ani_mode || "",
			tail_icon_mode: props.tail_icon_mode || "img",
			tail_bg: props.tail_bg || "",
			head_bg: props.head_bg || "",
			head_myself_bg: props.head_myself_bg || "",
			head_tab_bg: props.head_tab_bg || "",
			side_bg: props.side_bg || "",
			side_bg_bottom: props.side_bg_bottom || "",
		},
	};
}

function buildLoadEquip(loadingItem) {
	if (!loadingItem || typeof loadingItem !== "object") return null;
	const props = loadingItem.properties || {};
	if (!props.loading_url) return null;

	return {
		id: Number(loadingItem.item_id) || 0,
		name: loadingItem.name || "自定义加载动画",
		ver: Number(props.ver) || Math.floor(Date.now() / 1000),
		loading_url: props.loading_url,
	};
}

function extractPartsFromSuitDetail(data) {
	if (!data || typeof data !== "object") return { skin: null, loading: null };
	const suitItems = data.suit_items || {};
	const skinList = Array.isArray(suitItems.skin) ? suitItems.skin : [];
	const loadingList = Array.isArray(suitItems.loading) ? suitItems.loading : [];
	const suitId = String(data.item_id || "");
	const suitName = data.name || "";

	const userEquip = buildUserEquip(skinList[0]);
	const loadEquip = buildLoadEquip(loadingList[0]);

	return {
		skin: userEquip ? { suitId, suitName: suitName || userEquip.name, user_equip: userEquip } : null,
		loading: loadEquip ? { suitId, suitName: suitName || loadEquip.name, load_equip: loadEquip } : null,
	};
}

function readCache() {
	try {
		const text = $persistentStore.read(STORE_KEY);
		if (!text) return { skin: null, loading: null };
		const obj = JSON.parse(text);
		if (obj && (obj.skin || obj.loading)) {
			return { skin: obj.skin || null, loading: obj.loading || null };
		}
		// 兼容旧版缓存格式
		if (obj && obj.user_equip) {
			return {
				skin: { suitId: obj.suitId || "", suitName: obj.suitName || "", user_equip: obj.user_equip },
				loading: obj.load_equip ? { suitId: obj.suitId || "", suitName: obj.suitName || "", load_equip: obj.load_equip } : null,
			};
		}
	} catch (_) {}
	return { skin: null, loading: null };
}

function saveCache(cache) {
	$persistentStore.write(JSON.stringify({ skin: cache.skin || null, loading: cache.loading || null, updatedAt: Date.now() }), STORE_KEY);
}

function fetchSuitById(suitId, cb) {
	const url = `https://api.bilibili.com/x/garb/v2/mall/suit/detail?item_id=${encodeURIComponent(suitId)}&part=suit`;
	$httpClient.get({ url }, (err, resp, data) => {
		if (err || !data) return cb(null);
		try {
			const json = JSON.parse(data);
			if (json && json.code === 0 && json.data) {
				return cb(extractPartsFromSuitDetail(json.data));
			}
		} catch (_) {}
		cb(null);
	});
}

function applyToSkinResponse(bodyObj, skinEntry, loadingEntry) {
	if (!bodyObj || typeof bodyObj !== "object" || !bodyObj.data) return bodyObj;
	if (skinEntry && skinEntry.user_equip) {
		bodyObj.data.user_equip = skinEntry.user_equip;
	}
	if (loadingEntry && loadingEntry.load_equip) {
		bodyObj.data.load_equip = loadingEntry.load_equip;
	}
	return bodyObj;
}

(function main() {
	const args = getArgs();
	if (!args.enable) {
		$done({});
		return;
	}

	const url = ($request && $request.url) || "";
	const rawBody = ($response && $response.body) || "";
	if (!rawBody) {
		$done({});
		return;
	}

	let bodyObj;
	try {
		bodyObj = JSON.parse(rawBody);
	} catch (_) {
		$done({});
		return;
	}

	// 1. 装扮商城套装详情页：自动捕获皮肤与加载动画
	if (/\/x\/garb\/(v2\/mall\/suit\/detail|mall\/item\/suit\/v2)/.test(url)) {
		if (args.autoCapture && bodyObj && bodyObj.code === 0 && bodyObj.data) {
			const parts = extractPartsFromSuitDetail(bodyObj.data);
			if (parts.skin || parts.loading) {
				const cache = readCache();
				if (parts.skin) cache.skin = parts.skin;
				if (parts.loading) cache.loading = parts.loading;
				saveCache(cache);
				const label = [parts.skin ? "皮肤" : "", parts.loading ? "加载动画" : ""].filter(Boolean).join("+");
				if (typeof $notification !== "undefined" && $notification.post) {
					$notification.post(
						"bilibiliEx 个性装扮",
						`已捕获${label}：${bodyObj.data.name || ""}`,
						"重启 B 站客户端即可生效"
					);
				}
			}
		}
		$done({});
		return;
	}

	// 2. 皮肤下发接口：分别解析并注入皮肤与加载动画
	if (/\/x\/resource\/show\/skin/.test(url)) {
		const cache = readCache();
		const needSkinFetch = Boolean(args.skinId && (!cache.skin || cache.skin.suitId !== args.skinId));
		const needLoadingFetch = Boolean(args.loadingId && (!cache.loading || cache.loading.suitId !== args.loadingId));

		const finish = () => {
			if (!cache.skin && !cache.loading) {
				$done({});
				return;
			}
			applyToSkinResponse(bodyObj, cache.skin, cache.loading);
			$done({ body: JSON.stringify(bodyObj) });
		};

		if (!needSkinFetch && !needLoadingFetch) {
			finish();
			return;
		}

		let pending = (needSkinFetch ? 1 : 0) + (needLoadingFetch ? 1 : 0);
		const onOneDone = () => {
			pending -= 1;
			if (pending <= 0) {
				saveCache(cache);
				finish();
			}
		};

		if (needSkinFetch) {
			fetchSuitById(args.skinId, (parts) => {
				if (parts && parts.skin) cache.skin = parts.skin;
				if (!args.loadingId && parts && parts.loading) cache.loading = parts.loading;
				onOneDone();
			});
		}

		if (needLoadingFetch) {
			fetchSuitById(args.loadingId, (parts) => {
				if (parts && parts.loading) cache.loading = parts.loading;
				onOneDone();
			});
		}
		return;
	}

	$done({});
})();
