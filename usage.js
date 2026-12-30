/* Local JSONL reader. Source identifiers live only in the current parse call. */
(function (root) {
  "use strict";

  const models = new Map([
    ["gpt-4", "GPT-4"], ["gpt-4o", "GPT-4o"], ["gpt-4o-mini", "GPT-4o mini"],
    ["gpt-4.1", "GPT-4.1"], ["gpt-5", "GPT-5"], ["gpt-5-mini", "GPT-5 mini"],
    ["gpt-5.1", "GPT-5.1"], ["gpt-5.2", "GPT-5.2"], ["gpt-5.3", "GPT-5.3"],
    ["gpt-5.4", "GPT-5.4"], ["gpt-5.4-mini", "GPT-5.4 mini"], ["gpt-5.5", "GPT-5.5"],
    ["gpt-6", "GPT-6"], ["codex", "Codex"], ["gpt-5-codex", "GPT-5 Codex"],
    ["gpt-5.1-codex", "GPT-5.1 Codex"], ["gpt-5.2-codex", "GPT-5.2 Codex"],
    ["gpt-5.3-codex", "GPT-5.3 Codex"], ["o1", "o1"], ["o3", "o3"], ["o4-mini", "o4-mini"],
  ]);
  function modelLabel(value) {
    const name = typeof value === "string" ? value.trim().toLowerCase() : "";
    if (models.has(name)) return models.get(name);
    if (/^claude(?:-|$)/.test(name)) return "Claude";
    if (/^gemini(?:-|$)/.test(name)) return "Gemini";
    if (/^deepseek(?:-|$)/.test(name)) return "DeepSeek";
    return "其他";
  }

  function toMillis(value) {
    let ms;
    if (typeof value === "string") {
      value = value.trim();
      if (/^\d{4}-\d\d-\d\d(?:[Tt ].+)?$/.test(value)) ms = Date.parse(value);
      else if (/^\d+(?:\.\d+)?$/.test(value)) value = Number(value);
      else return NaN;
    }
    if (ms === undefined && Number.isFinite(value)) {
      ms = value < 1e11 ? Math.round(value * 1000) : value;
    }
    const end = Date.UTC(10000, 0, 1) - 8 * 3600000;
    return Number.isSafeInteger(ms) && ms >= 0 && ms < end ? ms : NaN;
  }

  function labels(prefix) {
    const table = new Map();
    return key => {
      if (!table.has(key)) table.set(key, prefix + " " + String(table.size + 1).padStart(2, "0"));
      return table.get(key);
    };
  }

  function parse(texts) {
    const stats = { duplicates: 0, invalid: 0, ignored: 0 };
    const refs = new Map();
    function ref(value) {
      if (typeof value !== "string" && !Number.isSafeInteger(value)) return 0;
      const key = String(value).trim();
      if (!key) return 0;
      if (!refs.has(key)) refs.set(key, refs.size + 1);
      return refs.get(key);
    }

    const rows = [];
    for (const text of Array.isArray(texts) ? texts : [texts]) {
      if (typeof text !== "string") { stats.invalid++; continue; }
      // Context must never carry across unrelated files.
      let scope = { id: 0 }, project = 0, model = "其他", turn = null;
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        let row;
        try { row = JSON.parse(line.trim()); } catch { stats.invalid++; continue; }
        if (!row || typeof row !== "object" || Array.isArray(row)) { stats.invalid++; continue; }

        const p = row.payload || {};
        const kind = row.type === "event_msg" ? p.type : row.type;
        if (kind === "session_meta") {
          scope = { id: ref(p.id ?? p.thread_id) };
          project = ref(p.cwd);
          model = "其他";
          turn = null;
        } else if (kind === "turn_context" || kind === "task_started" || kind === "turn_started") {
          turn = { id: ref(p.turn_id) };
          project = ref(p.cwd) || project;
          if (p.model != null) model = modelLabel(p.model);
        } else if (kind === "task_complete" || kind === "turn_aborted") {
          turn = null;
        }

        const recorded = kind === "token_usage_record";
        const counted = kind === "token_count";
        const simple = !row.type && Object.hasOwn(row, "total_tokens");
        if ((!recorded && !counted && !simple) || (counted && p.info == null)) {
          stats.ignored++;
          continue;
        }
        const ts = toMillis(row.timestamp ?? p.timestamp);
        const total = counted ? p.info.total_token_usage?.total_tokens : null;
        const last = counted ? p.info.last_token_usage?.total_tokens :
          recorded ? p.usage?.total_tokens : row.total_tokens;
        const valid = n => Number.isSafeInteger(n) && n >= 0;
        if (!Number.isFinite(ts) || (total == null && last == null) ||
            (total != null && !valid(total)) || (last != null && !valid(last))) {
          stats.invalid++;
          continue;
        }
        if (total == null && last === 0) { stats.ignored++; continue; }

        if (simple) {
          rows.push({ ts, last, project: ref(row.project), model: modelLabel(row.model),
            scope: { id: ref(row.session) }, kind: "simple", id: ref(row.event_id) });
          continue;
        }

        const thread = ref(p.thread_id);
        if (!scope.id && thread) scope.id = thread;
        const turnId = ref(p.turn_id);
        if (turn && !turn.id && turnId) turn.id = turnId;
        rows.push({ ts, last, total, kind, id: ref(p.response_id ?? p.event_id),
          scope: thread && thread !== scope.id ? { id: thread } : scope,
          turn: turnId ? { id: turnId } : turn, project: ref(p.cwd) || project,
          model: p.model == null ? model : modelLabel(p.model) });
      }
    }
    refs.clear();

    // Process cumulative reports in time order, even when files overlap or arrive reversed.
    rows.sort((a, b) => a.ts - b.ts);
    const seen = new Set(), counters = new Map(), candidates = [];
    const measuredTurns = new Set(), measuredSamples = new Set(), unscopedSamples = new Set();
    for (const row of rows) {
      const { kind, ts, total, last, id, project, model } = row;
      const session = row.scope.id;
      const turn = row.turn?.id ? session + "/" + row.turn.id : row.turn;
      const key = id ? [kind, session, id] :
        [kind, session, 0, ts, total, last, row.turn?.id || 0, ...(kind === "simple" ? [project, model] : [])];
      const signature = JSON.stringify(key);
      if (seen.has(signature)) { stats.duplicates++; continue; }
      seen.add(signature);

      let tokens = last;
      if (kind === "token_count") {
        const previous = counters.get(session);
        if (total != null) {
          // A truncated log or a reset may start mid-session. Prefer the latest known increment.
          tokens = previous == null || total < previous ? (last || total) : total - previous;
          counters.set(session, total);
          if (!tokens && previous === total) { stats.duplicates++; continue; }
        } else if (previous != null) {
          counters.set(session, previous + last);
        }
      }
      if (!tokens) { stats.ignored++; continue; }
      const sample = [session, ts, tokens].join("/");
      if (kind === "token_usage_record") {
        if (turn) measuredTurns.add(turn);
        measuredSamples.add(sample);
        if (!row.turn?.id) unscopedSamples.add(sample);
      }
      candidates.push({ kind, ts, tokens, project, model, session, turn, sample });
    }

    // Update all counters before suppressing turn-level estimates. The next delta
    // still needs the prior cumulative total, even if that row is not displayed.
    const events = [], sessionName = labels("会话"), projectName = labels("项目");
    for (const { kind, ts, tokens, model, project, session, turn, sample } of candidates) {
      // Without a shared turn ID, require an exact session, timestamp and token match.
      // Equal counts from two different explicit turns must remain separate.
      const sameSample = typeof turn === "string" ? unscopedSamples.has(sample) : measuredSamples.has(sample);
      if (kind === "token_count" && (measuredTurns.has(turn) || sameSample)) {
        stats.duplicates++;
        continue;
      }
      events.push({ ts, tokens, model, project: projectName(project), session: sessionName(session) });
    }
    return { events, stats };
  }

  const api = Object.freeze({ parse });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Usage = api;
})(globalThis);
