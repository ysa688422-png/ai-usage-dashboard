"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { summarize, sample, clock } = require("../stats.js");
const { parse } = require("../usage.js");

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const midnight = Date.parse("2025-01-01T00:00:00+08:00");
const row = (ts, tokens, session = "A", project = "P", model = "M") =>
  ({ ts, tokens, session, project, model });
const sum = values => values.reduce((total, n) => total + n, 0);

test("UTC+8 midnight splits adjacent milliseconds across years, independent of input order", () => {
  assert.equal(clock(midnight - 1), "2024-12-31 23:59");
  assert.equal(clock(midnight), "2025-01-01 00:00");
  const result = summarize([row(midnight, 7), row(midnight - 1, 3)]);
  assert.equal(result.latest, midnight);
  assert.equal(result.series.length, 14);
  assert.deepEqual(result.series.slice(-2), [
    { date: "2024-12-31", parts: [0, 0, 3], sum: 3 },
    { date: "2025-01-01", parts: [7, 0, 0], sum: 7 },
  ]);
  assert.equal(result.hours[23], 3);
  assert.equal(result.hours[0], 7);
});

test("hourly buckets combine days and split exactly at 08:00 and 16:00", () => {
  const rows = Array.from({ length: 24 }, (_, h) => row(midnight + h * HOUR, h + 1));
  rows.push(row(midnight + DAY + 10 * HOUR - 1, 40));
  const result = summarize(rows, 7);
  assert.deepEqual(result.series.at(-2).parts, [36, 100, 164]);
  assert.deepEqual(result.series.at(-1).parts, [0, 40, 0]);
  assert.deepEqual(result.hours, Array.from({ length: 24 }, (_, h) => h === 9 ? 50 : h + 1));
  assert.equal(sum(result.hours), 340);
  assert.equal(sum(result.series.map(d => d.sum)), 340);
});

for (const days of [7, 30]) {
  test(days + " calendar days use midnight; the rolling ranking excludes the exact cutoff", () => {
    const latest = midnight + 12 * HOUR;
    const cutoff = latest - days * DAY;
    const first = midnight - (days - 1) * DAY;
    const rows = [
      row(latest, 40, "A"), row(first, 20, "A"), row(first - 1, 15, "B"),
      row(cutoff + 1, 5, "B"), row(cutoff, 100, "C"), row(cutoff - 1, 120, "D"),
    ];
    const result = summarize(rows, days, days);
    assert.equal(result.series.length, days);
    assert.equal(result.series[0].sum, 20);
    assert.equal(result.series.at(-1).sum, 40);
    assert.ok(result.series.slice(1, -1).every(d => d.sum === 0));
    assert.equal(sum(result.hours), 60);
    assert.equal(result.total, 300);
    assert.equal(result.sessions, 4);
    assert.equal(result.rankedTotal, 80);
    assert.deepEqual(result.ranking, [
      { name: "A", tokens: 60, share: 0.75 },
      { name: "B", tokens: 20, share: 0.25 },
    ]);
  });
}

test("independent filters and grouping keep the full-history counters intact", () => {
  const rows = [
    row(midnight - 32 * DAY, 40, "A", "Z", "M"),
    row(midnight - 10 * DAY, 30, "B", "X", "N"),
    row(midnight, 10, "A", "X", "M"),
  ];
  const project = summarize(rows, 7, 30, "project");
  assert.equal(sum(project.hours), 10);
  assert.deepEqual(project.ranking, [{ name: "X", tokens: 40, share: 1 }]);
  assert.deepEqual([project.sessions, project.projects, project.models], [2, 2, 2]);
  const all = summarize(rows, 7, 0, "model");
  assert.equal(all.rankedTotal, all.total);
  assert.deepEqual(all.ranking, [
    { name: "M", tokens: 50, share: 50 / 80 },
    { name: "N", tokens: 30, share: 30 / 80 },
  ]);
});

test("downloadable JSONL covers 35 complete days; repeated imports do not inflate usage", () => {
  const file = sample();
  assert.equal(sample(), file);
  const lines = file.trimEnd().split("\n");
  assert.equal(lines.length, 35 * 24 + 1);
  const { events, stats } = parse(file);
  assert.deepEqual(stats, { duplicates: 1, ignored: 0, invalid: 0 });
  assert.equal(events.length, 35 * 24);
  assert.equal(clock(events[0].ts).slice(-5), "00:00");
  assert.equal(clock(events.at(-1).ts).slice(-5), "23:00");
  assert.equal(new Set(events.map(e => clock(e.ts).slice(0, 10))).size, 35);
  assert.ok(events.every((e, i) => e.ts === events[0].ts + i * HOUR));
  const expected = sum([...new Set(lines)].map(line => JSON.parse(line).total_tokens));
  const report = summarize(events, 30);
  assert.equal(report.total, expected);
  assert.equal(sum(report.series.map(d => d.sum)), sum(events.slice(-30 * 24).map(e => e.tokens)));
  const twice = parse([file, file]);
  assert.equal(twice.stats.duplicates, lines.length + 1);
  assert.deepEqual(twice.events, events);
});

test("empty input has no ranking and no nonzero buckets", () => {
  const result = summarize([], 7, 30);
  assert.deepEqual(result.ranking, []);
  assert.equal(result.total, 0);
  assert.equal(result.rankedTotal, 0);
  assert.equal(sum(result.hours), 0);
  assert.ok(result.series.every(d => d.sum === 0));
});

test("invalid options, nonpositive counts and unsafe totals are rejected", () => {
  for (const args of [[1], [7, 14], [14, 0, "unknown"]]) {
    assert.throws(() => summarize([], ...args), RangeError);
  }
  for (const tokens of [0, -1, 0.5, NaN, Infinity]) {
    assert.throws(() => summarize([row(midnight, tokens)]), RangeError);
  }
  assert.throws(() => summarize([row(midnight, Number.MAX_SAFE_INTEGER), row(midnight, 1)]), RangeError);
});
