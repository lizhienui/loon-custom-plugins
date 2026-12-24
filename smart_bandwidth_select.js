/**
 * Loon 智能带宽选路脚本 (Smart-Lite)
 * 每 15 分钟对「智能选路」候选节点做真实下载测速 (256KB)，
 * 按真实下载带宽 (Mbps) 自动切换至最快节点，带 20% 防抖阈值。
 */

const GROUP = "智能选路";
const NODES = [
  "🐬 香港B",
  "🦁 新加坡A",
  "🌸 日本D",
  "🇭🇰香港高速04|BGP|CMCU",
  "🇭🇰香港高速05|BGP|CMCU",
  "🇯🇵日本高速05|BGP|CUCM",
  "🇯🇵日本高速03|BGP|CUCM",
  "🇸🇬新加坡高速01|BGP|CTCUCM",
  "🇭🇰 HK06",
  "🇭🇰 HK08",
  "🇸🇬 SG03"
];
const TEST_URL = "https://speed.cloudflare.com/__down?bytes=256000";
const TEST_BYTES = 256000;
const SWITCH_MARGIN = 1.20;

function testNode(node) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    $httpClient.get({ url: TEST_URL, node }, (err, resp, data) => {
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

(async () => {
  try {
    const current = typeof $config.getSelectedPolicy === "function" ? $config.getSelectedPolicy(GROUP) : "";
    const results = [];
    for (const node of NODES) {
      results.push(await testNode(node));
    }

    const valid = results.filter((r) => r.ok).sort((a, b) => b.mbps - a.mbps);
    console.log(`[SmartSelect] 测速结果: ` + valid.map((r) => `${r.node}:${r.mbps}Mbps(${r.ms}ms)`).join(" | "));

    if (!valid.length) {
      console.log(`[SmartSelect] 全部测速失败，保持: ${current}`);
      $done();
      return;
    }

    const best = valid[0];
    const curStat = valid.find((r) => r.node === current);
    if (!curStat || best.mbps >= curStat.mbps * SWITCH_MARGIN) {
      if (best.node !== current) {
        $config.setSelectPolicy(GROUP, best.node);
        console.log(`[SmartSelect] 自动切换「${GROUP}」: ${current || "无"} -> ${best.node} (${best.mbps} Mbps)`);
      }
    } else {
      console.log(`[SmartSelect] 保持「${current}」(${curStat.mbps} Mbps)，未超 20% 防抖阈值`);
    }
    $done();
  } catch (e) {
    console.log(`[SmartSelect] 异常: ${e}`);
    $done();
  }
})();
