/* UTC+8 buckets. All time ranges end at the last event in the import. */
(function (root) {
  "use strict";

  const HOUR = 3600000, DAY = HOUR * 24, OFFSET = 8 * HOUR;
  const day = ts => Math.floor((ts + OFFSET) / DAY);
  const clock = ts => new Date(ts + OFFSET).toISOString().slice(0, 16).replace("T", " ");

  function summarize(events, days = 14, period = 0, dimension = "session") {
    if (![7, 14, 30].includes(days) || ![0, 7, 30].includes(period) ||
        !["session", "project", "model"].includes(dimension)) {
      throw new RangeError("不支持的统计选项");
    }
    const latest = events.reduce((max, e) => Math.max(max, e.ts), 0);
    const first = day(latest) - days + 1;
    const series = Array.from({ length: days }, (_, i) => ({
      date: clock((i + first) * DAY - OFFSET).slice(0, 10), parts: [0, 0, 0], sum: 0,
    }));
    const hours = Array(24).fill(0);
    const groups = new Map();
    const sessions = new Set(), projects = new Set(), models = new Set();
    let total = 0, rankedTotal = 0;
    for (const e of events) {
      if (!Number.isSafeInteger(e.tokens) || e.tokens < 1 ||
          !Number.isSafeInteger(total + e.tokens)) throw new RangeError("用量超出计算范围");
      total += e.tokens;
      sessions.add(e.session);
      projects.add(e.project);
      models.add(e.model);
      const bucket = series[day(e.ts) - first];
      if (bucket) {
        const hour = Math.floor((e.ts + OFFSET) / HOUR) % 24;
        bucket.sum += e.tokens;
        bucket.parts[Math.floor(hour / 8)] += e.tokens;
        hours[hour] += e.tokens;
      }
      if (!period || latest - e.ts < period * DAY) {
        const name = e[dimension];
        groups.set(name, (groups.get(name) || 0) + e.tokens);
        rankedTotal += e.tokens;
      }
    }
    const ranking = Array.from(groups, ([name, tokens]) =>
      ({ name, tokens, share: tokens / rankedTotal })).sort((a, b) => b.tokens - a.tokens);
    return { total, latest, sessions: sessions.size, projects: projects.size,
      models: models.size, series, hours, ranking, rankedTotal };
  }

  function sample() {
    const rows = [], models = ["gpt-4o", "gpt-5", "claude", "gemini"];
    // Deterministic synthetic events. Deliberately repeat one to show deduplication.
    const start = Date.UTC(2025, 5, 1) - 5 * DAY - OFFSET;
    for (let d = 0; d < 35; d++) {
      for (let h = 0; h < 24; h++) {
        const slot = (5 * d + h * 7) % 16;
        const volume = 1 + ((d * 13 + h * 7 + h * d) % 17);
        const weight = (h < 7 ? 1 : h < 16 ? 4 : 3) * (1 + (d * 5) % 8);
        rows.push(JSON.stringify({
          timestamp: new Date(start + d * DAY + h * HOUR).toISOString(),
          session: "thread-" + slot, project: "group-" + (slot % 4),
          model: models[(d + 2 * h) % models.length], total_tokens: 35 * weight * volume,
          event_id: "demo-" + d + "-" + h,
        }));
      }
    }
    rows.push(rows[0]);
    return rows.join("\n") + "\n";
  }

  const api = Object.freeze({ summarize, sample, clock });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.UsageStats = api;
})(globalThis);
