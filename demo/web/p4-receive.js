(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const state = { result: null, meta: null };

  const esc = (value) => String(value == null ? "" : value).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[ch]));
  const fmt = (value) => Number(value || 0).toLocaleString("zh-CN");
  const resultTotal = (result) => result.deduplicated_total == null
    ? result.union
    : result.deduplicated_total;
  const resultReached = (result) => result.k_reached == null
    ? result.reached
    : result.k_reached;
  const isPTPsiResult = (result) =>
    Object.prototype.hasOwnProperty.call(result || {}, "threshold_reached");

  function status(text, kind) {
    const box = $("status");
    box.className = "banner" + (kind ? " " + kind : "");
    box.textContent = text;
  }

  async function decryptEnvelope(rawEnvelope, privatePem) {
    if (!window.P4Crypto) throw new Error("P4 解密组件未加载，请刷新页面后重试");
    return window.P4Crypto.decryptEnvelope(rawEnvelope, privatePem);
  }

  async function readText(id) {
    return String($(id).value || "").trim();
  }

  async function readFileInto(fileInputId, textId, label) {
    const file = $(fileInputId).files && $(fileInputId).files[0];
    if (!file) return "";
    const text = await file.text();
    $(textId).value = text;
    status(`已读取${label}：${file.name}`);
    return text;
  }

  function render(result) {
    state.result = result;
    if (isPTPsiResult(result)) {
      const accepted = result.threshold_reached === true && result.bottom !== true;
      const bands = (result.threshold_plan || {}).bands || {};
      const psiProtocol = result.psi_protocol || "最终两方 PSI";
      $("resultPanel").classList.remove("hidden");
      $("resultBig").textContent = accepted ? fmt(result.shared_cohort_size) : "⊥";
      $("resultBig").className = accepted ? "" : "reject";
      $("resultCaption").textContent = accepted
        ? `达到交集门限 K=${fmt(result.k)} · 两院共同病例数（本机解密）`
        : `未达到概率门限 K=${fmt(result.k)} · ⊥（本机解密）`;
      $("resultSub").textContent =
        `${result.disease || "—"} ${result.disease_name || ""} · 任务年度 ${result.period || "—"}（仅标识） · ` +
        `${result.scope_label || ""} · pTPSI：GS + MP-SPDZ F-count`;
      const metrics = [
        ["pTPSI 门限结论", accepted ? "通过" : "拒绝（⊥）"],
        ["两院交集概率门限 K", fmt(result.k)],
        ["门限阶段", accepted ? "通过后已执行最终 PSI" : "未通过，最终 PSI 未启动"],
        ["最终 PSI", accepted ? psiProtocol : "未运行"],
        ["高概率通过区", bands.accept_at_least == null ? "—" : `交集 ≥ ${fmt(bands.accept_at_least)}`],
        ["高概率拒绝区", bands.reject_at_most == null ? "—" : `交集 ≤ ${fmt(bands.reject_at_most)}`],
        ["模糊区", bands.ambiguous_low == null ? "—" : `${fmt(bands.ambiguous_low + 1)}–${fmt(bands.ambiguous_high - 1)}`],
        ["任务号", result.task_id || "—"],
        ["解密位置", "科研机构本机"],
      ];
      $("metricGrid").innerHTML = metrics.map(([label, value]) =>
        `<div class="metric"><span>${esc(label)}</span><b>${esc(value)}</b></div>`).join("");
      const items = accepted
        ? [
            `<b>门限通过</b> 两院交集达到概率门限 K=${fmt(result.k)}，随后运行 ${esc(psiProtocol)}。`,
            `<b>可见结果</b> 两院共同病例数 ${fmt(result.shared_cohort_size)}；不包含患者身份、令牌或各院人数。`,
            "<b>概率口径</b> pTPSI 是概率门限，K/2 与 K 之间属于论文允许的模糊区。",
            "<b>本机解密</b> 私钥和结果明文都没有发给计算平台。",
          ]
        : [
            `<b>门限拒绝</b> 交集未达到概率门限 K=${fmt(result.k)}。`,
            "<b>结果隐藏</b> 只得到 ⊥，不返回交集人数，也不启动最终 PSI。",
            "<b>暂存处置</b> 医院节点在拒绝后立即销毁本次暂存令牌，重试需要重新上传。",
            "<b>隐私价值</b> 低人数共同队列不会向科研机构暴露精确规模。",
            "<b>本机解密</b> ⊥ 结果也只在 P4 本机拆信封。",
          ];
      $("privacyList").innerHTML = items.map((item) => `<li>${item}</li>`).join("");
      return;
    }
    const total = resultTotal(result);
    const reached = resultReached(result);
    $("resultPanel").classList.remove("hidden");
    $("resultBig").textContent = fmt(total);
    $("resultBig").className = reached ? "" : "reject";
    $("resultCaption").textContent = "两院去重后合计病例数（本机解密）";
    $("resultSub").textContent =
      `${result.disease || "—"} ${result.disease_name || ""} · 任务年度 ${result.period || "—"}（仅标识） · ` +
      `${result.scope_label || ""} · ${result.key_mode === "insurance" ? "匹配键：姓名+出生年月+医保号" : "匹配键：姓名+出生年月+病种"}`;
    const metrics = [
      ["两院去重后合计", fmt(total)],
      ["科研队列规模条件 K", `${fmt(result.k)}（计算后判断）`],
      ["规模条件结论", reached ? "达到 K" : "未达到 K"],
      ["任务年度", `${result.period || "—"}（仅标识）`],
      ["纳入范围", result.scope_label || "—"],
      ["结果范围", "去重合计 + K 结论"],
      ["任务号", result.task_id || "—"],
      ["解密位置", "科研机构本机"],
    ];
    $("metricGrid").innerHTML = metrics.map(([label, value]) =>
      `<div class="metric"><span>${esc(label)}</span><b>${esc(value)}</b></div>`).join("");
    const items = [
      "<b>计算口径</b> 两院节点执行普通两方 PSI；平台计算服务内部推算去重合计，K 在得到去重合计后判断。",
      "<b>结果范围</b> 只解密并展示去重合计与 K 结论，不包含交集、P1/P2 各自人数、跨院去重前合计或医院上传统计。",
      "<b>当前协议边界</b> P1 节点会计算交集人数，P4 计算服务会在内存中处理交集；本结果收缩不等于协议层只允许 P4 获得交集。",
      "<b>隐私</b> 解密在本页完成；私钥和结果明文都没有发给计算平台。",
    ];
    $("privacyList").innerHTML = items.map((item) => `<li>${item}</li>`).join("");
  }

  async function decryptNow() {
    try {
      const envelopeText = await readText("envelopeText") ||
        await readFileInto("envelopeFile", "envelopeText", "结果密文");
      const keyText = await readText("keyText") || await readFileInto("keyFile", "keyText", "结果私钥");
      if (!envelopeText) throw new Error("请先选择或粘贴结果密文 envelope");
      if (!keyText) throw new Error("请先选择或粘贴结果私钥 .pem");
      let parsed;
      try { parsed = JSON.parse(envelopeText); } catch (_) { throw new Error("结果密文不是合法 JSON"); }
      status("正在本机解密…");
      const result = await decryptEnvelope(parsed, keyText);
      state.meta = parsed.meta || {};
      render(result);
      status("解密成功。明文只在本页内存中；没有发给 demo 服务器。", "ok");
      return true;
    } catch (error) {
      status("解密失败：" + error.message, "bad");
      return false;
    }
  }

  function downloadText(filename, text) {
    const blob = new Blob([text], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  function conclusion() {
    const result = state.result;
    if (!result) return "";
    if (isPTPsiResult(result)) {
      const accepted = result.threshold_reached === true && result.bottom !== true;
      return [
        `任务 ${result.task_id || ""}`,
        `病种 ${result.disease || ""} ${result.disease_name || ""}（任务年度 ${result.period || ""}，仅标识）`,
        `两院交集概率门限 K=${fmt(result.k)}`,
        accepted
          ? `pTPSI 门限通过；两院共同病例数 ${fmt(result.shared_cohort_size)} 例。`
          : "pTPSI 门限拒绝；结果仅为 ⊥，未返回交集人数。",
        "结果在科研机构本机解密。",
      ].join("\n");
    }
    const total = resultTotal(result);
    const reached = resultReached(result);
    return [
      `任务 ${result.task_id || ""}`,
      `病种 ${result.disease || ""} ${result.disease_name || ""}（任务年度 ${result.period || ""}，仅标识）`,
      `两院去重后合计 ${fmt(total)} 例`,
      `科研队列规模条件 K=${fmt(result.k)}：${reached ? "达到" : "未达到"}`,
      "结果在科研机构本机解密；结果只含去重合计、K 结论和任务元数据，不含交集或各院人数。",
    ].join("\n");
  }

  async function copyConclusion() {
    const text = conclusion();
    if (!text) return;
    try { await navigator.clipboard.writeText(text); status("结论已复制。", "ok"); }
    catch (_) {
      const area = document.createElement("textarea");
      area.value = text; document.body.appendChild(area); area.select();
      document.execCommand("copy"); document.body.removeChild(area); status("结论已复制。", "ok");
    }
  }

  async function fetchEnvelope() {
    try {
      const server = String($("serverInput").value || "").replace(/\/+$/, "");
      const task = String($("taskInput").value || "").trim();
      const token = String($("tokenInput").value || "").trim();
      if (!server || !task || !token) throw new Error("请填平台地址、任务号和 P4 token");
      status("正在领取密文…");
      const response = await fetch(`${server}/api/cohort/result?id=${encodeURIComponent(task)}`, {
        headers: { "X-P4-Token": token },
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      if (!data.envelope) throw new Error("平台还没有生成密文结果");
      $("envelopeText").value = JSON.stringify(data, null, 2);
      status("已领取密文 envelope（不含明文）。现在导入私钥并解密。", "ok");
      return true;
    } catch (error) {
      status("领取失败：" + error.message, "bad");
      return false;
    }
  }

  async function autoReceive() {
    const task = new URLSearchParams(location.search).get("task");
    if (!task) return;
    $("taskInput").value = task;
    let saved = null;
    try { saved = JSON.parse(sessionStorage.getItem("p4.task.v1") || "null"); } catch (_) { saved = null; }
    if (!saved || saved.task_id !== task || !saved.token) {
      status("结果已送达 P4 收件端。请导入创建任务时下载的私钥；如果不在本浏览器，请同时填写 P4 token。", "ok");
      return;
    }
    $("tokenInput").value = saved.token;
    const key = restoreKey(task);
    if (key) $("keyText").value = key;
    status("结果已送达 P4 收件端，正在自动领取密文…");
    const fetched = await fetchEnvelope();
    if (!fetched) return;
    if (!key) {
      status("密文已领取。请导入创建任务时下载的 P4-result-key-*.pem，再点“在本机解密结果”。", "ok");
      return;
    }
    status("密文已领取，正在本机拆信封…");
    await decryptNow();
  }

  function restoreKey(taskId) {
    try { return sessionStorage.getItem("p4.resultkey." + taskId) || ""; } catch (_) { return ""; }
  }

  function clearAll() {
    ["envelopeText", "keyText", "taskInput", "tokenInput"].forEach((id) => { $(id).value = ""; });
    ["envelopeFile", "keyFile"].forEach((id) => { $(id).value = ""; });
    $("resultPanel").classList.add("hidden");
    state.result = null;
    status("已清空。解密不会把私钥或明文发给 demo 服务器。");
  }

  function init() {
    $("serverInput").value = location.protocol === "http:" || location.protocol === "https:"
      ? location.origin : "http://127.0.0.1:8787";
    $("envelopeFile").addEventListener("change", () => readFileInto("envelopeFile", "envelopeText", "结果密文"));
    $("keyFile").addEventListener("change", () => readFileInto("keyFile", "keyText", "结果私钥"));
    $("decryptBtn").addEventListener("click", decryptNow);
    $("fetchBtn").addEventListener("click", fetchEnvelope);
    $("clearBtn").addEventListener("click", clearAll);
    $("againBtn").addEventListener("click", clearAll);
    $("copyBtn").addEventListener("click", copyConclusion);
    $("downloadBtn").addEventListener("click", () => {
      if (!state.result) return;
      downloadText(`P4-result-${state.result.task_id || "decrypted"}.json`,
        JSON.stringify(state.result, null, 2));
    });
    if (!window.crypto || !crypto.subtle) {
      status("当前浏览器未开放 WebCrypto；请用 https 或 localhost 打开接收端。", "bad");
    }
    autoReceive();
  }

  init();
})();
