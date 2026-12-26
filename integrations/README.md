# Integrations

Torrelume works on its own. Everything in this folder is optional and runs somewhere else: next to your
agents, on your laptop, or in your automation server.

| Folder | For | Needs |
| --- | --- | --- |
| [`claude-code/`](claude-code/) | Claude Code sessions that report to Torrelume: MCP server, hooks, status line, a CI gate | `sh`, `curl`, `jq` |
| [`skills/torrelume/`](skills/torrelume/) | A command-line client and an agent skill for the REST API | Python 3.9+ |
| [`hermes/`](hermes/) | Delegation to a [Hermes Agent](https://github.com/NousResearch/hermes-agent) Kanban board, and a status back-stop | Python 3.10+, `bash` |
| [`n8n/`](n8n/) | Uptime alert, error alert and archive purge as n8n workflows | n8n |

Any other agent that speaks MCP or HTTP can connect without these: see [docs/mcp.md](../docs/mcp.md),
[docs/agent-api.md](../docs/agent-api.md) and
[docs/webhooks-and-ingest.md](../docs/webhooks-and-ingest.md).

No file here contains a server address or a key. Each script stops, or sends nothing, until you tell it where
your install is.

## Tests

```bash
python3 -m unittest discover -s integrations/skills/torrelume/scripts
python3 -m unittest discover -s integrations/hermes
python3 -m unittest discover -s integrations/n8n
bash integrations/claude-code/test/run.sh
```
