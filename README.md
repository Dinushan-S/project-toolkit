<img src=".claude-plugin/icon.png" alt="" width="96">

# project-toolkit

A Claude Code mod for choosing which plugins, skills and MCP servers each project loads.

Every plugin and skill you have switched on adds text to every chat, including chats in projects that never use it. This mod adds a panel, opened with `/toolkit`, where you pick what each project needs and see roughly what each item costs.

```
◉ superpowers · ~724 +hook
○ vercel · ~4.2k +hook
◆ code-review · ~14 · all projects

On here: ~738 tokens in every chat (estimate).
```

## Before you install

- **Windows only.** Paths and links are handled the Windows way. It will not work on macOS or Linux yet.
- **It takes charge of what it lists.** In a project where you have chosen nothing, your own MCP servers stay disconnected and your own skills answer that they are off, until you pick them in `/toolkit`. Plugins keep following your global settings until your first choice, which starts from the ones already on.
- **It changes files in your projects.** See [What it writes](#what-it-writes). There is no undo button, so commit or copy those files first if you have edited them by hand.

## Install

In a Claude Code terminal session:

```
/plugin install project-toolkit --marketplace Dinushan-S/project-toolkit
```

Or from a shell:

```
claude plugin install project-toolkit --marketplace Dinushan-S/project-toolkit
```

In the desktop app: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `Dinushan-S/project-toolkit`, then **Add plugin**.

Then start a new chat in a project and run `/toolkit`.

## Use

| Tab | Key | What it holds |
|---|---|---|
| Presets | `0` | Saved sets you can apply to a project in one go |
| Plugins | `1` | Every plugin you have installed |
| Skills | `2` | Your personal skills, plus your skills library |
| MCP | `3` | Your user-level MCP servers, plus your server library |

Press Enter on an item to step it through three states:

- `○` off
- `◉` on in this project
- `◆` on in all projects

`a`, `o` and `f` show all items, only those on, or only those off. **Apply to this chat** connects newly chosen MCP servers and hides the ones you switched off. Plugin changes load in a new chat.

To make a preset, set up a project the way you like it, then choose **Save this folder as a preset** on the Presets tab.

### What the numbers mean

They are estimates, at four characters per token.

- **Plugins and skills:** the names and descriptions Claude is shown in every chat. Claude Code may shorten long ones, so the real cost can be lower. Skills that only you can start count as 0.
- **`+hook`:** the plugin also runs something when a chat starts, which may add more text. That text is not in the number.
- **MCP servers:** the size of the tool definitions, shown only for servers connected in the current chat. `when used` means they load only when Claude needs them, so the total leaves them out.

## Libraries (optional)

A library holds skills and MCP servers that stay out of every project until you choose them. Nothing is included; you add your own under `%USERPROFILE%\.claude-toolkit`.

**Skills:** put each skill in its own folder: `skills-library\<skill-name>\SKILL.md`.

**MCP servers:** create `mcp-library.json`, in the same format as `.mcp.json`:

```json
{
  "mcpServers": {
    "context7": {
      "type": "http",
      "url": "https://mcp.context7.com/mcp",
      "headers": { "Authorization": "Bearer ${CONTEXT7_API_KEY}" }
    }
  }
}
```

Chosen servers are copied into the project's `.mcp.json`, which often gets committed. Keep keys in environment variables, as above, and never in the file itself.

A plugin with the same name as one of your MCP servers is hidden from the panel and kept off, so the same server does not run twice.

## What it writes

In each project where you make a choice:

| File | Change |
|---|---|
| `.claude\settings.local.json` | Sets each installed plugin on or off, turns off the personal skills you did not choose, approves the library servers you chose. Other settings are kept. |
| `.mcp.json` | Adds or removes servers from your library. Other servers are kept, but **one with the same name as a library server is replaced or removed**. |
| `.claude\skills\` | Adds or removes links to your library skills. |

If a project has its own real skill folder with the same name as a library skill, the mod asks before deleting it.

If one of these JSON files has a mistake in it, the mod leaves the project alone and tells you which file to fix. Skill links are skipped when a folder name contains `& | < > ^ % " , ; =`.

Your choices, presets and all-projects items are kept in `%USERPROFILE%\.claude-toolkit`. The mod sends nothing over the network itself.

Folders that are themselves Claude Code plugins are never written to.

## Uninstall

Removing the plugin does not undo what it wrote. In each project you used it in:

1. In `.claude\settings.local.json`, remove the `enabledPlugins`, `skillOverrides` and `enabledMcpjsonServers` entries you no longer want.
2. In `.mcp.json`, remove the library servers.
3. In `.claude\skills`, remove the links with `cmd /c rmdir <link>`. This removes the link and leaves your library alone.

Delete `%USERPROFILE%\.claude-toolkit` only if you no longer want your library, presets and choices.

## Development

```
claude plugin test .
claude plugin validate .
```

The mod is one file, `hooks/register.tsx`, with tests in `hooks/toolkit.test.ts`.

## Licence

[MIT](LICENSE)
