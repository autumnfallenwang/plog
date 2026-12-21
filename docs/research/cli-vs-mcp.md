# CLI vs MCP vs Skills vs Code Execution for agent log tooling — guidance & evidence

Researched 2026-12-21. One source URL per claim. ⚠ = uncertain, secondary source, or not confirmed in primary docs.
Scope: how to give coding agents (Claude Code, Codex CLI, Cursor…) a data-heavy domain toolset such as log search/analysis.

---

## 1. Anthropic guidance (primary)

### 1a. "Writing effective tools for AI agents" (2025-09-11)
Source: https://www.anthropic.com/engineering/writing-tools-for-agents
- **Cap responses by default**; Claude Code limits tool responses to 25,000 tokens.
- Build in **pagination, range selection, filtering and/or truncation** with sensible defaults.
- When truncating, **tell the agent how to narrow** (e.g. "many small targeted searches instead of one broad search").
- **Consolidate**: prefer `search_logs` (returns relevant lines + context) over `read_logs`; prefer one `get_customer_context` over several `get_customer_*`. Don't just wrap API endpoints 1:1.
- **`response_format` enum (`concise` | `detailed`)**: Slack example 206 tokens detailed vs 72 concise (~⅓). Detailed must still carry the IDs needed for follow-up calls.
- **Return meaningful context, not low-level IDs** (`name` not `uuid`); resolving UUIDs to names/0-indexed ids reduced hallucination.
- **Namespacing**: common prefixes (`asana_search`, `jira_search`); prefix vs suffix effects vary by model — test it.
- **Actionable errors** (specific fix + example input), not tracebacks/opaque codes.
- **Eval method**: realistic multi-call tasks with verifiable outcomes; track accuracy, runtime, #tool calls, tokens, errors; redundant calls = sign pagination/limits need work; hold-out set.

### 1b. "Effective context engineering for AI agents" (2025-09-29)
Source: https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
- **Just-in-time retrieval**: keep lightweight identifiers (file paths, stored queries, links) and load data at runtime; Claude Code analyses large data with `head`/`tail` "without ever loading the full data objects into context".
- Tool-result clearing = safest light-touch compaction. Subagents return condensed 1,000–2,000-token summaries.

### 1c. "Equipping agents for the real world with Agent Skills" (2025-10-16; open standard 2025-12-18)
Source: https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills
- Skill = folder with `SKILL.md` (YAML `name` + `description`) + optional scripts/reference files.
- **Progressive disclosure**: L1 name+description in system prompt; L2 full SKILL.md when relevant; L3 bundled files only when needed.
- **Scripts beat token generation** for deterministic work ("sorting a list via tokens is far more expensive than running a sorting algorithm"); Claude can run a bundled script without loading its source.
- Security: install only from trusted sources; audit scripts and network instructions.
- Codex also supports SKILL.md skills (name/description/path loaded first; `.agents/skills` repo path; `$`/`/skills` to invoke): https://developers.openai.com/codex/skills

### 1d. "Code execution with MCP" (2025-11-04)
Source: https://www.anthropic.com/engineering/code-execution-with-mcp
- Two costs of direct tool calling: **all tool definitions upfront** and **every intermediate result passes through the model**.
- Present MCP servers **as code APIs on a filesystem**; agent loads only needed definitions; **filter/aggregate/join in code** (10,000-row sheet → 5 rows shown). Example: **150,000 → 2,000 tokens (−98.7%)**.
- Privacy: intermediate data stays in the sandbox; client can tokenize PII before model sees it.
- Save working code as reusable functions + SKILL.md.
- Caveat: needs secure sandbox, limits, monitoring — real operational cost.

### 1e. "Introducing advanced tool use" (2025-11-24)
Source: https://www.anthropic.com/engineering/advanced-tool-use
- **Tool Search Tool** (`defer_loading`): ~77K → ~8.7K upfront tokens (−85%); MCP-eval accuracy Opus 4 49%→74%, Opus 4.5 79.5%→88.1%. Worth it when defs >10K tokens or 10+ tools.
- **Programmatic Tool Calling**: ~200KB raw data → ~1KB result; avg tokens 43,588→27,297 (−37%); best for large datasets, ≥3 dependent calls, filtering.
- **Tool Use Examples** (`input_examples`): complex-param accuracy 72%→90% (internal).

