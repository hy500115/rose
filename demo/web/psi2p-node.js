(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const ROLE_LABEL = {
    alice: { name: "Alice", desc: "数据方 A（接收方）", chip: "Alice · 数据方 A（接收方）" },
    bob: { name: "Bob", desc: "数据方 B（发起方）", chip: "Bob · 数据方 B（发起方）" },
  };
  const MAX_ITEMS = 1 << 20;
  const RECENT_KEY = "psi.disease.recent.v1";
  const MAPPING_CODE_RE = /^[A-Z]\d{2}(?:\.?[0-9A-Z]{1,6})?(?:\+[A-Z]\d{2}(?:\.\d{1,6})?\*)?[*+]?$/;

  const state = {
    role: "alice",
    node: null,
    fileText: "",
    fileLabel: "",
    staged: null,
    pubkey: null,
    pubkeyError: "",
    busy: false,
    cohort: null,
    mappingResults: [],
    mappingMenuItems: [],
    mappingActiveIndex: -1,
    mappingSearchSeq: 0,
    mappingPopular: [],
    mappingTotal: 0,
    mappingTokens: [],
    mappingLastQuery: "",
    mappingTimer: null,
    fileImportSeq: 0,
  };

  function parseRole() {
    const value = (new URLSearchParams(location.search).get("role") || "alice").toLowerCase();
    return value === "bob" ? "bob" : "alice";
  }

  function parseCohort() {
    const query = new URLSearchParams(location.search);
    const task = (query.get("task") || "").trim();
    const disease = (query.get("disease") || "").trim().toUpperCase();
    const name = (query.get("name") || "").trim();
    const match = (query.get("match") || "category").trim().toLowerCase();
    const scope = (query.get("scope") || "").trim();
    const ver = (query.get("ver") || "").trim();
    const salt = (query.get("salt") || "").trim();
    const key = (query.get("key") || "insurance").trim().toLowerCase();
    if (!task || !disease || !/^[0-9a-fA-F]{32}$/.test(salt)) return null;
    return {
      task: task, disease: disease, name: name, salt: salt,
      key: key === "disease" ? "disease" : "insurance",
      match: match === "exact" ? "exact" : "category",
      scope: scope, ver: ver,
    };
  }

  function normalizeLines(text) {
    const out = [];
    const seen = new Set();
    for (const raw of String(text || "").split(/\r?\n/)) {
      const item = raw.trim();
      if (!item || item.startsWith("#")) continue;
      if (seen.has(item)) continue;
      seen.add(item);
      out.push(item);
      if (out.length > MAX_ITEMS) break;
    }
    return out;
  }

  function detectMode(lines) {
    if (state.cohort) return "cohort";
    const chosen = $("modeSelect").value;
    if (chosen !== "auto") return chosen;
    const allInts = lines.length > 0 && lines.every((item) => /^(0|[1-9][0-9]{0,9})$/.test(item) && Number(item) <= 0xffffffff);
    return allInts ? "raw" : "sha256_u32";
  }

  function currentText() {
    return state.fileText || $("nodeText").value || "";
  }

  function renderPreview() {
    const lines = normalizeLines(currentText());
    const mode = detectMode(lines);
    if (state.cohort) {
      const rows = lines.filter((item) => !/^name\s*,/i.test(item) && !/^姓名\s*,/i.test(item)).length;
      $("preview").textContent = rows
        ? `读取到 ${rows.toLocaleString()} 行病例记录；只上传 ${state.cohort.disease} 病种，` +
          "本机完成姓名/出生年月/医保号归一化与 HMAC 令牌化，非该病种与其他字段不会离开本机。"
        : "CSV / XLSX 列：name,birth,disease,insurance；文件只在当前浏览器里读取，上传前先用节点公钥加密。";
      const authOk = $("authCheck") && $("authCheck").checked;
      $("stageBtn").disabled = state.remoteUploadRequired || state.busy || rows === 0 || !authOk;
      if (rows > MAX_ITEMS) {
        $("stageStatus").className = "node-status bad";
        $("stageStatus").textContent = `单方最多 ${MAX_ITEMS.toLocaleString()} 条；请先抽样。`;
        $("stageBtn").disabled = true;
      }
      return;
    }
    const modeText = mode === "raw" ? "整数原值" : "SHA-256 → 32 bit";
    const head = lines.slice(0, 8).map((item) => "  " + item).join("\n");
    const more = lines.length > 8 ? `\n  … 其余 ${lines.length - 8} 条` : "";
    $("preview").textContent = lines.length
      ? `去重后 ${lines.length.toLocaleString()} 条 · 编码：${modeText}\n${head}${more}`
      : "文件只在当前浏览器里读取；上传前会先用节点公钥加密。";
    $("stageBtn").disabled = state.remoteUploadRequired || state.busy || lines.length === 0;
    if (lines.length > MAX_ITEMS) {
      $("stageStatus").className = "node-status bad";
      $("stageStatus").textContent = `单方最多 ${MAX_ITEMS.toLocaleString()} 条；请先抽样。`;
      $("stageBtn").disabled = true;
    }
  }

  function status(text, kind) {
    const box = $("stageStatus");
    box.className = "node-status" + (kind ? " " + kind : "");
    box.innerHTML = text;
  }

  function renderUploadFact() {
    const box = $("uploadFact");
    if (!box) return;
    if (!window.isSecureContext || window.location.protocol !== "https:") {
      box.innerHTML = "<b>上传通道</b><br>当前不是 HTTPS，浏览器端加密不可用。请改用节点的 HTTPS 地址打开本页。";
      return;
    }
    if (!window.PsiEnvelope || !window.PsiEnvelope.ready()) {
      box.innerHTML = "<b>上传通道</b><br>浏览器没有可用的 WebCrypto，无法完成信封加密。请换用较新的 Chrome / Edge。";
      return;
    }
    if (!state.pubkey) {
      box.innerHTML = "<b>上传通道</b><br>HTTPS（TLS）已启用；正在读取节点上传公钥…";
      return;
    }
    const fingerprint = String(state.pubkey.fingerprint || "").slice(0, 16);
    box.innerHTML = `<b>上传通道</b><br>HTTPS（TLS）+ 应用层信封加密：浏览器生成一次性 AES-256 密钥与 HMAC 密钥，正文用 AES-256-CTR 加密并做 HMAC-SHA256 完整性校验，密钥用节点公钥 RSA-OAEP 封装；节点收到的是密文。公钥指纹 ${fingerprint}…`;
  }

  async function loadPubkey() {
    try {
      const response = await fetch("/api/psi2p/node/pubkey", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok || !data.key) throw new Error(data.error || `HTTP ${response.status}`);
      state.pubkey = data;
      state.pubkeyError = "";
    } catch (error) {
      state.pubkey = null;
      state.pubkeyError = error.message;
    }
    renderUploadFact();
    renderPreview();
  }

  async function loadNode() {
    try {
      const response = await fetch("/api/psi2p", { cache: "no-store" });
      const data = await response.json();
      state.node = data.node || {};
      const binary = data.binary || {};
      if (!binary.available) {
        try {
          const probe = await fetch(`/api/psi2p/probe?role=${state.role}`, { cache: "no-store" });
          const target = await probe.json();
          const url = new URL(target.url);
          if (probe.ok && target.ok && target.binary && url.protocol === "https:" &&
              url.origin !== window.location.origin) {
            url.pathname = "/psi2p/node";
            const keep = new URLSearchParams(location.search);
            keep.set("role", state.role);
            url.search = keep.toString();
            const link = document.createElement("a");
            link.href = url.href;
            link.textContent = `打开 ${ROLE_LABEL[state.role].name} 的 HTTPS 上传页`;
            const banner = $("nodeBanner");
            banner.className = "node-status warn";
            state.remoteUploadRequired = true;
            banner.replaceChildren("当前页面由调度台提供，请在对应节点上传文件。 ", link);
            $("stageBtn").disabled = true;
            return;
          }
        } catch (_) {
          // Keep the local node diagnostics if the configured node cannot be reached.
        }
      }
      const tls = data.tls || {};
      const tlsLine = tls.enabled
        ? `\n节点间链路：TLS 1.2+ · 证书指纹 ${String(tls.fingerprint || "").slice(0, 16)}…（执行时与对端互相固定校验）`
        : `\n节点间链路未加密：${tls.reason || "未生成节点证书"}`;
      const uploadFact = $("uploadFact");
      if (uploadFact) renderUploadFact();
      $("nodeChip").innerHTML = `本节点 <b>${escapeHtml(state.node.name || "unknown")}</b>`;
      if (binary.available) {
        $("nodeBanner").className = "node-status " + (tls.enabled ? "ok" : "warn");
        $("nodeBanner").textContent = `本节点就绪：${state.node.name} · 两方 PSI 二进制可用（${binary.path}）` + tlsLine;
      } else {
        $("nodeBanner").className = "node-status warn";
        $("nodeBanner").textContent = `本节点在线，但两方 PSI 二进制未就绪：${binary.hint || binary.path || "未找到 alice"}` + tlsLine;
      }
    } catch (error) {
      $("nodeBanner").className = "node-status bad";
      $("nodeBanner").textContent = "读取本节点状态失败：" + error.message;
    }
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  }

  function searchTokens(query) {
    return String(query || "").toUpperCase().split(/[\s,，;；、]+/).filter(Boolean);
  }

  function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function highlightText(value, tokens) {
    const text = String(value == null ? "" : value);
    const terms = (tokens || []).filter(Boolean).sort((a, b) => b.length - a.length);
    if (!terms.length) return escapeHtml(text);
    const pattern = new RegExp("(" + terms.map(escapeRegExp).join("|") + ")", "gi");
    return text.split(pattern).map((part, index) =>
      index % 2 ? `<mark>${escapeHtml(part)}</mark>` : escapeHtml(part)).join("");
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

  function quickDiseaseList(baseItems) {
    const seen = new Set();
    const out = [];
    loadRecentDiseases().forEach((item) => {
      const key = String(item.code || "").toUpperCase();
      if (!key || seen.has(key)) return;
      seen.add(key);
      out.push(Object.assign({}, item, { quick: "recent" }));
    });
    (baseItems || []).forEach((item) => {
      const key = String(item.code || "").toUpperCase();
      if (!key || seen.has(key)) return;
      seen.add(key);
      out.push(Object.assign({}, item, { quick: "popular" }));
    });
    return out.slice(0, 25);
  }

  function mappingBadge(item, tokens) {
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

  async function stage() {
    if (state.remoteUploadRequired || state.busy) return;
    if (state.cohort && !$("authCheck").checked) {
      status("请先勾选授权，再上传。", "bad");
      return;
    }
    const text = currentText();
    const lines = normalizeLines(text);
    if (!lines.length) {
      status("请先选择文件或粘贴内容。", "bad");
      return;
    }
    if (lines.length > MAX_ITEMS) {
      status(`单方最多 ${MAX_ITEMS.toLocaleString()} 条；请先抽样。`, "bad");
      return;
    }
    if (!window.PsiEnvelope || !window.PsiEnvelope.ready()) {
      status("当前页面无法在浏览器端加密。请用 HTTPS 地址打开本页（或 localhost）后重试。", "bad");
      return;
    }
    if (!state.pubkey) await loadPubkey();
    if (!state.pubkey) {
      status("节点上传公钥不可用：" + (state.pubkeyError || "未知原因"), "bad");
      return;
    }
    state.busy = true;
    $("stageBtn").disabled = true;
    status(`正在本机加密并上传…（${lines.length.toLocaleString()} 条）`);
    try {
      const envelope = await window.PsiEnvelope.seal(text, state.role, state.pubkey.key);
      const mappingText = state.cohort ? String($("mappingText").value || "").trim() : "";
      const mappingEnvelope = mappingText
        ? await window.PsiEnvelope.seal(mappingText, state.role, state.pubkey.key)
        : null;
      const response = await fetch("/api/psi2p/node/stage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role: state.role,
          envelope,
          mode: detectMode(lines),
          label: state.cohort ? state.cohort.task : (state.fileLabel || "pasted"),
          salt: state.cohort ? state.cohort.salt : "",
          disease: state.cohort ? state.cohort.disease : "",
          key_mode: state.cohort ? state.cohort.key : "disease",
          match_mode: state.cohort ? state.cohort.match : "category",
          mapping_envelope: mappingEnvelope,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      state.staged = data;
      $("stagedId").textContent = data.stage_id;
      const stats = data.stats || {};
      $("stagedMeta").textContent = state.cohort
        ? `角色 ${data.role} · 院内去重后 ${Number(data.count).toLocaleString()} 例` +
          (stats.rows
            ? `（原始 ${Number(stats.rows).toLocaleString()} 行 · 病种命中 ${Number(stats.matched == null ? stats.valid : stats.matched).toLocaleString()} 行 · 过滤 ${Number(stats.filtered || 0).toLocaleString()} 行 · 无法映射 ${Number(stats.unmapped || 0).toLocaleString()} 行 · 重复 ${Number(stats.duplicates || 0).toLocaleString()} 行` +
              (Number(stats.mapping_rows || 0) ? ` · 映射表 ${Number(stats.mapping_rows).toLocaleString()} 条（命中 ${Number(stats.mapped_rows || 0).toLocaleString()} 行，无效 ${Number(stats.mapping_invalid || 0).toLocaleString()} 条）` : "") + "）"
            : "") +
          ` · 节点 ${data.node} · 信封加密 ${data.encrypted ? "已启用" : "未启用"} · 30 分钟内有效`
        : `角色 ${data.role} · ${Number(data.count).toLocaleString()} 条 · 节点 ${data.node} · 信封加密 ${data.encrypted ? "已启用" : "未启用"} · 30 分钟内有效，运行后立即删除`;
      $("stagedBox").classList.remove("hidden");
      status(state.cohort
        ? `已授权并完成本机令牌化：${Number(data.count).toLocaleString()} 例进入本次任务。原文没有离开这台机器；节点页不显示交集，结果只在科研机构（P4）页面呈现。`
        : "已在本机用 AES-256-CTR + HMAC-SHA256 加密后上传；节点收到密文，校验完整性后才解密，并只把 32 位哈希写入暂存。把 stage_id 交给调度台；计算结束后本节点会自动删除暂存。", "ok");
    } catch (error) {
      status("上传失败：" + error.message, "bad");
    } finally {
      state.busy = false;
      renderPreview();
    }
  }

  async function discard() {
    if (!state.staged) return;
    try {
      const response = await fetch("/api/psi2p/node/discard", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stage_id: state.staged.stage_id }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      state.staged = null;
      $("stagedBox").classList.add("hidden");
      status("暂存已销毁；需要重跑请重新上传。", "ok");
    } catch (error) {
      status("销毁失败：" + error.message, "bad");
    }
  }

  async function copyText(text) {
    // navigator.clipboard only exists in a secure context; the demo is often
    // opened over plain http on a lab IP, so keep an execCommand fallback.
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (_) {
        /* fall through */
      }
    }
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-1000px";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    area.setSelectionRange(0, text.length);
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch (_) {
      ok = false;
    }
    document.body.removeChild(area);
    return ok;
  }

  function selectStagedId() {
    const node = $("stagedId");
    if (!node || !node.textContent || node.textContent === "—") return;
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }

  async function copyId() {
    if (!state.staged) return;
    const value = state.staged.stage_id;
    const ok = await copyText(value);
    const button = $("copyBtn");
    if (ok) {
      status("stage_id 已复制。", "ok");
      if (button) {
        const label = button.textContent;
        button.textContent = "已复制 ✓";
        button.disabled = true;
        setTimeout(() => {
          button.textContent = label;
          button.disabled = false;
        }, 1500);
      }
      return;
    }
    selectStagedId();
    status("浏览器不允许自动复制，已帮你全选，按 Ctrl+C 即可。", "warn");
  }

  function fillSample() {
    if (state.cohort) {
      const name = state.role === "alice" ? "cohort_A.csv" : "cohort_B.csv";
      const mappingName = state.role === "alice" ? "mapping_cohort_A.csv" : "mapping_cohort_B.csv";
      status(`正在读取 ${name} 与 ${mappingName} 合成样例…`);
      Promise.all([
        fetch(`/static/samples/${name}`, { cache: "no-store" }),
        fetch(`/static/samples/${mappingName}`, { cache: "no-store" }),
      ])
        .then(([cohortResponse, mappingResponse]) => {
          if (!cohortResponse.ok) throw new Error(`${name}: HTTP ${cohortResponse.status}`);
          if (!mappingResponse.ok) throw new Error(`${mappingName}: HTTP ${mappingResponse.status}`);
          return Promise.all([cohortResponse.text(), mappingResponse.text()]);
        })
        .then(([text, mappingText]) => {
          state.fileText = "";
          state.fileLabel = name;
          $("nodeText").value = text;
          $("mappingText").value = mappingText;
          updateMappingStatus();
          renderPreview();
          const rows = String(text || "")
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter((line) => line && !line.startsWith("#") &&
              !/^name\s*,/i.test(line) && !/^姓名\s*,/i.test(line)).length;
          status(
            `已填入 ${name} 与 ${mappingName}（${rows} 行合成病例）。` +
            "样例包含跨院重复患者、院内重复、本地编码映射、非目标病种、无法映射和缺失医保号记录；" +
            "勾选授权后点击上传。"
          );
        })
        .catch((error) => status("读取样例失败：" + error.message, "bad"));
      return;
    }
    const base = state.role === "alice" ? 100000 : 100050;
    $("nodeText").value = Array.from({ length: 100 }, (_, index) => String(base + index)).join("\n");
    state.fileText = "";
    state.fileLabel = "";
    renderPreview();
  }

  function clearAll() {
    state.fileText = "";
    state.fileLabel = "";
    $("nodeText").value = "";
    $("nodeFile").value = "";
    $("stagedBox").classList.add("hidden");
    state.staged = null;
    status("已清空。");
    renderPreview();
  }

  function decodeTextBytes(buffer) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    if (!bytes.length) return "";
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
      return new TextDecoder("utf-16le").decode(bytes.subarray(2));
    }
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
      return new TextDecoder("utf-16be").decode(bytes.subarray(2));
    }
    return new TextDecoder("utf-8").decode(bytes);
  }

  async function readTextFile(file) {
    let buffer;
    if (file && typeof file.arrayBuffer === "function") {
      buffer = await file.arrayBuffer();
    } else {
      buffer = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error || new Error("读取文件失败"));
        reader.readAsArrayBuffer(file);
      });
    }
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const name = String(file && file.name || "").toLowerCase();
    if (window.XlsxLite && window.XlsxLite.isLegacyXls(bytes)) {
      throw new Error("暂不支持旧版 .xls，请在 Excel 中另存为 .xlsx 或“CSV UTF-8”");
    }
    if (window.XlsxLite && (
      /\.(xlsx|xlsm)$/i.test(name) || window.XlsxLite.isZip(bytes)
    )) {
      return await window.XlsxLite.parse(bytes);
    }
    const text = decodeTextBytes(bytes);
    if (text.includes("\u0000")) {
      throw new Error("文件包含无法识别的 NUL 字符；请另存为 UTF-8 CSV 后重试");
    }
    return text;
  }

  function detectCohortFileKind(file, text) {
    const name = String(file && file.name || "").toLowerCase();
    const rows = String(text || "").split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"))
      .slice(0, 8)
      .map((line) => line.split(",").map((cell) => cell.trim()));
    const headerCells = (rows[0] || []).map((cell) => cell.toLowerCase().replace(/\s+/g, ""));
    const header = new Set(headerCells);
    if (header.has("local") || header.has("source") || header.has("canonical") ||
        header.has("原值") || header.has("院内编码") || header.has("院内码") ||
        header.has("统一编码")) return "mapping";
    if (header.has("name") || header.has("姓名")) return "case";

    if (/(^|[-_\s])(map|mapping|映射)([-_.\s]|$)/i.test(name)) return "mapping";
    if (/cohort|病例|名单|patient|患者/i.test(name)) return "case";

    const meaningful = rows.filter((cells) => cells.some(Boolean));
    if (meaningful.length && meaningful.every((cells) => cells.length === 2)) {
      const targets = meaningful.filter((cells) => MAPPING_CODE_RE.test(String(cells[1] || "").toUpperCase()));
      if (targets.length >= Math.ceil(meaningful.length * 0.6)) return "mapping";
    }
    const caseRows = meaningful.filter((cells) =>
      cells.length >= 3 && /^\d{4}(?:[-/.年]\d{1,2})/.test(cells[1] || ""));
    if (caseRows.length) return "case";
    return "unknown";
  }

  async function onFile(event) {
    const files = Array.from(event.target.files || []);
    if (!files.length) return;
    if (!state.cohort) {
      const file = files[0];
      try {
        state.fileText = await readTextFile(file);
        state.fileLabel = file.name;
        $("nodeText").value = "";
        renderPreview();
        status(`已读取 ${file.name}（${(file.size / 1024).toFixed(1)} KB）。点击上传后才会写入本节点。`);
      } catch (_) {
        status("读取文件失败。", "bad");
      }
      return;
    }

    const seq = ++state.fileImportSeq;
    try {
      const loaded = await Promise.all(files.map(async (file) => ({
        file,
        text: await readTextFile(file),
        kind: "",
      })));
      if (seq !== state.fileImportSeq) return;
      loaded.forEach((entry) => {
        entry.kind = detectCohortFileKind(entry.file, entry.text);
      });
      let cases = loaded.filter((entry) => entry.kind === "case");
      const mappings = loaded.filter((entry) => entry.kind === "mapping");
      if (!cases.length && loaded.length === 1 && loaded[0].kind === "unknown") {
        cases = loaded;
        cases[0].kind = "case";
      }
      if (cases.length > 1 || mappings.length > 1) {
        status("一次只能选择一份病例名单和一份映射表；请检查是否重复选择了同类文件。", "bad");
        return;
      }
      const unknown = loaded.filter((entry) => entry.kind === "unknown");
      if (unknown.length) {
        status(`无法判断 ${unknown[0].file.name} 是病例名单还是映射表。病例名单应包含 name,birth,disease,insurance 列，映射表为两列“院内值,ICD-10”。`, "bad");
        return;
      }
      if (mappings.length) {
        $("mappingText").value = mappings[0].text;
        updateMappingStatus();
      }
      if (cases.length) {
        state.fileText = cases[0].text;
        state.fileLabel = cases[0].file.name;
        $("nodeText").value = "";
        renderPreview();
      }
      const readCases = cases.length
        ? `病例名单 ${cases[0].file.name}`
        : "未选择病例名单（当前病例内容保持不变）";
      const mappingCount = mappingLines().length;
      const readMappings = mappings.length
        ? `映射表 ${mappings[0].file.name}（${mappingCount} 条）`
        : (mappingCount ? `未选择新映射表（保留当前 ${mappingCount} 条映射）` : "未选择映射表");
      status(`已读取：${readCases}；${readMappings}。点击上传后才会写入本节点。`);
    } catch (_) {
      if (seq === state.fileImportSeq) status("读取文件失败，请确认文件是 UTF-8 文本。", "bad");
    }
  }

  function mappingLines() {
    return String($("mappingText").value || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !/^(local|source|原值|院内编码|院内码)\s*,/i.test(line));
  }

  function updateMappingStatus(message) {
    const count = mappingLines().length;
    const base = "映射在本节点内完成，映射表同样使用信封加密；未映射的合法编码会按原编码尝试匹配，无法识别的行只计入统计。";
    $("mappingSummary").textContent = "院内病种编码映射（可选" + (count ? ` · 已添加 ${count} 条` : "") + "）";
    $("mappingHint").textContent = base + (count ? ` 当前已添加 ${count} 条映射。` : "");
    if (message) $("mappingLookup").textContent = message;
  }

  function renderMappingMenu(items, open, emptyText, meta) {
    const input = $("mappingCode");
    const menu = $("mappingMenu");
    const info = meta || {};
    state.mappingMenuItems = Array.isArray(items) ? items.slice(0, 40) : [];
    state.mappingActiveIndex = open && state.mappingMenuItems.length ? 0 : -1;
    if (!open) {
      menu.classList.add("hidden");
      menu.innerHTML = "";
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
      return;
    }
    const total = info.total == null ? state.mappingMenuItems.length : Number(info.total);
    const tokens = info.tokens || [];
    const summary = info.kind === "quick"
      ? `常用 / 最近使用 · ${state.mappingMenuItems.length} 个`
      : `共找到 ${total.toLocaleString()} 条` + (state.mappingMenuItems.length < total ? ` · 显示前 ${state.mappingMenuItems.length} 条` : "");
    const options = state.mappingMenuItems.map((item, index) =>
        `<button type="button" class="mapping-option" role="option" id="mapping-option-${index}" ` +
        `data-index="${index}" data-code="${escapeHtml(item.code)}" aria-selected="false">` +
        `<b>${highlightText(item.code, tokens)}</b><span>${highlightText(item.name, tokens)}</span>` +
        `<em>${mappingBadge(item, tokens)}</em></button>`).join("");
    menu.innerHTML = `<div class="mapping-summary"><span>${summary}</span><span>↑↓ 选择 · Enter 确认</span></div>` +
      (options || `<div class="mapping-empty">${escapeHtml(emptyText || "未找到匹配病种；可继续输入完整 ICD-10 编码。")}</div>`);
    menu.classList.remove("hidden");
    input.setAttribute("aria-expanded", "true");
    setMappingActive(state.mappingActiveIndex);
  }

  function setMappingActive(index) {
    const options = Array.from($("mappingMenu").querySelectorAll(".mapping-option"));
    if (!options.length) {
      state.mappingActiveIndex = -1;
      $("mappingCode").removeAttribute("aria-activedescendant");
      return;
    }
    const next = Math.max(0, Math.min(options.length - 1, Number(index)));
    state.mappingActiveIndex = next;
    options.forEach((option, optionIndex) => {
      const active = optionIndex === next;
      option.classList.toggle("active", active);
      option.setAttribute("aria-selected", active ? "true" : "false");
    });
    $("mappingCode").setAttribute("aria-activedescendant", options[next].id);
    options[next].scrollIntoView({ block: "nearest" });
  }

  function hideMappingMenu() {
    renderMappingMenu([], false);
  }

  function chooseMapping(index) {
    const item = state.mappingMenuItems[index];
    if (!item) return;
    $("mappingCode").value = item.code;
    if (!state.mappingResults.some((entry) => entry.code === item.code)) state.mappingResults.unshift(item);
    rememberDisease(item);
    hideMappingMenu();
    $("mappingLookup").textContent = `已选择：${item.code} · ${item.name}；点击“加入映射表”完成映射。`;
    $("mappingCode").focus();
  }

  async function searchMappingCatalog(query, open) {
    const text = String(query || "").trim();
    const seq = ++state.mappingSearchSeq;
    try {
      const response = await fetch(`/api/cohort/diseases?q=${encodeURIComponent(text)}&limit=40`, { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      if (seq !== state.mappingSearchSeq) return;
      state.mappingResults = data.items || [];
      state.mappingTotal = Number(data.total || state.mappingResults.length);
      state.mappingTokens = searchTokens(text);
      state.mappingLastQuery = text;
      let menuItems = state.mappingResults;
      if (!text) {
        state.mappingPopular = state.mappingResults;
        menuItems = quickDiseaseList(state.mappingPopular);
      }
      const upper = text.toUpperCase();
      const emptyText = !text
        ? "输入几个关键字开始搜索。"
        : MAPPING_CODE_RE.test(upper)
          ? `目录未收录 ${upper}；可继续加入，系统会按自定义编码处理。`
          : `未找到“${text}”；可换个中文名、别名或 ICD-10 编码。`;
      renderMappingMenu(menuItems, Boolean(open), emptyText, {
        kind: text ? "search" : "quick",
        total: text ? state.mappingTotal : menuItems.length,
        tokens: text ? state.mappingTokens : [],
      });
      const exact = state.mappingResults.find((item) => item.code === text.toUpperCase());
      if (!text) {
        $("mappingLookup").textContent = "请输入几个关键字搜索；下方也可直接选择常用或最近使用病种。";
      } else if (exact) {
        $("mappingLookup").textContent = `已匹配：${exact.code} · ${exact.name}`;
      } else if (state.mappingResults.length) {
        $("mappingLookup").textContent = `共找到 ${state.mappingTotal.toLocaleString()} 条；按 Enter 选择第一条，或点击候选。`;
      } else if (MAPPING_CODE_RE.test(upper)) {
        $("mappingLookup").textContent = `目录未收录 ${upper}，将按自定义 ICD-10 编码加入。`;
      } else {
        $("mappingLookup").textContent = "未检索到匹配项；请换一个编码、中文名或别名。";
      }
    } catch (error) {
      if (seq !== state.mappingSearchSeq) return;
      state.mappingResults = [];
      state.mappingTokens = searchTokens(text);
      state.mappingLastQuery = text;
      renderMappingMenu([], Boolean(open), "目录检索暂时不可用：" + error.message, {
        kind: text ? "search" : "quick", total: 0, tokens: state.mappingTokens,
      });
      $("mappingLookup").textContent = "目录检索暂时不可用：" + error.message;
    }
  }

  function onMappingCodeInput() {
    clearTimeout(state.mappingTimer);
    const text = $("mappingCode").value;
    state.mappingTimer = setTimeout(() => searchMappingCatalog(text, true), 180);
  }

  function onMappingFocus() {
    const raw = $("mappingCode").value.trim();
    if (raw && state.mappingLastQuery === raw && state.mappingResults.length) {
      renderMappingMenu(state.mappingResults, true, "未找到匹配病种。", {
        kind: "search", total: state.mappingTotal, tokens: state.mappingTokens,
      });
      return;
    }
    if (state.mappingPopular.length) {
      const quick = quickDiseaseList(state.mappingPopular);
      renderMappingMenu(quick, true, "输入几个关键字开始搜索。", {
        kind: "quick", total: quick.length, tokens: [],
      });
    } else {
      searchMappingCatalog("", true);
    }
  }

  function onMappingKeydown(event) {
    const menu = $("mappingMenu");
    const opened = !menu.classList.contains("hidden");
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!opened) onMappingFocus();
      else setMappingActive(state.mappingActiveIndex + 1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!opened) onMappingFocus();
      else setMappingActive(state.mappingActiveIndex - 1);
      return;
    }
    if (event.key === "Enter") {
      if (opened && state.mappingActiveIndex >= 0) {
        event.preventDefault();
        chooseMapping(state.mappingActiveIndex);
        return;
      }
      const text = $("mappingCode").value.trim();
      if (!text) return;
      event.preventDefault();
      if (MAPPING_CODE_RE.test(text.toUpperCase())) {
        hideMappingMenu();
        return;
      }
      searchMappingCatalog(text, true).then(() => {
        if (state.mappingMenuItems.length) chooseMapping(0);
      });
      return;
    }
    if (event.key === "Escape") hideMappingMenu();
    if (event.key === "Tab") hideMappingMenu();
  }

  function addMappingRow() {
    const local = String($("mappingLocal").value || "").trim();
    const raw = String($("mappingCode").value || "").trim();
    if (!local) {
      $("mappingLookup").textContent = "请先填写院内编码或中文病名。";
      return;
    }
    if (!raw) {
      $("mappingLookup").textContent = "请填写或检索一个统一 ICD-10 编码。";
      return;
    }
    const upper = raw.toUpperCase();
    let chosen = state.mappingResults.find((item) => item.code === upper) ||
      state.mappingMenuItems.find((item) => item.code === upper) ||
      state.mappingResults.find((item) => item.name === raw) || null;
    if (!chosen && MAPPING_CODE_RE.test(upper)) chosen = { code: upper, name: "自定义/未收录编码" };
    if (!chosen && state.mappingResults.length === 1) chosen = state.mappingResults[0];
    if (!chosen) {
      $("mappingLookup").textContent = "病种名称不够明确，请从自动检索的下拉建议中选择一个编码。";
      return;
    }
    const safeLocal = local.replace(/[,\r\n]/g, " ").trim();
    const lines = mappingLines();
    const key = safeLocal.replace(/\s+/g, "").toUpperCase();
    const index = lines.findIndex((line) => {
      const first = line.split(",", 1)[0].replace(/\s+/g, "").toUpperCase();
      return first === key;
    });
    const row = `${safeLocal},${chosen.code}`;
    if (index >= 0) lines[index] = row; else lines.push(row);
    $("mappingText").value = lines.join("\n");
    $("mappingCode").value = "";
    state.mappingResults = [];
    hideMappingMenu();
    updateMappingStatus(`已加入映射：${safeLocal} → ${chosen.code}${chosen.name && chosen.name !== "自定义/未收录编码" ? `（${chosen.name}）` : ""}`);
  }

  function setupCohortUi() {
    const info = state.cohort;
    $("cohortBox").classList.remove("hidden");
    $("mappingField").classList.remove("hidden");
    $("nodeFile").multiple = true;
    $("nodeFileLabel").textContent = "上传本院病例名单（CSV / XLSX，可同时选择映射表）";
    $("nodeFileNote").classList.remove("hidden");
    $("nodePasteLabel").textContent = "或粘贴病例 CSV 内容";
    $("nodeText").placeholder = "name,birth,disease,insurance\n模拟患者甲,1980-05,E11.9,TEST001";
    $("modeField").classList.add("hidden");
    $("taskTitle").textContent = `科研任务 ${info.task} · ${info.disease}` + (info.name ? ` ${info.name}` : "");
    $("taskDetail").textContent = [
      info.key === "insurance"
        ? "匹配键：姓名 + 出生年月 + 医保号。"
        : "匹配键：姓名 + 出生年月 + 病种。",
      `纳入范围：${info.scope || (info.match === "exact" ? info.disease + " 精确匹配" : info.disease + ".* 全部亚型")}。`,
      `编码版本：${info.ver || "任务未注明"}。`,
      "上传后由本节点完成院内映射、病种过滤、归一化与 HMAC 令牌化；P4 只得到计数。",
    ].join(" ");
    $("sampleBtn").textContent = "填入本任务合成样例（含映射）";
    $("stagedTitle").textContent = "已授权：科研机构会自动发现这个 stage";
    $("resultFact").innerHTML = "<b>结果是什么</b><br>本节点只上传令牌，不显示交集；去重后的病例数与队列规模结论只在科研机构 P4 页面呈现。";
    $("roleChip").innerHTML = state.role === "alice"
      ? "<b>P1 · 医院甲</b> · 数据方"
      : "<b>P2 · 医院乙</b> · 数据方";
    const title = document.querySelector(".node-hero h1");
    if (title) title.innerHTML = "本院名单，<span>不出这台机器</span>。";
    const intro = document.querySelector(".node-hero p");
    if (intro) {
      intro.innerHTML = "你正在为一项多中心科研任务上传病例名单。文件只在浏览器里读取，提交前用本节点公钥做信封加密；" +
        "节点解密后在本机完成病种过滤、字段归一化与 HMAC 令牌化，只把令牌写入暂存。科研机构只拿到去重后的计数，看不到姓名、医保号或任何一条记录。";
    }
    document.title = `PSI Lab · 科研任务 · ${state.role === "alice" ? "P1 医院甲" : "P2 医院乙"}`;
    $("authCheck").addEventListener("change", renderPreview);
  }

  function init() {
    state.role = parseRole();
    state.cohort = parseCohort();
    const label = ROLE_LABEL[state.role];
    $("roleChip").className = "role-chip" + (state.role === "bob" ? " bob" : "");
    $("roleChip").innerHTML = `<b>${label.name}</b> · ${label.desc}`;
    document.title = `PSI Lab · 两方求交 · ${label.name} 上传`;
    $("sampleBtn").addEventListener("click", fillSample);
    $("clearBtn").addEventListener("click", clearAll);
    $("stageBtn").addEventListener("click", stage);
    $("copyBtn").addEventListener("click", copyId);
    $("stagedId").addEventListener("click", selectStagedId);
    $("discardBtn").addEventListener("click", discard);
    $("nodeFile").addEventListener("change", onFile);
    $("mappingCode").addEventListener("input", onMappingCodeInput);
    $("mappingCode").addEventListener("focus", onMappingFocus);
    $("mappingCode").addEventListener("keydown", onMappingKeydown);
    $("mappingMenu").addEventListener("click", (event) => {
      const option = event.target.closest(".mapping-option");
      if (option) chooseMapping(Number(option.dataset.index));
    });
    document.addEventListener("pointerdown", (event) => {
      if (!event.target.closest(".mapping-picker")) hideMappingMenu();
    });
    $("mappingAdd").addEventListener("click", addMappingRow);
    $("mappingText").addEventListener("input", () => updateMappingStatus());
    $("nodeText").addEventListener("input", () => {
      state.fileText = "";
      state.fileLabel = "";
      renderPreview();
    });
    $("modeSelect").addEventListener("change", renderPreview);
    if (state.cohort) setupCohortUi();
    renderPreview();
    loadPubkey();
    loadNode();
  }

  init();
})();
