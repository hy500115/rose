const element = (id) => document.getElementById(id);
const state = {
  files: {health: null, schedule: null, notes: null},
  workers: new Set(),
  busy: false,
  run: null,
  audit: [],
  expiryTimer: null,
};

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function message(value, kind = "") {
  element("message").textContent = value;
  element("message").className = `agentos-msg ${kind}`;
}

function refreshButtons() {
  element("runBtn").disabled = state.busy || !state.files.health || !state.files.schedule || !element("consentInput").checked;
  element("revokeBtn").disabled = !state.run;
  for (const type of ["health", "schedule", "notes"]) element(`${type}File`).disabled = state.busy;
  element("sampleBtn").disabled = state.busy;
}

function log(actor, action, scope) {
  state.audit.push({time: new Date().toLocaleTimeString("zh-CN"), actor, action, scope});
  element("auditList").innerHTML = state.audit.map((entry) =>
    `<div>${escapeHtml(entry.time)} · <b>${escapeHtml(entry.actor)}</b> · ${escapeHtml(entry.action)} · ${escapeHtml(entry.scope)}</div>`
  ).join("");
}

function resetView() {
  element("orchestratorText").textContent = "等待本次授权。协调器接收的是健康约束、空闲时段和用户确认的偏好。";
  element("taskId").textContent = "—";
  element("taskScope").textContent = "—";
  element("healthOutput").textContent = "等待本地健康记录。";
  element("scheduleOutput").textContent = "等待本地日程。";
  element("notesOutput").textContent = "可选：提取个人偏好。";
  element("planSummary").textContent = "收到健康约束与空闲时段后生成计划。";
  element("planList").innerHTML = "";
  element("deviceOutput").textContent = "计划生成后可手动打卡；未连接真实设备。";
  element("boundaryText").textContent = "原始文件仅在本机 Worker 内解析，不上传至 Demo 服务。计划依据和授权动作会记录在这里。";
}

function cancelWorkers() {
  for (const job of state.workers) {
    job.worker.terminate();
    job.reject(new Error("本地分析已取消"));
  }
  state.workers.clear();
}

function clearAll() {
  cancelWorkers();
  if (state.expiryTimer) clearTimeout(state.expiryTimer);
  state.expiryTimer = null;
  state.run = null;
  state.files = {health: null, schedule: null, notes: null};
  for (const type of ["health", "schedule", "notes"]) {
    element(`${type}File`).value = "";
    element(`${type}Status`).textContent = type === "notes" ? "未选择" : "待选择";
    element(`${type}Status`).className = "agentos-status";
  }
  element("consentInput").checked = false;
  resetView();
  refreshButtons();
}

function parseIsoDay(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ""));
  if (!match) return NaN;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

function isoDay(epochMs) {
  const day = new Date(epochMs);
  return [
    day.getUTCFullYear(),
    String(day.getUTCMonth() + 1).padStart(2, "0"),
    String(day.getUTCDate()).padStart(2, "0"),
  ].join("-");
}

function todayEpochDay() {
  const now = new Date();
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
}

function shiftCsvDates(source, anchor, preserveWeekday = false) {
  const lines = String(source || "").replace(/^\uFEFF/, "").split(/\r?\n/).filter((line) => line.trim());
  if (lines.length < 2) throw new Error("合成样例缺少数据行");
  const rows = lines.slice(1);
  const dates = rows.map((line) => line.split(",")[0]);
  const anchorDate = anchor === "last" ? dates[dates.length - 1] : dates[0];
  const anchorMs = parseIsoDay(anchorDate);
  if (!Number.isFinite(anchorMs)) throw new Error("合成样例日期格式不正确");
  let shift = todayEpochDay() - anchorMs;
  if (preserveWeekday) shift = Math.floor(shift / 7) * 7;
  const shifted = rows.map((line) => {
    const comma = line.indexOf(",");
    const rawDate = comma >= 0 ? line.slice(0, comma) : line;
    const value = parseIsoDay(rawDate);
    if (!Number.isFinite(value)) throw new Error("合成样例日期格式不正确");
    const next = isoDay(value + shift);
    return comma >= 0 ? next + line.slice(comma) : next;
  });
  return [lines[0], ...shifted].join("\n") + "\n";
}

