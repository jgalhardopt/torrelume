# Claude Code pack

Connects [Claude Code](https://code.claude.com/docs) to Torrelume in two ways:

- **The MCP server**, so a session can read and write your projects and tasks with tools
  ([docs/mcp.md](../../docs/mcp.md)). This is one line of configuration and you can stop there.
- **Hooks and a status line**, so sessions show up in Torrelume by themselves: which project, when they started
  and ended, and how much of your Claude plan's 5-hour and 7-day windows is used.

## What it sends, and what it never sends

| Sent | Never sent |
| --- | --- |
| Session id, how it started and ended, the model id | Prompts, answers, the transcript or its path |
| The working folder's last name (`website`), never its path | File names or file contents |
| How many of Claude's own to-do items were created and completed | The text of those items |
| The two plan percentages and when they reset | Anything about your account |

- **It fails open.** Each call has a two-second limit. If Torrelume is down, slow or refuses, Claude Code carries on
  and the reason goes to `~/.local/state/torrelume/claude-pack.log`.
- **One reminder.** If `TORRELUME_TASK_ID` is set and the session never updated that task, Claude is asked once to do
  it before it stops. Without a task id nothing is ever blocked.
- **The key goes to one place.** It is read from a file only you can read, handed to `curl` on its standard input,
  and sent only to the address you configured, over https (plain http only to your own machine). There is no default
  address.

## Install

You need `curl` and `jq` 1.6 or later. Read the scripts first: they are short.

1. In Torrelume, open **Sentinel → New mandate**, choose the template for your own sessions, pick the projects
   and copy the key. It is shown once.
2. Save the address and the key:

   ```bash
   mkdir -p ~/.config/torrelume
   echo 'https://torrelume.example.com' > ~/.config/torrelume/url
   (umask 077; cat > ~/.config/torrelume/key)     # paste the key, press Return, then Ctrl-D
   ```

3. Look at the changes, then make them:

   ```bash
   sh integrations/claude-code/install.sh --user --dry-run
   sh integrations/claude-code/install.sh --user
   ```

   Your own hooks stay, and your status line keeps running inside the wrapper. `--user --uninstall` puts
   everything back.

4. Add the MCP server. Claude Code expands variables in its configuration, not files, so export both:

   ```bash
   export TORRELUME_URL="$(cat ~/.config/torrelume/url)" TORRELUME_KEY="$(cat ~/.config/torrelume/key)"
   claude mcp add --scope user --transport http torrelume "$TORRELUME_URL/api/mcp" \
     --header "Authorization: Bearer $TORRELUME_KEY"
   ```

   That command writes the key into Claude Code's own configuration file. To keep it out, use the repository
   install below, which commits `${TORRELUME_KEY}` and not its value.

### For one repository

```bash
sh integrations/claude-code/install.sh --repo ~/code/website --dry-run
```

It copies the scripts into `.claude/torrelume/`, adds the hooks to `.claude/settings.json`, the server to `.mcp.json`
and a short rule to `CLAUDE.md`. None of these files contains your key or your address, so you can commit them.
Everyone who uses the repository needs their own `TORRELUME_URL` and `TORRELUME_KEY`.

Optional variables for the project's `.claude/settings.local.json`: `TORRELUME_PROJECT_ID`, and `TORRELUME_TASK_ID` for
the task you are working on.

## The CI gate

`ci-gate.sh` is for people who run Claude in CI on their own subscription. It asks Torrelume whether the job's
mandate is active and writes `run=true` or `run=false`, so automation stops when your plan's windows run low. It
fails open, and it needs `TORRELUME_URL` and `TORRELUME_CI_KEY`. The top of the file explains the answers.

## Tests

`bash integrations/claude-code/test/run.sh` runs everything against a local stand-in for the server.
