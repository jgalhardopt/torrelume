/**
 * The code samples, the same in every language. `{site}` becomes this install's address, so a sample
 * can be pasted as it is; a key is always read from the environment, never written in a sample.
 */
export const SAMPLES = {
  mcpClaude:
    'claude mcp add --transport http torrelume {site}/api/mcp \\\n  --header "Authorization: Bearer ${TORRELUME_KEY}"',
  mcpOpencode:
    '{ "mcp": { "torrelume": { "type": "remote", "url": "{site}/api/mcp",\n  "enabled": true, "headers": { "Authorization": "Bearer {env:TORRELUME_KEY}" } } } }',
  ingest: `curl -X POST {site}/api/webhooks/ingest \\
  -H "Authorization: Bearer $TORRELUME_KEY" -H "Content-Type: application/json" \\
  -d '{ "type": "task.create",
        "idempotency_key": "billing-2026-0001",
        "task": { "title": "Renew the certificate", "priority": "high",
                  "project": "website", "external_ref": "billing:0001" } }'`,
  briefing: 'curl {site}/api/agent/briefing -H "Authorization: Bearer $TORRELUME_KEY"',
} as const;
