function rowsFromCsv(source) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character === '"') {
      if (quoted && source[index + 1] === '"') {
        field += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === "," && !quoted) {
      row.push(field.trim());
      field = "";
    } else if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && source[index + 1] === "\n") index += 1;
      row.push(field.trim());
      if (row.some(Boolean)) rows.push(row);
      row = [];
      field = "";
    } else {
      field += character;
    }
  }
  if (quoted) throw new Error("CSV 引号未闭合");
  row.push(field.trim());
  if (row.some(Boolean)) rows.push(row);
  if (rows.length < 2) throw new Error("文件需要表头和至少一条记录");
  const header = rows.shift().map((item) => item.replace(/^\uFEFF/, "").toLowerCase());
  return rows.map((values) => Object.fromEntries(header.map((key, index) => [key, values[index] || ""])));
}

function numeric(value, label, minimum, maximum) {
  const number = Number(value);
  if (!String(value).trim() || !Number.isFinite(number) || number < minimum || number > maximum) {
    throw new Error(`${label} 必须在 ${minimum}～${maximum} 之间`);
  }
  return number;
}

function day(value) {
  const text = String(value || "").trim();
  if (/^\d{5}(?:\.\d+)?$/.test(text)) {
    const serial = Math.floor(Number(text));
    if (serial >= 20000 && serial <= 80000) {
      const date = new Date(Date.UTC(1899, 11, 30) + serial * 86400000);
      return [
        date.getUTCFullYear(),
        String(date.getUTCMonth() + 1).padStart(2, "0"),
        String(date.getUTCDate()).padStart(2, "0"),
      ].join("-");
    }
  }
  const match = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[ T]\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AP]M)?)?$/i.exec(text);
  if (!match) throw new Error("日期请使用 YYYY-MM-DD（也支持 YYYY/M/D）");
  const normalized = [
    match[1],
    String(Number(match[2])).padStart(2, "0"),
    String(Number(match[3])).padStart(2, "0"),
  ].join("-");
  const date = new Date(`${normalized}T12:00:00`);
  if (Number.isNaN(date.getTime()) || date.toLocaleDateString("sv-SE") !== normalized) {
    throw new Error(`日期无效：${text}`);
  }
  return normalized;
}

function average(values) {
  return values.reduce((total, value) => total + value, 0) / values.length;
}

function round(value, digits = 1) {
  return Number(value.toFixed(digits));
}

function health(source) {
  const rows = rowsFromCsv(source);
  if (rows.length < 7 || rows.length > 90) throw new Error("健康记录需要 7～90 天，每天一行");
  const first = rows[0] || {};
  if (!Object.prototype.hasOwnProperty.call(first, "date") && !Object.prototype.hasOwnProperty.call(first, "日期")) {
    throw new Error("健康记录缺少 date 列；表头应为 date,sleep_hours,steps,resting_hr");
  }
  if (!Object.prototype.hasOwnProperty.call(first, "sleep_hours") && !Object.prototype.hasOwnProperty.call(first, "睡眠时长")) {
    throw new Error("健康记录缺少 sleep_hours 列");
  }
  if (!Object.prototype.hasOwnProperty.call(first, "steps") && !Object.prototype.hasOwnProperty.call(first, "步数")) {
    throw new Error("健康记录缺少 steps 列");
  }
  if (!Object.prototype.hasOwnProperty.call(first, "resting_hr") && !Object.prototype.hasOwnProperty.call(first, "静息心率")) {
    throw new Error("健康记录缺少 resting_hr 列");
  }
  const seen = new Set();
  const records = rows.map((row) => {
    const date = day(row.date || row.日期);
    if (seen.has(date)) throw new Error(`健康记录日期重复：${date}`);
    seen.add(date);
    return {
      date,
      sleep: numeric(row.sleep_hours ?? row.睡眠时长, "睡眠时长", 0, 24),
      steps: numeric(row.steps ?? row.步数, "步数", 0, 100000),
      heart: numeric(row.resting_hr ?? row.静息心率, "静息心率", 30, 220),
    };
  }).sort((left, right) => left.date.localeCompare(right.date));
  for (let index = 1; index < records.length; index += 1) {
    const previous = Date.parse(`${records[index - 1].date}T12:00:00Z`);
    const current = Date.parse(`${records[index].date}T12:00:00Z`);
    if (current - previous !== 86400000) throw new Error("健康记录需要按天连续填写，不能跳过日期");
  }
  const newest = new Date(`${records[records.length - 1].date}T12:00:00`).getTime();
  if (Date.now() - newest > 10 * 24 * 60 * 60 * 1000 || newest - Date.now() > 24 * 60 * 60 * 1000) {
    throw new Error("健康记录需要包含最近 10 天内的记录");
  }
  const recent = records.slice(-7);
  const previous = records.length >= 14 ? records.slice(-14, -7) : null;
  const sleep = round(average(recent.map((item) => item.sleep)));
  const steps = Math.round(average(recent.map((item) => item.steps)));
  const restingHeart = Math.round(average(recent.map((item) => item.heart)));
  const lowSleepDays = recent.filter((item) => item.sleep < 6).length;
  const recoveryNeeded = sleep < 6 || restingHeart >= 100 || lowSleepDays >= 4;
  return {
    records: records.length,
    recent_days: recent.length,
    sleep_avg: sleep,
    steps_avg: steps,
    resting_hr_avg: restingHeart,
    low_sleep_days: lowSleepDays,
    sleep_change: previous ? round(sleep - average(previous.map((item) => item.sleep))) : null,
    steps_change: previous ? Math.round(steps - average(previous.map((item) => item.steps))) : null,
    max_session_minutes: recoveryNeeded ? 20 : 30,
    target_sessions: recoveryNeeded ? 2 : 3,
    intensity: recoveryNeeded ? "轻度" : "循序渐进的中等强度",
    caution: recoveryNeeded ? "近期睡眠或静息心率提示先降低运动负荷；若不适持续，请咨询医生。" : "按自我感受逐步增加活动量，出现不适时停止。",
    source: "最近 7 天的本地汇总；趋势需要至少 14 天记录",
  };
}