### 1f. Claude Code docs (current, v2.1.3xx)
- **Best practices: "If that system has a CLI, that's usually the easiest way in… For a CLI it hasn't seen before, pointing it at `--help` is enough. For systems without a CLI, there's MCP."** https://code.claude.com/docs/en/best-practices
- Put team procedures/runbooks in **skills** (lighter than CLAUDE.md). Same page.
- Features overview: MCP = connection + auth; skill = how to use it well; **Skill + MCP** is the recommended combo; MCP context cost "low until a tool is used" with tool search. https://code.claude.com/docs/en/features-overview
- **MCP output limits** (https://code.claude.com/docs/en/mcp):
  - Warning at 10,000 tokens; default max **25,000 tokens** (`MAX_MCP_OUTPUT_TOKENS`).
  - Over the limit → result **saved to a file** in session `tool-results/`, model gets the path.
  - Text >**50,000 chars** persisted to file regardless; server can raise per tool via `_meta["anthropic/maxResultSizeChars"]` up to 500,000.
  - `isError` text >~11,000 chars → only first 5,000 + last 5,000 kept.
  - HTTP/SSE response >16 MiB fails → paginate server-side.
- **Tool search on by default** (Opus 4 / Sonnet 4 / Haiku 4.5+): only tool names + server instructions load; `ENABLE_TOOL_SEARCH=auto|auto:N|false`; server instructions & upfront tool descriptions cut at 4,096 chars, deferred tool descriptions at 16,384 — put key words first. Same page.
- **Resources**: `@` mention resources; Claude Code auto-provides list/read resource tools. Same page.
- **Long calls**: MCP calls >2 min auto-move to background (`CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS`); **MCP tasks** extension supported (v2.1.304+, protocol rev 2026-07-28) — tool call returns once server accepts the job. Same page.
- **Skills over MCP**: server can ship skills next to tools (v2.1.331+); GA 2026-12-18. https://code.claude.com/docs/en/mcp , https://claude.com/resources/articles/skills-over-mcp-tasks-and-more
- **Enterprise governance**: `managed-mcp.json`, `allowedMcpServers` / `deniedMcpServers`. https://code.claude.com/docs/en/mcp → https://code.claude.com/docs/en/managed-mcp
- **Bash (CLI) output limits** (https://code.claude.com/docs/en/tools-reference):
  - Valid result: inline up to ~30,000 chars; beyond → **file path + ≤2,000-char preview** (`BASH_MAX_OUTPUT_LENGTH` up to 150,000; `bashOutputMaxChars` ≤128,000).
  - **Failure (non-zero exit)**: only ~10,000-char head+tail excerpt and **no file path**. Exit 1 is treated as benign only for grep/rg/find/diff/test/git diff/git grep.
  - ⇒ A log CLI that exits non-zero on "no matches" or partial errors loses its output; exit 0 for empty results.

### 1g. Anthropic "Building agents that reach production systems with MCP" (2026-04-22)
Source: https://claude.com/resources/articles/building-agents-that-reach-production-systems-with-mcp
- API = foundation; **CLI for local/sandboxed agents with a shell** ("CLIs hit hard limits reaching mobile, web, or cloud-hosted platforms"; auth = credential file on disk); **MCP for cloud/remote agents** (standard auth, discovery; one server reaches any client).
- **"Mature integrations will ship all three."**
- "Fewer, well-described tools consistently outperform exhaustive API mirrors." For huge surfaces, a thin code-accepting tool (Cloudflare: 2 tools ≈ 2,500 endpoints in ~1K tokens).
- "Skills and MCP are complementary" — ship a skill with the connector / bundle as plugin.

---

## 2. MCP spec features for large results (latest revision 2026-07-28)

| Feature | What spec says | Source |
|---|---|---|
| `structuredContent` + `outputSchema` | JSON result validated against schema; tool **SHOULD also return serialized JSON in a TextContent block** for back-compat. 2026-07-28 loosened to any JSON value/JSON Schema 2020-12. | https://modelcontextprotocol.io/specification/latest/server/tools ; https://modelcontextprotocol.io/specification/2026-07-28/changelog |
| `resource_link` | Tool may return a URI the client can fetch/subscribe; "not guaranteed to appear in resources/list". Good for "full result is at X". | tools page above |
| Embedded resources, annotations | `audience` (`user`/`assistant`), `priority`, `lastModified` on any content item — can mark bulk data as user-only. | tools page above |
| `isError` | Tool execution errors with actionable text so the model can self-correct (vs protocol errors). | tools page above |
| Pagination | Cursor-based for list operations (`tools/list`, `resources/list`, `skills/list`); **not** for tool results — result paging is the tool's own params. | tools page above |
| Progress | `notifications/progress` flows on the request's response stream (2026-07-28). | changelog above |
| Tasks | Experimental in 2025-11-25; **moved to official extension `io.modelcontextprotocol/tasks`** in 2026-07-28 (poll `tasks/get`, `tasks/update`). | changelog above; https://modelcontextprotocol.io/seps/2663-tasks-extension |
| Stateless | 2026-07-28 removed sessions/initialize; cross-call state = explicit handle passed as tool arg (fits "query handle → page through results"). | changelog + tools page "Stateful Tools" |
| Caching | `ttlMs`/`cacheScope` on list/read results; deterministic tool order improves prompt-cache hits. | changelog |
| Skills extension | `io.modelcontextprotocol/skills` (SEP-2640 Final): skills served via `skills/list`/`skills/get` + `resources/read`, SHA-256 manifest, host approval. | https://modelcontextprotocol.io/extensions/skills/overview |

**Client support**
- **Claude Code**: resources (`@`), tool search, file-persisting of big results, `maxResultSizeChars`, elicitation, MCP tasks (v2.1.304+), skills over MCP (v2.1.331+), rev 2026-07-28 runtime (v2.1.323+). https://code.claude.com/docs/en/mcp
  - ⚠ How Claude Code feeds `structuredContent` vs `content` to the model is **not documented**; safe pattern = agent-readable text in `content`, JSON mirrored in `structuredContent`.
- **Codex CLI** (official page https://learn.chatgpt.com/docs/extend/mcp?surface=cli): stdio + streamable HTTP, OAuth/bearer; `tool_timeout_sec` default 60, `startup_timeout_sec` default 10; `enabled_tools`/`disabled_tools`; per-tool `approval_mode`; **per-tool `output_token_limit`**; server `instructions` used, first 512 chars matter most. Page does **not** mention resources, structuredContent, resource_link, tasks, progress.
  - ⚠ Resource reads since v0.119.0 and `outputSchema` surfaced since v0.120.0 (Apr 2026) — third-party changelog summary: https://codex.danielvaughan.com/2026/04/11/codex-cli-mcp-maturation-resource-reads-outputschema/ ; earlier resource tools PR referenced in https://github.com/openai/codex/issues/6465
  - ⚠ Default tool-output truncation ~10k tokens for codex models (user issue report): https://github.com/openai/codex/issues/7867
- ⚠ The community MCP extension matrix (https://modelcontextprotocol.io/extensions/client-matrix) shows no Skills/Tasks support for Claude Code — **contradicts Claude Code's own docs**; matrix is stale/community-maintained.

---

## 3. Evidence: CLI vs MCP for agents (all small-n; most vendor-authored)

| Study | Setup | Result | Caveats |
|---|---|---|---|
| Zechner, 2025-08-15 https://mariozechner.at/posts/2025-08-15-mcp-vs-cli/ | Claude Code, 3 tasks × 4 tools × 10 reps = 120 runs; terminalcp MCP vs same as CLI vs tmux/screen | MCP and CLI both 100%; ~$19.45 vs ~$19.95; **"The protocol is just plumbing"** — tool design matters more | Author built the tool; Claude as judge; "super hacky" |
| Scalekit, 2026-03-11 https://www.scalekit.com/blog/mcp-vs-cli-use | Sonnet 4, 5 read-only GitHub tasks × 5 runs × 3 arms = 75; GitHub MCP (43 tools) vs `gh` | CLI 25/25, CLI+skill 25/25, MCP 18/25; MCP **4–32× tokens** (1.4k–9.4k vs 32k–83k) | MCP failures were all network `ConnectTimeout`; **no tool search** (old client behaviour); vendor sells MCP gateway |
| Smithery, ~2026-03 (⚠ page 404; via https://nordicapis.com/mcp-vs-cli-which-is-better-for-agentic-ai/) | 756 runs, Haiku 4.5 / GPT-5.4 / Sonnet 4.6, GitHub/Linear/bus APIs | GitHub: MCP 91.7% / 28.8k tok / 10.4s vs CLI 83.3% / 82.9k / 24.9s | MCP registry vendor; CLI here = generated CLI for remote APIs, not a native CLI |
| Arize, 2026-05-01 (upd. 10-07) https://arize.com/blog/mcp-vs-cli-skills-for-agents-what-our-eval-found-and-which-you-should-use.md | Opus 4.6, 25 GitHub tasks × 5 × 4 arms = 500 | Correctness tied (0.83–0.85); on complex analysis MCP **>6× cost, ~5× latency**, MCP agents fell back to bash to parse JSON; MCP cheaper on a task that mapped 1:1 to endpoints | One model/platform; LLM judge; thin REST-wrapper MCP |
| Scale Labs, 2026-07-08 https://labs.scale.com/blog/mcp-vs-cli | 50 long-horizon tasks, 2 envs (113/140 tools; one data-heavy 30k+ artifacts), ≥4 runs/condition; Opus 4.6/4.8, GPT-5.4/5.5 | **Frontier models: interface barely matters**; CLI helps weaker models on retrieval-heavy work; CLI 20–40% slower wall-clock, longer trajectories; cost direction depends on harness (Opus 4.8/Claude Code: MCP $18.9 vs CLI $25.1 per solved; GPT-5.5: CLI $12.8 vs MCP $25.2); **giving both without routing → models fell back to MCP; a deliberate split (search via CLI, targeted reads via MCP) beat "Both"** | CLI discovered via `--help` (adds turns); 2 envs |
| Checkly, 2026-07-30 https://www.checklyhq.com/blog/mcp-vs-cli-token-efficiency/ | Playwright MCP vs playwright-cli+skill, 3 runs each | 2025 gap (48 schemas ≈5.9k tok; snapshots inlined) **largely closed**: ~48–50k vs ~45–48k tokens now that Claude Code defers tools and Playwright MCP writes snapshots to disk + returns resource links | Informal; "token advice goes stale within months" |
| HackerNoon (V. Tr), 2026-12-15 https://hackernoon.com/mcp-vs-cli-for-ai-agents-what-70-claude-code-runs-actually-showed | Claude Code 2.1.302, Haiku+Sonnet, 70 runs, toy issue tracker | Tool search on: 49 idle tools = **596 tokens** (vs 7,185 off); 40/40 both; Sonnet CLI ~9% cheaper; **batch work CLI 5.5 vs 9 turns, −22% cost**; MCP down + CLI on PATH → still succeeds; 50/94 real sessions showed MCP connection warnings | Tiny n, toy tool |
| arXiv 2610.30157 (2026-07-29) https://arxiv.org/abs/2610.30157 | Analysis/position paper, no experiments visible | CLI better for single-user local; MCP for access control, credential isolation, audit; recommends hybrid | ⚠ no quantitative data |

Practitioner/vendor positions:
- Microsoft playwright-cli README: "If you are using coding agents, [CLI] is the best fit… avoid loading large tool schemas and verbose accessibility trees"; MCP for "specialized agentic loops that benefit from persistent state, rich introspection". https://raw.githubusercontent.com/microsoft/playwright-cli/main/README.md
- GitHub Agentic Workflows made Playwright CLI-only (2026-09-01): no persistent schema, smaller attack surface, simpler pinning; no numbers. https://github.github.com/gh-aw/blog/2026-09-01-why-playwright-cli-replaces-playwright-mcp/
- Cloudflare Code Mode (2025-09-26): "LLMs are better at writing code to call MCP, than at calling MCP directly"; sandboxed isolates, keys held by supervisor; no benchmark numbers. https://blog.cloudflare.com/code-mode/
- Internal pilot (our own, not published): frodo REST/CLI/MCP all passed; CLI≈REST; MCP ~2× time/cost — consistent with the above.

**Reading the evidence**: the big "MCP costs 30×" numbers come from clients loading every schema upfront (pre-tool-search) and servers inlining bulky output. With deferred loading (Claude Code default) and file/resource-link outputs, token cost converges; **output shaping and tool consolidation dominate protocol choice**. CLI keeps a real edge on batch/bulk and pipe-able work and when the agent must post-process data; MCP can be faster per task when one tool maps exactly to the intent.

---

## 4. When MCP is clearly better vs when CLI + skill is better

**MCP wins**
- **No shell**: claude.ai / Claude Desktop chat, ChatGPT, mobile, Cowork, cloud-hosted agents. https://claude.com/resources/articles/building-agents-that-reach-production-systems-with-mcp
- **Remote/shared auth**: per-user OAuth, credentials kept off the agent's disk/sandbox (Managed Agents keep MCP creds in a vault). https://www.anthropic.com/research/managed-agents (⚠ via search summary) ; https://www.scalekit.com/blog/mcp-vs-cli-use
- **Governance**: org allow/deny lists (`managed-mcp.json`), per-tool approval modes and allow lists (Codex `enabled_tools`, `approval_mode`), audit of each call; tool annotations (`readOnlyHint`). https://code.claude.com/docs/en/managed-mcp ; https://learn.chatgpt.com/docs/extend/mcp?surface=cli
- **Multi-agent / multi-client sharing**: one server reaches any compatible client. (production-systems article above)
- **Long-running server-side jobs**: MCP tasks + progress (exports, big searches) without blocking the agent. https://code.claude.com/docs/en/mcp
- **Stateful sessions / rich introspection** (browser, debugger). Playwright README, Zechner.
- **Weaker/less capable models or non-coding harnesses** where tool-selection structure helps (Scale: GPT-5.4 reasoning-on reduced selection errors with MCP).

**CLI + skill wins**
- Local coding agent with a shell (Claude Code, Codex CLI, Cursor agent): Anthropic's own default ("if that system has a CLI, that's usually the easiest way in"). https://code.claude.com/docs/en/best-practices
- **Data-heavy / batch work**: pipe to `jq`/`grep`, write to files, iterate in code — keeps intermediate data out of context (code-execution and PTC findings; HackerNoon batch result; Arize complex-analysis result).
- Same binary serves humans, CI, scripts and agents; no server lifecycle/timeouts (MCP connection failures were the main MCP failure cause in Scalekit/HackerNoon).
- Less-known internal CLI → **needs a short opinionated skill** (Arize: pretraining covers `gh`, not internal tools; a 341-line prescriptive skill beat a 2,187-line encyclopedic one on cost).

**Hybrid guidance**
- If shipping both, make the skill **say which to use when**; don't expose overlapping surfaces without routing (Scale "Both" < "Hybrid"). https://labs.scale.com/blog/mcp-vs-cli ; https://hackernoon.com/mcp-vs-cli-for-ai-agents-what-70-claude-code-runs-actually-showed
- An MCP server can now ship its own skills (Skills over MCP, GA Dec 2026) — the path for reaching chat/cloud surfaces later without rewriting guidance. https://claude.com/resources/articles/skills-over-mcp-tasks-and-more

---

## 5. Design checklist distilled for a log CLI used by agents (applies to CLI and any later MCP wrapper)
1. Default to **summary/aggregate output** (counts by event/time/user, top-N), raw events only on request; `--format concise|detailed|jsonl`.
2. **Hard default limits + cursor/`--next` paging + time-range/filter flags**; on truncation print how to narrow ("add --filter …", "use --since …").
3. **Write full results to a file and print the path + stats** (mirrors Claude Code's own file-persist behaviour; MCP equivalent = `resource_link`).
4. **Exit 0 on "no matches"**; reserve non-zero for real errors, with short actionable messages (Claude Code truncates failing output to 10k chars, no file).
5. Stable **JSON/JSONL** for piping to `jq`; human-readable names alongside IDs.
6. Task-shaped commands (`search`, `timeline`, `who-changed`, `diff-config`) rather than endpoint mirrors.
7. Ship a **short prescriptive skill** (when to use which command, query recipes, gotchas); keep top of description keyword-rich.
8. If/when MCP is added: few consolidated tools, deferred-friendly descriptions (key terms in first lines), `structuredContent` + text, `resource_link` for bulk, `readOnlyHint`, tasks for long exports, and a skill that routes between CLI and MCP.
