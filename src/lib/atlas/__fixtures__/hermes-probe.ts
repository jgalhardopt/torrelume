/**
 * What the Hermes api_server adapter (v0.23.2, profile `atlas`) really sent:
 * one throwaway session (since deleted), one turn with no tools.
 *
 * Structure and field names are verbatim; the ids are made up. The other edit: the model's `reasoning` and
 * `reasoning_content` text is replaced by `REASONING_PLACEHOLDER`, which the tests use as a
 * sentinel (it must never reach the browser). A second probe (one `terminal date`
 * call) showed tool frames as `tool.started` / `tool.completed` with `{message_id, tool_name, preview,
 * args}`; see chat-stream.test.ts. No approval event has been captured yet.
 */

export const REASONING_PLACEHOLDER = "[reasoning omitted from the fixture]";

/** The raw `POST /api/sessions/{id}/chat/stream` body. */
export const PROBE_STREAM = [
  "event: run.started",
  'data: {"user_message": {"role": "user", "content": "Teste técnico do torrelume: responde apenas com a palavra ok, sem usar ferramentas."}, "runtime": {"provider": "", "model": "", "route_source": "global", "requested": {"provider": "", "model": ""}}, "session_id": "api_1700000002_a1b2c3d5", "run_id": "run_00112233445566778899aabbccddeeff", "seq": 1, "ts": 1796686385.8151264}',
  "",
  "event: message.started",
  'data: {"message": {"id": "msg_ffeeddccbbaa99887766554433221100", "role": "assistant"}, "session_id": "api_1700000002_a1b2c3d5", "run_id": "run_00112233445566778899aabbccddeeff", "seq": 2, "ts": 1796686385.81515}',
  "",
  "event: assistant.delta",
  'data: {"message_id": "msg_ffeeddccbbaa99887766554433221100", "delta": "ok", "session_id": "api_1700000002_a1b2c3d5", "run_id": "run_00112233445566778899aabbccddeeff", "seq": 3, "ts": 1796686389.5924916}',
  "",
  "event: assistant.completed",
  'data: {"session_id": "api_1700000002_a1b2c3d5", "message_id": "msg_ffeeddccbbaa99887766554433221100", "content": "ok", "completed": true, "partial": false, "interrupted": false, "runtime": {"provider": "", "model": "", "route_source": "global", "requested": {"provider": "", "model": ""}}, "run_id": "run_00112233445566778899aabbccddeeff", "seq": 4, "ts": 1796686390.6378052}',
  "",
  "event: run.completed",
  'data: {"session_id": "api_1700000002_a1b2c3d5", "message_id": "msg_ffeeddccbbaa99887766554433221100", "completed": true, "partial": false, "interrupted": false, "messages": [{"role": "assistant", "content": "ok", "timestamp": 1796686389.6112738, "finish_reason": "stop", "reasoning": "[reasoning omitted from the fixture]", "reasoning_content": "[reasoning omitted from the fixture]"}], "usage": {"input_tokens": 13292, "output_tokens": 56, "total_tokens": 13348}, "runtime": {"provider": "", "model": "", "route_source": "global", "requested": {"provider": "", "model": ""}}, "run_id": "run_00112233445566778899aabbccddeeff", "seq": 5, "ts": 1796686390.6378186}',
  "",
  "event: done",
  'data: {"session_id": "api_1700000002_a1b2c3d5", "run_id": "run_00112233445566778899aabbccddeeff", "seq": 6, "ts": 1796686390.637853}',
  "",
  "",
].join("\n");

/** `GET /api/sessions/{id}/messages?limit=10` (default order: oldest first). */
export const PROBE_MESSAGES = {
  object: "list",
  session_id: "api_1700000002_a1b2c3d5",
  data: [
    {
      id: 876,
      session_id: "api_1700000002_a1b2c3d5",
      role: "user",
      content:
        "Teste técnico do torrelume: responde apenas com a palavra ok, sem usar ferramentas.",
      tool_call_id: null,
      tool_calls: null,
      tool_name: null,
      timestamp: 1796686385.914903,
      token_count: null,
      finish_reason: null,
      reasoning: null,
      reasoning_content: null,
      display_kind: "internal_notification",
    },
    {
      id: 877,
      session_id: "api_1700000002_a1b2c3d5",
      role: "assistant",
      content: "ok",
      tool_call_id: null,
      tool_calls: null,
      tool_name: null,
      timestamp: 1796686389.6112738,
      token_count: null,
      finish_reason: "stop",
      reasoning: "[reasoning omitted from the fixture]",
      reasoning_content: "[reasoning omitted from the fixture]",
      display_kind: null,
    },
    {
      id: 878,
      session_id: "api_1700000002_a1b2c3d5",
      role: "session_meta",
      content: null,
      tool_call_id: null,
      tool_calls: null,
      tool_name: null,
      timestamp: 1796686389.6993911,
      token_count: null,
      finish_reason: null,
      reasoning: null,
      reasoning_content: null,
      display_kind: null,
    },
  ],
  pagination: {
    limit: 10,
    offset: 0,
    order: "oldest",
    returned: 3,
  },
} as const;

/** `GET /api/sessions?limit=2`. */
export const PROBE_SESSIONS = {
  object: "list",
  data: [
    {
      id: "api_1700000002_a1b2c3d5",
      source: "api_server",
      user_id: "api",
      model: "deepseek-flash",
      title: "torrelume · probe (delete me)",
      started_at: 1796686385.6462193,
      ended_at: null,
      end_reason: null,
      message_count: 3,
      tool_call_count: 0,
      input_tokens: 9964,
      output_tokens: 56,
      cache_read_tokens: 3328,
      cache_write_tokens: 0,
      reasoning_tokens: 54,
      estimated_cost_usd: 0.001538184,
      actual_cost_usd: null,
      api_call_count: 1,
      parent_session_id: null,
      last_active: 1796686389.6993911,
      preview: "Teste técnico do torrelume: responde apenas com a palavra ok, se...",
      pinned: false,
      archived: false,
      hidden: false,
      has_system_prompt: true,
      has_model_config: true,
      is_internal_child: false,
    },
  ],
  limit: 2,
  offset: 0,
  has_more: false,
} as const;
