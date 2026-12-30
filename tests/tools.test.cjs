"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const api = require("../mcp/tools.cjs");
const source = process.platform === "win32" ? "C:/fixture-log.jsonl" : "/fixture-log.jsonl";
const usage = require("../usage.js");
const stats = require("../stats.js");

// Supply synthetic startup settings and a memory-backed file. Never open a user log.
const compile = vm.compileFunction(fs.readFileSync(require.resolve("../mcp/tools.cjs"), "utf8"),
  ["module", "require", "process"]);
function fixture(data = "", options = {}) {
  const bytes = Buffer.from(data);
  const file = options.file ?? source;
  const env = { USAGE_FILE: file };
  const calls = [];
  const metadata = { size: bytes.length, ino: 8, dev: 1, mtimeMs: 1, isFile: () => true };
  const files = {
    constants: fs.constants,
    lstatSync(name) {
      calls.push(["lstat", name]);
      if (options.missing) throw new Error("fixture-message " + file);
      return { ...metadata, ...options.initial };
    },
    openSync(name, flags) { calls.push(["open", name, flags]); return 9; },
    fstatSync() { return { ...metadata, ...(calls.some(c => c[0] === "read") ? options.after : options.opened) }; },
    readSync(fd, buf, offset, length, position) {
      calls.push(["read", fd]);
      // Partial reads are legal for regular files.
      return bytes.copy(buf, offset, position, position + Math.min(29, length));
    },
    closeSync(fd) { calls.push(["close", fd]); },
  };
  const modules = { "node:fs": files, "node:path": require("node:path"), "../usage.js": usage, "../stats.js": stats };
  const mod = {};
  compile(mod, name => modules[name], { env, platform: process.platform });
  return { ...mod.exports, env, calls };
}
const line = (id, total_tokens, timestamp = "2025-05-02T16:00:00Z") => JSON.stringify({
  timestamp, total_tokens, project: "fixture-project-" + id, session: "fixture-session-" + id,
  model: "fixture-model-" + id, event_id: "fixture-event-" + id, note: "fixture-message",
});
function safeFailure(fn) {
  assert.throws(fn, error => /[\u4e00-\u9fff]/u.test(error.message) && !error.message.includes("fixture"));
}

test("two read-only MCP tools with the same closed schema", () => {
  assert.deepEqual(api.tools.map(t => t.name), ["usage_demo", "usage_summary"]);
  for (const tool of api.tools) {
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.deepEqual(Object.keys(tool.inputSchema.properties), ["days"]);
    assert.equal(tool.inputSchema.properties.days.default, 14);
    assert.deepEqual(tool.inputSchema.properties.days.enum, [7, 14, 30]);
  }
});

test("demo is deterministic and never accesses a configured file", () => {
  const mock = fixture("", { missing: true });
  const out = mock.call("usage_demo");
  assert.deepEqual(api.call("usage_demo", {}), out);
  assert.equal(out.source, "demo");
  assert.equal(out.daily.length, 14);
  assert.equal(out.summary.events, 840);
  assert.deepEqual(out.stats, { duplicates: 1, invalid: 0, ignored: 0 });
  assert.equal(out.rankings.session.length, 5);
  const other = mock.call("usage_demo", { days: 30 });
  assert.equal(other.daily.length, 30);
  assert.deepEqual(out.summary, other.summary);
  assert.deepEqual(out.rankings, other.rankings);
  assert.deepEqual(mock.calls, []);
});

test("strict argument validation before any file access", () => {
  const { call, calls } = fixture();
  for (const name of ["usage_demo", "usage_summary"]) {
    for (const bad of [null, false, 0, [], "fixture", { path: "fixture" }, { days: 7, url: "fixture" },
      { days: "7" }, { days: 8 }, { days: null }, { days: true }, { days: 0 }, { days: 7.5 },
      JSON.parse('{"__proto__":{"days":7}}'), Object.create({ days: 7 })]) {
      safeFailure(() => call(name, bad));
    }
  }
  safeFailure(() => call("fixture"));
  assert.deepEqual(calls, []);
});

test("read only the file selected at startup and return anonymized aggregates", () => {
  const rows = Array.from({ length: 7 }, (_, i) => line(i, i + 1));
  const mock = fixture([...rows, rows[0], "{", '{"type":"message"}'].join("\n"));
  mock.env.USAGE_FILE = "fixture-other.jsonl";
  const out = mock.call("usage_summary", { days: 7 });
  assert.equal(out.source, "file");
  assert.deepEqual(out.summary, { tokens: 28, events: 7, sessions: 7, projects: 7, models: 1 });
  assert.deepEqual(out.stats, { duplicates: 1, invalid: 1, ignored: 1 });
  assert.equal(JSON.stringify(out).includes("fixture"), false);
  assert.deepEqual(out.rankings.model, [{ name: "其他", tokens: 28 }]);
  for (const dimension of ["session", "project"]) {
    assert.deepEqual(out.rankings[dimension].map(x => x.tokens), [7, 6, 5, 4, 3]);
  }
  assert.deepEqual(mock.calls[0], ["lstat", source]);
  assert.equal(mock.calls[1][1], source);
  assert.ok(mock.calls.filter(c => c[0] === "read").length > 1);
  assert.deepEqual(mock.calls.at(-1), ["close", 9]);
});

test("midnight in Beijing starts a new bucket, older records stay in global totals", () => {
  const rows = [line(1, 20, "2025-04-20T08:00:00Z"), line(2, 3, "2025-05-02T15:59:59Z"), line(3, 4)];
  const out = fixture(rows.join("\n")).call("usage_summary", { days: 7 });
  assert.equal(out.summary.tokens, 27);
  assert.equal(out.rankings.project[0].tokens, 20);
  assert.equal(out.daily.length, 7);
  assert.deepEqual(out.daily[0], { date: "2025-04-27", tokens: 0 });
  assert.deepEqual(out.daily.slice(-2), [{ date: "2025-05-02", tokens: 3 }, { date: "2025-05-03", tokens: 4 }]);
});

test("invalid settings and non-regular or oversized sources never open", () => {
  for (const file of ["", "fixture.jsonl", "../fixture.jsonl", source + ".gz", "https://fixture.test/input.jsonl", "file:///fixture.jsonl", "//fixture/input.jsonl"]) {
    const mock = fixture("", { file });
    safeFailure(() => mock.call("usage_summary"));
    assert.deepEqual(mock.calls, []);
  }
  for (const options of [{ missing: true }, { initial: { size: 32 * 1024 * 1024 + 1 } },
    { initial: { isFile: () => false, isSymbolicLink: () => true } },
    { initial: { isFile: () => false, isDirectory: () => true } }]) {
    const mock = fixture("", options);
    safeFailure(() => mock.call("usage_summary"));
    assert.deepEqual(mock.calls.map(c => c[0]), ["lstat"]);
  }
});

test("changed files, invalid bytes, malformed input and overflowing totals fail safely", () => {
  for (const mock of [fixture(line(1, 2), { opened: { ino: 4 } }), fixture(line(1, 2), { after: { size: 1000 } }),
    fixture(Buffer.from([0xff])), fixture(Buffer.from([0])), fixture("fixture-message"), fixture(""),
    fixture(line(1, Number.MAX_SAFE_INTEGER) + "\n" + line(2, 1))]) {
    safeFailure(() => mock.call("usage_summary"));
    assert.deepEqual(mock.calls.at(-1), ["close", 9]);
  }
});