async function sampleText(name) {
  const response = await fetch(`/static/samples/health-agent/${name}`, {cache: "no-store"});
  if (!response.ok) throw new Error(`读取 ${name} 失败（HTTP ${response.status}）`);
  return response.text();
}

async function loadSamples() {
  element("consentInput").checked = false;
  element("sampleBtn").disabled = true;
  message("正在载入 90 天合成健康记录、日程与偏好…");
  try {
    const [healthRaw, scheduleRaw, notes] = await Promise.all([
      sampleText("health_90d.csv"),
      sampleText("schedule_7d.csv"),
      sampleText("preferences.txt"),
    ]);
    const healthCsv = shiftCsvDates(healthRaw, "last", true);
    const scheduleCsv = shiftCsvDates(scheduleRaw, "first");
    state.files = {
      health: new File([healthCsv], "synthetic-health-90d.csv", {type: "text/csv"}),
      schedule: new File([scheduleCsv], "synthetic-schedule-7d.csv", {type: "text/csv"}),
      notes: new File([notes], "synthetic-preferences.txt", {type: "text/plain"}),
    };
    for (const type of ["health", "schedule", "notes"]) {
      const label = type === "notes" ? "合成偏好" : "90 天合成样例";
      element(`${type}Status`).textContent = `${label} · ${state.files[type].name}`;
      element(`${type}Status`).className = "agentos-status ok";
    }
    state.run = null;
    resetView();
    message("90 天合成样例已载入：含完整的久坐基线、改善阶段和近期回落，勾选授权后可运行本地分析。", "ok");
  } catch (error) {
    state.files = {health: null, schedule: null, notes: null};
    for (const type of ["health", "schedule", "notes"]) {
      element(`${type}Status`).textContent = type === "notes" ? "未选择" : "待选择";
      element(`${type}Status`).className = "agentos-status";
    }
    message("合成样例载入失败：" + error.message, "bad");
  } finally {
    element("sampleBtn").disabled = false;
    refreshButtons();
  }
}

function analyze(type, file) {
  return new Promise((resolve, reject) => {
    const worker = new Worker("/static/agentos-worker.js");
    const job = {worker, reject};
    state.workers.add(job);
    const timeout = setTimeout(() => {
      worker.terminate();
      state.workers.delete(job);
      reject(new Error(`${type} 本地分析超时`));
    }, 15000);
    worker.onmessage = ({data}) => {
      clearTimeout(timeout);
      worker.terminate();
      state.workers.delete(job);
      if (data.ok) resolve(data.result);
      else reject(new Error(data.error || "本地分析失败"));
    };
    worker.onerror = () => {
      clearTimeout(timeout);
      worker.terminate();
      state.workers.delete(job);
      reject(new Error(`${type} Worker 无法运行`));
    };
    worker.postMessage({type, file});
  });
}

function buildSessions(health, schedule, notes) {
  const sessions = [];
  for (const slot of schedule.available_slots) {
    if (sessions.length >= health.target_sessions) break;
    if (sessions.some((session) => session.date === slot.date)) continue;
    if (sessions.length && (new Date(`${slot.date}T12:00:00`) - new Date(`${sessions.at(-1).date}T12:00:00`)) < 2 * 86400000) continue;
    const duration = Math.min(health.max_session_minutes, slot.minutes);
    const activity = notes.matched.includes("膝盖不适") ? "平地慢走或低冲击活动" : notes.matched.includes("偏好骑行") ? "轻松骑行" : notes.matched.includes("偏好居家训练") ? "居家低冲击训练" : "快走或轻松步行";
    sessions.push({date: slot.date, start: slot.start, minutes: duration, activity, completed: false});
  }
  return sessions;
}

function renderPlan() {
  const plan = state.run;
  if (!plan) return;
  const completed = plan.sessions.filter((item) => item.completed).length;
  element("deviceOutput").textContent = `模拟执行记录：已完成 ${completed}/${plan.sessions.length} 次。手动打卡只修改本页面状态，不连接手表或推送提醒。`;
  element("planList").innerHTML = plan.sessions.map((item, index) => `
    <li><b>${escapeHtml(item.date)} ${escapeHtml(item.start)} · ${escapeHtml(item.minutes)} 分钟 ${escapeHtml(item.activity)}</b>
      <small>依据：健康 Agent 的${escapeHtml(plan.health.intensity)}负荷约束 + 日程 Agent 的空闲窗口。</small>
      <label><input type="checkbox" data-session="${index}" ${item.completed ? "checked" : ""} /> 本次已完成（模拟打卡）</label>
    </li>`).join("");
}

