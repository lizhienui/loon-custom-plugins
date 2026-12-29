/**
 * bilibiliEx 扩展脚本：本地解锁 B 站个性装扮（主题皮肤 + 加载动画）
 * 适配 Loon 3.5.1+
 *
 * 原理：
 * 1. 拦截装扮商城套装详情接口 (/x/garb/v2/mall/suit/detail 或 /x/garb/mall/item/suit/v2)，
 *    自动提取其中的 skin / loading 资源并缓存到 $persistentStore。
 * 2. 拦截客户端皮肤下发接口 (/x/resource/show/skin)，
 *    将 data.user_equip（以及可选的 data.load_equip）替换为缓存或指定 item_id 的装扮数据。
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
	return {
		enable: "garbUnlock" in stored ? parseBool(stored.garbUnlock, true) : parseBool(raw["解锁个性装扮"], true),
		autoCapture: "garbAutoCapture" in stored ? parseBool(stored.garbAutoCapture, true) : parseBool(raw["浏览自动切换装扮"], true),
		suitId: "garbSuitId" in stored ? String(stored.garbSuitId || "").trim() : String(raw["装扮套装ID"] || "").trim(),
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

function extractGarbFromSuitDetail(data) {
	if (!data || typeof data !== "object") return null;
	const suitItems = data.suit_items || {};
	const skinList = Array.isArray(suitItems.skin) ? suitItems.skin : [];
	const loadingList = Array.isArray(suitItems.loading) ? suitItems.loading : [];

	const userEquip = buildUserEquip(skinList[0]);
	if (!userEquip) return null;

	return {
		suitId: String(data.item_id || ""),
		suitName: data.name || userEquip.name,
		user_equip: userEquip,
		load_equip: buildLoadEquip(loadingList[0]),
		updatedAt: Date.now(),
	};
}

function readCachedGarb() {
	try {
		const text = $persistentStore.read(STORE_KEY);
		return text ? JSON.parse(text) : null;
	} catch (_) {
		return null;
	}
}

function saveCachedGarb(garb) {
	$persistentStore.write(JSON.stringify(garb), STORE_KEY);
}

function fetchSuitById(suitId, cb) {
	const url = `https://api.bilibili.com/x/garb/v2/mall/suit/detail?item_id=${encodeURIComponent(suitId)}&part=suit`;
	$httpClient.get({ url }, (err, resp, data) => {
		if (err || !data) return cb(null);
		try {
			const json = JSON.parse(data);
			if (json && json.code === 0 && json.data) {
				const garb = extractGarbFromSuitDetail(json.data);
				if (garb) {
					saveCachedGarb(garb);
					return cb(garb);
				}
			}
		} catch (_) {}
		cb(null);
	});
}

function applyGarbToSkinResponse(bodyObj, garb) {
	if (!bodyObj || typeof bodyObj !== "object" || !bodyObj.data || !garb) return bodyObj;
	if (garb.user_equip) {
		bodyObj.data.user_equip = garb.user_equip;
	}
	if (garb.load_equip) {
		bodyObj.data.load_equip = garb.load_equip;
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

	// 1. 装扮商城套装详情页：捕获装扮数据
	if (/\/x\/garb\/(v2\/mall\/suit\/detail|mall\/item\/suit\/v2)/.test(url)) {
		if (args.autoCapture && bodyObj && bodyObj.code === 0 && bodyObj.data) {
			const garb = extractGarbFromSuitDetail(bodyObj.data);
			if (garb) {
				saveCachedGarb(garb);
				if (typeof $notification !== "undefined" && $notification.post) {
					$notification.post(
						"bilibiliEx 个性装扮",
						`已捕获装扮：${garb.suitName}`,
						"重启 B 站客户端即可生效"
					);
				}
			}
		}
		$done({});
		return;
	}

	// 2. 皮肤下发接口：注入已缓存或指定 ID 的装扮
	if (/\/x\/resource\/show\/skin/.test(url)) {
		const cached = readCachedGarb();

		if (args.suitId && (!cached || cached.suitId !== args.suitId)) {
			fetchSuitById(args.suitId, (garb) => {
				const target = garb || cached;
				if (!target) {
					$done({});
					return;
				}
				applyGarbToSkinResponse(bodyObj, target);
				$done({ body: JSON.stringify(bodyObj) });
			});
			return;
		}

		if (cached) {
			applyGarbToSkinResponse(bodyObj, cached);
			$done({ body: JSON.stringify(bodyObj) });
			return;
		}
	}

	$done({});
})();
