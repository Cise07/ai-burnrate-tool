<div align="center">

<a href="https://cise07.github.io/ai-burnrate-tool/">
  <img src="https://raw.githubusercontent.com/Cise07/ai-burnrate-tool/main/assets/banner.svg?v=1.3.0" alt="AI BURNRATE" width="640" />
</a>

### **Real-Time Local Token & API Cost Tracker for Antigravity CLI, Claude Code & Codex CLI**

[![Website](https://img.shields.io/badge/Website-Live%20Showcase-0a786a.svg?style=flat-square)](https://cise07.github.io/ai-burnrate-tool/)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D18-06b6d4.svg?style=flat-square)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-a855f7.svg?style=flat-square)](https://github.com/Cise07/ai-burnrate-tool)
[![100% Local](https://img.shields.io/badge/Privacy-100%25%20Local-f59e0b.svg?style=flat-square)](#-security--privacy)

See live token usage, **pay-as-you-go API equivalent spend (`$` / `€`)**, Prompt Caching savings, live provider quotas, subagents, and subscription ROI — **100% locally, zero cloud uploads.**

[🌐&nbsp;Website](https://cise07.github.io/ai-burnrate-tool/) · [⚡&nbsp;Quick&nbsp;Start](#-quick-start) · [✨&nbsp;Highlights](#-highlights) · [🎮&nbsp;CLI](#-cli-commands) · [📱&nbsp;Mobile&nbsp;&amp;&nbsp;PWA](#-mobile-lan--ios-web-app) · [🛡️&nbsp;Security](#-security--privacy)

<br />

<a href="https://cise07.github.io/ai-burnrate-tool/">
  <img src="https://raw.githubusercontent.com/Cise07/ai-burnrate-tool/main/assets/demo.gif?v=1.3.0" alt="ai-burnrate-tool live Liquid Glass dashboard demo (Dark & Light themes)" width="100%" />
</a>

<sub>🌐 Interactive demo on the <a href="https://cise07.github.io/ai-burnrate-tool/"><b>official website</b></a>.</sub>

</div>

---

## ⚡ Quick Start

> Requires **Node.js >= 18**. Works on **Windows, macOS, and Linux**.

```bash
npm install -g ai-burnrate-tool
```

```bash
burn          # Live Web Dashboard + real-time watcher & LAN mobile QR
burn --cli    # Instant ANSI report in your terminal
```

<details>
<summary><b>More install options</b> (<code>npx</code>, update, uninstall)</summary>

```bash
npx ai-burnrate-tool                 # Run once without installing
npm install -g ai-burnrate-tool@X.Y.Z
burn --update                        # Update to latest npm release
burn --uninstall                     # Remove hooks & uninstall globally
```

</details>

---

## ✨ Highlights

| | Capability | What it does |
| :--- | :--- | :--- |
| 🔒 | **100% Local & Fast** | Auto-detects `~/.gemini`, `~/.claude`, and `~/.codex` (`$CODEX_HOME`), parses JSONL logs in 64 KB streams with incremental tail resume (~84 MB RSS), and updates the UI live over SSE. |
| 📅 | **Monthly & Rolling Analytics** | Browse spend by calendar month (`month` / `YYYY-MM`) or rolling windows (`24h`, `7d`, `30d`, `all`), switch `$ USD` / `€ EUR`, and compare API cost against monthly plans (tax-aware). |
| 🏷️ | **Locked Historical Tariffs** | Auto-syncs official LiteLLM & repo tariffs via `ETag` (`304 Not Modified`), expires promo rates strictly at `promoEnd`, handles long-context tiers (`>272k` / `>200k`), and locks past turn costs in `~/.burnrate/`. |
| 🤖 | **Subagents, `/btw`, Forks & Orchestrator** | Rolls subagents and `/btw` (`/side`) chats into their parent session without double-counting, tracks 0-turn forks without CLI stub clutter, and splits Antigravity **Orchestrator** (`Planner` vs `Executor`) turns per prompt. |
| ⏱️ | **Live Provider Quotas** `BETA` | Displays `7d` Weekly & `5h` Rolling remaining quotas with UTC-aligned reset countdowns across Antigravity (`agy -p /usage`), Claude Code (`--claude-statusline`), and Codex JSONL telemetry. |
| 🪝 | **Offline Hooks, Reset & Backup** | Native `Stop` / `SessionEnd` hooks snapshot turns even when `burn` is closed. Reset/restore spend per tool from any date without touching AI logs, or export/import `~/.burnrate` as a single `.json` backup. |
| 📱 | **LAN Mobile & iOS Web App** | Opens on your phone over Wi-Fi via `ai-burnrate.local` (mDNS) with a 128-bit QR token or 6-digit PIN, iOS Home Screen PWA icons & standalone safe-area layout, gzip compression, and immutable asset caching. |

---

## 🎮 CLI Commands

```bash
burn --eur --tool claude --range month        # Launch UI filtered to Claude this month in EUR
burn --cli --range 2026-12 --json             # Print December report as JSON
burn --no-lan                                 # Strict 127.0.0.1 local-only mode (ideal on public Wi-Fi)
```

| Flag | Description |
| :--- | :--- |
| `--cli` / `--json` | Print colorized ANSI tables (or raw JSON) and exit. |
| `--eur` | Show costs in EUR (`€`) instead of USD (`$`). |
| `--tool <tool>` | Filter by `all`, `antigravity`, `claude`, or `codex`. |
| `--range <range>` | Filter by `month`, `YYYY-MM`, `24h`, `7d`, `30d`, or `all`. |
| `--reset-tool <tool>` | Start counting spend for a tool from now (or `--since <date>`). |
| `--restore-tool <tool>` | Restore full spend history (or from `--since <date>`). |
| `--export-backup [file]` | Export `~/.burnrate` (ledger, pricing history & settings) to JSON. |
| `--import-backup <file>` | Restore a backup in safe Merge mode (add `--replace` to overwrite). |
| `-p, --port <number>` | Custom server port (default `4321`, auto-increments if busy). |
| `--no-open` / `--no-lan` | Headless mode / strict `127.0.0.1` bind without LAN QR or mDNS. |
| `--no-hooks` / `--uninstall-hooks` | Skip or remove offline archive hooks from installed AI CLIs. |

<details>
<summary><b>StatusLine, Diagnostics &amp; Environment Overrides</b></summary>

- `burn --claude-statusline` / `burn --antigravity-statusline` — stdin helpers that cache live quota JSON into `~/.burnrate/quota-state.json` and print a compact status line.
- `burn --quota-debug` — print sanitized quota payloads, UTC `resetAtMs`, and countdown diagnostics (`--json` supported).
- `burn --sync-ledger` / `burn --sync-pricing` — internal hook/background modes invoked automatically on turn completion.
- Custom log directories: `BURNRATE_GEMINI_DIR`, `BURNRATE_CLAUDE_DIR`, `BURNRATE_CODEX_DIR` (or `CODEX_HOME`), `BURNRATE_NO_LAN=1`.

</details>

---

## 📱 Mobile LAN & iOS Web App

When running `burn` on your home Wi-Fi:
1. Scan the terminal QR code (or open `http://ai-burnrate.local:4321` and enter the 6-digit PIN).
2. On iPhone Safari, tap **Share → Add to Home Screen** to pin **Burnrate** as a fullscreen standalone Web App with its custom icon, adaptive dark/light theme, and fast gzipped loads.

---

## 🛡️ Security & Privacy

- **Zero cloud telemetry:** Your prompts, titles, workspaces, and stats never leave your machine (only official pricing metadata is fetched via HTTPS `ETag`).
- **Hardened local HTTP server:** `Host` allowlisting (anti-DNS Rebinding), Same-Origin + hidden CSRF validation, `HttpOnly` auth cookies with brute-force lockouts, SHA-256 `Content-Security-Policy`, cross-site `?qr=` protection, LAN-scoped mDNS, CSV formula neutralization, and secret redaction in quota diagnostics.
- See [SECURITY.md](SECURITY.md) for the full threat model and vulnerability reporting.

<details>
<summary><b>Project Structure</b></summary>

```text
ai-burnrate-tool/
├── config/pricing.json      # Baseline model tariffs & subscription presets
├── public/                  # SVG/PNG PWA & iOS Web App icons + manifest
├── scripts/postinstall.mjs  # Post-install banner & PATH check
├── src/
│   ├── cli/                 # `burn` CLI entrypoint & ANSI terminal reporter
│   ├── core/                # Streaming parser, analytics, pricing, ledger, watcher, mDNS, hooks & quota engine
│   ├── server/              # Hardened LAN HTTP/SSE server (gzip, auth, CSRF, CSP)
│   └── web/                 # Liquid Glass React + Tailwind dashboard
├── tests/                   # Automated quota, analytics, pricing & security test suites (`npm test`)
└── website/                 # Interactive showcase deployed to GitHub Pages
```

</details>

---

## 📄 License

**MIT** — built by [Cise07](https://github.com/Cise07). Issues and PRs welcome.