async function run() {
  if (state.busy || !state.files.health || !state.files.schedule || !element("consentInput").checked) return;
  state.busy = true;
  element("consentInput").checked = false;
  refreshButtons();
  message("健康、日程和文件 Agent 正在本机 Worker 中分析…");
  const question = element("questionInput").value.trim();
  if (!question) {
    state.busy = false;
    refreshButtons();
    message("请先写下你的训练目标。", "bad");
    return;
  }
  const taskId = `personal-${crypto.randomUUID().slice(0, 12)}`;
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
  log("用户", "授权", `任务 ${taskId}；用途：生成训练计划；15 分钟有效；可撤销`);
  try {
    const [health, schedule, notes] = await Promise.all([
      analyze("health", state.files.health),
      analyze("schedule", state.files.schedule),
      state.files.notes ? analyze("notes", state.files.notes) : Promise.resolve({matched: [], source: "未提供个人文件"}),
    ]);
    if (Date.now() >= expiresAt.getTime()) throw new Error("本次授权已过期，请重新运行");
    const sessions = buildSessions(health, schedule, notes);
    state.run = {taskId, expiresAt, health, schedule, notes, sessions};
    if (state.expiryTimer) clearTimeout(state.expiryTimer);
    state.expiryTimer = setTimeout(() => {
      if (state.run?.taskId !== taskId) return;
      clearAll();
      state.audit = [];
      element("auditList").textContent = "本次授权已到期；本页内的文件引用、分析结果和执行状态已清除。";
      message("授权已到期，本页数据已清除。", "ok");
    }, Math.max(0, expiresAt.getTime() - Date.now()));
    element("taskId").textContent = taskId;
    element("taskScope").textContent = `生成训练计划 · ${expiresAt.toLocaleTimeString("zh-CN")} 到期 · 可撤销`;
    element("orchestratorText").textContent = `收到目标：“${question.slice(0, 300)}”\n分配：健康 Agent → 日程 Agent → 文件 Agent（可选）→ 运动 Agent → 设备 Agent（模拟）。`;
    element("healthOutput").textContent = `最近 ${health.recent_days} 天：平均睡眠 ${health.sleep_avg} 小时、日均 ${health.steps_avg} 步、平均静息心率 ${health.resting_hr_avg} 次/分；睡眠低于 6 小时 ${health.low_sleep_days} 天。${health.sleep_change === null ? "天数不足 14 天，暂无前后趋势。" : `睡眠较前 7 天变化 ${health.sleep_change >= 0 ? "+" : ""}${health.sleep_change} 小时。`} 建议每次至多 ${health.max_session_minutes} 分钟、每周 ${health.target_sessions} 次，强度为${health.intensity}。${health.caution}`;
    element("scheduleOutput").textContent = `未来 7 天找到 ${schedule.available_slots.length} 个候选空闲窗口（筛选范围 ${schedule.windows}）。只传递空闲窗口；已占用事件标题与内容未进入协调器。`;
    element("notesOutput").textContent = notes.matched.length ? `本地提取：${notes.matched.join("、")}。请检查是否符合你的实际情况。` : "未提供文件，或没有提取到支持的偏好关键词。";
    element("planSummary").textContent = sessions.length ? `已安排 ${sessions.length} 次训练。每次运动前按个人情况热身，运动中出现不适应停止。` : "未来 7 天没有满足 20 分钟且间隔至少一天的候选时段；可调整日程后重试。";
    element("boundaryText").textContent = "计划依据：本机健康 CSV 的 7 天汇总、日程 CSV 的空闲窗口、可选文件偏好。原始文件未通过 HTTP 上传；当前规则引擎在浏览器内生成计划，未调用 LLM、PSI 或真实设备。";
    renderPlan();
    log("健康 Agent", "输出", "最近 7 天均值、趋势、训练约束；不传逐日记录");
    log("日程 Agent", "输出", "未来 7 天空闲窗口；不传事件标题");
    if (state.files.notes) log("文件 Agent", "输出", "偏好关键词；不传原文");
    log("运动 Agent", "生成计划", `${sessions.length} 次；依据为健康约束与空闲窗口`);
    message(sessions.length ? "训练计划已生成；可以在右侧模拟打卡。" : "分析完成，但没有合适时段；请调整日程。", sessions.length ? "ok" : "bad");
  } catch (error) {
    state.run = null;
    resetView();
    log("Orchestrator", "中止", error.message);
    message(error.message, "bad");
  } finally {
    state.busy = false;
    refreshButtons();
  }
}

