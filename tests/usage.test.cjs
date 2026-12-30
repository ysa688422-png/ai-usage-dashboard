"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { parse } = require("../usage.js");

const at = n => Date.UTC(2025, 0, 1, 0, 0, n);
const lines = (...rows) => rows.map(r => JSON.stringify(r)).join("\n");
const meta = (id = "sA", cwd = "folder-A") => ({ type: "session_meta", payload: { id, cwd } });
const context = (turn_id, model = "gpt-5.4") => ({ type: "turn_context", payload: { turn_id, model } });
const count = (n, total, last, turn_id) => ({
  type: "event_msg", timestamp: new Date(at(n)).toISOString(),
  payload: { type: "token_count", turn_id, info: {
    total_token_usage: total == null ? null : { total_tokens: total },
    last_token_usage: last == null ? null : { total_tokens: last },
  } },
});
const record = (n, tokens, turn_id, response_id, thread_id = "sA") => ({
  type: "token_usage_record", timestamp: at(n),
  payload: { thread_id, turn_id, response_id, model: "gpt-5.3-codex", usage: { total_tokens: tokens } },
});
const normal = (n, tokens, event_id) => ({
  timestamp: at(n), session: "sA", project: "folder-A", model: "gpt-5.4", total_tokens: tokens, event_id,
});
const amounts = result => result.events.map(x => x.tokens);

test("classic browser script and CommonJS agree", () => {
  const sandbox = {};
  vm.runInNewContext(fs.readFileSync(require.resolve("../usage.js"), "utf8"), sandbox);
  const data = [lines(normal(1, 7))];
  assert.deepEqual(JSON.parse(JSON.stringify(sandbox.Usage.parse(data))), parse(data));
});

test("single counts, optional IDs, seconds, CRLF and reordered overlapping files", () => {
  const a = normal(2, 20, "E1"), b = normal(1, 15);
  const copy = { ...b, timestamp: at(1) / 1000 };
  const result = parse([lines(a, b), "\uFEFF" + lines({ ...a, timestamp: at(3) }, copy, normal(2, 20, "E2")).replaceAll("\n", "\r\n")]);
  assert.deepEqual(amounts(result), [15, 20, 20]);
  assert.equal(result.events[0].ts, at(1));
  assert.deepEqual(result.stats, { duplicates: 2, invalid: 0, ignored: 0 });
});

test("first increment, cumulative changes, repeats, resets and absent counts", () => {
  const result = parse([lines(meta(), count(1, 200, 10), count(2, 225, 5), count(3, 225, 5),
    count(4, 90, 4), count(5, 6), count(6, null, 7), count(7, 17))]);
  assert.deepEqual(amounts(result), [10, 25, 4, 6, 7, 4]);
  assert.equal(result.stats.duplicates, 1);
});

test("overlapping cumulative files, resets and independent sessions", () => {
  const a = lines(meta(), count(1, 100), count(3, 140));
  const b = lines(meta(), count(3, 140), count(4, 0), count(5, 5));
  const result = parse([b, lines(meta("sB"), count(2, 55)), a, a]);
  assert.deepEqual(amounts(result), [100, 55, 40, 5]);
  assert.equal(result.stats.duplicates, 3);
  assert.equal(result.events[3].session, "会话 01");
  assert.equal(result.events[1].session, "会话 02");
  assert.ok(result.events.every(x => x.project === "项目 01"));
});

test("measurements replace estimates for their own turn only and retain the next baseline", () => {
  const source = lines(meta(), context("T1"), count(1, 100), count(2, 110),
    context("T2"), count(4, 122), context("T3"), count(5, 130));
  const actual = lines(meta(), record(1, 65, "T1", "R1"), record(3, 40, "T1", "R2"),
    record(6, 11, "T3", "R3"), record(7, 11, "T3", "R3"));
  const result = parse([source, actual, actual, source]);
  assert.deepEqual(amounts(result), [65, 40, 12, 11]);
  assert.equal(result.events[0].model, "GPT-5.3 Codex");
  assert.equal(result.events[2].model, "GPT-5.4");
});

test("context without turn ID, nested record, and exact matching samples without context", () => {
  const r = record(3, 10);
  const data = lines(meta(), context(), count(1, 30), record(2, 32, "T1", "R1"),
    { type: "event_msg", payload: { type: "task_complete" } },
    count(3, 40), { ...r, type: "event_msg", payload: { ...r.payload, type: "token_usage_record" } });
  assert.deepEqual(amounts(parse([data, data])), [32, 10]);
});

test("drop unknown keys and all source identifiers, even in the model field", () => {
  const data = lines(meta("fixture-id", "/fixture-A/example"), { type: "turn_context",
    payload: { model: "gpt-5.4-fixture", turn_id: "fixture-turn", cwd: "/fixture-B/example" } },
    { type: "response_item", payload: { type: "message", content: "fixture-text" } },
    count(1, 12), { ...normal(2, 4, "fixture-event"), model: "claude-fixture", extra: "fixture" });
  const result = parse([data]);
  assert.equal(JSON.stringify(result).includes("fixture"), false);
  assert.deepEqual(result.events, [
    { ts: at(1), tokens: 12, model: "其他", session: "会话 01", project: "项目 01" },
    { ts: at(2), tokens: 4, model: "Claude", session: "会话 02", project: "项目 02" },
  ]);
});

test("ignore unrelated rows and empty quota snapshots, flag malformed records", () => {
  const result = parse(["{\n\n" + lines(null, normal(1, -1), normal(2, 1.1), normal(3, "4"),
    { ...normal(4, 3), timestamp: "invalid" }, normal(5, 0), { type: "event_msg", payload: { type: "token_count", info: null } },
    { type: "message", total_tokens: 4 }, { type: "token_usage_record", payload: {} }, normal(6, 2))]);
  assert.deepEqual(amounts(result), [2]);
  assert.deepEqual(result.stats, { duplicates: 0, invalid: 7, ignored: 3 });
});

test("blank inputs expose no data", () => {
  assert.deepEqual(parse(["", "\r\n"]), { events: [], stats: { duplicates: 0, invalid: 0, ignored: 0 } });
});

test("exact samples deduplicate when either source lacks a turn ID, but never across explicit turns", () => {
  const estimate = lines(meta(), context("T1"), count(1, 14));
  const noTurn = lines(record(1, 14, undefined, "R1"));
  const otherTurn = lines(record(1, 14, "T2", "R2"));
  assert.deepEqual(amounts(parse([noTurn, estimate])), [14]);
  assert.deepEqual(amounts(parse([otherTurn, estimate])), [14, 14]);
});

test("all date formats stay within the supported calendar", () => {
  const data = ["1960-01-01T00:00:00Z", -1, 8_640_000_000_000_000, "9999-12-31T16:00:00Z",
    "1970-01-01T00:00:00Z", "9999-12-31T15:59:59Z"];
  const result = parse(lines(...data.map(timestamp => ({ timestamp, total_tokens: 1 }))));
  assert.equal(result.events.length, 2);
  assert.equal(result.stats.invalid, 4);
});
