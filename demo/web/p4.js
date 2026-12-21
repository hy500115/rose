(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const STORE = "p4.task.v1";
  const RECENT_KEY = "psi.disease.recent.v1";
  const POLL_MS = 2500;
  const TASK_FIELDS = [
    "diseaseSelect", "matchModeSelect", "diseaseNameInput",
    "kInput", "periodInput", "keyModeSelect",
  ];

  const state = {
    nodes: null,
    diseases: [],
    catalog: null,
    searchResults: [],
    menuItems: [],
    activeIndex: -1,
    searchSeq: 0,
    searchTotal: 0,
    searchTokens: [],
    lastQuery: "",
    searchTimer: null,
    task: null,
    token: "",
    stages: { alice: null, bob: null },
    result: null,
    decrypted: null,
    resultKey: "",
    delivery: null,
    busy: false,
    polling: false,
    clock: null,
    startedAt: 0,
  };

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
  const CODE_RE = /^[A-Z]\d{2}(?:\.?[0-9A-Z]{1,6})?(?:\+[A-Z]\d{2}(?:\.\d{1,6})?\*)?[*+]?$/;

  function searchTokens(query) {
    return String(query || "").toUpperCase().split(/[\s,，;；、]+/).filter(Boolean);
  }

  function escRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function highlightText(value, tokens) {
    const text = String(value == null ? "" : value);
    const terms = (tokens || []).filter(Boolean).sort((a, b) => b.length - a.length);
    if (!terms.length) return esc(text);
    const pattern = new RegExp("(" + terms.map(escRegExp).join("|") + ")", "gi");
    return text.split(pattern).map((part, index) =>
      index % 2 ? `<mark>${esc(part)}</mark>` : esc(part)).join("");
  }

  function loadRecentDiseases() {
    try {
      const saved = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
      if (!Array.isArray(saved)) return [];
      return saved.filter((item) => item && item.code && item.name).slice(0, 6);
    } catch (_) {
      return [];
    }
  }

  function rememberDisease(item) {
    try {
      const saved = {
        code: item.code,
        base: item.base || String(item.code || "").split(".")[0],
        name: item.name,
        source: item.source || "catalog",
        pinyin: item.pinyin || "",
        pinyin_read: item.pinyin_read || "",
      };
      const list = [saved].concat(loadRecentDiseases().filter((entry) => entry.code !== saved.code)).slice(0, 6);
      localStorage.setItem(RECENT_KEY, JSON.stringify(list));
    } catch (_) { /* localStorage can be unavailable in private mode */ }
  }

  function quickDiseaseList() {
    const seen = new Set();
    const out = [];
    loadRecentDiseases().forEach((item) => {
      const key = String(item.code || "").toUpperCase();
      if (!key || seen.has(key)) return;
      seen.add(key);
      out.push(Object.assign({}, item, { quick: "recent" }));
    });
    (state.diseases || []).forEach((item) => {
      const key = String(item.code || "").toUpperCase();
      if (!key || seen.has(key)) return;
      seen.add(key);
      out.push(Object.assign({}, item, { quick: "popular" }));
    });
    return out.slice(0, 25);
  }

  function diseaseBadge(item, tokens) {
    if (item.quick === "recent") return "最近使用";
    if (item.quick === "popular") return "常用病种";
    if (item.match === "pinyin") {
      return `拼音命中${item.pinyin ? " · " + highlightText(item.pinyin, tokens) : ""}`;
    }
    if (item.match === "alias") return "别名命中";
    if (item.match === "code") return "编码命中";
    if (item.match === "name") return "名称命中";
    return "标准目录";
  }

  function banner(id, text, kind) {
    const box = $(id);
    box.className = "banner" + (kind ? " " + kind : "");
    box.innerHTML = text;
  }

  async function api(path, options) {
    const response = await fetch(path, Object.assign({ cache: "no-store" }, options || {}));
    let data = {};
    try { data = await response.json(); } catch (_) { data = { error: `HTTP ${response.status}` }; }
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    return data;
  }

  async function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      try { await navigator.clipboard.writeText(text); return true; } catch (_) { /* fall through */ }
    }
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-1000px";
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (_) { ok = false; }
    document.body.removeChild(area);
    return ok;
  }

  function resultKeyStore(taskId) {
    return "p4.resultkey." + taskId;
  }

  function rememberResultKey(taskId, pem) {
    if (!pem) return;
    state.resultKey = pem;
    try { sessionStorage.setItem(resultKeyStore(taskId), pem); } catch (_) { /* private mode */ }
  }

  function restoreResultKey(taskId) {
    try { return sessionStorage.getItem(resultKeyStore(taskId)) || ""; } catch (_) { return ""; }
  }

  function forgetResultKey(taskId) {
    state.resultKey = "";
    if (!taskId) return;
    try { sessionStorage.removeItem(resultKeyStore(taskId)); } catch (_) { /* ignore */ }
  }

  function downloadText(filename, text, mime) {
    const blob = new Blob([text], { type: mime || "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  function renderResultKey() {
    const task = state.task;
    if (!task) return;
    const encrypted = (task.delivery || "inline") === "encrypted";
    $("keyRow").classList.toggle("hidden", !encrypted);
    if (!encrypted) return;
    const hasKey = Boolean(state.resultKey);
    $("keyStatus").textContent = hasKey
      ? "已保存在本页会话；结果可直接在本页本机解密"
      : "不在本页；请使用下载的 .pem 到备用离线解密页";
    $("saveKeyBtn").disabled = !hasKey;
  }

  function setTaskFormLocked(locked) {
    TASK_FIELDS.forEach((id) => {
      const field = $(id);
      if (field) field.disabled = Boolean(locked);
    });
    $("createBtn").classList.toggle("hidden", Boolean(locked));
    $("newTaskBtn").classList.toggle("hidden", !locked);
    $("createBtn").disabled = Boolean(locked);
  }

  function updateThresholdInputHint() {
    if (state.task) return;
    const value = Number($("kInput").value || 0);
    if (Number.isInteger(value) && value >= 1) {
      $("thresholdPlanHint").textContent =
        `当前输入 K=${fmt(value)}。点击“创建任务”后会生成并固定对应的 GS/F-count 门限计划；创建后如需修改 K，必须新建任务。`;
    }
  }

  function saveResultKey() {
    if (!state.task || !state.resultKey) return;
    downloadText(`P4-result-key-${state.task.task_id}.pem`, state.resultKey, "application/x-pem-file");
  }

  async function loadNodes() {
    try {
      const data = await api("/api/cohort/nodes");
      state.nodes = data.nodes || {};
      state.diseases = data.diseases || [];
      state.catalog = data.catalog || null;
      if (state.catalog) {
        $("catalogStat").innerHTML = `目录 <b>${esc(state.catalog.version)}</b> · ${fmt(state.catalog.count)} 条`;
        const later = (state.catalog.terminologies || [])
          .filter((item) => item && item.enabled === false)
          .map((item) => item.label)
          .join(" / ");
        $("catalogStat").title = `${state.catalog.source || ""}` +
          (later ? `\n后续扩展：${later}（罕见病不应只依赖 ICD-10）` : "");
      }
      renderDiseaseMenu(state.diseases, false);
      refreshDiseaseHint();
      renderStages();
    } catch (error) {
      banner("runBanner", "节点探测失败：" + esc(error.message), "bad");
    }
  }

  function renderDiseaseMenu(items, open, emptyText, meta) {
    const input = $("diseaseSelect");
    const menu = $("diseaseMenu");
    const info = meta || {};
    state.menuItems = Array.isArray(items) ? items.slice(0, 40) : [];
    state.activeIndex = open && state.menuItems.length ? 0 : -1;
    if (!open) {
      menu.classList.add("hidden");
      menu.innerHTML = "";
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
      return;
    }
    const total = info.total == null ? state.menuItems.length : Number(info.total);
    const tokens = info.tokens || [];
    const summary = info.kind === "quick"
      ? `常用 / 最近使用 · ${state.menuItems.length} 个`
      : `共找到 ${fmt(total)} 条` + (state.menuItems.length < total ? ` · 显示前 ${state.menuItems.length} 条` : "");
    const options = state.menuItems.map((item, index) =>
        `<button type="button" class="disease-option" role="option" id="disease-option-${index}" ` +
        `data-index="${index}" data-code="${esc(item.code)}" aria-selected="false">` +
        `<b>${highlightText(item.code, tokens)}</b><span>${highlightText(item.name, tokens)}</span>` +
        `<em>${diseaseBadge(item, tokens)}</em></button>`).join("");
    menu.innerHTML = `<div class="disease-summary"><span>${summary}</span><span>↑↓ 选择 · Enter 确认</span></div>` +
      (options || `<div class="disease-empty">${esc(emptyText || "未找到匹配病种；可继续输入完整 ICD-10 编码。")}</div>`);
    menu.classList.remove("hidden");
    input.setAttribute("aria-expanded", "true");
    setDiseaseActive(state.activeIndex);
  }

  function setDiseaseActive(index) {
    const options = Array.from($("diseaseMenu").querySelectorAll(".disease-option"));
    if (!options.length) {
      state.activeIndex = -1;
      $("diseaseSelect").removeAttribute("aria-activedescendant");
      return;
    }
    const next = Math.max(0, Math.min(options.length - 1, Number(index)));
    state.activeIndex = next;
    options.forEach((option, optionIndex) => {
      const active = optionIndex === next;
      option.classList.toggle("active", active);
      option.setAttribute("aria-selected", active ? "true" : "false");
    });
    $("diseaseSelect").setAttribute("aria-activedescendant", options[next].id);
    options[next].scrollIntoView({ block: "nearest" });
  }

  function hideDiseaseMenu() {
    renderDiseaseMenu([], false);
  }

  function chooseDisease(index) {
    const item = state.menuItems[index];
    if (!item) return;
    $("diseaseSelect").value = item.code;
    if (!state.searchResults.some((entry) => entry.code === item.code)) state.searchResults.unshift(item);
    rememberDisease(item);
    hideDiseaseMenu();
    refreshDiseaseHint();
    $("diseaseSelect").focus();
  }

  function selectedDisease() {
    const raw = String($("diseaseSelect").value || "").trim();
    const code = raw.toUpperCase();
    const item = state.searchResults.find((entry) => entry.code === code) ||
      state.menuItems.find((entry) => entry.code === code) ||
      state.diseases.find((entry) => entry.code === code) || null;
    const valid = CODE_RE.test(code);
    return { raw, code: valid ? code : raw, item, valid };
  }

  function scopeLabel(code, mode) {
    const base = code.split(".")[0].split("+")[0];
    return mode === "category" ? `${base}.* 全部亚型` : `${code} 精确匹配`;
  }

  function refreshDiseaseHint() {
    const chosen = selectedDisease();
    const mode = $("matchModeSelect").value;
    const hint = $("diseaseHint");
    if (!chosen.raw) {
      hint.textContent = "输入编码、中文名或常用别名，从建议中选择；未收录的合法编码也可自定义录入。";
    } else if (chosen.item) {
      hint.innerHTML = `标准目录：<b>${esc(chosen.item.code)} · ${esc(chosen.item.name)}</b>`;
    } else if (chosen.valid) {
      hint.innerHTML = "自定义/未收录编码：不会直接拒绝，请在“显示名称”中补充病种名。";
    } else {
      hint.textContent = "请输入 ICD-10 编码，或输入中文病种名/别名后从下拉建议中选择。";
    }
    $("scopeHint").textContent = chosen.valid
      ? scopeLabel(chosen.code, mode)
      : "选择编码后显示本次纳入范围";
    if (chosen.valid && mode === "exact" && !chosen.code.includes(".")) {
      $("scopeHint").textContent += "（3 位编码的精确匹配只含未细分记录）";
    }
  }

  async function searchCatalog(query, open) {
    const text = String(query || "").trim();
    const seq = ++state.searchSeq;
    if (!text) {
      state.searchTotal = 0;
      state.searchTokens = [];
      state.lastQuery = "";
      const quick = quickDiseaseList();
      renderDiseaseMenu(quick, Boolean(open), "输入编码、中文名或别名开始检索。", {
        kind: "quick", total: quick.length, tokens: [],
      });
      refreshDiseaseHint();
      return;
    }
    try {
      const data = await api(`/api/cohort/diseases?q=${encodeURIComponent(text)}&limit=40`);
      if (seq !== state.searchSeq) return;
      state.searchResults = data.items || [];
      state.searchTotal = Number(data.total || state.searchResults.length);
      state.searchTokens = searchTokens(text);
      state.lastQuery = text;
      const upper = text.toUpperCase();
      const emptyText = CODE_RE.test(upper)
        ? `目录未收录 ${upper}；可直接创建，系统会标记为自定义编码。`
        : `未找到“${text}”；可换个中文名、别名或 ICD-10 编码。`;
      renderDiseaseMenu(state.searchResults, Boolean(open), emptyText, {
        kind: "search", total: state.searchTotal, tokens: state.searchTokens,
      });
      refreshDiseaseHint();
    } catch (error) {
      if (seq !== state.searchSeq) return;
      state.searchTotal = 0;
      state.searchTokens = searchTokens(text);
      state.lastQuery = text;
      renderDiseaseMenu([], Boolean(open), "目录检索暂时不可用：" + error.message, {
        kind: "search", total: 0, tokens: state.searchTokens,
      });
    }
  }

  function onDiseaseInput() {
    refreshDiseaseHint();
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(() => searchCatalog($("diseaseSelect").value, true), 180);
  }

  function onDiseaseFocus() {
    const raw = String($("diseaseSelect").value || "").trim();
    if (raw && state.lastQuery === raw && state.searchResults.length) {
      renderDiseaseMenu(state.searchResults, true, "未找到匹配病种。", {
        kind: "search", total: state.searchTotal, tokens: state.searchTokens,
      });
      return;
    }
    const quick = quickDiseaseList();
    renderDiseaseMenu(quick, true, "输入编码、中文名或别名开始检索。", {
      kind: "quick", total: quick.length, tokens: [],
    });
  }

  function onDiseaseKeydown(event) {
    const menu = $("diseaseMenu");
    const opened = !menu.classList.contains("hidden");
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!opened) onDiseaseFocus();
      else setDiseaseActive(state.activeIndex + 1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!opened) onDiseaseFocus();
      else setDiseaseActive(state.activeIndex - 1);
      return;
    }
    if (event.key === "Enter") {
      if (opened && state.activeIndex >= 0) {
        event.preventDefault();
        chooseDisease(state.activeIndex);
        return;
      }
      const text = String($("diseaseSelect").value || "").trim();
      if (!text) return;
      event.preventDefault();
      if (CODE_RE.test(text.toUpperCase())) {
        hideDiseaseMenu();
        refreshDiseaseHint();
        return;
      }
      searchCatalog(text, true).then(() => {
        if (state.menuItems.length) chooseDisease(0);
      });
      return;
    }
    if (event.key === "Escape") {
      hideDiseaseMenu();
      return;
    }
    if (event.key === "Tab") hideDiseaseMenu();
  }

  function nodeMeta(role) {
    const node = state.nodes && state.nodes[role];
    if (!node) return "正在探测节点…";
    if (!node.ok) return `节点不可达<br>${esc(node.url)}<br>${esc(node.error || "未知原因")}`;
    return `${esc(node.name)}<br>${esc(node.url)}<br>PSI 二进制${node.binary ? "可用" : "不可用"}`;
  }

  function renderStages() {
    ["alice", "bob"].forEach((role) => {
      const stage = state.stages[role];
      const dot = $(role === "alice" ? "dotAlice" : "dotBob");
      const meta = $(role === "alice" ? "metaAlice" : "metaBob");
      const badge = $(role === "alice" ? "badgeAlice" : "badgeBob");
      const node = state.nodes && state.nodes[role];
      dot.className = "dot" + (stage ? " ok" : (node && !node.ok ? " bad" : ""));
      if (stage) {
        const encrypted = state.delivery === "encrypted" ||
          (state.task && state.task.delivery === "encrypted");
        const stats = stage.stats || {};
        const detail = encrypted
          ? "已授权 · 上传明细只在计算节点，P4 不显示计数"
          : (stats.rows
            ? `原始 ${fmt(stats.rows)} 行 · 病种命中 ${fmt(stats.matched == null ? stats.valid : stats.matched)} 行 · 过滤 ${fmt(stats.filtered)} · 无法映射 ${fmt(stats.unmapped)} · 重复 ${fmt(stats.duplicates)} · 院内去重 ${fmt(stage.count)} 例` +
              (Number(stats.mapping_rows || 0) ? `<br>映射表 ${fmt(stats.mapping_rows)} 条 · 命中 ${fmt(stats.mapped_rows)} 行 · 无效 ${fmt(stats.mapping_invalid)} 条` : "")
            : `院内去重后 ${fmt(stage.count)} 例`);
        meta.innerHTML = `${esc(stage.node || (node && node.name) || "")}<br>stage ${esc(String(stage.stage_id).slice(0, 10))}…<br>${detail}`;
        badge.className = "badge ok";
        badge.textContent = "已授权";
      } else {
        meta.innerHTML = nodeMeta(role);
        badge.className = "badge";
        badge.textContent = node && !node.ok ? "节点不可达" : "未授权";
      }
    });
    const ready = Boolean(state.stages.alice && state.stages.bob);
    $("runBtn").disabled = !ready || state.busy || Boolean(state.result);
    $("stepIndex2").className = "step-index" + (ready ? " ok" : "");
  }

  function renderTask() {
    const task = state.task;
    if (!task) return;
    $("taskBox").classList.remove("hidden");
    const source = task.disease_source === "catalog" ? "标准目录" : "自定义/未收录";
    $("taskId").textContent = `${task.task_id} · ${task.disease} ${task.disease_name}` +
      (task.disease_source === "catalog" ? "" : " · 自定义/未收录");
    $("taskMeta").textContent =
      `编码 ${task.disease}（${source}） · 目录 ${task.disease_catalog_version} · 范围 ${task.scope_label} · ` +
      `两院交集概率门限 K=${fmt(task.k)} · 任务年度 ${task.period}（仅标识） · ` +
      (task.key_mode === "insurance" ? "姓名+出生年月+医保号" : "姓名+出生年月+病种") +
      ((task.delivery || "inline") === "encrypted"
        ? " · 结果投递：P4 公钥加密（通过后共同病例数；拒绝仅 ⊥）"
        : "");
    const plan = task.threshold_plan || {};
    if (plan.bands) {
      $("thresholdPlanHint").textContent =
        `交集 ≥${fmt(plan.bands.accept_at_least)} 高概率通过；≤${fmt(plan.bands.reject_at_most)} 高概率只返回 ⊥；` +
        `${fmt(plan.bands.ambiguous_low + 1)}–${fmt(plan.bands.ambiguous_high - 1)} 为论文允许的模糊区。` +
        `当前计划 ${fmt(plan.rounds)} 轮、ℓ=${fmt(plan.ell)}、p=${plan.p}、τ=${fmt(plan.tau)}。`;
    }
    $("linkAlice").textContent = task.invite.alice;
    $("linkBob").textContent = task.invite.bob;
    $("receiveLink").href = `/p4/receive?task=${encodeURIComponent(task.task_id)}`;
    setTaskFormLocked(true);
    $("stepIndex1").className = "step-index ok";
    banner("taskBanner",
      `任务已创建，门限 K=${fmt(task.k)} 已固定。请把两条链接分别发给 P1 和 P2；如需修改病种或 K，必须新建任务。`, "ok");
  }

  async function createTask() {
    if (state.busy) return;
    if (state.task) forgetResultKey(state.task.task_id);
    state.busy = true;
    $("createBtn").disabled = true;
    banner("taskBanner", '<span class="spin"></span>正在创建任务…');
    try {
      const chosen = selectedDisease();
      if (!chosen.raw) throw new Error("请输入 ICD-10 编码或病种名称");
      const payload = {
        disease: chosen.code,
        disease_name: $("diseaseNameInput").value.trim(),
        match_mode: $("matchModeSelect").value,
        k: Number($("kInput").value || 0),
        period: $("periodInput").value.trim(),
        key_mode: $("keyModeSelect").value,
        delivery: "encrypted",
      };
      const task = await api("/api/cohort/task", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      state.task = task;
      state.token = task.p4_token || "";
      state.stages = { alice: null, bob: null };
      state.result = null;
      state.decrypted = null;
      state.delivery = task.delivery || "encrypted";
      if (task.result_key) {
        rememberResultKey(task.task_id, task.result_key);
        delete task.result_key;
        saveResultKey();
      } else {
        forgetResultKey(task.task_id);
      }
      sessionStorage.setItem(STORE, JSON.stringify({ task_id: task.task_id, token: state.token }));
      renderTask();
      renderResultKey();
      renderStages();
      $("resultPanel").classList.add("hidden");
      $("privacyBox").open = false;
      banner("taskBanner",
        `任务已创建，门限 K=${fmt(task.k)} 已固定。结果私钥只返回一次并已下载（也保存在本页会话）；平台不保存私钥。请把两条邀请链接分别发给 P1 和 P2。`, "ok");
      loadAudit();
      poll();
    } catch (error) {
      banner("taskBanner", "创建失败：" + esc(error.message), "bad");
    } finally {
      state.busy = false;
      $("createBtn").disabled = false;
    }
  }

  async function authorize(role, stageId) {
    const data = await api("/api/cohort/authorize", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-P4-Token": state.token },
      body: JSON.stringify({ task_id: state.task.task_id, role, stage_id: stageId }),
    });
    state.stages[role] = data.stage;
    renderStages();
    loadAudit();
  }

  async function poll() {
    if (!state.task || state.result || state.polling) return;
    state.polling = true;
    try {
      for (const role of ["alice", "bob"]) {
        if (state.stages[role]) continue;
        try {
          const data = await api(`/api/psi2p/staged/live?role=${role}&max_age=1800`);
          const item = (data.items || []).find((entry) =>
            entry.label === state.task.task_id && entry.mode === "cohort");
          if (item) await authorize(role, item.stage_id);
        } catch (_) { /* one node down must not block the other */ }
      }
    } finally {
      state.polling = false;
    }
    if (state.result) return;
    const missing = [];
    if (!state.stages.alice) missing.push("P1");
    if (!state.stages.bob) missing.push("P2");
    if (!missing.length) {
      banner("runBanner", "两院都已授权。点击后可运行 GS + MP-SPDZ F-count 概率门限，通过后才进入最终 PSI。", "ok");
    } else {
      banner("runBanner", `等待 ${missing.join(" / ")} 授权…`, "");
    }
  }

  function tick() {
    if (!state.busy) return;
    const seconds = ((Date.now() - state.startedAt) / 1000).toFixed(1);
    banner("runBanner", `<span class="spin"></span>pTPSI 门限与计算进行中… 已用 ${seconds}s（GS、F-count、建链与最终 PSI）`);
  }

  function renderDecrypted(result) {
    state.decrypted = result;
    renderResult(result);
    $("copyBtn").textContent = "复制结果摘要";
    $("exportBtn").textContent = "下载结果密文 (.json)";
  }

  async function run() {
    if (!state.task || state.busy) return;
    if (!state.stages.alice || !state.stages.bob) return;
    state.busy = true;
    state.startedAt = Date.now();
    $("runBtn").disabled = true;
    state.clock = setInterval(tick, 200);
    try {
      const result = await api("/api/cohort/run", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-P4-Token": state.token },
        body: JSON.stringify({
          task_id: state.task.task_id,
          alice_stage: state.stages.alice.stage_id,
          bob_stage: state.stages.bob.stage_id,
        }),
      });
      state.result = result;
      if (result.delivery === "encrypted") {
        state.delivery = result;
        if (state.resultKey && window.P4Crypto) {
          try {
            const decrypted = await window.P4Crypto.decryptEnvelope(result, state.resultKey);
            renderDecrypted(decrypted);
            banner("runBanner",
              `计算完成，用时 ${Number((result.meta && result.meta.elapsed_s) || 0).toFixed(2)}s。` +
              "结果已在本页 P4 浏览器中本机解密；计算平台仍只保存密文。", "ok");
          } catch (error) {
            renderDelivery(result, "本页解密失败：" + error.message);
            banner("runBanner", "计算完成，但本页解密失败：" + esc(error.message), "warn");
          }
        } else {
          renderDelivery(result, "本页会话中没有该任务的私钥");
          banner("runBanner",
            `计算完成，用时 ${Number((result.meta && result.meta.elapsed_s) || 0).toFixed(2)}s。` +
            "密文已生成；请使用下载的 .pem 到备用离线解密页查看。", "ok");
        }
      } else {
        renderResult(result);
        banner("runBanner", `计算完成，用时 ${Number(result.elapsed_s || 0).toFixed(2)}s。结果只在本页显示。`, "ok");
      }
      loadAudit();
    } catch (error) {
      banner("runBanner", "计算失败：" + esc(error.message), "bad");
    } finally {
      state.busy = false;
      clearInterval(state.clock);
      state.clock = null;
      renderStages();
    }
  }

  function renderDelivery(payload, reason) {
    const meta = payload.meta || {};
    const envelope = payload.envelope || {};
    $("resultPanel").classList.remove("hidden");
    $("privacyBox").open = false;
    $("resultBig").textContent = "🔒";
    $("resultBig").className = "";
    $("resultCaption").textContent = reason
      ? "pTPSI 结果已生成，等待 P4 本机解密"
      : "pTPSI 结果已用 P4 公钥封装";
    $("resultSub").textContent =
      `${meta.disease || "—"} ${meta.disease_name || ""} · 任务年度 ${meta.period || "—"}（仅标识） · ` +
      `两院交集概率门限 K=${fmt(meta.k)} · 通过后共同病例数，拒绝仅 ⊥`;
    const fingerprint = String(envelope.key_fingerprint || meta.p4_key_fingerprint || "");
    const metrics = [
      ["任务号", meta.task_id || payload.task_id || "—"],
      ["病种", `${meta.disease || "—"} ${meta.disease_name || ""}`.trim()],
      ["纳入范围", meta.scope_label || "—"],
      ["两院交集概率门限 K", fmt(meta.k)],
      ["门限协议", "CCS'23 pTPSI（GS + F-count）"],
      ["结果范围", "通过后共同病例数 / 否则 ⊥"],
      ["投递方式", envelope.alg || "RSA-OAEP + AES-256-CTR + HMAC"],
      ["结果状态", envelope.ciphertext ? "密文已生成" : "尚未生成"],
      ["公钥指纹", fingerprint ? fingerprint.slice(0, 16) + "…" : "—"],
      ["本页可见", reason ? "仅密文（未解密）" : "仅密文"],
    ];
    $("metricGrid").innerHTML = metrics.map(([label, value]) =>
      `<div class="metric"><span>${esc(label)}</span><b>${esc(value)}</b></div>`).join("");
    const items = [
      reason ? `<b>本页未解密</b> ${esc(reason)}。` : "",
      "<b>计算口径</b> P1/P2 真实暂存数据先执行 GS 哈希过滤与 MP-SPDZ semi2k F-count，仅公开门限比较位。",
      "<b>拒绝语义</b> 未通过概率门限时只封装 ⊥ 和任务元数据，不运行最终 PSI，也不返回任何人数。",
      "<b>通过语义</b> 门限通过后才运行最终两方 PSI（优先 VolePSI OPRF PSI，未部署时回退 BlazingFastPSI），并向 P4 交付两院共同病例数。",
      "<b>概率边界</b> 交集 ≥K 高概率通过、≤K/2 高概率拒绝；两者之间是论文允许的模糊区。",
      "<b>平台保存</b> 只保存结果密文 envelope、任务元数据和审计事件，不保存明文人数。",
      "<b>解密位置</b> 科研机构本机的 P4 浏览器；私钥不上传平台。",
      "<b>备用领取</b> 换设备或稍后另机解密时，可在备用离线解密页导入创建任务时下载的 .pem。",
    ].filter(Boolean);
    $("privacyList").innerHTML = items.map((item) => `<li>${item}</li>`).join("");
    $("copyBtn").textContent = "复制领取信息";
    $("exportBtn").textContent = "下载结果密文 (.json)";
  }

  function renderResult(result) {
    $("privacyBox").open = false;
    if (isPTPsiResult(result)) {
      const accepted = result.threshold_reached === true && result.bottom !== true;
      const plan = result.threshold_plan || {};
      const bands = plan.bands || {};
      const psiProtocol = result.psi_protocol || "最终两方 PSI";
      $("resultPanel").classList.remove("hidden");
      $("resultBig").textContent = accepted ? fmt(result.shared_cohort_size) : "⊥";
      $("resultBig").className = accepted ? "" : "reject";
      $("resultCaption").textContent = accepted
        ? `达到交集门限 K=${fmt(result.k)} · 两院共同病例数`
        : `未达到概率门限 K=${fmt(result.k)} · 只返回 ⊥`;
      $("resultSub").textContent =
        `${result.disease} ${result.disease_name} · 任务年度 ${result.period}（仅标识） · ` +
        `${result.scope_label || ""} · 概率门限协议：GS + MP-SPDZ F-count`;
      const metrics = [
        ["pTPSI 门限结论", accepted ? "通过" : "拒绝（⊥）"],
        ["两院交集概率门限 K", fmt(result.k)],
        ["门限阶段", accepted ? "已通过并执行最终 PSI" : "未通过，最终 PSI 未启动"],
        ["最终 PSI", accepted ? psiProtocol : "未运行"],
        ["高概率通过区", bands.accept_at_least == null ? "—" : `交集 ≥ ${fmt(bands.accept_at_least)}`],
        ["高概率拒绝区", bands.reject_at_most == null ? "—" : `交集 ≤ ${fmt(bands.reject_at_most)}`],
        ["模糊区", bands.ambiguous_low == null ? "—" : `${fmt(bands.ambiguous_low + 1)}–${fmt(bands.ambiguous_high - 1)}`],
        ["纳入范围", result.scope_label || "—"],
        ["任务年度", `${result.period || "—"}（仅标识）`],
      ];
      $("metricGrid").innerHTML = metrics.map(([label, value]) =>
        `<div class="metric"><span>${esc(label)}</span><b>${esc(value)}</b></div>`).join("");
      const items = accepted
        ? [
            `<b>门限通过</b> GS + MP-SPDZ F-count 判定两院交集达到概率门限 K=${fmt(result.k)}。`,
            `<b>后续结果</b> 仅门限通过后才运行 ${esc(psiProtocol)}；P4 得到两院共同病例数 ${fmt(result.shared_cohort_size)}。`,
            "<b>未泄露内容</b> 不包含 P1/P2 各自人数、患者身份、令牌或医院上传统计。",
            "<b>概率口径</b> pTPSI 是概率门限，介于 K/2 与 K 之间时通过或拒绝都符合论文定义。",
          ]
        : [
            `<b>门限拒绝</b> 交集未通过概率门限 K=${fmt(result.k)}。`,
            "<b>结果隐藏</b> P4 只得到 ⊥，协议未返回交集人数，也未启动最终 PSI。",
            "<b>暂存处置</b> 门限拒绝后，P1/P2 医院节点立即销毁本次暂存令牌。",
            "<b>隐私价值</b> 小样本或低交集场景下，不暴露精确人数。",
            "<b>概率口径</b> pTPSI 是概率门限；介于 K/2 与 K 之间属于论文允许的模糊区。",
          ];
      $("privacyList").innerHTML = items.map((item) => `<li>${item}</li>`).join("");
      return;
    }
    const total = resultTotal(result);
    const reached = resultReached(result);
    $("resultPanel").classList.remove("hidden");
    $("resultBig").textContent = fmt(total);
    $("resultBig").className = reached ? "" : "reject";
    $("resultCaption").textContent = "两院去重后合计病例数";
    $("resultSub").textContent =
      `${result.disease} ${result.disease_name} · 任务年度 ${result.period}（仅标识） · ` +
      `${result.scope_label || ""} · ` +
      (result.disease_source === "catalog" ? result.disease_catalog_version : "自定义/未收录编码") + " · " +
      (result.key_mode === "insurance" ? "匹配键：姓名+出生年月+医保号" : "匹配键：姓名+出生年月+病种");
    const metrics = [
      ["两院去重后合计", fmt(total)],
      ["科研队列规模条件 K", `${fmt(result.k)}（计算后判断）`],
      ["规模条件结论", reached ? "达到 K" : "未达到 K"],
      ["纳入范围", result.scope_label || "—"],
      ["编码目录", result.disease_source === "catalog" ? result.disease_catalog_version : "自定义/未收录编码"],
      ["任务年度", `${result.period || "—"}（仅标识）`],
      ["结果范围", "去重合计 + K 结论"],
    ];
    $("metricGrid").innerHTML = metrics.map(([label, value]) =>
      `<div class="metric"><span>${esc(label)}</span><b>${esc(value)}</b></div>`).join("");
    const items = [
      "<b>计算口径</b> 两院节点执行普通两方 PSI；计算服务内部推算去重合计，K 在得到去重合计后判断。",
      "<b>结果范围</b> 只交付去重合计与 K 结论，不展示交集、P1/P2 各自人数、跨院去重前合计、重复比例或医院上传统计。",
      "<b>当前协议边界</b> P1 节点会计算交集人数，P4 计算服务会在内存中处理交集；如需让医院节点也无法获知交集，需要更换为指定输出 PSI 协议。",
      "<b>隐私范围</b> 姓名、出生年月、医保号、病种原文、令牌列表和患者明细均不出现在结果中。",
    ];
    if (result.warning) items.push(`<b>异常</b> ${esc(result.warning)}`);
    $("privacyList").innerHTML = items.map((item) => `<li>${item}</li>`).join("");
  }

  async function loadAudit() {
    if (!state.task || !state.token) return;
    try {
      const data = await api(`/api/cohort/audit?id=${encodeURIComponent(state.task.task_id)}`, {
        headers: { "X-P4-Token": state.token },
      });
      const events = data.events || [];
      $("auditList").innerHTML = events.map((event) => {
        const time = String(event.ts || "").replace("T", " ").slice(0, 19);
        const detail = event.detail ? " · " + esc(event.detail) : "";
        return `<li><time>${esc(time)}</time><b>${esc(event.actor)}</b><span>${esc(event.action)}${detail}</span></li>`;
      }).join("");
      $("auditMeta").textContent = events.length
        ? `共 ${events.length} 条；日志只记录谁在何时做了什么，不记录任何患者字段。`
        : "暂无记录。";
    } catch (error) {
      $("auditMeta").textContent = "读取审计日志失败：" + error.message;
    }
  }

  function conclusionText() {
    const result = state.decrypted || state.result;
    if (!result) return "";
    if (!state.decrypted && result.delivery === "encrypted") {
      const meta = result.meta || {};
      return [
        `任务 ${meta.task_id || result.task_id}`,
        `病种 ${meta.disease || ""} ${meta.disease_name || ""}（任务年度 ${meta.period || ""}，仅标识）`,
        `两院交集概率门限 K=${fmt(meta.k)}（CCS'23 pTPSI）`,
        "pTPSI 结果已用 P4 公钥封装；通过后显示共同病例数，拒绝时只显示 ⊥。",
        `备用离线解密页 ${location.origin}/p4/receive`,
        "请使用创建任务时下载的 P4-result-key-*.pem 在本机解密。",
      ].join("\n");
    }
    if (isPTPsiResult(result)) {
      const accepted = result.threshold_reached === true && result.bottom !== true;
      return [
        `任务 ${result.task_id}`,
        `病种 ${result.disease} ${result.disease_name}（${result.period}）`,
        `两院交集概率门限 K=${fmt(result.k)}`,
        accepted
          ? `pTPSI 门限通过；两院共同病例数 ${fmt(result.shared_cohort_size)} 例，已执行最终 PSI。`
          : "pTPSI 门限拒绝；结果仅为 ⊥，未返回交集人数，未执行最终 PSI。",
        "结果不包含患者明细、P1/P2 各自人数或令牌。",
      ].join("\n");
    }
    const total = resultTotal(result);
    const reached = resultReached(result);
    return [
      `任务 ${result.task_id}`,
      `病种 ${result.disease} ${result.disease_name}（${result.period}）`,
      `编码目录 ${result.disease_source === "catalog" ? result.disease_catalog_version : "自定义/未收录编码"} · 纳入范围 ${result.scope_label || "未注明"}`,
      `两院去重后合计 ${fmt(total)} 例`,
      `科研队列规模条件 K=${fmt(result.k)}：${reached ? "达到" : "未达到"}`,
      "结果只含去重合计与 K 结论；不含交集、各院人数、患者明细、姓名、医保号或令牌。",
    ].join("\n");
  }

  function exportJson() {
    if (!state.result) return;
    if (state.result.delivery === "encrypted") {
      const taskId = (state.result.meta || {}).task_id || state.task.task_id;
      downloadText(`P4-result-envelope-${taskId}.json`, JSON.stringify({
        format: "psi-p4-result-envelope",
        exported_at: new Date().toISOString(),
        task_id: taskId,
        meta: state.result.meta || {},
        envelope: state.result.envelope || {},
        note: "只含密文。可在 P4 本页用会话私钥本机解密，也可到备用离线解密页导入 .pem；平台不保存明文结果。",
      }, null, 2), "application/json");
      return;
    }
    const payload = {
      task: {
        task_id: state.task.task_id,
        disease: state.task.disease,
        disease_name: state.task.disease_name,
        disease_source: state.task.disease_source,
        disease_catalog_version: state.task.disease_catalog_version,
        match_mode: state.task.match_mode,
        scope_label: state.task.scope_label,
        k: state.task.k,
        period: state.task.period,
        key_mode: state.task.key_mode,
      },
      result: state.result,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `cohort-${state.task.task_id}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(link.href), 2000);
  }

  async function restore() {
    let saved = null;
    try { saved = JSON.parse(sessionStorage.getItem(STORE) || "null"); } catch (_) { saved = null; }
    if (!saved || !saved.task_id || !saved.token) return;
    try {
      const task = await api(`/api/cohort/task?id=${encodeURIComponent(saved.task_id)}`, {
        headers: { "X-P4-Token": saved.token },
      });
      state.task = task;
      state.token = saved.token;
      state.stages = { alice: task.stages.alice || null, bob: task.stages.bob || null };
      state.delivery = task.delivery || "inline";
      state.resultKey = restoreResultKey(saved.task_id);
      state.decrypted = null;
      renderTask();
      renderResultKey();
      renderStages();
      if (task.has_result) {
        const result = await api(`/api/cohort/result?id=${encodeURIComponent(saved.task_id)}`, {
          headers: { "X-P4-Token": saved.token },
        });
        state.result = result;
        if (result.delivery === "encrypted") {
          if (state.resultKey && window.P4Crypto) {
            try {
              const decrypted = await window.P4Crypto.decryptEnvelope(result, state.resultKey);
              renderDecrypted(decrypted);
              banner("runBanner", "已恢复上次任务结果，并在本页 P4 浏览器中本机解密。", "ok");
            } catch (error) {
              renderDelivery(result, "本页解密失败：" + error.message);
              banner("runBanner", "已恢复密文，但本页解密失败：" + esc(error.message), "warn");
            }
          } else {
            renderDelivery(result, "本页会话中没有该任务的私钥");
            banner("runBanner", "已恢复上次任务的密文；下载的 .pem 可在备用离线解密页使用。", "ok");
          }
        } else {
          renderResult(result);
          banner("runBanner", "已恢复上次完成的任务结果。", "ok");
        }
      } else {
        poll();
      }
      loadAudit();
    } catch (error) {
      sessionStorage.removeItem(STORE);
    }
  }

  function reset() {
    if (state.task) forgetResultKey(state.task.task_id);
    sessionStorage.removeItem(STORE);
    state.task = null;
    state.token = "";
    state.stages = { alice: null, bob: null };
    state.result = null;
    state.decrypted = null;
    state.delivery = null;
    $("taskBox").classList.add("hidden");
    $("keyRow").classList.add("hidden");
    $("resultPanel").classList.add("hidden");
    $("auditList").innerHTML = "";
    $("taskId").textContent = "—";
    $("linkAlice").textContent = "—";
    $("linkBob").textContent = "—";
    $("stepIndex1").className = "step-index";
    $("stepIndex2").className = "step-index";
    banner("taskBanner", "尚未创建任务。", "");
    banner("runBanner", "两家医院都授权后才能开始。", "");
    $("auditMeta").textContent = "创建任务后，这里会记录 P4 发起、P1/P2 授权、计算与结果可见性。";
    setTaskFormLocked(false);
    updateThresholdInputHint();
    renderStages();
  }

  function init() {
    $("periodInput").value = String(new Date().getFullYear());
    $("createBtn").addEventListener("click", createTask);
    $("newTaskBtn").addEventListener("click", reset);
    $("runBtn").addEventListener("click", run);
    $("refreshBtn").addEventListener("click", () => { loadNodes(); poll(); });
    $("copyAlice").addEventListener("click", () => state.task && copyText(state.task.invite.alice));
    $("copyBob").addEventListener("click", () => state.task && copyText(state.task.invite.bob));
    $("copyBtn").addEventListener("click", () => copyText(conclusionText()));
    $("exportBtn").addEventListener("click", exportJson);
    $("saveKeyBtn").addEventListener("click", saveResultKey);
    $("againBtn").addEventListener("click", reset);
    $("diseaseSelect").addEventListener("input", onDiseaseInput);
    $("diseaseSelect").addEventListener("focus", onDiseaseFocus);
    $("diseaseSelect").addEventListener("keydown", onDiseaseKeydown);
    $("diseaseSelect").addEventListener("change", refreshDiseaseHint);
    $("diseaseSearchBtn").addEventListener("click", () => searchCatalog($("diseaseSelect").value, true));
    $("diseaseMenu").addEventListener("click", (event) => {
      const option = event.target.closest(".disease-option");
      if (option) chooseDisease(Number(option.dataset.index));
    });
    document.addEventListener("pointerdown", (event) => {
      if (!event.target.closest(".disease-combobox")) hideDiseaseMenu();
    });
    $("matchModeSelect").addEventListener("change", refreshDiseaseHint);
    $("diseaseNameInput").addEventListener("input", refreshDiseaseHint);
    $("kInput").addEventListener("input", updateThresholdInputHint);
    loadNodes().then(restore);
    setInterval(() => poll(), POLL_MS);
  }

  init();
})();
