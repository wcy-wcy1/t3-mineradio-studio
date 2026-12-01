# T3 MineRadio Studio

An Electron desktop workspace that fuses the **MineRadio** 3D particle music stage with a **T3 Code**-compatible AI agent workbench.

## Highlights

- **Fused Music & Agent Stage**: 3D particle canvas, 360° glowing music progress beam flush around the frosted-glass composer dock, cover-reactive lighting, and cosmic typing star trails.
- **T3 Code Compatibility**: Supports local SQLite runtime as well as connecting to a shared or isolated T3 Code server over a custom large-frame WebSocket RPC client.
- **Curated Providers & Unified Picker**: 3-column searchable model & reasoning-effort picker (Codex, Antigravity, OpenCode), Fast/Standard tier toggle, Plan mode (`Shift+Tab`), and runtime permission selector.
- **Daily Coding Workflow**: Windowed high-performance timeline, syntax-highlighted read-only file viewer with line jump & quote-to-reply, Git diff review drawer, integrated scripts/terminal panel, worktree creation, `@file` context chips, and slash commands.
- **Frosted Glass UI**: Translucent dark frosted-glass surfaces across dock, sidebar, popovers, drawers, and dialogs with configurable opacity in **Settings → 外观**.

## Quick Start

```bash
npm install
npm start
```

On Windows, you can also double-click `start-studio.bat` after running `npm install`.

## Verification

```bash
npm test
npm run smoke
```

## License & Attribution

Licensed under `GPL-3.0-only` (see [LICENSE](./LICENSE) and [NOTICE.md](./NOTICE.md)).
Built upon the MineRadio open-source desktop player and adapted for T3 Code interoperability.
