"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const read = name => fs.readFileSync(path.join(__dirname, "..", name), "utf8");

// Minimal elements for exercising local import and interaction without a browser dependency.
class Element {
  children = [];
  style = {};
  textContent = "";
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; this.textContent = ""; }
  removeAttribute(name) { delete this[name]; }
  setAttribute(name, value) { this[name] = value; }
  click() { return this.onclick(); }
}

function view() {
  const html = read("index.html");
  const nodes = {};
  for (const [, id] of html.matchAll(/ id="([^"]+)"/g)) {
    assert.ok(!nodes[id]);
    nodes[id] = new Element();
  }
  const document = { getElementById: key => nodes[key], createElement: () => new Element() };
  const sandbox = vm.createContext({ document, TextDecoder });
  for (const [, name] of html.matchAll(/<script defer src="([^"]+)"/g)) {
    vm.runInContext(read(name), sandbox, { filename: name });
  }
  return nodes;
}

test("default sample, time toggles and ranked groups work together", () => {
  const page = view();
  assert.match(page.status.textContent, /模拟数据.*840 笔.*去重 1 条/);
  assert.equal(page.bars.children.length, 14);
  assert.equal(page.hours.children.length, 24);
  assert.equal(page.list.children.length, 10);
  page.more.click();
  assert.equal(page.list.children.length, 16);
  page.dimension.children[1].click();
  assert.equal(page.list.children.length, 4);
  page.period.children[0].click();
  const subtotal = page.denominator.textContent;
  page.days.children[2].click();
  assert.equal(page.bars.children.length, 30);
  assert.equal(page.denominator.textContent, subtotal);
  page.bars.children[0].onfocus();
  assert.equal(page.bars.children[0]["aria-pressed"], "true");
  assert.match(page.day.textContent, /^06-01/);
});

function file(text) {
  const bytes = new TextEncoder().encode(text);
  return { name: "fixture.jsonl", size: bytes.length, arrayBuffer: async () => bytes.buffer };
}

test("import the README example twice, then clear all analysis", async () => {
  const page = view();
  const example = read("README.md").split("```jsonl\n")[1].split("```")[0];
  page.files.files = [file(example), file(example)];
  await page.files.onchange();
  assert.equal(page.total.textContent, "200");
  assert.match(page.status.textContent, /2 笔.*去重 4 条/);
  assert.doesNotMatch(JSON.stringify(page.list), /fixture|s1|p1/);
  page.clear.click();
  assert.ok(page.results.hidden);
  assert.equal(page.total.textContent, "");
  assert.equal(page.total.title, undefined);
  assert.equal(page.list.children.length, 0);
  assert.equal(page.bars.children.length, 0);
  assert.equal(page.files.value, "");
  page.reset.click();
  assert.equal(page.results.hidden, false);
  assert.match(page.status.textContent, /模拟数据/);
});

test("invalid or oversized files do not leak details or leave stale totals", async () => {
  const page = view();
  for (const f of [file("fixture"), { name: "fixture.jsonl", size: 33554433 },
    { ...file(""), arrayBuffer: async () => new Uint8Array([255]).buffer }]) {
    page.files.files = [f];
    await page.files.onchange();
    assert.ok(page.results.hidden);
    assert.ok(page.error.textContent);
    assert.doesNotMatch(page.error.textContent, /fixture/);
    assert.equal(page.total.textContent, "");
  }
});

test("clear while reading discards the pending result", async () => {
  const page = view();
  page.files.files = [file('{"timestamp":100,"total_tokens":20}')];
  const pending = page.files.onchange();
  page.clear.click();
  await pending;
  assert.ok(page.results.hidden);
  assert.equal(page.total.textContent, "");
});
