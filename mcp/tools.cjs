"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { parse } = require("../usage.js");
const { sample, summarize } = require("../stats.js");

// Only the process owner chooses a file. Tool calls cannot change this setting.
const configuredFile = process.env.USAGE_FILE;
const limit = 32 * 1024 * 1024;
const ranges = [7, 14, 30];
const tools = [
  { name: "usage_demo", description: "查看内置模拟数据的用量摘要、每日趋势和匿名排行，无需文件。" },
  { name: "usage_summary", description: "读取启动时指定的本地用量文件，仅返回汇总和匿名排行。工具不接受文件名或网址。" },
].map(tool => ({
  ...tool,
  inputSchema: {
    type: "object",
    properties: {
      days: { type: "integer", enum: [...ranges], default: 14,
        description: "趋势天数，从最后一条有效记录所在的北京时间自然日向前计算，包含当天。" },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}));

function readUsage() {
  if (!configuredFile) throw new Error("尚未配置用量文件。请在启动前设置 USAGE_FILE，或使用模拟数据。");
  const file = configuredFile;
  const nonLocal = /^[\\/]{2}/.test(file) ||
    (/^[a-z][a-z0-9+.-]*:/i.test(file) && !(process.platform === "win32" && /^[a-z]:[\\/]/i.test(file)));
  if (nonLocal || !path.isAbsolute(file) || path.extname(file).toLowerCase() !== ".jsonl") {
    throw new Error("请使用本地未压缩的 .jsonl 文件的绝对路径。");
  }
  try {
    const initial = fs.lstatSync(file);
    if (!initial.isFile() || initial.size > limit) throw new Error();
    const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
    const fd = fs.openSync(file, O_RDONLY | (O_NOFOLLOW || 0) | (O_NONBLOCK || 0));
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.dev !== initial.dev || stat.ino !== initial.ino ||
          stat.size !== initial.size || stat.size > limit) throw new Error();

      // Bound the actual read, including when a producer appends while we read.
      const bytes = Buffer.alloc(stat.size);
      for (let offset = 0; offset < stat.size;) {
        const n = fs.readSync(fd, bytes, offset, stat.size - offset, offset);
        if (!n) throw new Error();
        offset += n;
      }
      const after = fs.fstatSync(fd);
      if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || bytes.includes(0)) throw new Error();
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // Native filesystem and decoder errors can contain local paths.
    throw new Error("无法读取用量文件。请确认文件可读、未被修改且为 UTF-8 普通文件，不能是符号链接，大小不超过 32 MiB。");
  }
}

function call(name, args = {}) {
  if (name !== "usage_demo" && name !== "usage_summary") throw new Error("未知的用量工具。");
  if (!args || typeof args !== "object" || Array.isArray(args) ||
      ![null, Object.prototype].includes(Object.getPrototypeOf(args)) ||
      Reflect.ownKeys(args).some(key => key !== "days")) {
    throw new Error("只接受可选参数 days。");
  }
  const days = Object.hasOwn(args, "days") ? Object.getOwnPropertyDescriptor(args, "days").value : 14;
  if (!ranges.includes(days)) throw new Error("趋势天数仅支持 7、14 或 30。");

  const demo = name === "usage_demo";
  const text = demo ? sample() : readUsage();
  try {
    const { events, stats } = parse([text]);
    if (!events.length) throw new Error();
    const all = summarize(events, days, 0, "model");
    const top = report => report.ranking.slice(0, 5).map(({ name, tokens }) => ({ name, tokens }));
    return {
      source: demo ? "demo" : "file",
      days,
      scope: "摘要和各类前五名统计全部去重记录。每日用量按北京时间自然日汇总，截止到最后一条有效记录当天。用量不代表账单或剩余额度。",
      summary: { tokens: all.total, events: events.length, sessions: all.sessions, projects: all.projects, models: all.models },
      stats,
      daily: all.series.map(({ date, sum }) => ({ date, tokens: sum })),
      rankings: {
        model: top(all),
        project: top(summarize(events, days, 0, "project")),
        session: top(summarize(events, days, 0, "session")),
      },
    };
  } catch {
    throw new Error("无法生成用量摘要。请检查文件中是否有有效记录，以及时间和用量是否在可计算范围内。");
  }
}

module.exports = { tools, call };
