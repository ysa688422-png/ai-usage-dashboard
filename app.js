(function () {
  "use strict";

  const { summarize, sample, clock } = UsageStats;
  const $ = id => document.getElementById(id);
  const exact = n => n.toLocaleString("zh-CN");
  const compact = n => n >= 1e8 ? +(n / 1e8).toFixed(2) + " 亿" :
    n >= 1e4 ? +(n / 1e4).toFixed(2) + " 万" : exact(n);
  const colors = ["#4485dc", "#35b79c", "#ad95ed"];
  const periods = ["00–08", "08–16", "16–24"];
  const choices = {
    days: [[7, "7 天"], [14, "14 天"], [30, "30 天"]],
    period: [[7, "近 7 天"], [30, "近 30 天"], [0, "全部历史"]],
    dimension: [["session", "按会话"], ["project", "按项目"], ["model", "按模型"]],
  };
  const state = { days: 14, period: 0, dimension: "session" };
  let events = [], summary, visible = 10, revision = 0;

  function element(tag, text = "") {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  }

  for (const [key, pairs] of Object.entries(choices)) {
    for (const [value, label] of pairs) {
      const button = element("button", label);
      button.onclick = () => {
        state[key] = value;
        if (key !== "days") visible = 10;
        refresh();
      };
      $(key).append(button);
    }
  }

  function selectDay(i) {
    const bucket = summary.series[i];
    for (const [index, bar] of Array.from($("bars").children).entries()) {
      bar.setAttribute("aria-pressed", String(i === index));
    }
    $("day").textContent = bucket.date.slice(5) + " · " + exact(bucket.sum) + " Token";
    $("legend").replaceChildren(...periods.map((label, j) => {
      const dot = element("i");
      dot.style.backgroundColor = colors[j];
      const item = element("span");
      item.append(dot, label + "  " + compact(bucket.parts[j]));
      item.title = exact(bucket.parts[j]) + " Token";
      return item;
    }));
  }

  function interactive(label, callback) {
    const button = element("button");
    button.setAttribute("aria-label", label);
    button.title = label;
    button.onmouseenter = button.onfocus = button.onclick = callback;
    return button;
  }

  function renderTrend() {
    const { series, hours } = summary;
    const peak = Math.max(...series.map(b => b.sum));
    $("axis").replaceChildren(...[peak, peak / 2, 0].map(n => element("span", compact(n))));
    $("from").textContent = series[0].date.slice(5);
    $("to").textContent = series.at(-1).date.slice(5);
    $("bars").replaceChildren(...series.map((bucket, i) => {
      const bar = interactive(bucket.date + " · " + exact(bucket.sum) + " Token", () => selectDay(i));
      bucket.parts.forEach((value, j) => {
        const block = element("span");
        block.style.height = (100 * value / peak) + "%";
        block.style.backgroundColor = colors[j];
        bar.append(block);
      });
      return bar;
    }));
    selectDay(series.length - 1);

    const maximum = Math.max(...hours);
    $("hours").replaceChildren(...hours.map((n, h) => {
      const label = String(h).padStart(2, "0");
      const info = state.days + " 天内 · " + label + ":00–" + label + ":59 · " + exact(n) + " Token";
      const cell = interactive(info, () => { $("hour").textContent = info; });
      cell.textContent = label;
      cell.style.backgroundColor = "rgba(40,172,130," + (0.06 + 0.74 * n / maximum) + ")";
      return cell;
    }));
    $("hours").children[hours.indexOf(maximum)].onclick();
  }

  function renderRanking() {
    const { ranking, rankedTotal } = summary;
    const palette = ["#219669", "#3989e8", "#9d70de", "#db862e", "#8895a5"];
    $("denominator").textContent = "合计 " + exact(rankedTotal) + " Token";
    $("list").replaceChildren(...ranking.slice(0, visible).map(({ name, tokens, share }, i) => {
      const item = element("li");
      const track = element("div"), bar = element("i");
      bar.style.backgroundColor = palette[i % palette.length];
      bar.style.width = share * 100 + "%";
      track.append(bar);
      const amount = element("span", compact(tokens));
      amount.title = exact(tokens) + " Token";
      const percent = share < 0.0005 ? "<0.1%" : (share * 100).toFixed(1) + "%";
      item.append(element("span", i + 1), element("b", name), track, amount, element("span", percent));
      return item;
    }));
    $("more").hidden = ranking.length <= 10;
    $("more").textContent = visible >= ranking.length ? "收起" : "查看更多";
  }

  function refresh() {
    summary = summarize(events, state.days, state.period, state.dimension);
    for (const [key, items] of Object.entries(choices)) {
      items.forEach(([value], i) => {
        $(key).children[i].setAttribute("aria-pressed", String(value === state[key]));
      });
    }
    for (const id of ["total", "sessions", "projects", "models"]) {
      $(id).textContent = compact(summary[id]);
      $(id).title = exact(summary[id]);
    }
    renderTrend();
    renderRanking();
  }

  function clear() {
    revision++;
    events = [];
    summary = null;
    visible = 10;
    $("files").value = "";
    $("results").hidden = true;
    for (const id of ["total", "projects", "sessions", "models", "legend", "axis", "bars",
      "hours", "day", "hour", "from", "to", "list", "denominator", "error"]) {
      $(id).replaceChildren();
      $(id).removeAttribute("title");
    }
    $("status").textContent = "当前没有数据。请选择用量文件，或恢复示例。";
  }

  function load(texts, source) {
    const parsed = Usage.parse(texts);
    if (!parsed.events.length) {
      $("error").textContent = "没有可统计的用量记录。请核对 JSONL 格式、时间和单次用量。";
      return;
    }
    events = parsed.events;
    refresh();
    const { duplicates, invalid, ignored } = parsed.stats;
    $("status").textContent = source + " · 北京时间截至 " + clock(summary.latest) +
      " · 计入 " + exact(events.length) + " 笔 · 去重 " + exact(duplicates) +
      " 条 · 无效 " + exact(invalid) + " 条 · 跳过 " + exact(ignored) + " 条";
    $("results").hidden = false;
  }

  $("choose").onclick = () => $("files").click();
  $("files").onchange = async () => {
    const files = Array.from($("files").files);
    if (!files.length) return;
    clear();
    if (files.some(f => !/\.jsonl$/i.test(f.name)) ||
        files.reduce((n, f) => n + f.size, 0) > 32 * 1024 * 1024) {
      $("error").textContent = "请选择未压缩的 .jsonl 文件，合计不超过 32 MiB。";
      return;
    }
    const current = revision;
    $("status").textContent = "正在本机读取…";
    try {
      const texts = [];
      const decoder = new TextDecoder("utf-8", { fatal: true });
      for (const file of files) {
        const data = await file.arrayBuffer();
        if (current !== revision) return;
        texts.push(decoder.decode(data));
      }
      $("status").textContent = "当前没有数据。";
      load(texts, "本机文件");
    } catch {
      if (current !== revision) return;
      clear();
      $("error").textContent = "无法读取或统计，请检查文件权限、UTF-8 编码、时间和数量范围。";
    }
  };
  $("more").onclick = () => {
    visible = visible >= summary.ranking.length ? 10 : visible + 10;
    renderRanking();
  };
  $("clear").onclick = clear;
  $("reset").onclick = () => {
    clear();
    load([sample()], "模拟数据");
  };
  $("download").onclick = () => {
    const url = URL.createObjectURL(new Blob([sample()], { type: "application/x-ndjson" }));
    const link = element("a");
    link.download = "example.jsonl";
    link.href = url;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  $("reset").onclick();
})();
