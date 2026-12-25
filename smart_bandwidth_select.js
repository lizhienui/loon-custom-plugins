/**
 * Loon 全地区智能带宽选路脚本 (Smart-Lite v2)
 * 每 20 分钟对 香港 / 日本 / 台湾 / 新加坡 / 美国 主力节点进行真实下载测速 (256KB)，
 * 按真实下载带宽 (Mbps) 自动将 5 个地区组与「智能选路」分别切换至各自最快节点（20% 防抖）。
 */

const GROUPS = {
  "香港🇭🇰": [
    "🇭🇰 HK01 0.20x",
    "🇭🇰 HK06",
    "🇭🇰 HK08",
    "🐬 香港B",
    "🇭🇰香港高速04|BGP|CMCU"
  ],
  "日本🇯🇵": [
    "🇯🇵 JP01 0.20x",
    "🇯🇵 JP03",
    "🌸 日本D",
    "🌸 日本E » Arteria家宽",
    "🇯🇵日本高速05|BGP|CUCM"
  ],
  "台湾🇨🇳": [
    "🇨🇳 TW01 0.20x",
    "🇨🇳 TW03",
    "🍍 台湾B",
    "🇨🇳台湾高速01|BGP|流媒体"
  ],
  "新加坡🇸🇬": [
    "🇸🇬 SG01 0.20x",
    "🇸🇬 SG03",
    "🦁 新加坡A",
    "🇸🇬新加坡高速01|BGP|CTCUCM"
  ],
  "美国🇺🇸": [
    "🇺🇸 US01 0.20x",
    "🇺🇸 US04",
    "🦅 美国A",
    "🇺🇸美国洛杉矶01|流媒体|0.01x"
  ]
};

// 「智能选路」直接复用上面已测出的亚洲主力节点结果，不额外消耗流量
const SMART_GROUP = "智能选路";
const SMART_CANDIDATES = [
  "🇭🇰 HK01 0.20x",
  "🇭🇰 HK06",
  "🇭🇰 HK08",
  "🇸🇬 SG03",
  "🐬 香港B",
  "🦁 新加坡A",
  "🌸 日本D",
  "🇭🇰香港高速04|BGP|CMCU",
  "🇯🇵日本高速05|BGP|CUCM",
  "🇸🇬新加坡高速01|BGP|CTCUCM"
];

const TEST_URL = "https://speed.cloudflare.com/__down?bytes=256000";
const TEST_BYTES = 256000;
const NODE_TIMEOUT_MS = 4500;
const CONCURRENCY = 2;
const SWITCH_MARGIN = 1.20;

function testNode(node) {
  return new Promise((resolve) => {
    let settled = false;
    const t0 = Date.now();
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve({ node, ok: false, ms: NODE_TIMEOUT_MS, mbps: 0 });
      }
    }, NODE_TIMEOUT_MS);

    $httpClient.get({ url: TEST_URL, node }, (err, resp, data) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const ms = Date.now() - t0;
      if (err || !resp || resp.status < 200 || resp.status >= 300) {
        resolve({ node, ok: false, ms, mbps: 0 });
        return;
      }
      const bytes = data && data.length ? data.length : TEST_BYTES;
      const mbps = ms > 0 ? Number(((bytes * 8) / (ms / 1000) / 1e6).toFixed(2)) : 0;
      resolve({ node, ok: true, ms, mbps });
    });
  });
}

async function runPool(nodes, concurrency) {
  const map = {};
  let idx = 0;
  async function worker() {
    while (idx < nodes.length) {
      const node = nodes[idx++];
      map[node] = await testNode(node);
    }
  }
  const workers = [];
  for (let i = 0; i < Math.min(concurrency, nodes.length); i++) {
    workers.push(worker());
  }
  await Promise.all(workers);
  return map;
}

function selectBestForGroup(groupName, candidates, resultMap) {
  const current = typeof $config.getSelectedPolicy === "function" ? $config.getSelectedPolicy(groupName) : "";
  const valid = candidates
    .map((n) => resultMap[n])
    .filter((r) => r && r.ok && r.mbps > 0)
    .sort((a, b) => b.mbps - a.mbps);

  if (!valid.length) {
    console.log(`[SmartSelect] ${groupName}: 全部测速失败，保持 ${current || "原节点"}`);
    return;
  }

  const best = valid[0];
  const curStat = valid.find((r) => r.node === current);
  const top3 = valid.slice(0, 3).map((r) => `${r.node}(${r.mbps}M)`).join(", ");

  if (!curStat || best.mbps >= curStat.mbps * SWITCH_MARGIN) {
    if (best.node !== current) {
      $config.setSelectPolicy(groupName, best.node);
      console.log(`[SmartSelect] ${groupName}: 切换 ${current || "无"} -> ${best.node} (${best.mbps}Mbps) | Top: ${top3}`);
    } else {
      console.log(`[SmartSelect] ${groupName}: 已是最优 ${best.node} (${best.mbps}Mbps) | Top: ${top3}`);
    }
  } else {
    console.log(`[SmartSelect] ${groupName}: 保持 ${current} (${curStat.mbps}Mbps)，最优 ${best.node} (${best.mbps}Mbps) 未超 20% 阈值`);
  }
}

(async () => {
  try {
    const uniqueNodes = Array.from(
      new Set([...Object.values(GROUPS).flat(), ...SMART_CANDIDATES])
    );
    const resultMap = await runPool(uniqueNodes, CONCURRENCY);

    for (const [groupName, candidates] of Object.entries(GROUPS)) {
      selectBestForGroup(groupName, candidates, resultMap);
    }
    selectBestForGroup(SMART_GROUP, SMART_CANDIDATES, resultMap);
    $done();
  } catch (e) {
    console.log(`[SmartSelect] 异常: ${e}`);
    $done();
  }
})();
