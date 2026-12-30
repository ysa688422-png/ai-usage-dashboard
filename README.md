# AI 用量看板

在本机分析指定用量日志，返回去重后的 Token 统计、趋势和匿名排行。可以直接打开离线看板，也可以在 AI 客户端里提问。

**[下载通用 ZIP](https://github.com/ysa688422-png/ai-usage-dashboard/releases/latest/download/ai-usage-dashboard.zip)**　·　**[下载 Claude Desktop 扩展包](https://github.com/ysa688422-png/ai-usage-dashboard/releases/latest/download/ai-usage-dashboard.mcpb)**　·　[版本与校验值](https://github.com/ysa688422-png/ai-usage-dashboard/releases/latest)

| 想怎么用 | 第一步 |
| --- | --- |
| Codex、Claude Code、Cursor 等本地 MCP 客户端 | 解压通用 ZIP，双击 `start.html`，选择客户端并复制配置 |
| 支持安装本地扩展的 Claude Desktop | 在扩展管理中导入 `.mcpb` 文件。初次使用可以不选本地文件 |
| 只想查看图表 | 解压通用 ZIP 后双击 `index.html`，不需要接入 AI |

![内置虚构数据的用量趋势和时段分布](docs/dashboard.png)

## 连接 AI 客户端

在支持本机 MCP 标准输入输出的客户端里添加 `node`，参数是 `mcp/server.cjs` 的绝对路径。需要 Node.js 20 或更新版本，无需 npm 依赖。可以先让 AI 调用 `usage_demo` 试用虚构示例。

[安装指南](docs/安装指南.md) · [隐私说明](docs/隐私说明.md)

| 工具 | 用法 |
| --- | --- |
| `usage_demo` | 用 35 天虚构数据试用，含 1 条重复记录。去重后为 840 笔，共 3,327,380 Token |
| `usage_summary` | 汇总使用者在启动时指定的 `USAGE_FILE`，只返回统计、趋势和匿名排行 |

`days` 可选 7、14、30。这个参数只控制每日趋势，摘要和前五名排行覆盖所有有效记录。本地 MCP 工具不主动联网。AI 客户端可能把结果转发给模型，请先用演示数据。

<details>
<summary>查看安装向导截图</summary>

![使用示例路径的安装向导](docs/connect.png)

</details>

## 离线看板

查看每天用了多少 Token、用量集中在哪些时段，以及哪些会话、项目和模型用量最高。双击 `index.html` 即可离线使用，无需安装依赖或启动服务器。

## 先试用，再导入

1. 下载并解压完整仓库，双击 `index.html`。首次打开会显示 35 天模拟数据，可以下载示例文件查看格式。
2. 点击 **选择用量文件**，一次选择一个或多个未压缩的 UTF-8 `.jsonl` 文件，合计不超过 32 MiB。每次导入都会替换当前分析。要合并多份日志，请同时选中它们。
3. 点击 **清除数据** 清空本次分析，或点击 **恢复示例** 重新查看模拟数据。

看板只处理你主动选择的文件，不扫描磁盘目录。分析在浏览器内存中完成，不上传文件，不改写原始日志。会话和项目只显示本次分析的匿名编号，无法据此跨次比对。原始日志可能包含私密内容，请勿将它们提交到公开仓库。

## 自己写一份示例

将下面三行复制到纯文本文件，保存为 UTF-8 编码的 `demo.jsonl`。每行一个独立的 JSON 对象，行尾不加逗号，外层不加方括号。

```jsonl
{"timestamp":"2025-01-01T09:00:00+08:00","session":"s1","project":"p1","model":"gpt-4o","total_tokens":120,"event_id":"e1"}
{"timestamp":"2025-01-01T09:00:00+08:00","session":"s1","project":"p1","model":"gpt-4o","total_tokens":120,"event_id":"e1"}
{"timestamp":"2025-01-02T14:00:00+08:00","session":"s2","project":"p1","model":"gpt-4o","total_tokens":80,"event_id":"e2"}
```

这里的 `total_tokens` 填单次用量。前两行是同一笔记录，导入后应计入 **2 笔，共 200 Token**。建议每笔提供唯一的 `event_id`，并在时间中写明时区。

## 读懂图表

所有时间范围以最后一条有效记录为准。导入旧日志时，看板会定位到这批数据的末尾。

| 视图 | 统计方式 |
| --- | --- |
| 每日用量 | 按北京时间自然日汇总，可选 7、14 或 30 天 |
| 24 小时时段分布 | 将所选趋势范围内每天同一小时的用量相加，例如 9 点这一栏汇总每天 09:00 至 09:59 的记录 |
| 排行 | 按会话、项目或模型分组，可独立选择滚动近 7 天、近 30 天或全部历史 |

## 日志兼容与去重

- **自定义记录**按同一会话内的 `event_id` 去重。缺少该字段时，以时间、会话、项目、模型标签和用量匹配。完全相同的两笔独立请求可能被合并。
- **Codex 日志**从 `session_meta` 和 `turn_context` 读取上下文，对 `event_msg` 中的 `token_count` 按会话计算累计差值。首次出现或累计值回落时，优先取最近一次用量，缺失时取当前累计值。截断日志可能导致首笔偏大。
- **逐次用量记录**读取 `token_usage_record` 的 `payload.usage.total_tokens`。同一回合同时有逐次记录和累计记录时，优先计入逐次记录。无法关联回合时，只能按会话、时间和用量精确匹配，仍可能重复或漏计。

未知模型归入“其他”。看板统计的是导入日志中的 Token 数量，无法据此确定实际账单或账户剩余额度。

## 测试与打包 MCP 工具

```sh
node --test tests/*.test.cjs
python3 scripts/package.py
```

打包需要 Python 3.10 或更高版本。脚本只打包文件清单里指定的源码和说明，在 `dist/` 生成通用 ZIP、本地 MCPB 扩展包和 SHA-256 校验文件。
