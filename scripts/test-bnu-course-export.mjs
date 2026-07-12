import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const appSource = readFileSync(join(repositoryRoot, "YayaScheduleClean", "Web", "app.js"), "utf8");
const fixture = readFileSync(join(repositoryRoot, "scripts", "fixtures", "bnu-course-export-sanitized.html"), "utf8");

function extractFunction(name) {
  const marker = `  function ${name}(`;
  const start = appSource.indexOf(marker);
  assert.ok(start >= 0, `missing app function: ${name}`);
  const next = appSource.indexOf("\n  function ", start + marker.length);
  assert.ok(next > start, `cannot find end of app function: ${name}`);
  return appSource.slice(start + 2, next).trim();
}

const functionNames = [
  "decodeFile",
  "decodeBytesWithBestEncoding",
  "scoreDecodedImportText",
  "normalizeCharsetLabel",
  "parseListScheduleTable",
  "detectCourseColumns",
  "courseScheduleTextFromCells",
  "normalizeImportedScheduleText",
  "hasCourseSchedule",
  "normalizeText"
];
const sandbox = { TextDecoder, Uint8Array };
vm.runInNewContext(
  `${functionNames.map(extractFunction).join("\n\n")}\nthis.parser = { decodeFile, parseListScheduleTable, scoreDecodedImportText };`,
  sandbox,
  { filename: "app-course-parser-functions.js" }
);

function decodeHtml(value) {
  return String(value || "")
    .replace(/<br\s*\/?>/gi, "；")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function htmlTableRows(html) {
  const table = String(html).match(/<table\b[^>]*>([\s\S]*?)<\/table>/i)?.[1] || "";
  return [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)]
    .map((row) => [...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((cell) => decodeHtml(cell[1])))
    .filter((row) => row.some(Boolean));
}

const tableRows = htmlTableRows(fixture);
assert.equal(tableRows.length, 3);
assert.deepEqual(
  tableRows[0],
  ["[课程号]课程名", "总 学时", "学分", "上课 班号", "任课教师", "上课时间、地点", "修读 性质", "辅修 标志", "是否 免听", "选课时间", "提交人"]
);

const parsedRows = sandbox.parser.parseListScheduleTable(tableRows);
assert.equal(parsedRows.length, 2);
assert.equal(parsedRows[0].name, "[FAKE001]社会心理学");
assert.equal(parsedRows[0].teacher, "张老师");
assert.equal(parsedRows[0].credit, "3.0");
assert.match(parsedRows[0].scheduleText, /1-4,6-15周 五\[5-7\] 教八108\(60\)/);
assert.equal(parsedRows[1].name, "[FAKE002]研究方法");
assert.match(parsedRows[1].scheduleText, /二\[1-3\]/);
assert.match(parsedRows[1].scheduleText, /六\[3-4\]/);

// 真机样本是 GBK 编码、HTML 4.01 内容、扩展名为 .xls；这段最小字节样本覆盖同一解码路径。
const gbkSample = Buffer.from(
  "PGh0bWw+PG1ldGEgY2hhcnNldD0iR0JLIj48dGFibGU+PHRyPjx0ZD6/zrPMPC90ZD48dGQ+yc+/zsqxvOShorXYteM8L3RkPjwvdHI+PC90YWJsZT48L2h0bWw+",
  "base64"
);
const decoded = sandbox.parser.decodeFile(gbkSample);
assert.match(decoded, /<td>课程<\/td>/);
assert.match(decoded, /<td>上课时间、地点<\/td>/);
assert.ok(
  sandbox.parser.scoreDecodedImportText(fixture) > sandbox.parser.scoreDecodedImportText("汉".repeat(8000)),
  "structured course-table HTML must outrank a wrong UTF-16 guess full of random CJK characters"
);

if (process.argv[2]) {
  const liveExportPath = resolve(process.argv[2]);
  const liveDecoded = sandbox.parser.decodeFile(readFileSync(liveExportPath));
  const liveTableRows = htmlTableRows(liveDecoded);
  const liveParsedRows = sandbox.parser.parseListScheduleTable(liveTableRows);
  const structuralCounts = {
    tables: (liveDecoded.match(/<table\b/gi) || []).length,
    rows: (liveDecoded.match(/<tr\b/gi) || []).length,
    cells: (liveDecoded.match(/<td\b/gi) || []).length
  };
  assert.deepEqual(structuralCounts, { tables: 1, rows: 16, cells: 236 });
  assert.match(liveTableRows[0]?.join("|") || "", /\[课程号\]课程名/);
  assert.match(liveTableRows[0]?.join("|") || "", /上课时间、地点/);
  assert.ok(liveParsedRows.length > 0, "the live BNU export must yield at least one course");
  console.log(`Live BNU export: ${liveParsedRows.length} course rows parsed from ${structuralCounts.rows} rows without printing private content.`);
}

console.log("BNU course export fixture: GBK decode, real headers, and schedule rows passed.");
