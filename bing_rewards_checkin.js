/**
 * Bing Rewards (Microsoft Rewards) 多账号自动抓 Token + 定时签到脚本 (Loon)
 * - 按微软账号唯一 ID (uid) 自动去重存储 (bing_rewards_accounts)，彻底解决 refresh_token 轮换导致的重复记录
 * - 每天早上 08:05 自动逐个账号 OAuth2 续期、App 每日签到 (type=103)、每日任务3连签 (type=101)、更多活动(urlreward)自动打卡
 */

const KEY_ACCOUNTS = "bing_rewards_accounts";
const KEY_UA = "bing_rewards_ua";

const OAUTH_URL = "https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/oauth2/v2.0/token";
const CLIENT_ID = "0000000040170455";
const SCOPE = "profile offline_access openid https://api.rewards.microsoft.com/.default";
const API_ACTIVITIES = "https://prod.rewardsplatform.microsoft.com/dapi/me/activities";
const API_ME = "https://prod.rewardsplatform.microsoft.com/dapi/me?channel=SAIOS&options=613";

function uuidv4() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function getTodayYYYYMMDD() {
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  const d = String(now.getUTCDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

function parseForm(body) {
  const res = {};
  if (!body || typeof body !== "string") return res;
  body.split("&").forEach((pair) => {
    const idx = pair.indexOf("=");
    if (idx > 0) {
      const k = decodeURIComponent(pair.slice(0, idx));
      const v = decodeURIComponent(pair.slice(idx + 1).replace(/\+/g, " "));
      res[k] = v;
    }
  });
  return res;
}

function decodeBase64Url(str) {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let s = str.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  let out = "";
  for (let i = 0; i < s.length; i += 4) {
    const a = chars.indexOf(s[i]);
    const b = chars.indexOf(s[i + 1]);
    const c = chars.indexOf(s[i + 2]);
    const d = chars.indexOf(s[i + 3]);
    const n = (a << 18) | (b << 12) | ((c < 0 ? 0 : c) << 6) | (d < 0 ? 0 : d);
    out += String.fromCharCode((n >> 16) & 255);
    if (c >= 0) out += String.fromCharCode((n >> 8) & 255);
    if (d >= 0) out += String.fromCharCode(n & 255);
  }
  return out;
}

function extractUidFromJwt(token) {
  try {
    if (!token || typeof token !== "string") return "";
    const parts = token.split(".");
    if (parts.length < 2) return "";
    const payload = JSON.parse(decodeBase64Url(parts[1]));
    return payload.oid || payload.sub || payload.puid || payload.preferred_username || "";
  } catch (_) {
    return "";
  }
}

function loadAccounts() {
  try {
    const raw = $persistentStore.read(KEY_ACCOUNTS);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return arr;
    }
  } catch (_) {}
  return [];
}

function saveAccounts(arr) {
  $persistentStore.write(JSON.stringify(arr), KEY_ACCOUNTS);
}

function httpPost(options) {
  return new Promise((resolve) => {
    $httpClient.post(options, (err, resp, data) => resolve({ err, resp, data }));
  });
}

function httpGet(options) {
  return new Promise((resolve) => {
    $httpClient.get(options, (err, resp, data) => resolve({ err, resp, data }));
  });
}

// ======================== 1. 自动抓 Token 模式 ========================
if (typeof $request !== "undefined") {
  try {
    const url = $request.url || "";
    const headers = $request.headers || {};
    const ua = headers["User-Agent"] || headers["user-agent"];
    if (ua) $persistentStore.write(ua, KEY_UA);

    if (url.includes("/oauth2/v2.0/token") && $request.body) {
      const form = parseForm($request.body);
      const scope = form.scope || "";
      if (form.refresh_token && scope.includes("api.rewards.microsoft.com")) {
        const accounts = loadAccounts();
        // 避免 refresh_token 轮换导致无限新增：若已有完全相同的 token 直接跳过；
        // 新 token 暂存为待合并条目，定时任务执行时会自动按 uid 去重合并
        const exists = accounts.find((a) => a.refresh_token === form.refresh_token);
        if (!exists && accounts.length < 10) {
          accounts.push({ uid: "", name: "", refresh_token: form.refresh_token, access_token: "" });
          saveAccounts(accounts);
          console.log("[BingRewards] 捕获到新 refresh_token，待下次运行自动按 uid 去重合并");
        }
      }
    }
  } catch (e) {
    console.log("[BingRewards] 捕获异常: " + e);
  }
  $done({});
} else {
  // ======================== 2. 多账号定时签到模式 ========================
  (async () => {
    try {
      const rawAccounts = loadAccounts();
      const ua = $persistentStore.read(KEY_UA) || "Bing/30.0 (iPhone; iOS 17.0; Scale/3.00)";

      if (!rawAccounts.length) {
        $notification.post("Bing Rewards 签到失败", "未找到任何账号凭据", "请先打开 Bing App 积分页面捕获凭据");
        $done();
        return;
      }

      // 第一步：先对所有条目续期，并按唯一 uid 彻底去重（保留最新有效的 refresh_token）
      const byUid = new Map();
      const deduped = [];

      for (let i = 0; i < rawAccounts.length; i++) {
        const acc = rawAccounts[i];
        let accessToken = acc.access_token || "";
        let refreshToken = acc.refresh_token || "";
        let uid = acc.uid || extractUidFromJwt(accessToken);

        if (refreshToken) {
          const formBody =
            `client_id=${encodeURIComponent(CLIENT_ID)}` +
            `&scope=${encodeURIComponent(SCOPE)}` +
            `&grant_type=refresh_token` +
            `&refresh_token=${encodeURIComponent(refreshToken)}`;
          const { err, resp, data } = await httpPost({
            url: OAUTH_URL,
            headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": ua },
            body: formBody
          });
          if (!err && resp && resp.status === 200 && data) {
            const json = JSON.parse(data);
            if (json.access_token) accessToken = json.access_token;
            if (json.refresh_token) refreshToken = json.refresh_token;
            uid = extractUidFromJwt(json.id_token) || extractUidFromJwt(accessToken) || uid;
          } else {
            // 若该条 refresh_token 已失效但之前已有同 uid 有效条，直接丢弃失效旧条
            continue;
          }
        }

        if (!accessToken) continue;
        const key = uid || `unknown_${i}`;
        const merged = { uid: key, name: "", refresh_token: refreshToken, access_token: accessToken };
        if (byUid.has(key)) {
          // 用更新的 token 覆盖旧条
          const idx = byUid.get(key);
          deduped[idx] = merged;
        } else {
          byUid.set(key, deduped.length);
          deduped.push(merged);
        }
      }

      // 重新按顺序命名 账号1, 账号2...
      deduped.forEach((a, idx) => { a.name = `账号${idx + 1}`; });

      if (!deduped.length) {
        $notification.post("Bing Rewards 签到失败", "所有账号续期均失败", "请重新打开 Bing App 捕获凭据");
        $done();
        return;
      }

      const ymd = getTodayYYYYMMDD();
      const lines = [];
      let totalGained = 0;

      for (let i = 0; i < deduped.length; i++) {
        const acc = deduped[i];
        const label = acc.name;
        const commonHeaders = {
          "Authorization": `Bearer ${acc.access_token}`,
          "Content-Type": "application/json",
          "Accept": "application/json",
          "x-rewards-appid": "SAiOS/30.0",
          "x-rewards-language": "zh-Hans",
          "x-rewards-country": "cn",
          "User-Agent": ua
        };

        let gained = 0;
        let checkinOk = false;
        let dailyDone = 0;
        let extraDone = 0;

        // 1) App 每日签到 (type=103，带上官方 DailyCheckIn offerid)
        const cRes = await httpPost({
          url: API_ACTIVITIES,
          headers: commonHeaders,
          body: JSON.stringify({
            id: uuidv4(),
            amount: 1,
            type: 103,
            country: "cn",
            channel: "SAIOS",
            risk_context: {},
            attributes: { offerid: "Gamification_Sapphire_DailyCheckIn_Promotion" }
          })
        });
        if (!cRes.err && cRes.resp && cRes.resp.status === 200 && cRes.data) {
          const cj = JSON.parse(cRes.data);
          gained += cj?.response?.activity?.p || 0;
          if (!cj?.error) checkinOk = true;
        }

        // 2) 每日任务 3 连签 (type=101)
        for (const idx of [1, 2, 3]) {
          const tRes = await httpPost({
            url: API_ACTIVITIES,
            headers: commonHeaders,
            body: JSON.stringify({
              id: uuidv4(),
              amount: 1,
              type: 101,
              country: "cn",
              channel: "SAIOS",
              risk_context: {},
              attributes: { offerid: `Gamification_DailySet_ZHCN_${ymd}_Child${idx}` }
            })
          });
          if (!tRes.err && tRes.resp && tRes.resp.status === 200 && tRes.data) {
            const tj = JSON.parse(tRes.data);
            gained += tj?.response?.activity?.p || 0;
            dailyDone++;
          }
        }

        // 3) 读取「更多活动」里未完成的 urlreward 零散打卡任务并自动完成
        let balance = "未知";
        const meRes = await httpGet({ url: API_ME, headers: commonHeaders });
        if (!meRes.err && meRes.resp && meRes.resp.status === 200 && meRes.data) {
          const mj = JSON.parse(meRes.data);
          const respObj = mj?.response || {};
          if (respObj.balance !== undefined) balance = respObj.balance;

          const extraPromos = (respObj.promotions || []).filter((p) => {
            const attr = p.attributes || {};
            const max = Number(attr.max || 0);
            const prog = Number(attr.progress || 0);
            return p.name && attr.type === "urlreward" && max > 0 && prog < max;
          });

          for (const p of extraPromos) {
            const eRes = await httpPost({
              url: API_ACTIVITIES,
              headers: commonHeaders,
              body: JSON.stringify({
                id: uuidv4(),
                amount: 1,
                type: 101,
                country: "cn",
                channel: "SAIOS",
                risk_context: {},
                attributes: { offerid: p.name }
              })
            });
            if (!eRes.err && eRes.resp && eRes.resp.status === 200 && eRes.data) {
              const ej = JSON.parse(eRes.data);
              const pts = ej?.response?.activity?.p || 0;
              gained += pts;
              extraDone++;
            }
          }

          // 若额外任务有加分，再查一次最新总分
          if (extraDone > 0) {
            const meRes2 = await httpGet({ url: API_ME, headers: commonHeaders });
            if (!meRes2.err && meRes2.resp && meRes2.resp.status === 200 && meRes2.data) {
              const mj2 = JSON.parse(meRes2.data);
              if (mj2?.response?.balance !== undefined) balance = mj2.response.balance;
            }
          }
        }

        totalGained += gained;
        const extraStr = extraDone > 0 ? ` 活动+${extraDone}` : "";
        const line = `${label}: 总分 ${balance} (+${gained}) | 签到${checkinOk ? "✓" : "✗"} 任务${dailyDone}/3${extraStr}`;
        lines.push(line);
        console.log("[BingRewards] " + line);
      }

      saveAccounts(deduped);
      $notification.post("Bing Rewards 自动签到", `共 ${deduped.length} 个账号，本次合计 +${totalGained} 分`, lines.join("\n"));
    } catch (e) {
      console.log("[BingRewards] 异常: " + e);
      $notification.post("Bing Rewards 签到异常", "", String(e));
    }
    $done();
  })();
}