function minutes(value) {
  const text = String(value || "").trim();
  if (/^0?\.\d+$/.test(text)) {
    const fraction = Number(text);
    const seconds = Math.round(fraction * 86400);
    return Math.floor(seconds / 3600) * 60 + Math.floor((seconds % 3600) / 60);
  }
  const match = /^(\d{1,2}):([0-5]\d)(?::[0-5]\d)?(?:\s*([AP]M))?$/i.exec(text);
  if (!match) throw new Error("时间请使用 HH:MM（也支持 9:00 或 09:00:00）");
  let hours = Number(match[1]);
  const parts = Number(match[2]);
  if (match[3]) {
    if (hours < 1 || hours > 12) throw new Error("12 小时制时间必须在 1～12 之间");
    hours = hours % 12 + (match[3].toUpperCase() === "PM" ? 12 : 0);
  }
  if (hours > 23) throw new Error("时间小时必须在 00～23 之间");
  return hours * 60 + parts;
}

function clock(value) {
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}

function schedule(source) {
  const rows = rowsFromCsv(source);
  if (rows.length > 500) throw new Error("日程文件最多 500 条占用时段");
  const first = rows[0] || {};
  if (!Object.prototype.hasOwnProperty.call(first, "date") && !Object.prototype.hasOwnProperty.call(first, "日期")) {
    throw new Error("日程记录缺少 date 列；表头应为 date,start,end");
  }
  if (!Object.prototype.hasOwnProperty.call(first, "start") && !Object.prototype.hasOwnProperty.call(first, "开始")) {
    throw new Error("日程记录缺少 start 列");
  }
  if (!Object.prototype.hasOwnProperty.call(first, "end") && !Object.prototype.hasOwnProperty.call(first, "结束")) {
    throw new Error("日程记录缺少 end 列");
  }
  const busy = new Map();
  let ignored = 0;
  const firstDay = new Date();
  firstDay.setHours(12, 0, 0, 0);
  const lastDay = new Date(firstDay);
  lastDay.setDate(firstDay.getDate() + 6);
  for (const row of rows) {
    const date = day(row.date || row.日期);
    const start = minutes(row.start || row.开始);
    const end = minutes(row.end || row.结束);
    if (end <= start) throw new Error("日程结束时间必须晚于开始时间");
    const dayTime = new Date(`${date}T12:00:00`).getTime();
    if (dayTime < firstDay.getTime() || dayTime > lastDay.getTime()) {
      ignored += 1;
      continue;
    }
    if (!busy.has(date)) busy.set(date, []);
    busy.get(date).push([start, end]);
  }
  const slots = [];
  const windows = [[420, 540], [1080, 1260]];
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  const currentMinutes = new Date().getHours() * 60 + new Date().getMinutes();
  for (let offset = 0; offset < 7; offset += 1) {
    const current = new Date(today);
    current.setDate(today.getDate() + offset);
    const date = current.toLocaleDateString("sv-SE");
    const occupied = busy.get(date) || [];
    for (const [windowStart, windowEnd] of windows) {
      const availableStart = offset === 0 ? Math.max(windowStart, currentMinutes + 10) : windowStart;
      if (availableStart >= windowEnd) continue;
      let cursor = availableStart;
      for (const [start, end] of occupied.sort((left, right) => left[0] - right[0])) {
        if (end <= windowStart || start >= windowEnd) continue;
        const freeEnd = Math.min(start, windowEnd);
        if (freeEnd - cursor >= 20) slots.push({date, start: clock(cursor), end: clock(freeEnd), minutes: freeEnd - cursor});
        cursor = Math.max(cursor, Math.min(end, windowEnd));
        if (cursor >= windowEnd) break;
      }
      if (windowEnd - cursor >= 20) slots.push({date, start: clock(cursor), end: clock(windowEnd), minutes: windowEnd - cursor});
    }
  }
  if (ignored === rows.length) throw new Error("日程文件需要包含未来 7 天内的占用时段");
  return {busy_events: rows.length - ignored, available_slots: slots.filter((item) => item.minutes >= 20), windows: "07:00–09:00、18:00–21:00", source: "未来 7 天的占用时段；仅返回候选空闲窗口，不返回事件标题"};
}

function notes(source) {
  const rules = [
    ["膝盖不适", /膝|knees?/i],
    ["偏好步行", /步行|散步|walking/i],
    ["偏好骑行", /骑行|单车|cycling/i],
    ["偏好居家训练", /居家|室内|home workout/i],
    ["偏好早间训练", /早晨|早上|morning/i],
    ["偏好晚间训练", /晚上|下班|evening/i],
  ];
  return {
    matched: rules.filter(([, pattern]) => pattern.test(source)).map(([label]) => label),
    source: "仅用本地关键词提取偏好或注意事项，请用户复核；不返回原文",
  };
}

self.onmessage = async (event) => {
  const {type, file} = event.data || {};
  try {
    if (!(file instanceof File)) throw new Error("请选择本地文件");
    if (file.size > 1024 * 1024) throw new Error("单个文件不能超过 1 MiB");
    const source = await file.text();
    const result = type === "health" ? health(source) : type === "schedule" ? schedule(source) : type === "notes" ? notes(source) : null;
    if (!result) throw new Error("未知 Agent 类型");
    self.postMessage({ok: true, result});
  } catch (error) {
    self.postMessage({ok: false, error: error.message || "本地解析失败"});
  }
};
