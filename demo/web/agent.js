const $ = (id) => document.getElementById(id);
const fmt = (n) => (n === null || n === undefined || n === "") ? "—" : Number(n).toLocaleString("zh-CN");
const ESCAPE_MAP = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (value) => String(value == null ? "" : value).replace(/[&<>"']/g, (ch) => ESCAPE_MAP[ch]);

const ROLE_INFO = {
  0: { letter: "A", party: "患者 / 个人健康档案", data: "睡眠、活动、心率标签" },
  1: { letter: "B", party: "医院 / 病历标签", data: "病历、用药、过敏标签" },
  2: { letter: "C", party: "AI 风险规则", data: "风险规则与阈值标签" },
};

const PROFILE_INFO = {
  0: { title: "P0 · 患者 / 可穿戴", note: "节点本地聚合睡眠、步数、静息心率、夜醒" },
  1: { title: "P1 · 医院 / 电子病历", note: "节点本地聚合血红蛋白、TSH、诊断码" },
  2: { title: "P2 · AI 风险规则", note: "节点本地聚合规则、风险等级、随访天数" },
};

const CATEGORY_LABELS = {
  0: {},
  1: {
    "G47.00": "失眠障碍（G47.00）",
    "G47.33": "睡眠呼吸暂停（G47.33）",
    "D50.9": "缺铁性贫血（D50.9）",
    "E03.9": "甲状腺功能减退（E03.9）",
    "R53.83": "疲劳待查（R53.83）",
    "E11.9": "2 型糖尿病（E11.9）",
    "I10": "原发性高血压（I10）",
    "Z00.0": "健康体检（Z00.0）",
  },
  2: {
    FATIGUE_SLEEP_HR: "疲劳-睡眠-心率高风险",
    FATIGUE_LIFESTYLE: "疲劳-生活方式干预",
    SLEEP_APNEA_REVIEW: "睡眠呼吸暂停复查",
    ANEMIA_PANEL: "贫血检查",
    THYROID_RECHECK: "甲状腺复查",
    DIABETES_FOLLOWUP: "糖尿病随访",
    HTN_FOLLOWUP: "高血压随访",
    ROUTINE_REVIEW: "常规随访",
  },
};

const state = {
  busy: false,
  privacyOn: true,
  scenario: null,
  status: null,
  checks: { 0: null, 1: null, 2: null },
  threshold: 2,
  maxThreshold: null,
  timer: null,
  progressTimer: null,
  liveTimer: null,
  startedAt: 0,
  result: null,
  autoIds: { 0: null, 1: null, 2: null },
  autoFailed: { 0: null, 1: null, 2: null },
  verifiedIds: { 0: null, 1: null, 2: null },
  verifying: { 0: false, 1: false, 2: false },
  checkSeq: { 0: 0, 1: 0, 2: 0 },
  gateConfirmed: false,
};

function toast(message) {
  const el = $("toast");
  if (!el) return;
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => el.classList.remove("show"), 3600);
}

function setStatus(el, text, kind = "") {
  if (!el) return;
  el.textContent = text;
  el.className = `node-status${kind ? ` ${kind}` : ""}`;
}

async function fetchJson(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || 90000);
  try {
    const response = await fetch(url, {
      method: options.method || "GET",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: controller.signal,
      cache: "no-store",
    });
    const text = await response.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch (_) { data = { error: text.slice(0, 300) }; }
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    return data;
  } catch (error) {
    if (error.name === "AbortError") throw new Error("请求超时；请检查节点与 Agent 服务状态");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function allChecked() {
  return [0, 1, 2].every((role) => state.checks[role] && state.checks[role].ok);
}

function minUploadCount() {
  if (!allChecked()) return null;
  return Math.min(...[0, 1, 2].map((role) => Number(state.checks[role].count || 0)));
}

function profileCoverage() {
  const ready = [0, 1, 2].filter((role) => state.checks[role] && state.checks[role].profile_available);
  const records = ready.reduce((sum, role) => sum + Number(state.checks[role].profile_records || 0), 0);
  return { roles: ready, count: ready.length, records };
}

function updateGate(show) {
  const gate = $("profileGate");
  if (!gate) return;
  gate.classList.toggle("hidden", !show);
  if (!show) {
    state.gateConfirmed = false;
    const confirm = $("gateConfirm");
    if (confirm) confirm.checked = false;
  }
}

function fillGateLinks() {
  const box = $("profileGateLinks");
  if (!box) return;
  const roles = (state.status && Array.isArray(state.status.roles)) ? state.status.roles : [];
  box.innerHTML = [0, 1, 2].map((role) => {
    const item = roles.find((entry) => Number(entry.role) === role);
    const base = item && item.url ? String(item.url).replace(/\/$/, "") : "";
    if (!base) return "";
    return `<a href="${escapeHtml(base)}/participant?role=${role}&scenario=med" target="_blank" rel="noopener">P${role} 重新上传带字段 CSV →</a>`;
  }).filter(Boolean).join(" · ");
}

function updateRunState() {
  const minCount = minUploadCount();
  state.maxThreshold = minCount;
  const raw = $("thresholdInput").value.trim();
  const value = Number(raw);
  const thresholdValid = Number.isInteger(value) && value >= 1 && (!minCount || value <= minCount);
  const hint = $("thresholdHint");
  const coverage = profileCoverage();
  const gateNeeded = state.privacyOn && allChecked() && coverage.count === 0;
  updateGate(gateNeeded);
  if (gateNeeded) fillGateLinks();
  if (!state.privacyOn) {
    hint.textContent = "无隐私层对照：不启动 PSI，k 只用于展示“有隐私层时会怎么判定”。";
    hint.classList.remove("warn");
    $("runAgentBtn").disabled = state.busy;
    $("runAgentBtn").textContent = state.busy ? "生成无隐私层对照…" : "运行无隐私层对比 →";
    return;
  }
  if (!allChecked()) {
    hint.textContent = "先核对 P0/P1/P2 三个 staged_id；控制台只读取角色、条数、摘要和有效期。";
    hint.classList.remove("warn");
  } else if (!thresholdValid) {
    hint.textContent = value < 1
      ? "真实 Qin-3 的门限 k 必须 ≥ 1。"
      : `门限不能超过三方最小上传条数 ${fmt(minCount)} 条。`;
    hint.classList.add("warn");
  } else if (coverage.count === 0) {
    hint.textContent = "三方 staged 都是“仅哈希”：运行只得到门限结论，不会生成健康分析。请在下方勾选确认，或让参与方重新上传带字段 CSV。";
    hint.classList.add("warn");
  } else {
    hint.textContent = `三方最小上传 ${fmt(minCount)} 条；当前 k=${fmt(value)}；聚合画像 ${coverage.count}/3 方可用（${fmt(coverage.records)} 行）。`;
    hint.classList.toggle("warn", coverage.count < 3);
  }
  $("runAgentBtn").disabled = state.busy || !allChecked() || !thresholdValid || (gateNeeded && !state.gateConfirmed);
  $("runAgentBtn").textContent = state.busy ? "真实三方计算中…" : "运行真实三方 Agent →";
}

function setPrivacyMode(on) {
  const changed = state.privacyOn !== Boolean(on);
  state.privacyOn = Boolean(on);
  $("privacyOffNote").classList.toggle("hidden", state.privacyOn);
  if (changed) resetOutputs();
  updateRunState();
}

function syncThreshold() {
  state.threshold = Number($("thresholdInput").value.trim());
  updateRunState();
}

function renderParticipants() {
  const roles = (state.status && Array.isArray(state.status.roles)) ? state.status.roles : [];
  const grid = $("participantGrid");
  if (!roles.length) {
    grid.innerHTML = '<div class="agent-empty">未读取到 P0/P1/P2 节点；请检查 distributed-nodes.json。</div>';
    return;
  }
  grid.innerHTML = roles.map((item) => {
    const role = Number(item.role);
    const info = ROLE_INFO[role] || { letter: `P${role}`, party: "参与方", data: "" };
    const link = item.url ? `${String(item.url).replace(/\/$/, "")}/participant?role=${role}&scenario=med` : "";
    const readiness = item.reachable && item.ready
      ? "节点已就绪"
      : (item.error || (item.reachable ? "节点服务可达但后端未就绪" : "节点不可达"));
    const linkHtml = link
      ? `<a class="participant-link" href="${escapeHtml(link)}" target="_blank" rel="noopener">打开参与方页 →</a>`
      : '<span class="hint">未配置节点地址</span>';
    return `
      <article class="participant-card" id="card-${role}">
        <div class="participant-head">
          <div>
            <b>P${role} · ${info.letter} ${escapeHtml(info.party)}</b>
            <small>${escapeHtml(info.data)} · 节点 ${escapeHtml(item.node || "未配置")} · ${escapeHtml(readiness)}</small>
          </div>
          ${linkHtml}
        </div>
        <div class="participant-input">
          <input id="stage-${role}" type="text" autocomplete="off" spellcheck="false" placeholder="粘贴 P${role} 的 staged_id" maxlength="80" />
          <button class="ghost ghost-small" id="check-${role}" type="button">核对</button>
        </div>
        <div class="participant-meta" id="meta-${role}">等待参与方上传后填写 staged_id。</div>
      </article>`;
  }).join("");

  roles.forEach((item) => {
    const role = Number(item.role);
    const input = $(`stage-${role}`);
    const button = $(`check-${role}`);
    if (!input || !button) return;
    input.addEventListener("input", () => {
      state.checkSeq[role] += 1;
      state.verifying[role] = false;
      button.disabled = false;
      state.autoIds[role] = null;
      state.autoFailed[role] = null;
      state.verifiedIds[role] = null;
      state.checks[role] = null;
      $(`card-${role}`).classList.remove("ok", "bad");
      $(`meta-${role}`).className = "participant-meta";
      $(`meta-${role}`).textContent = input.value.trim() ? "已修改，点击“核对”确认。" : "等待参与方上传后填写 staged_id。";
      updateRunState();
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") verifyStage(role);
    });
    button.addEventListener("click", () => verifyStage(role));
  });
}

async function verifyStage(role) {
  const input = $(`stage-${role}`);
  const meta = $(`meta-${role}`);
  const card = $(`card-${role}`);
  const button = $(`check-${role}`);
  if (!input || !meta || !card) return;
  const id = input.value.trim();
  if (state.checks[role] && state.verifiedIds[role] === id) return;
  state.checkSeq[role] += 1;
  const seq = state.checkSeq[role];
  state.checks[role] = null;
  updateRunState();
  if (!id) {
    card.classList.remove("ok");
    card.classList.add("bad");
    meta.className = "participant-meta bad";
    meta.textContent = "请先填写该角色的 staged_id。";
    return;
  }
  state.verifying[role] = true;
  button.disabled = true;
  meta.className = "participant-meta";
  meta.textContent = "正在向该角色节点核对；只读取条数、摘要和有效期…";
  try {
    const data = await fetchJson("/api/agent/staged", {
      method: "POST",
      body: { role, id },
      timeoutMs: 12000,
    });
    if (state.checkSeq[role] !== seq) return;
    if (Number(data.role) !== role) throw new Error(`这个 staged_id 属于 P${data.role}，不能填在 P${role}`);
    if (data.scenario && data.scenario !== "med") throw new Error(`该数据属于 ${data.scenario} 场景，不是 med`);
    state.checks[role] = data;
    state.verifiedIds[role] = id;
    card.classList.remove("bad");
    card.classList.add("ok");
    meta.className = "participant-meta ok";
    const profileText = data.profile_available
      ? `聚合画像 ${fmt(data.profile_records)} 行 / ${data.profile_scope === "cohort" ? "共同队列" : "本方全量"}`
      : "仅哈希 · 无健康分析字段";
    meta.textContent = `${data.node || "节点"} · ${fmt(data.count)} 条 · 摘要 ${data.digest || "—"} · ${profileText} · ${data.expires_in ? `${Math.round(data.expires_in / 60)} 分钟内有效` : "有效期未知"}`;
  } catch (error) {
    if (state.checkSeq[role] !== seq) return;
    state.verifiedIds[role] = null;
    if (state.autoIds[role] === id) state.autoFailed[role] = id;
    card.classList.remove("ok");
    card.classList.add("bad");
    meta.className = "participant-meta bad";
    meta.textContent = `核对失败：${error.message}`;
  } finally {
    if (state.checkSeq[role] === seq) {
      state.verifying[role] = false;
      button.disabled = false;
      if (allChecked()) {
        const max = minUploadCount();
        const inputEl = $("thresholdInput");
        if (max && Number(inputEl.value.trim()) > max) inputEl.value = String(max);
      }
      updateRunState();
    }
  }
}

async function loadBuiltinSamples() {
  const button = $("sampleBtn");
  const status = $("sampleStatus");
  if (!button || !status) return false;
  button.disabled = true;
  status.textContent = "正在读取内置合成样例，加密后发往 P0/P1/P2 节点…";
  try {
    const data = await fetchJson("/api/agent/sample-upload", {
      method: "POST",
      body: { dataset: "small" },
      timeoutMs: 180000,
    });
    const staged = data.staged || {};
    const roles = [0, 1, 2];
    for (const role of roles) {
      const item = staged[String(role)];
      const input = $(`stage-${role}`);
      if (!item || !item.id || !input) throw new Error(`P${role} 没有返回 staged_id`);
      input.value = item.id;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await Promise.all(roles.map((role) => verifyStage(role)));
    status.textContent = "已载入内置合成样例（每方 500 行，共同 400）：三方均带聚合画像，可直接运行 k=300。";
    return true;
  } catch (error) {
    status.textContent = `内置样例载入失败：${error.message}`;
    return false;
  } finally {
    button.disabled = false;
  }
}

async function runBuiltinSampleAnalysis() {
  const button = $("gateSampleRunBtn");
  if (button) button.disabled = true;
  setStatus($("runStatus"), "正在把内置合成样例加密发往 P0/P1/P2 节点…");
  const ok = await loadBuiltinSamples();
  if (!ok) {
    if (button) button.disabled = false;
    setStatus($("runStatus"), "内置样例载入失败；请查看上方提示。", "bad");
    return;
  }
  const max = minUploadCount();
  const threshold = max ? Math.min(300, max) : 300;
  const input = $("thresholdInput");
  input.value = String(threshold);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  setStatus($("runStatus"), `样例已就绪，正在以 k=${threshold} 运行真实三方 Agent…`);
  try {
    await runAgent();
  } finally {
    if (button) button.disabled = false;
  }
}

function resetOutputs() {
  state.result = null;
  $("psiBadge").textContent = "未运行";
  $("psiBadge").className = "agent-badge";
  $("psiCount").textContent = "—";
  $("psiCount").style.color = "";
  $("psiThreshold").textContent = "—";
  $("psiDecision").textContent = "—";
  $("psiMode").textContent = "—";
  $("psiSource").textContent = "—";
  $("auditStatus").textContent = "—";
  $("auditStatus").style.color = "";
  $("auditSampleInfo").textContent = "—";
  $("auditDeviationBox").classList.add("hidden");
  $("auditDeviationBox").innerHTML = "";
  $("psiDetail").textContent = "共同风险标签数 / 门限结论";
  $("uploadSummary").innerHTML = "控制台尚未运行：不会接收任何一方数据。";
  $("topologyList").innerHTML = "";
  $("profileGrid").innerHTML = '<div class="agent-empty">运行真实三方 Agent 后显示聚合画像。</div>';
  $("profileBoundary").innerHTML = "聚合画像尚未释放；门限未通过时只返回 ⊥。";
  $("contrastBox").classList.add("hidden");
  $("contrastBox").innerHTML = "";
  $("privacyBadge").textContent = state.privacyOn ? "隐私层开启" : "隐私层关闭 · 对照模式";
  $("privacyBadge").className = state.privacyOn ? "agent-badge green" : "agent-badge red";
  $("resultBadge").textContent = "未运行";
  $("resultBadge").className = "agent-badge";
  $("resultSummary").textContent = "运行后显示协调器整合后的结论；持续或严重症状请就医。";
  $("resultActions").innerHTML = "";
  renderOrchestrator(null);
  $("llmBadge").textContent = "LLM 未运行";
  $("llmBadge").className = "agent-badge";
  $("timingBadge").textContent = "";
  $("auditBody").innerHTML = '<div class="agent-empty">运行后显示审计记录。</div>';
  $("exportAuditBtn").disabled = true;
  $("revokeBtn").disabled = true;
  ["ds", "de", "hc"].forEach((key) => {
    $(`${key}State`).textContent = "等待";
    const defaults = {
      ds: "只会拿到聚合结果，不接收原始记录。",
      de: "只从预置证据清单检索。",
      hc: "把证据转成可执行建议。",
    };
    $(`${key}Summary`).textContent = defaults[key];
    $(`${key}Meta`).innerHTML = "";
    const identity = {
      ds: "agent://ds-analyst/v1 · 最小权限",
      de: "agent://de-evidence/v1 · 最小权限",
      hc: "agent://hc-coach/v1 · 最小权限",
    };
    $(`${key}Identity`).textContent = identity[key];
    $(`${key}Prov`).innerHTML = "";
  });
}

function startTimer() {
  stopTimer();
  state.startedAt = performance.now();
  state.timer = setInterval(() => {
    $("runTimer").textContent = `已用 ${((performance.now() - state.startedAt) / 1000).toFixed(1)}s`;
  }, 100);
}

function stopTimer() {
  if (state.timer) clearInterval(state.timer);
  state.timer = null;
}

async function pollProgress() {
  try {
    const data = await fetchJson("/api/progress", { timeoutMs: 5000 });
    if (data && data.active) {
      const stage = data.stage ? `阶段 ${data.stage}/5` : "运行中";
      setStatus($("runStatus"), `${stage} · ${data.message || "真实三方协议运行中"}`, "");
    }
  } catch (_) {
    // The blocking run request remains authoritative; progress is best-effort.
  }
}

function renderContrastBox(contrast) {
  const box = $("contrastBox");
  if (!box) return;
  if (!contrast) {
    box.classList.add("hidden");
    box.innerHTML = "";
    return;
  }
  const parties = Array.isArray(contrast.raw_visible) ? contrast.raw_visible : [];
  const withPrivacy = contrast.with_privacy || {};
  const withoutPrivacy = contrast.without_privacy || {};
  box.innerHTML = `
    <b>有无隐私层的差别</b>
    <div class="contrast-row"><b>有隐私层</b>：${escapeHtml(withPrivacy.visible || "只返回交集数或 ⊥")}；原始字段 ${fmt(withPrivacy.raw_fields || 0)} 个。</div>
    <div class="contrast-row"><b>没有隐私层</b>：${escapeHtml(withoutPrivacy.visible || "原始明细")}；原始字段 ${fmt(withoutPrivacy.raw_fields || 0)} 个。</div>
    ${parties.map((party) => `
      <div class="contrast-row">
        <b>${escapeHtml(party.party || "参与方")}</b>${party.node ? `（${escapeHtml(party.node)}）` : ""}
        <div class="contrast-fields">
          ${(party.fields || []).map((field) => `<span class="contrast-field">${escapeHtml(field.label)}：${escapeHtml(field.value)}</span>`).join("")}
        </div>
      </div>`).join("")}`;
  box.classList.remove("hidden");
}

function renderContrast(data) {
  state.result = data;
  const contrast = data.contrast || {};
  const psi = data.psi || {};
  const total = Number(contrast.raw_field_count || 0);
  $("psiBadge").textContent = "无隐私层";
  $("psiBadge").className = "agent-badge red";
  $("psiCount").textContent = fmt(total);
  $("psiCount").style.color = "var(--red)";
  $("psiDetail").textContent = "原始健康字段被控制台 / Agent 直接读取";
  $("psiThreshold").textContent = fmt(psi.threshold);
  $("psiDecision").textContent = "raw（未运行 PSI）";
  $("psiMode").textContent = "无隐私层对照 · 合成数据";
  $("psiSource").textContent = "未运行 PSI";
  $("uploadSummary").innerHTML = `
    <b>隐私边界对照</b><br>
    有隐私层：控制台只收到交集计数 / ⊥，原始字段 0 个。<br>
    没有隐私层：控制台 / Agent 直接读到 ${fmt(total)} 个原始字段。<br>
    本对照不接收任何真实上传，全部为内置合成记录。`;
  $("topologyList").innerHTML = "";
  $("profileGrid").innerHTML = '<div class="agent-empty">无隐私层对照不启动 PSI，也没有节点聚合画像；这里只展示原始明细暴露的风险。</div>';
  $("profileBoundary").innerHTML = "对照模式：没有隐私层，控制台直接读取合成原始字段，因此不存在“节点本地聚合”边界。";
  renderContrastBox(contrast);
  $("resultBadge").textContent = "高风险对照";
  $("resultBadge").className = "agent-badge red";
  $("resultSummary").textContent = "没有隐私层时，DS Agent 能直接看到睡眠、心率、门诊、用药和过敏等明细；这就是隐私层要挡住的部分。";
  $("resultActions").innerHTML = ((data.agents && data.agents.hc && data.agents.hc.actions) || [])
    .map((item) => `<div class="hint" style="margin-top:6px">• ${escapeHtml(item)}</div>`).join("");
  ["ds", "de", "hc"].forEach((key) => renderAgentCard(key, data.agents && data.agents[key]));
  const orchestrator = {
    task_id: `contrast-${data.run_id || "local"}`,
    purpose: data.question || "无隐私层对照",
    phases: [
      { name: "plan", label: "任务拆解", detail: "只使用内置合成记录，不启动 PSI", ms: 0 },
      { name: "assign", label: "Agent 分配", detail: "DS 直接读取三方原始字段", ms: 0 },
      { name: "verify", label: "边界校验", detail: "无隐私层，边界校验被跳过", ms: 0 },
      { name: "integrate", label: "结果整合", detail: "输出包含具体睡眠、心率、用药与过敏", ms: 0 },
    ],
    authorization: {
      task_id: `contrast-${data.run_id || "local"}`,
      purpose: data.question || "无隐私层对照",
      expires_at: "不适用",
      output_scope: "原始明细（仅合成数据）",
      revocable: false,
    },
    handoffs: [],
  };
  data.orchestrator = orchestrator;
  renderOrchestrator(orchestrator);
  $("orchestratorBadge").textContent = "对照 · 无治理";
  $("orchestratorBadge").className = "agent-badge red";
  $("llmBadge").textContent = "本地合成模板";
  $("llmBadge").className = "agent-badge amber";
  $("timingBadge").textContent = "本地模板，不调用 LLM";
  $("privacyBadge").textContent = "隐私层关闭 · 原始明细暴露";
  $("privacyBadge").className = "agent-badge red";
  renderAudit(data.audit || []);
  $("exportAuditBtn").disabled = false;
  $("revokeBtn").disabled = false;
}

async function runContrast() {
  state.busy = true;
  resetOutputs();
  updateRunState();
  setStatus($("runStatus"), "无隐私层对照：只用内置合成记录，不启动 PSI，也不接收任何上传…", "warn");
  startTimer();
  try {
    const threshold = Number($("thresholdInput").value.trim()) || 50;
    const data = await fetchJson("/api/agent/contrast", {
      method: "POST",
      timeoutMs: 30000,
      body: {
        privacy_layer: false,
        question: $("questionInput").value.trim(),
        threshold,
      },
    });
    renderContrast(data);
    setStatus($("runStatus"), "对照完成：没有隐私层时，Agent 直接读到合成原始明细。", "ok");
  } catch (error) {
    setStatus($("runStatus"), `对照失败：${error.message}`, "bad");
    toast(error.message);
  } finally {
    state.busy = false;
    stopTimer();
    updateRunState();
  }
}

async function runAgent() {
  if (state.busy) return;
  if (!state.privacyOn) {
    await runContrast();
    return;
  }
  if (!allChecked()) {
    setStatus($("runStatus"), "必须先核对 P0/P1/P2 三个 staged_id。", "bad");
    return;
  }
  const threshold = Number($("thresholdInput").value.trim());
  const max = minUploadCount();
  if (!Number.isInteger(threshold) || threshold < 1 || (max && threshold > max)) {
    setStatus($("runStatus"), `门限必须在 1..${fmt(max)} 之间。`, "bad");
    return;
  }
  state.busy = true;
  resetOutputs();
  updateRunState();
  setStatus($("runStatus"), "控制台只提交三个 staged_id，正在启动真实 Qin-3 三方协议…", "");
  startTimer();
  state.progressTimer = setInterval(pollProgress, 1000);
  const staged = {};
  [0, 1, 2].forEach((role) => {
    staged[String(role)] = { id: $(`stage-${role}`).value.trim() };
  });
  const capacity = $("capacitySelect").value;
  const payload = {
    scenario: "med",
    mode: "distributed",
    transport: "direct",
    privacy_layer: true,
    question: $("questionInput").value.trim(),
    threshold,
    capacity_n_log: capacity === "auto" ? "auto" : Number(capacity),
    staged,
    audit_mode: Boolean($("auditToggle") && $("auditToggle").checked),
    sample_t: Number(($("auditSample") && $("auditSample").value) || 16),
  };
  try {
    const data = await fetchJson("/api/agent/run", { method: "POST", body: payload, timeoutMs: 1200000 });
    renderResult(data);
    setStatus($("runStatus"), "完成：控制台只收到三方条数、摘要、交集计数/门限结论。", "ok");
    [0, 1, 2].forEach((role) => { $(`stage-${role}`).disabled = true; });
  } catch (error) {
    setStatus($("runStatus"), `运行失败：${error.message}`, "bad");
    ["ds", "de", "hc"].forEach((key) => { $(`${key}State`).textContent = "失败"; });
    toast(error.message);
  } finally {
    state.busy = false;
    stopTimer();
    if (state.progressTimer) clearInterval(state.progressTimer);
    state.progressTimer = null;
    updateRunState();
  }
}

function renderTopology(topology) {
  const rows = Array.isArray(topology) ? topology : [];
  $("topologyList").innerHTML = rows.map((item) => `
    <div class="topology-row">
      <span>P${escapeHtml(item.role)}</span>
      <b>${escapeHtml(item.node || "")}${item.url ? ` · ${escapeHtml(item.url)}` : ""}</b>
      <em>${fmt(item.input_count)} 条 · ${escapeHtml(item.state || "—")}</em>
    </div>`).join("");
}

function profileMetric(profile, key) {
  const value = (profile.metrics || {})[key];
  return value && typeof value === "object" ? value : {};
}

function profilePct(value) {
  if (value === null || value === undefined || value === "") return "—";
  const number = Number(value);
  return Number.isFinite(number) ? `${number.toFixed(1)}%` : "—";
}

function profileNum(value, digits = 2) {
  if (value === null || value === undefined || value === "") return "—";
  const number = Number(value);
  return Number.isFinite(number) ? number.toLocaleString("zh-CN", { maximumFractionDigits: digits }) : "—";
}

function profileRows(profile) {
  const role = Number(profile.role);
  const n = profileNum(profile.n);
  if (role === 0) {
    const sleep = profileMetric(profile, "sleep_hours");
    const sleepLow = profileMetric(profile, "sleep_lt_6");
    const steps = profileMetric(profile, "steps");
    const heart = profileMetric(profile, "resting_hr");
    const corr = (profile.correlations || {}).sleep_hours__steps;
    return [
      ["记录数", n],
      ["睡眠均值", `${profileNum(sleep.mean)} h`],
      ["睡眠<6h", profilePct(sleepLow.pct)],
      ["步数均值", `${profileNum(steps.mean, 0)} 步`],
      ["心率均值", `${profileNum(heart.mean)} bpm`],
      ["睡眠-步数相关", corr === undefined ? "—" : `r=${profileNum(corr, 3)}`],
    ];
  }
  if (role === 1) {
    const hb = profileMetric(profile, "hemoglobin");
    const hbLow = profileMetric(profile, "hemoglobin_lt_120");
    const tsh = profileMetric(profile, "tsh");
    const tshHigh = profileMetric(profile, "tsh_gt_4_2");
    return [
      ["记录数", n],
      ["Hb 均值", `${profileNum(hb.mean)} g/L`],
      ["Hb<120", profilePct(hbLow.pct)],
      ["TSH 均值", `${profileNum(tsh.mean)} mIU/L`],
      ["TSH>4.2", profilePct(tshHigh.pct)],
    ];
  }
  const high = profileMetric(profile, "high_risk");
  const followup = profileMetric(profile, "followup_days");
  return [
    ["记录数", n],
    ["高风险规则", profilePct(high.pct)],
    ["随访均值", `${profileNum(followup.mean)} 天`],
  ];
}

function renderProfiles(data) {
  const grid = $("profileGrid");
  const boundary = $("profileBoundary");
  if (!grid || !boundary) return;
  const profiles = Array.isArray(data && data.profiles) ? data.profiles : [];
  const info = (data && data.profile_boundary) || {};
  const minCell = info.min_cell || 50;
  if (!profiles.length) {
    const reason = info.reason || (info.withheld ? "withheld" : "no_profile_fields");
    const message = reason === "decision_reject"
      ? "门限未通过，协议只返回 ⊥；三方聚合画像保留在各自节点，控制台和 Agent 都没有收到。"
      : reason === "profile_error"
        ? `画像读取失败：${info.error || "节点未返回聚合统计"}；控制台未收到原始数据。`
        : "三方只上传了 PSI 元素哈希，没有提供白名单分析字段；Agent 只能确认规模和门限，不能做趋势分析。";
    grid.innerHTML = `<div class="profile-unavailable">${escapeHtml(message)}</div>`;
    boundary.innerHTML = `<b>隐私边界</b><br>控制台收到：交集计数 / ⊥、门限结论。<br>控制台未收到：原始行、患者 ID、哈希、加密信封、聚合画像。`;
    return;
  }
  grid.innerHTML = profiles.map((profile) => {
    const role = Number(profile.role);
    const meta = PROFILE_INFO[role] || { title: `P${role}`, note: "节点本地聚合" };
    const scope = profile.scope === "cohort" ? "仅共同队列" : "本方全量";
    if (profile.available === false) {
      return `<article class="profile-card">
        <header><div><b>${escapeHtml(meta.title)}</b><small>${escapeHtml(meta.note)}</small></div><span class="agent-badge amber">未提供</span></header>
        <div class="profile-unavailable">${escapeHtml(profile.reason || "未提供白名单分析字段")}</div>
      </article>`;
    }
    const rows = profileRows(profile).map(([label, value]) =>
      `<div class="profile-metric"><span>${escapeHtml(label)}</span><b>${escapeHtml(value)}</b></div>`).join("");
    const category = (profile.categories || {}).diagnosis_code || (profile.categories || {}).risk_rule;
    const top = category && Array.isArray(category.items) && category.items.length
      ? category.items.slice(0, 3).map((item) =>
        `${(CATEGORY_LABELS[role] || {})[item.value] || item.value} ${fmt(item.count)}`).join(" · ")
      : "";
    return `<article class="profile-card">
      <header><div><b>${escapeHtml(meta.title)}</b><small>${escapeHtml(meta.note)}</small></div><span class="agent-badge green">聚合</span></header>
      <div class="profile-metrics">${rows}</div>
      ${top ? `<div class="profile-tags"><span class="profile-tag">Top：${escapeHtml(top)}</span></div>` : ""}
      <div class="profile-tags">
        <span class="profile-tag">口径：${escapeHtml(scope)}</span>
        <span class="profile-tag muted">小样本抑制 <${fmt(minCell)}</span>
      </div>
    </article>`;
  }).join("");
  boundary.innerHTML = `<b>隐私边界</b><br>
    控制台收到：${fmt(profiles.length)} 份节点本地聚合画像（均值、比例、分位、相关系数、类别计数）。<br>
    控制台未收到：原始行、患者 ID、输入哈希、加密信封、个体诊断。<br>
    小样本类别计数 &lt; ${fmt(minCell)} 已合并为“其他/已抑制”；画像只用于群体趋势分析。`;
}

function renderAgentCard(key, data) {
  $(`${key}State`).textContent = "完成";
  const identityEl = $(`${key}Identity`);
  const provEl = $(`${key}Prov`);
  if (!data) {
    if (provEl) provEl.innerHTML = "";
    return;
  }
  const identity = data.identity || {};
  const permissions = data.permissions || {};
  if (identityEl) {
    const readable = (permissions.can_read || []).join(" / ");
    identityEl.textContent = `${identity.id || `agent://${key}/v1`} · v${identity.version || "1.0"}${readable ? ` · 可读：${readable}` : ""}`;
    identityEl.title = `不可读：${(permissions.cannot_read || []).join(" / ") || "原始行、患者标识、交集元素"}`;
  }
  $(`${key}Summary`).textContent = data.summary || "已完成。";
  const meta = $(`${key}Meta`);
  if (key === "ds") {
    const rows = Object.entries(data.metrics || {}).map(([k, v]) => `<div><span>${escapeHtml(k)}</span><b>${escapeHtml(v)}</b></div>`);
    meta.innerHTML = rows.join("");
  } else if (key === "de") {
    meta.innerHTML = (data.citations || []).map((item) => `<div><span>${escapeHtml(item.source || "证据")}</span><b>${escapeHtml(item.title || "")}</b></div>`).join("");
  } else {
    meta.innerHTML = (data.actions || []).map((item) => `<div><span>行动</span><b>${escapeHtml(item)}</b></div>`).join("");
  }
  if (provEl) {
    const prov = data.provenance || {};
    provEl.innerHTML = `<b>来源</b> ${escapeHtml((prov.inputs_from || []).join(" + ") || "未标注")} · `
      + `原始行 ${fmt(prov.raw_rows_received ?? 0)} · 标识符 ${prov.identifiers_received ? "有" : "无"}`
      + (prov.generated_by ? ` · ${escapeHtml(prov.generated_by)}` : "");
  }
}

function renderOrchestrator(data) {
  const bar = $("orchestratorBar");
  if (!bar) return;
  const badge = $("orchestratorBadge");
  const task = $("orchestratorTask");
  const phasesEl = $("orchestratorPhases");
  const authEl = $("orchestratorAuth");
  if (!data) {
    badge.textContent = "待运行";
    badge.className = "agent-badge";
    task.textContent = "尚未创建任务：运行后显示任务 ID、用途与授权范围。";
    phasesEl.innerHTML = '<span class="hint">plan → assign → verify → integrate</span>';
    authEl.textContent = "授权绑定任务、时间、用途和输出范围；用户可撤销。";
    return;
  }
  const auth = data.authorization || {};
  const revoked = Boolean(auth.revoked || data.revoked);
  badge.textContent = revoked ? "授权已撤销" : (data.phases && data.phases.length ? "已编排" : "已创建");
  badge.className = `agent-badge ${revoked ? "red" : "green"}`;
  task.textContent = `${data.task_id || "task"} · ${data.purpose || ""}`;
  const phases = Array.isArray(data.phases) ? data.phases : [];
  phasesEl.innerHTML = phases.length
    ? phases.map((phase, index) => `
        <span class="orchestrator-phase">
          <b>${index + 1}. ${escapeHtml(phase.label || phase.name)}</b>
          <em>${fmt(phase.ms)} ms</em>
          <small>${escapeHtml(phase.detail || "")}</small>
        </span>`).join('<i class="orchestrator-arrow">→</i>')
    : '<span class="hint">尚未记录编排阶段。</span>';
  const handoffs = Array.isArray(data.handoffs) ? data.handoffs.length : 0;
  const prov = data.provenance || {};
  authEl.innerHTML = `<b>授权</b> 任务 ${escapeHtml(auth.task_id || "—")} · 用途 ${escapeHtml(auth.purpose || "—")} · `
    + `到期 ${escapeHtml(auth.expires_at || "—")} · 输出范围 ${escapeHtml(auth.output_scope || "—")} · `
    + `可撤销 ${auth.revocable ? "是" : "否"} · 状态 ${revoked ? "已撤销" : "有效"} · 跨 Agent 传递 ${fmt(handoffs)} 次`
    + `<br><b>数据边界</b> 原始行 ${fmt(prov.raw_rows_received ?? 0)} · 标识符 ${prov.identifiers_received ? "有" : "无"} · `
    + `交集元素 ${prov.intersection_elements_received ? "有" : "无"} · 来源 ${escapeHtml(prov.source || "未标注")}`;
}

function renderAudit(entries) {
  const list = Array.isArray(entries) ? entries : [];
  if (!list.length) {
    $("auditBody").innerHTML = '<div class="agent-empty">暂无审计记录。</div>';
    return;
  }
  const labels = {
    encrypted_upload: "密文上传",
    plan: "任务拆解",
    authorize: "授权",
    assign: "Agent 分配",
    verify: "边界校验",
    integrate: "结果整合",
    handoff: "跨 Agent 传递",
    compute: "隐私计算",
    output: "输出",
    commit_verify: "集合审计",
    aggregate: "本地聚合",
    aggregate_error: "聚合失败",
    revoke: "撤销授权",
    read_raw: "读取原始数据",
  };
  const kinds = {
    plan: "kind-orch", assign: "kind-orch", verify: "kind-orch", integrate: "kind-orch",
    authorize: "kind-auth", handoff: "kind-handoff", compute: "kind-compute",
    output: "kind-output", revoke: "kind-revoke", read_raw: "kind-revoke",
  };
  $("auditBody").innerHTML = list.map((item) => `
    <div class="agent-audit-item ${item.risk === "high" ? "agent-risk-high" : ""} ${kinds[item.action] || ""}">
      <div class="agent-audit-head">
        <b>${escapeHtml(item.actor)}</b>
        <span class="agent-audit-action">${escapeHtml(labels[item.action] || item.action)}</span>
        <span class="agent-badge ${item.risk === "high" ? "red" : "green"}">${escapeHtml(item.risk || "low")}</span>
        <time>${escapeHtml(item.ts || "")}</time>
      </div>
      <dl class="agent-audit-fields">
        <div><dt>数据</dt><dd>${escapeHtml(item.data_scope)}</dd></div>
        <div><dt>计算</dt><dd>${escapeHtml(item.computation)}</dd></div>
        <div><dt>输出</dt><dd>${escapeHtml(item.output)}</dd></div>
        <div><dt>权限</dt><dd>${escapeHtml(item.permission)}</dd></div>
        ${item.from || item.to ? `<div><dt>传递</dt><dd>${escapeHtml(item.from || "")} → ${escapeHtml(item.to || "")}${item.contains_raw === false ? " · 不含原始行" : ""}</dd></div>` : ""}
      </dl>
    </div>`).join("");
}

function renderAuditBlock(block) {
  const statusEl = $("auditStatus");
  const infoEl = $("auditSampleInfo");
  const box = $("auditDeviationBox");
  if (!statusEl || !infoEl || !box) return;
  box.classList.add("hidden");
  box.innerHTML = "";
  statusEl.style.color = "";
  if (!block || !block.enabled) {
    statusEl.textContent = "未启用";
    infoEl.textContent = "—";
    return;
  }
  const status = String(block.status || "unknown");
  const verified = Array.isArray(block.verified_roles) ? block.verified_roles : [];
  if (status === "ok") {
    statusEl.textContent = `通过 ${verified.length}/3 · 根重算`;
    statusEl.style.color = "var(--green)";
  } else if (status === "partial") {
    statusEl.textContent = `部分通过 ${verified.length}/3`;
    statusEl.style.color = "var(--amber)";
  } else {
    statusEl.textContent = `未通过（${status}）`;
    statusEl.style.color = "var(--red)";
  }
  const sample = Number(block.sample_t || 0);
  const probability = Number(block.detection_probability || 0);
  infoEl.textContent = sample
    ? `t=${fmt(sample)} · 仅凭路径抽查检出率 ≈ ${(probability * 100).toFixed(1)}%`
    : "—";
  infoEl.title = "本次同时用当前集合重算 Merkle 根，集合被替换可确定性检出；该百分比只描述仅凭 t 条路径抽查时的概率检出率。";
  const deviations = Array.isArray(block.deviations) ? block.deviations : [];
  const errors = Array.isArray(block.errors) ? block.errors : [];
  if (deviations.length || errors.length || status !== "ok") {
    const lines = [];
    deviations.forEach((item) => lines.push(`P${escapeHtml(String(item.role))} · ${escapeHtml(String(item.kind))}`));
    errors.forEach((item) => lines.push(`P${escapeHtml(String(item.role))} · ${escapeHtml(String(item.error || ""))}`));
    box.innerHTML = `<b>审计偏离</b><br>${lines.length ? lines.join("<br>") : "无具体偏离记录"}<br>` +
      `<span class="hint">根重算不一致为确定性检出；概率数字只覆盖仅凭路径抽查的场景。</span>`;
    box.classList.remove("hidden");
  }
}

function renderResult(data) {
  state.result = data;
  renderContrastBox(null);
  const psi = data.psi || {};
  const accepted = psi.decision === "accept";
  $("psiBadge").textContent = accepted ? "达到门限" : "未达到门限";
  $("psiBadge").className = `agent-badge ${accepted ? "green" : "red"}`;
  $("psiCount").textContent = accepted ? fmt(psi.intersection_size) : "⊥";
  $("psiCount").style.color = accepted ? "" : "var(--red)";
  $("psiDetail").textContent = accepted ? "共同风险标签数（控制台只收到计数）" : "门限未通过；交集大小不返回";
  $("psiThreshold").textContent = fmt(psi.threshold);
  $("psiDecision").textContent = accepted ? "accept" : "reject / ⊥";
  $("psiMode").textContent = "Qin-3 · direct";
  $("psiSource").textContent = psi.protocol || psi.source || "真实三方门限 PSI";
  renderAuditBlock(psi.audit);
  const upload = data.upload || {};
  $("uploadSummary").innerHTML = `
    <b>隐私边界</b><br>
    控制台收到：3 个 staged_id、条数、摘要、交集计数 / ⊥、三方聚合统计。<br>
    控制台未收到：文件、明文、哈希集合、加密信封、交集元素、患者 ID、原始行。<br>
    上传方式：${escapeHtml(upload.participant_upload || "参与方浏览器哈希 + 节点公钥信封")}。<br>
    节点保留：${escapeHtml(upload.node_keeps || "本角色 32-hex 哈希，运行后清理")}。`;
  renderTopology(psi.topology || upload.participant_nodes || []);
  renderProfiles(data);
  renderOrchestrator(data.orchestrator);
  const hasProfiles = Array.isArray(data.profiles) && data.profiles.length > 0;
  if (hasProfiles) {
    $("resultBadge").textContent = "已生成";
    $("resultBadge").className = "agent-badge green";
    $("resultSummary").textContent = (data.agents && data.agents.hc && data.agents.hc.summary)
      || "Agent 已生成建议。";
    $("resultActions").innerHTML = ((data.agents && data.agents.hc && data.agents.hc.actions) || [])
      .map((item) => `<div class="hint" style="margin-top:6px">• ${escapeHtml(item)}</div>`).join("");
  } else {
    $("resultBadge").textContent = accepted ? "仅门限模式" : "未达到门限";
    $("resultBadge").className = `agent-badge ${accepted ? "amber" : "red"}`;
    $("resultSummary").textContent = accepted
      ? "本次只完成了门限 PSI：三方上传的内容没有白名单分析字段，因此不能生成睡眠、化验或风险趋势分析。请让参与方改用带医疗字段的 CSV 后重新上传。"
      : "门限未通过，协议只返回 ⊥；没有释放任何聚合画像或健康分析。";
    $("resultActions").innerHTML = accepted
      ? '<div class="hint" style="margin-top:6px">• 需要健康分析：使用 med_A_wearable.csv / med_B_emr.csv / med_C_rules.csv，元素列选 tag，并勾选医疗分析字段及 cohort=shared。</div>'
      : "";
  }
  ["ds", "de", "hc"].forEach((key) => renderAgentCard(key, data.agents && data.agents[key]));
  const llm = data.llm || {};
  $("llmBadge").textContent = llm.fallback ? "LLM 已回退到本地模板" : `LLM 完成 · ${llm.model || "模型"}`;
  $("llmBadge").className = `agent-badge ${llm.fallback ? "amber" : "green"}`;
  $("llmBadge").title = llm.error || "";
  const timings = data.timings || {};
  if (timings.total_s != null) {
    const seconds = (value) => Number(value || 0).toFixed(2);
    $("timingBadge").textContent = `耗时：聚合画像 ${seconds(timings.profiles_s)}s · PSI ${seconds(timings.psi_s)}s · LLM ${seconds(timings.llm_s)}s · 总计 ${seconds(timings.total_s)}s`;
  } else {
    $("timingBadge").textContent = `总耗时 ${(Number(data.latency_ms || 0) / 1000).toFixed(2)}s`;
  }
  if (llm.fallback) {
    const reason = llm.error || "未配置 LLM API Key";
    $("resultSummary").textContent += `（LLM 未启用：${reason}；当前为本地规则模板）`;
  }
  $("privacyBadge").textContent = "隐私层开启 · 控制台零集合";
  $("privacyBadge").className = "agent-badge green";
  renderAudit(data.audit || []);
  $("exportAuditBtn").disabled = false;
  $("revokeBtn").disabled = false;
}

function exportAudit() {
  if (!state.result) return;
  const payload = {
    run_id: state.result.run_id,
    exported_at: new Date().toISOString(),
    revoked: Boolean(state.result.revoked),
    audit: state.result.audit,
    disclaimer: state.result.disclaimer,
  };
  if (!state.result.revoked) {
    payload.psi = state.result.psi;
    payload.upload = state.result.upload;
    payload.llm = state.result.llm;
  }
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `${state.result.run_id || "agent-run"}-audit.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

async function revoke() {
  if (!state.result || !state.result.run_id) return;
  try {
    const data = await fetchJson("/api/agent/revoke", {
      method: "POST",
      body: { run_id: state.result.run_id },
      timeoutMs: 20000,
    });
    state.result.audit = data.audit || state.result.audit;
    state.result.revoked = true;
    if (state.result.orchestrator) {
      state.result.orchestrator.revoked = true;
      if (state.result.orchestrator.authorization) {
        state.result.orchestrator.authorization.revoked = true;
      }
      renderOrchestrator(state.result.orchestrator);
    }
    renderAudit(state.result.audit);
    $("resultBadge").textContent = "授权已撤销";
    $("resultBadge").className = "agent-badge red";
    $("resultSummary").textContent = "本次授权已撤销，结果不再可用；审计记录保留。";
    $("resultActions").innerHTML = "";
    $("revokeBtn").disabled = true;
    $("exportAuditBtn").disabled = false;
    setStatus($("runStatus"), "授权已撤销", "warn");
    toast("已撤销本次授权");
  } catch (error) {
    toast(`撤销失败：${error.message}`);
  }
}

async function pollLiveStaged() {
  if (state.busy) return;
  try {
    const data = await fetchJson("/api/agent/staged/live?max_age=300", { timeoutMs: 7000 });
    const latest = {};
    for (const item of Array.isArray(data.staged) ? data.staged : []) {
      const role = Number(item.role);
      if (!latest[role]) latest[role] = item;
    }
    let discovered = 0;
    [0, 1, 2].forEach((role) => {
      const item = latest[role];
      const input = $(`stage-${role}`);
      if (!item || !item.staged_id || !input) return;
      const current = input.value.trim();
      const autoId = state.autoIds[role];
      if (current && current !== autoId) return;
      if (current === item.staged_id) return;
      if (state.autoFailed[role] === item.staged_id) return;
      input.value = item.staged_id;
      state.autoIds[role] = item.staged_id;
      state.autoFailed[role] = null;
      const meta = $(`meta-${role}`);
      if (meta) {
        meta.className = "participant-meta";
        meta.textContent = `自动发现 ${item.node_name || item.node || "节点"} 的新上传，正在核对…`;
      }
      discovered += 1;
      verifyStage(role);
    });
    const hint = $("liveStageHint");
    if (hint) {
      if (Array.isArray(data.errors) && data.errors.length) {
        hint.textContent = `自动发现部分节点失败：${data.errors[0]}`;
      } else if (discovered) {
        hint.textContent = `已自动发现 ${discovered} 个新上传，正在核对角色、条数和有效期。`;
      } else {
        hint.textContent = "自动发现已开启：参与方从网页或命令行上传后，这里会自动填入 staged_id。";
      }
    }
  } catch (_) {
    // The manual staged_id input remains available when live discovery is down.
  }
}

function startLiveStagePolling() {
  if (state.liveTimer) clearInterval(state.liveTimer);
  pollLiveStaged();
  state.liveTimer = setInterval(() => {
    if (!document.hidden) pollLiveStaged();
  }, 2000);
}

async function init() {
  $("thresholdInput").addEventListener("input", syncThreshold);
  document.querySelectorAll('input[name="privacyMode"]').forEach((input) => {
    input.addEventListener("change", () => setPrivacyMode(input.value === "on"));
  });
  const gateConfirm = $("gateConfirm");
  if (gateConfirm) {
    gateConfirm.addEventListener("change", () => {
      state.gateConfirmed = gateConfirm.checked;
      updateRunState();
    });
  }
  const sampleBtn = $("sampleBtn");
  if (sampleBtn) sampleBtn.addEventListener("click", loadBuiltinSamples);
  const gateSampleRunBtn = $("gateSampleRunBtn");
  if (gateSampleRunBtn) gateSampleRunBtn.addEventListener("click", runBuiltinSampleAnalysis);
  $("runAgentBtn").addEventListener("click", runAgent);
  $("exportAuditBtn").addEventListener("click", exportAudit);
  $("revokeBtn").addEventListener("click", revoke);
  resetOutputs();
  updateRunState();
  try {
    const [config, status] = await Promise.all([
      fetchJson("/api/config", { timeoutMs: 10000 }),
      fetchJson("/api/distributed/status?refresh=1", { timeoutMs: 15000 }),
    ]);
    state.scenario = (config.scenarios || []).find((item) => item.id === "med") || null;
    if (state.scenario) $("agentModePill").textContent = state.scenario.name;
    state.status = status;
    renderParticipants();
    startLiveStagePolling();
    if (status.ready) {
      setStatus($("runStatus"), "三个角色节点已就绪；等待三方分别上传。", "ok");
    } else {
      setStatus($("runStatus"), "部分节点未就绪；仍可打开参与方页检查，但无法运行真实协议。", "warn");
    }
  } catch (error) {
    $("participantGrid").innerHTML = `<div class="agent-empty">读取节点状态失败：${escapeHtml(error.message)}</div>`;
    setStatus($("runStatus"), `读取节点状态失败：${error.message}`, "bad");
  }
}

init();
