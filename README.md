<div align="center">

# NgeRouter

**One local endpoint for all your AI providers — with [Kenari](https://kenari.id) as the main provider.**

Route Claude Code, Cursor, Codex, Cline, Copilot & other AI tools through one OpenAI/Anthropic-compatible gateway with quota tracking, fallback combos, token saving, and a clean usage dashboard.

![Dashboard](images/dashboard.png)

![Usage](images/usage.png)

</div>

## ✨ Highlights

- **Kenari first** — native Kenari provider (`kn/…`): chat, embedding, image, TTS, STT, video, web fetch/search, plus quota tracker with plan name & expiry. See [kenari.id](https://kenari.id).
- **Semantic Cache** (System page) — local exact-match response cache (JSON + streaming replay) with hit/store counters and cost-saved.
- **CloudPrice pricing** — boot-only snapshot (no polling), refreshable manually in Settings.
- **Cost saved** — prompt-cache + semantic-cache savings priced from cache rates; display in **USD or IDR**.
- **Live catalogs** — Model List & Route include live models (CommandCode, Cursor, Zed, Cline…), not just the static table.
- **Usage analytics** — Cost/Token/Request per day, per-model breakdown, API activity log, compact token formats (`121,1Jt`).
- **Quota Tracker in Ikhtisar** — per-active-provider cards, activity heatmap, Model & Provider leaderboards.
- **Redesigned UI** — obsidian/white theme, Inter + JetBrains Mono, compact sidebar: Ikhtisar · Model List · Usage · API Keys · Route · Provider · System.

## 🚀 Quick start

One-liner install (macOS/Linux, Node ≥ 20.18 required) — clones, builds, installs to `~/.local`, enables autostart and starts the tray server:

```bash
curl -fsSL https://raw.githubusercontent.com/pbdworks/NgeRouter/master/install.sh | bash
```

Re-run the same command anytime to update. Prefer manual steps?

```bash
git clone https://github.com/pbdworks/NgeRouter.git
cd NgeRouter
npm install
npm run cli:pack            # build + pack the CLI bundle
npm install -g --prefix ~/.local ./ngerouter-*.tgz
ngerouter --tray --skip-update -p 20128
```

Open `http://localhost:20128`, add your provider (Kenari recommended), copy an API key from **API Keys**, then point your tool at:

```
Endpoint: http://localhost:20128/v1
Model:    kn/muse-ember-1-1
```

## 🙏 Credits

Built on top of [decolua/9router](https://github.com/decolua/9router) (the original JS gateway/dashboard). Selected ideas ported from [yanstd888/9routerx](https://github.com/yanstd888/9routerx). Main provider: **[Kenari](https://kenari.id)**.

License: MIT (see `LICENSE`).
