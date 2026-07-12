import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(repositoryRoot, "YayaScheduleClean", "Web", "state-persistence.js"), "utf8");
const indexHtml = readFileSync(join(repositoryRoot, "YayaScheduleClean", "Web", "index.html"), "utf8");
const serviceWorker = readFileSync(join(repositoryRoot, "YayaScheduleClean", "Web", "sw.js"), "utf8");
const syncScript = readFileSync(join(repositoryRoot, "scripts", "Sync-WebAssets.ps1"), "utf8");
const registrations = [];
const windowObject = {
  YayaLayers: {
    registerModule(id, payload) {
      registrations.push({ id, payload });
    }
  }
};

vm.runInNewContext(source, { window: windowObject }, { filename: "state-persistence.js" });

const moduleApi = windowObject.YayaStatePersistence;
assert.equal(typeof moduleApi?.create, "function");
assert.equal(Object.isFrozen(moduleApi), true);
assert.deepEqual(registrations.map(({ id }) => id), ["state-persistence"]);
assert.ok(indexHtml.indexOf('src="state-persistence.js"') < indexHtml.indexOf('src="app.js"'));
assert.match(serviceWorker, /"\.\/state-persistence\.js"/);
assert.doesNotMatch(serviceWorker, /"\.\/README\.md"/);
assert.match(syncScript, /"state-persistence\.js"/);

const scheduled = new Map();
const canceled = [];
let nextTimer = 1;
const writes = [];
const storage = {
  setItem(key, payload) {
    writes.push({ key, payload });
  }
};
const state = { count: 1, nested: { enabled: true } };
const persistence = moduleApi.create({
  storage,
  key: "state-key",
  serializeState: () => state,
  schedule(callback, delay) {
    const id = nextTimer++;
    scheduled.set(id, { callback, delay });
    return id;
  },
  cancelSchedule(id) {
    canceled.push(id);
    scheduled.delete(id);
  },
  delay: 120
});

assert.equal(Object.isFrozen(persistence), true);
assert.equal(persistence.debugSnapshot().pending, false);

assert.equal(persistence.persist(), true);
assert.equal(persistence.debugSnapshot().pending, true);
assert.equal(writes.length, 0);
assert.equal([...scheduled.values()][0].delay, 120);

assert.equal(persistence.persist(), false, "identical queued payload should not reschedule");
assert.equal(scheduled.size, 1);

state.count = 2;
assert.equal(persistence.persist(), true);
assert.deepEqual(canceled, [1]);
assert.equal(scheduled.size, 1);

const queued = [...scheduled.entries()][0];
scheduled.delete(queued[0]);
queued[1].callback();
assert.equal(writes.length, 1);
assert.equal(writes[0].key, "state-key");
assert.deepEqual(JSON.parse(writes[0].payload), state);
assert.equal(persistence.persist(), false, "persisted payload should be deduplicated");

state.count = 3;
assert.equal(persistence.persist({ immediate: true }), true);
assert.equal(writes.length, 2);
assert.equal(persistence.debugSnapshot().pending, false);

state.count = 4;
assert.equal(persistence.persist(), true);
assert.equal(persistence.flush(), true);
assert.equal(writes.length, 3);
assert.deepEqual(JSON.parse(writes[2].payload), state);
assert.equal(persistence.flush(), false, "flush without a timer should be a no-op");

const primedPayload = JSON.stringify(state);
persistence.prime(primedPayload);
assert.equal(persistence.persist(), false, "prime should suppress an unchanged first write");

assert.throws(() => moduleApi.create({ key: "missing-storage", serializeState: () => ({}) }), /storage adapter/);
assert.throws(() => moduleApi.create({ storage, serializeState: () => ({}) }), /storage key/);
assert.throws(() => moduleApi.create({ storage, key: "missing-serializer" }), /serializeState/);

console.log("state persistence contract passed");