function hasPrefix(bytes, signature) {
  return bytes.length >= signature.length && signature.every((value, index) => bytes[index] === value);
}

async function fileBytes(file) {
  if (file && typeof file.arrayBuffer === "function") {
    return new Uint8Array(await file.arrayBuffer());
  }
  const buffer = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error("文件读取失败"));
    reader.readAsArrayBuffer(file);
  });
  return new Uint8Array(buffer);
}

async function normalizePersonalFile(file, type) {
  if (!file || type === "notes") return file || null;
  if (file.size > 1024 * 1024) throw new Error("单个文件不能超过 1 MiB");
  const name = String(file.name || "");
  const lower = name.toLowerCase();
  const bytes = await fileBytes(file);
  if (hasPrefix(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
    throw new Error("暂不支持旧版 .xls，请在 Excel 中另存为 .xlsx 或 CSV");
  }
  if (/\.(xlsx|xlsm)$/i.test(lower) || hasPrefix(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    if (!window.XlsxLite) throw new Error("XLSX 解析组件未加载，请刷新页面后重试");
    const csv = await window.XlsxLite.parse(bytes);
    return new File([csv], name.replace(/\.(xlsx|xlsm)$/i, ".csv"), {type: "text/csv"});
  }
  return file;
}

for (const type of ["health", "schedule", "notes"]) {
  element(`${type}File`).addEventListener("change", async (event) => {
    state.files[type] = null;
    state.run = null;
    element("consentInput").checked = false;
    resetView();
    try {
      const selected = await normalizePersonalFile(event.target.files[0] || null, type);
      state.files[type] = selected;
      element(`${type}Status`).textContent = selected ? selected.name : type === "notes" ? "未选择" : "待选择";
      element(`${type}Status`).className = `agentos-status ${selected ? "ok" : ""}`;
    } catch (error) {
      event.target.value = "";
      element(`${type}Status`).textContent = "读取失败";
      element(`${type}Status`).className = "agentos-status bad";
      message(error.message, "bad");
    }
    refreshButtons();
  });
}
element("consentInput").addEventListener("change", refreshButtons);
element("runBtn").addEventListener("click", run);
element("sampleBtn").addEventListener("click", loadSamples);
element("clearBtn").addEventListener("click", () => {
  clearAll();
  state.audit = [];
  element("auditList").textContent = "尚无记录。";
  message("本次文件引用、结果和审计已清除。", "ok");
});
element("revokeBtn").addEventListener("click", () => {
  const taskId = state.run?.taskId || "本次任务";
  clearAll();
  state.audit = [];
  element("auditList").textContent = "已撤销本次授权；本页内的文件引用、分析结果和执行状态已清除。";
  message(`${taskId} 授权已撤销，本页数据已清除。`, "ok");
});
element("planList").addEventListener("change", (event) => {
  if (!state.run || !event.target.matches("input[data-session]")) return;
  if (Date.now() >= state.run.expiresAt.getTime()) {
    message("本次授权已到期；请重新授权生成计划。", "bad");
    event.target.checked = state.run.sessions[Number(event.target.dataset.session)]?.completed || false;
    return;
  }
  const index = Number(event.target.dataset.session);
  const item = state.run.sessions[index];
  if (!item) return;
  item.completed = event.target.checked;
  log("设备 Agent（模拟）", "手动打卡", `${item.date} 训练状态：${item.completed ? "已完成" : "未完成"}`);
  renderPlan();
});
refreshButtons();
