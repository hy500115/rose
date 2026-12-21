/* Small browser-side XLSX reader for the upload pages.
 *
 * It reads the first non-empty worksheet from an OOXML .xlsx/.xlsm file,
 * converts it to CSV text in memory, and uses only browser primitives:
 * DecompressionStream("deflate-raw"), TextDecoder and DOMParser.
 */
(() => {
  "use strict";

  const UTF8 = new TextDecoder("utf-8");
  const LEGACY_XLS = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
  const BUILTIN_TIME_FORMATS = new Set([18, 19, 20, 21, 45, 46, 47]);

  function isLegacyXls(bytes) {
    return bytes.length >= LEGACY_XLS.length &&
      LEGACY_XLS.every((value, index) => bytes[index] === value);
  }

  function isZip(bytes) {
    return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b &&
      (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07);
  }

  function u16(view, offset) {
    return view.getUint16(offset, true);
  }

  function u32(view, offset) {
    return view.getUint32(offset, true);
  }

  async function inflateRaw(data) {
    if (typeof DecompressionStream !== "function") {
      throw new Error("当前浏览器不支持 XLSX 解压，请在 Excel 中另存为 UTF-8 CSV");
    }
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function readZip(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocd = -1;
    const lowest = Math.max(0, bytes.length - 65557);
    for (let offset = bytes.length - 22; offset >= lowest; offset -= 1) {
      if (u32(view, offset) === 0x06054b50) {
        eocd = offset;
        break;
      }
    }
    if (eocd < 0) throw new Error("XLSX 文件不是有效的 ZIP 容器");
    const total = u16(view, eocd + 10);
    const centralOffset = u32(view, eocd + 16);
    if (centralOffset >= bytes.length || !total) throw new Error("XLSX 文件目录损坏或不支持 ZIP64");

    const entries = new Map();
    let cursor = centralOffset;
    for (let index = 0; index < total; index += 1) {
      if (cursor + 46 > bytes.length || u32(view, cursor) !== 0x02014b50) {
        throw new Error("XLSX 文件目录结构损坏");
      }
      const method = u16(view, cursor + 10);
      const compressedSize = u32(view, cursor + 20);
      const nameLength = u16(view, cursor + 28);
      const extraLength = u16(view, cursor + 30);
      const commentLength = u16(view, cursor + 32);
      const localOffset = u32(view, cursor + 42);
      const nameStart = cursor + 46;
      const nameEnd = nameStart + nameLength;
      if (nameEnd > bytes.length) throw new Error("XLSX 文件名长度损坏");
      const name = UTF8.decode(bytes.subarray(nameStart, nameEnd)).replace(/\\/g, "/");
      cursor = nameEnd + extraLength + commentLength;
      if (name.endsWith("/")) continue;
      if (localOffset + 30 > bytes.length || u32(view, localOffset) !== 0x04034b50) {
        throw new Error("XLSX 条目头损坏：" + name);
      }
      const localNameLength = u16(view, localOffset + 26);
      const localExtraLength = u16(view, localOffset + 28);
      const dataStart = localOffset + 30 + localNameLength + localExtraLength;
      const dataEnd = dataStart + compressedSize;
      if (dataEnd > bytes.length) throw new Error("XLSX 条目数据超出文件范围：" + name);
      entries.set(name, { method, data: bytes.subarray(dataStart, dataEnd) });
    }
    return entries;
  }

  async function entryBytes(entries, name) {
    const entry = entries.get(name);
    if (!entry) return null;
    if (entry.method === 0) return entry.data;
    if (entry.method === 8) return inflateRaw(entry.data);
    throw new Error("XLSX 使用了不支持的 ZIP 压缩方式：" + entry.method);
  }

  async function entryText(entries, name) {
    const data = await entryBytes(entries, name);
    return data ? UTF8.decode(data) : "";
  }

  function parseXml(text) {
    if (typeof DOMParser !== "function") throw new Error("浏览器缺少 XML 解析器");
    const doc = new DOMParser().parseFromString(text, "application/xml");
    if (doc.getElementsByTagName("parsererror").length) {
      throw new Error("XLSX 内部 XML 格式损坏");
    }
    return doc;
  }

  async function entryXml(entries, name) {
    const text = await entryText(entries, name);
    return text ? parseXml(text) : null;
  }

  function tags(root, localName) {
    return root ? Array.from(root.getElementsByTagNameNS("*", localName)) : [];
  }

  function resolveZipPath(baseDir, target) {
    const value = String(target || "").replace(/\\/g, "/");
    const parts = value.startsWith("/")
      ? value.slice(1).split("/")
      : String(baseDir || "").split("/").concat(value.split("/"));
    const output = [];
    for (const part of parts) {
      if (!part || part === ".") continue;
      if (part === "..") output.pop();
      else output.push(part);
    }
    return output.join("/");
  }

  function parseSharedStrings(doc) {
    if (!doc) return [];
    return tags(doc, "si").map((item) =>
      tags(item, "t").map((node) => node.textContent || "").join(""));
  }

  function parseDateStyles(doc) {
    if (!doc) return [];
    const custom = new Map();
    for (const node of tags(doc, "numFmt")) {
      custom.set(Number(node.getAttribute("numFmtId") || 0), node.getAttribute("formatCode") || "");
    }
    const cellXfs = tags(doc, "cellXfs")[0];
    if (!cellXfs) return [];
    return Array.from(cellXfs.children || [])
      .filter((node) => node.localName === "xf")
      .map((node) => {
        const id = Number(node.getAttribute("numFmtId") || 0);
        if (id === 22) return "datetime";
        if (BUILTIN_DATE_FORMATS.has(id)) return "date";
        if (BUILTIN_TIME_FORMATS.has(id)) return "time";
        const original = String(custom.get(id) || "");
        const code = original
          .replace(/"[^"]*"/g, "")
          .replace(/\[[^\]]*\]/g, "")
          .replace(/\\./g, "")
          .replace(/_.|\*./g, "");
        const hasTime = /[hs]/i.test(code) || /AM\/PM|A\/P/i.test(original);
        const hasDate = /[yd]/i.test(code);
        if (hasDate && hasTime) return "datetime";
        if (hasDate) return "date";
        if (hasTime) return "time";
        return "";
      });
  }

  function columnIndex(ref) {
    const match = /^([A-Z]+)/i.exec(String(ref || ""));
    if (!match) return -1;
    let value = 0;
    for (const char of match[1].toUpperCase()) {
      value = value * 26 + (char.charCodeAt(0) - 64);
    }
    return value - 1;
  }

  function pad2(value) {
    return String(value).padStart(2, "0");
  }

  function excelDate(raw) {
    const serial = Number(raw);
    if (!Number.isFinite(serial) || serial < 1 || serial > 2958465) return raw;
    const date = new Date((serial - 25569) * 86400000);
    if (Number.isNaN(date.getTime())) return raw;
    return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
  }

  function excelTime(raw) {
    const serial = Number(raw);
    if (!Number.isFinite(serial)) return raw;
    let fraction = serial - Math.floor(serial);
    if (fraction < 0) fraction += 1;
    let seconds = Math.round(fraction * 86400);
    if (seconds >= 86400) seconds = 0;
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainder = seconds % 60;
    return remainder
      ? `${pad2(hours)}:${pad2(minutes)}:${pad2(remainder)}`
      : `${pad2(hours)}:${pad2(minutes)}`;
  }

  function excelValue(raw, kind) {
    if (kind === "time") return excelTime(raw);
    if (kind === "datetime") {
      const date = excelDate(raw);
      return date === raw ? raw : `${date} ${excelTime(raw)}`;
    }
    return excelDate(raw);
  }

  function cellText(cell, sharedStrings, dateStyles) {
    const type = cell.getAttribute("t") || "";
    if (type === "inlineStr") {
      return tags(cell, "t").map((node) => node.textContent || "").join("");
    }
    const valueNode = tags(cell, "v")[0];
    if (!valueNode) return "";
    const raw = valueNode.textContent || "";
    if (type === "s") return sharedStrings[Number(raw)] || "";
    if (type === "str") return raw;
    if (type === "e") return "";
    if (type === "b") return raw === "1" ? "TRUE" : "FALSE";
    const style = Number(cell.getAttribute("s") || -1);
    if (style >= 0 && dateStyles[style] && /^-?\d+(?:\.\d+)?$/.test(raw)) {
      return excelValue(raw, dateStyles[style]);
    }
    return raw;
  }

  function csvCell(value) {
    const text = String(value == null ? "" : value);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  function parseSheet(doc, sharedStrings, dateStyles) {
    const output = [];
    for (const row of tags(doc, "row")) {
      const cells = [];
      let sequential = 0;
      for (const cell of tags(row, "c")) {
        const index = columnIndex(cell.getAttribute("r"));
        const slot = index >= 0 ? index : sequential;
        sequential = slot + 1;
        cells[slot] = cellText(cell, sharedStrings, dateStyles);
      }
      if (!cells.some((value) => String(value == null ? "" : value).trim())) continue;
      output.push(cells.map(csvCell).join(","));
    }
    return output.join("\r\n");
  }

  async function parse(input) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    if (isLegacyXls(bytes)) {
      throw new Error("暂不支持旧版 .xls，请在 Excel 中另存为 .xlsx 或“CSV UTF-8”");
    }
    if (!isZip(bytes)) throw new Error("文件不是有效的 .xlsx 工作簿");
    const entries = await readZip(bytes);
    const workbook = await entryXml(entries, "xl/workbook.xml");
    if (!workbook) throw new Error("XLSX 缺少 xl/workbook.xml");
    const sharedStrings = parseSharedStrings(await entryXml(entries, "xl/sharedStrings.xml"));
    const dateStyles = parseDateStyles(await entryXml(entries, "xl/styles.xml"));
    const relations = new Map();
    const rels = await entryXml(entries, "xl/_rels/workbook.xml.rels");
    for (const rel of tags(rels, "Relationship")) {
      relations.set(rel.getAttribute("Id") || "", rel.getAttribute("Target") || "");
    }

    let fallback = 0;
    for (const sheet of tags(workbook, "sheet")) {
      fallback += 1;
      const idAttr = Array.from(sheet.attributes || [])
        .find((attr) => attr.localName === "id");
      const target = relations.get(idAttr ? idAttr.value : "") ||
        `worksheets/sheet${fallback}.xml`;
      const path = resolveZipPath("xl", target);
      const sheetDoc = await entryXml(entries, path);
      if (!sheetDoc) continue;
      const csv = parseSheet(sheetDoc, sharedStrings, dateStyles);
      if (csv) return csv;
    }
    throw new Error("XLSX 中没有可读取的工作表数据");
  }

  window.XlsxLite = { parse, isZip, isLegacyXls };
})();
