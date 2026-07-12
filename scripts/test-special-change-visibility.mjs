import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appPath = path.join(repositoryRoot, "YayaScheduleClean", "Web", "app.js");
const source = fs.readFileSync(appPath, "utf8");
const match = source.match(/  function dayItems\(date\) \{([\s\S]*?)\r?\n  \}\r?\n\r?\n  function mergeDailyCourses/);

assert.ok(match, "dayItems() implementation was not found");
const dayItemsSource = `function dayItems(date) {${match[1]}\n}`;

function runDayItems({ date, base = [], changes = [] }) {
  const context = {
    appCache: {
      signature: "special-change-visibility-test",
      courseEventsByDate: {},
      recurringByDate: {},
      customByDate: { [date]: base },
      examsByDate: {},
      specialByDate: { [date]: changes }
    },
    dayItemsCache: new Map(),
    DAY_ITEMS_CACHE_LIMIT: 32,
    mergeDailyCourses: (items) => items,
    targetTitle: (targetKey) => `日程 ${targetKey}`,
    specialToDisplay: (change, title, displayDate) => ({
      type: "special",
      targetKey: change.targetKey,
      title,
      date: displayDate
    }),
    sortDisplayItems: () => 0,
    result: null
  };

  vm.runInNewContext(`${dayItemsSource}\nresult = dayItems(${JSON.stringify(date)});`, context);
  return context.result;
}

const sourceDate = "2026-07-15";
const targetDate = "2026-07-16";
const targetKey = "custom-family-tutoring";
const original = { type: "custom", targetKey, title: "家教", date: sourceDate };
const cancelled = { action: "cancel", targetKey, sourceDate, date: sourceDate };

const cancelledItems = runDayItems({
  date: sourceDate,
  base: [original],
  changes: [cancelled]
});
assert.equal(cancelledItems.length, 0, "cancelled schedules must not render an original or cancellation card");
assert.equal(cancelled.action, "cancel", "the special-change record must remain available outside day cards");

const movedSourceItems = runDayItems({
  date: sourceDate,
  base: [original],
  changes: [{ action: "move", targetKey, sourceDate, date: targetDate }]
});
assert.equal(movedSourceItems.length, 0, "the pre-move schedule must stay hidden on its source date");

const movedTargetItems = runDayItems({
  date: targetDate,
  changes: [{ action: "move", targetKey, sourceDate, date: targetDate }]
});
assert.equal(movedTargetItems.length, 1, "a moved schedule must render exactly once on its target date");
assert.equal(movedTargetItems[0].type, "special");

const unchangedItems = runDayItems({ date: sourceDate, base: [original] });
assert.equal(unchangedItems.length, 1, "an unchanged schedule must continue to render");

console.log("Special-change visibility: cancelled and pre-move cards stay hidden; moved target remains visible.");
