export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  graphql_public: {
    Tables: {
      [_ in never]: never
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      graphql: {
        Args: {
          extensions?: Json
          operationName?: string
          query?: string
          variables?: Json
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Tables: {
      access_grants: {
        Row: {
          clients: Database["public"]["Enums"]["access_level"]
          created_at: string
          created_by: string | null
          docs: Database["public"]["Enums"]["access_level"]
          id: string
          lead: boolean
          money: Database["public"]["Enums"]["access_level"]
          preset: string
          profile_id: string | null
          project_id: string | null
          team_id: string | null
          work: Database["public"]["Enums"]["access_level"]
        }
        Insert: {
          clients?: Database["public"]["Enums"]["access_level"]
          created_at?: string
          created_by?: string | null
          docs?: Database["public"]["Enums"]["access_level"]
          id?: string
          lead?: boolean
          money?: Database["public"]["Enums"]["access_level"]
          preset?: string
          profile_id?: string | null
          project_id?: string | null
          team_id?: string | null
          work?: Database["public"]["Enums"]["access_level"]
        }
        Update: {
          clients?: Database["public"]["Enums"]["access_level"]
          created_at?: string
          created_by?: string | null
          docs?: Database["public"]["Enums"]["access_level"]
          id?: string
          lead?: boolean
          money?: Database["public"]["Enums"]["access_level"]
          preset?: string
          profile_id?: string | null
          project_id?: string | null
          team_id?: string | null
          work?: Database["public"]["Enums"]["access_level"]
        }
        Relationships: [
          {
            foreignKeyName: "access_grants_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "access_grants_profile_id_fkey"
            columns: ["profile_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "access_grants_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "project_stats"
            referencedColumns: ["project_id"]
          },
          {
            foreignKeyName: "access_grants_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "access_grants_team_id_fkey"
            columns: ["team_id"]
            isOneToOne: false
            referencedRelation: "teams"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_receipts: {
        Row: {
          action: string
          created_at: string
          idempotency_key: string
          input_sha256: string
          mandate_id: string
          result: Json
        }
        Insert: {
          action: string
          created_at?: string
          idempotency_key: string
          input_sha256: string
          mandate_id: string
          result: Json
        }
        Update: {
          action?: string
          created_at?: string
          idempotency_key?: string
          input_sha256?: string
          mandate_id?: string
          result?: Json
        }
        Relationships: [
          {
            foreignKeyName: "agent_receipts_mandate_id_fkey"
            columns: ["mandate_id"]
            isOneToOne: false
            referencedRelation: "mandates"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_sessions: {
        Row: {
          agent_id: string
          client: string
          client_session_id: string
          cwd_name: string | null
          end_reason: string | null
          ended_at: string | null
          event_count: number
          first_seen_at: string
          id: string
          last_event: string
          last_event_at: string
          last_start_at: string | null
          mandate_id: string
          model: string | null
          project_id: string | null
          start_source: string | null
          started_at: string | null
          stop_reminded_at: string | null
          task_id: string | null
          todos_completed: number
          todos_created: number
        }
        Insert: {
          agent_id: string
          client?: string
          client_session_id: string
          cwd_name?: string | null
          end_reason?: string | null
          ended_at?: string | null
          event_count?: number
          first_seen_at?: string
          id?: string
          last_event: string
          last_event_at?: string
          last_start_at?: string | null
          mandate_id: string
          model?: string | null
          project_id?: string | null
          start_source?: string | null
          started_at?: string | null
          stop_reminded_at?: string | null
          task_id?: string | null
          todos_completed?: number
          todos_created?: number
        }
        Update: {
          agent_id?: string
          client?: string
          client_session_id?: string
          cwd_name?: string | null
          end_reason?: string | null
          ended_at?: string | null
          event_count?: number
          first_seen_at?: string
          id?: string
          last_event?: string
          last_event_at?: string
          last_start_at?: string | null
          mandate_id?: string
          model?: string | null
          project_id?: string | null
          start_source?: string | null
          started_at?: string | null
          stop_reminded_at?: string | null
          task_id?: string | null
          todos_completed?: number
          todos_created?: number
        }
        Relationships: [
          {
            foreignKeyName: "agent_sessions_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_sessions_mandate_id_fkey"
            columns: ["mandate_id"]
            isOneToOne: false
            referencedRelation: "mandates"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_sessions_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "project_stats"
            referencedColumns: ["project_id"]
          },
          {
            foreignKeyName: "agent_sessions_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_sessions_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      agents: {
        Row: {
          active: boolean
          created_at: string
          hermes_profile: string | null
          id: string
          kind: Database["public"]["Enums"]["agent_kind"]
          name: string
          profile_id: string | null
          slug: string
          telegram_chat_id: string | null
        }
        Insert: {
          active?: boolean
          created_at?: string
          hermes_profile?: string | null
          id?: string
          kind: Database["public"]["Enums"]["agent_kind"]
          name: string
          profile_id?: string | null
          slug: string
          telegram_chat_id?: string | null
        }
        Update: {
          active?: boolean
          created_at?: string
          hermes_profile?: string | null
          id?: string
          kind?: Database["public"]["Enums"]["agent_kind"]
          name?: string
          profile_id?: string | null
          slug?: string
          telegram_chat_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "agents_profile_id_fkey"
            columns: ["profile_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      api_keys: {
        Row: {
          agent_id: string | null
          created_at: string
          id: string
          key_hash: string
          key_prefix: string
          last_used_at: string | null
          mandate_id: string | null
          name: string
          revoked_at: string | null
          scopes: string[]
          suspended_at: string | null
        }
        Insert: {
          agent_id?: string | null
          created_at?: string
          id?: string
          key_hash: string
          key_prefix: string
          last_used_at?: string | null
          mandate_id?: string | null
          name: string
          revoked_at?: string | null
          scopes?: string[]
          suspended_at?: string | null
        }
        Update: {
          agent_id?: string | null
          created_at?: string
          id?: string
          key_hash?: string
          key_prefix?: string
          last_used_at?: string | null
          mandate_id?: string | null
          name?: string
          revoked_at?: string | null
          scopes?: string[]
          suspended_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "api_keys_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "api_keys_mandate_id_fkey"
            columns: ["mandate_id"]
            isOneToOne: false
            referencedRelation: "mandates"
            referencedColumns: ["id"]
          },
        ]
      }
      app_settings: {
        Row: {
          key: string
          updated_at: string
          updated_by: string | null
          value: Json
        }
        Insert: {
          key: string
          updated_at?: string
          updated_by?: string | null
          value: Json
        }
        Update: {
          key?: string
          updated_at?: string
          updated_by?: string | null
          value?: Json
        }
        Relationships: []
      }
      approvals: {
        Row: {
          answer_md: string | null
          created_at: string
          decided_at: string | null
          decided_via: Database["public"]["Enums"]["decided_via"] | null
          decision: Database["public"]["Enums"]["approval_decision"]
          id: string
          options: Json
          question: string
          requested_by_agent_id: string | null
          requested_by_key_id: string | null
          task_id: string
          telegram_message_id: string | null
        }
        Insert: {
          answer_md?: string | null
          created_at?: string
          decided_at?: string | null
          decided_via?: Database["public"]["Enums"]["decided_via"] | null
          decision?: Database["public"]["Enums"]["approval_decision"]
          id?: string
          options?: Json
          question: string
          requested_by_agent_id?: string | null
          requested_by_key_id?: string | null
          task_id: string
          telegram_message_id?: string | null
        }
        Update: {
          answer_md?: string | null
          created_at?: string
          decided_at?: string | null
          decided_via?: Database["public"]["Enums"]["decided_via"] | null
          decision?: Database["public"]["Enums"]["approval_decision"]
          id?: string
          options?: Json
          question?: string
          requested_by_agent_id?: string | null
          requested_by_key_id?: string | null
          task_id?: string
          telegram_message_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "approvals_requested_by_agent_id_fkey"
            columns: ["requested_by_agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "approvals_requested_by_key_id_fkey"
            columns: ["requested_by_key_id"]
            isOneToOne: false
            referencedRelation: "api_keys"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "approvals_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      archive_purge_queue: {
        Row: {
          attachment_id: string
          attempts: number
          bucket_id: string
          id: number
          last_error: string | null
          purged_at: string | null
          queued_at: string
          storage_path: string
          task_id: string
          thumb_path: string | null
        }
        Insert: {
          attachment_id: string
          attempts?: number
          bucket_id?: string
          id?: never
          last_error?: string | null
          purged_at?: string | null
          queued_at?: string
          storage_path: string
          task_id: string
          thumb_path?: string | null
        }
        Update: {
          attachment_id?: string
          attempts?: number
          bucket_id?: string
          id?: never
          last_error?: string | null
          purged_at?: string | null
          queued_at?: string
          storage_path?: string
          task_id?: string
          thumb_path?: string | null
        }
        Relationships: []
      }
      atlas_call_confirms: {
        Row: {
          affirmed: boolean | null
          args: Json
          args_sha256: string
          call_id: string
          confirm_hash: string
          created_at: string
          expires_at: string
          heard: boolean | null
          id: number
          issue_turn_seq: number | null
          outcome: string | null
          readback: string
          tap_required: boolean
          tool: string
          ui_confirmed: boolean | null
          ui_nonce_hash: string | null
          used_at: string | null
          user_turn: string | null
          user_turn_seq: number | null
        }
        Insert: {
          affirmed?: boolean | null
          args: Json
          args_sha256: string
          call_id: string
          confirm_hash: string
          created_at?: string
          expires_at: string
          heard?: boolean | null
          id?: never
          issue_turn_seq?: number | null
          outcome?: string | null
          readback: string
          tap_required?: boolean
          tool: string
          ui_confirmed?: boolean | null
          ui_nonce_hash?: string | null
          used_at?: string | null
          user_turn?: string | null
          user_turn_seq?: number | null
        }
        Update: {
          affirmed?: boolean | null
          args?: Json
          args_sha256?: string
          call_id?: string
          confirm_hash?: string
          created_at?: string
          expires_at?: string
          heard?: boolean | null
          id?: never
          issue_turn_seq?: number | null
          outcome?: string | null
          readback?: string
          tap_required?: boolean
          tool?: string
          ui_confirmed?: boolean | null
          ui_nonce_hash?: string | null
          used_at?: string | null
          user_turn?: string | null
          user_turn_seq?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "atlas_call_confirms_call_id_fkey"
            columns: ["call_id"]
            isOneToOne: false
            referencedRelation: "atlas_calls"
            referencedColumns: ["id"]
          },
        ]
      }
      atlas_call_handoffs: {
        Row: {
          args: Json
          call_id: string
          confirm_ref: number | null
          delivered_at: string | null
          delivered_via: string | null
          error: string | null
          finished_at: string | null
          hermes_run_id: string | null
          hermes_session_id: string | null
          id: string
          kind: string
          prompt: Json | null
          request: string
          result_md: string | null
          result_served_at: string | null
          started_at: string
          status: string
          stop_sent_at: string | null
        }
        Insert: {
          args: Json
          call_id: string
          confirm_ref?: number | null
          delivered_at?: string | null
          delivered_via?: string | null
          error?: string | null
          finished_at?: string | null
          hermes_run_id?: string | null
          hermes_session_id?: string | null
          id?: string
          kind: string
          prompt?: Json | null
          request: string
          result_md?: string | null
          result_served_at?: string | null
          started_at?: string
          status?: string
          stop_sent_at?: string | null
        }
        Update: {
          args?: Json
          call_id?: string
          confirm_ref?: number | null
          delivered_at?: string | null
          delivered_via?: string | null
          error?: string | null
          finished_at?: string | null
          hermes_run_id?: string | null
          hermes_session_id?: string | null
          id?: string
          kind?: string
          prompt?: Json | null
          request?: string
          result_md?: string | null
          result_served_at?: string | null
          started_at?: string
          status?: string
          stop_sent_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "atlas_call_handoffs_call_id_fkey"
            columns: ["call_id"]
            isOneToOne: false
            referencedRelation: "atlas_calls"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "atlas_call_handoffs_confirm_ref_fkey"
            columns: ["confirm_ref"]
            isOneToOne: false
            referencedRelation: "atlas_call_confirms"
            referencedColumns: ["id"]
          },
        ]
      }
      atlas_calls: {
        Row: {
          cost_estimated: boolean
          cost_eur: number | null
          end_reason: string | null
          ended_at: string | null
          id: string
          input_tokens: number | null
          last_token_at: string
          limits: Json
          max_seconds: number
          model: string
          output_tokens: number | null
          seconds: number | null
          started_at: string
          summary_md: string | null
          summary_sent_at: string | null
          tokens_minted: number
          tools: Json
          transcript: Json
          transcript_truncated: boolean
        }
        Insert: {
          cost_estimated?: boolean
          cost_eur?: number | null
          end_reason?: string | null
          ended_at?: string | null
          id?: string
          input_tokens?: number | null
          last_token_at?: string
          limits?: Json
          max_seconds: number
          model: string
          output_tokens?: number | null
          seconds?: number | null
          started_at?: string
          summary_md?: string | null
          summary_sent_at?: string | null
          tokens_minted?: number
          tools?: Json
          transcript?: Json
          transcript_truncated?: boolean
        }
        Update: {
          cost_estimated?: boolean
          cost_eur?: number | null
          end_reason?: string | null
          ended_at?: string | null
          id?: string
          input_tokens?: number | null
          last_token_at?: string
          limits?: Json
          max_seconds?: number
          model?: string
          output_tokens?: number | null
          seconds?: number | null
          started_at?: string
          summary_md?: string | null
          summary_sent_at?: string | null
          tokens_minted?: number
          tools?: Json
          transcript?: Json
          transcript_truncated?: boolean
        }
        Relationships: []
      }
      atlas_decisions: {
        Row: {
          action: string | null
          channel: string | null
          created_at: string
          id: string
          model: string
          notified_at: string | null
          reasoning: string | null
          summary: string
          task_id: string
          tokens_in: number | null
          tokens_out: number | null
          verdict: Database["public"]["Enums"]["atlas_verdict"]
        }
        Insert: {
          action?: string | null
          channel?: string | null
          created_at?: string
          id?: string
          model: string
          notified_at?: string | null
          reasoning?: string | null
          summary: string
          task_id: string
          tokens_in?: number | null
          tokens_out?: number | null
          verdict: Database["public"]["Enums"]["atlas_verdict"]
        }
        Update: {
          action?: string | null
          channel?: string | null
          created_at?: string
          id?: string
          model?: string
          notified_at?: string | null
          reasoning?: string | null
          summary?: string
          task_id?: string
          tokens_in?: number | null
          tokens_out?: number | null
          verdict?: Database["public"]["Enums"]["atlas_verdict"]
        }
        Relationships: [
          {
            foreignKeyName: "atlas_decisions_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      atlas_money_shown: {
        Row: {
          amount: number
          agent_id: string
          id: number
          person_id: string
          shown_at: string
        }
        Insert: {
          amount: number
          agent_id: string
          id?: number
          person_id: string
          shown_at?: string
        }
        Update: {
          amount?: number
          agent_id?: string
          id?: number
          person_id?: string
          shown_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "atlas_money_shown_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "atlas_money_shown_person_id_fkey"
            columns: ["person_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      audit_log: {
        Row: {
          action: string
          actor_agent_id: string | null
          actor_key_prefix: string | null
          actor_kind: Database["public"]["Enums"]["audit_actor_kind"]
          actor_mandate_id: string | null
          id: number
          ip: unknown
          metadata: Json
          occurred_at: string
          outcome: Database["public"]["Enums"]["audit_outcome"]
          project_id: string | null
          reason: string | null
          request_id: string | null
          resource: string | null
        }
        Insert: {
          action: string
          actor_agent_id?: string | null
          actor_key_prefix?: string | null
          actor_kind: Database["public"]["Enums"]["audit_actor_kind"]
          actor_mandate_id?: string | null
          id?: never
          ip?: unknown
          metadata?: Json
          occurred_at?: string
          outcome: Database["public"]["Enums"]["audit_outcome"]
          project_id?: string | null
          reason?: string | null
          request_id?: string | null
          resource?: string | null
        }
        Update: {
          action?: string
          actor_agent_id?: string | null
          actor_key_prefix?: string | null
          actor_kind?: Database["public"]["Enums"]["audit_actor_kind"]
          actor_mandate_id?: string | null
          id?: never
          ip?: unknown
          metadata?: Json
          occurred_at?: string
          outcome?: Database["public"]["Enums"]["audit_outcome"]
          project_id?: string | null
          reason?: string | null
          request_id?: string | null
          resource?: string | null
        }
        Relationships: []
      }
      board_projects: {
        Row: {
          board_id: string
          created_at: string
          label: string | null
          project_id: string
          style: Json
        }
        Insert: {
          board_id: string
          created_at?: string
          label?: string | null
          project_id: string
          style?: Json
        }
        Update: {
          board_id?: string
          created_at?: string
          label?: string | null
          project_id?: string
          style?: Json
        }
        Relationships: [
          {
            foreignKeyName: "board_projects_board_id_fkey"
            columns: ["board_id"]
            isOneToOne: false
            referencedRelation: "boards"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "board_projects_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "project_stats"
            referencedColumns: ["project_id"]
          },
          {
            foreignKeyName: "board_projects_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      boards: {
        Row: {
          colour: Database["public"]["Enums"]["tag_colour"]
          created_at: string
          id: string
          image_opacity: number
          image_path: string | null
          image_thumb_path: string | null
          node_height: number | null
          node_width: number | null
          position: Json | null
          slug: string
          status: string
          title: string
          updated_at: string
        }
        Insert: {
          colour?: Database["public"]["Enums"]["tag_colour"]
          created_at?: string
          id?: string
          image_opacity?: number
          image_path?: string | null
          image_thumb_path?: string | null
          node_height?: number | null
          node_width?: number | null
          position?: Json | null
          slug: string
          status?: string
          title: string
          updated_at?: string
        }
        Update: {
          colour?: Database["public"]["Enums"]["tag_colour"]
          created_at?: string
          id?: string
          image_opacity?: number
          image_path?: string | null
          image_thumb_path?: string | null
          node_height?: number | null
          node_width?: number | null
          position?: Json | null
          slug?: string
          status?: string
          title?: string
          updated_at?: string
        }
        Relationships: []
      }
      calendar_event_contacts: {
        Row: {
          contact_id: string
          created_at: string
          event_id: string
        }
        Insert: {
          contact_id: string
          created_at?: string
          event_id: string
        }
        Update: {
          contact_id?: string
          created_at?: string
          event_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "calendar_event_contacts_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "calendar_event_contacts_event_id_fkey"
            columns: ["event_id"]
            isOneToOne: false
            referencedRelation: "calendar_events"
            referencedColumns: ["id"]
          },
        ]
      }
      calendar_events: {
        Row: {
          all_day: boolean
          created_at: string
          created_by: string
          description_md: string | null
          ends_at: string
          id: string
          invite_error: string | null
          invite_sent_at: string | null
          invite_status: string
          location: string | null
          project_id: string | null
          remind_at: string | null
          reminded_at: string | null
          sequence: number
          starts_at: string
          status: string
          task_id: string | null
          timezone: string
          title: string
          uid: string
          updated_at: string
        }
        Insert: {
          all_day?: boolean
          created_at?: string
          created_by: string
          description_md?: string | null
          ends_at: string
          id?: string
          invite_error?: string | null
          invite_sent_at?: string | null
          invite_status?: string
          location?: string | null
          project_id?: string | null
          remind_at?: string | null
          reminded_at?: string | null
          sequence?: number
          starts_at: string
          status?: string
          task_id?: string | null
          timezone?: string
          title: string
          uid: string
          updated_at?: string
        }
        Update: {
          all_day?: boolean
          created_at?: string
          created_by?: string
          description_md?: string | null
          ends_at?: string
          id?: string
          invite_error?: string | null
          invite_sent_at?: string | null
          invite_status?: string
          location?: string | null
          project_id?: string | null
          remind_at?: string | null
          reminded_at?: string | null
          sequence?: number
          starts_at?: string
          status?: string
          task_id?: string | null
          timezone?: string
          title?: string
          uid?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "calendar_events_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "project_stats"
            referencedColumns: ["project_id"]
          },
          {
            foreignKeyName: "calendar_events_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "calendar_events_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      contact_emails: {
        Row: {
          contact_id: string
          created_at: string
          email: string
          is_primary: boolean
        }
        Insert: {
          contact_id: string
          created_at?: string
          email: string
          is_primary?: boolean
        }
        Update: {
          contact_id?: string
          created_at?: string
          email?: string
          is_primary?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "contact_emails_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
        ]
      }
      contacts: {
        Row: {
          archived_at: string | null
          created_at: string
          created_by: string
          id: string
          job_title: string | null
          name: string
          notes_md: string | null
          organization_id: string | null
          phones: string[]
          tags: string[]
          updated_at: string
        }
        Insert: {
          archived_at?: string | null
          created_at?: string
          created_by?: string
          id?: string
          job_title?: string | null
          name: string
          notes_md?: string | null
          organization_id?: string | null
          phones?: string[]
          tags?: string[]
          updated_at?: string
        }
        Update: {
          archived_at?: string | null
          created_at?: string
          created_by?: string
          id?: string
          job_title?: string | null
          name?: string
          notes_md?: string | null
          organization_id?: string | null
          phones?: string[]
          tags?: string[]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "contacts_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      cron_heartbeats: {
        Row: {
          job: string
          last_run_at: string
        }
        Insert: {
          job: string
          last_run_at?: string
        }
        Update: {
          job?: string
          last_run_at?: string
        }
        Relationships: []
      }
      gateway_priced_models: {
        Row: {
          eur_in_per_mtok: number
          eur_out_per_mtok: number
          model: string
          provider: string
          updated_at: string
        }
        Insert: {
          eur_in_per_mtok: number
          eur_out_per_mtok: number
          model: string
          provider: string
          updated_at?: string
        }
        Update: {
          eur_in_per_mtok?: number
          eur_out_per_mtok?: number
          model?: string
          provider?: string
          updated_at?: string
        }
        Relationships: []
      }
      torrelume_bot_messages: {
        Row: {
          chat_id: number
          grant_id: string
          message_id: number
          sent_at: string
          settled_at: string | null
        }
        Insert: {
          chat_id: number
          grant_id: string
          message_id: number
          sent_at?: string
          settled_at?: string | null
        }
        Update: {
          chat_id?: number
          grant_id?: string
          message_id?: number
          sent_at?: string
          settled_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "torrelume_bot_messages_grant_id_fkey"
            columns: ["grant_id"]
            isOneToOne: true
            referencedRelation: "mail_grants"
            referencedColumns: ["id"]
          },
        ]
      }
      torrelume_bot_nonces: {
        Row: {
          created_at: string
          decision: string
          expires_at: string
          grant_id: string
          id: number
          minutes: number | null
          nonce_hash: string
          scope: Database["public"]["Enums"]["mail_grant_scope"] | null
          used_at: string | null
        }
        Insert: {
          created_at?: string
          decision: string
          expires_at: string
          grant_id: string
          id?: never
          minutes?: number | null
          nonce_hash: string
          scope?: Database["public"]["Enums"]["mail_grant_scope"] | null
          used_at?: string | null
        }
        Update: {
          created_at?: string
          decision?: string
          expires_at?: string
          grant_id?: string
          id?: never
          minutes?: number | null
          nonce_hash?: string
          scope?: Database["public"]["Enums"]["mail_grant_scope"] | null
          used_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "torrelume_bot_nonces_grant_id_fkey"
            columns: ["grant_id"]
            isOneToOne: false
            referencedRelation: "mail_grants"
            referencedColumns: ["id"]
          },
        ]
      }
      torrelume_bot_state: {
        Row: {
          id: number
          update_offset: number
          updated_at: string
        }
        Insert: {
          id?: number
          update_offset?: number
          updated_at?: string
        }
        Update: {
          id?: number
          update_offset?: number
          updated_at?: string
        }
        Relationships: []
      }
      interaction_contacts: {
        Row: {
          contact_id: string
          interaction_id: string
        }
        Insert: {
          contact_id: string
          interaction_id: string
        }
        Update: {
          contact_id?: string
          interaction_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "interaction_contacts_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "interaction_contacts_interaction_id_fkey"
            columns: ["interaction_id"]
            isOneToOne: false
            referencedRelation: "interactions"
            referencedColumns: ["id"]
          },
        ]
      }
      interaction_transcripts: {
        Row: {
          body_md: string
          created_at: string
          interaction_id: string
        }
        Insert: {
          body_md: string
          created_at?: string
          interaction_id: string
        }
        Update: {
          body_md?: string
          created_at?: string
          interaction_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "interaction_transcripts_interaction_id_fkey"
            columns: ["interaction_id"]
            isOneToOne: true
            referencedRelation: "interactions"
            referencedColumns: ["id"]
          },
        ]
      }
      interactions: {
        Row: {
          ai_summary_md: string | null
          calendar_event_id: string | null
          created_at: string
          created_by: string
          direction: string | null
          duration_min: number | null
          follow_up_task_id: string | null
          id: string
          kind: string
          mail_account_id: string | null
          mail_from: string | null
          mail_mailbox: string | null
          mail_message_id: string | null
          mail_uid: number | null
          next_step: string | null
          next_step_due: string | null
          occurred_at: string
          outcome: string | null
          project_id: string | null
          source: string
          subject: string | null
          summary_md: string | null
          updated_at: string
        }
        Insert: {
          ai_summary_md?: string | null
          calendar_event_id?: string | null
          created_at?: string
          created_by: string
          direction?: string | null
          duration_min?: number | null
          follow_up_task_id?: string | null
          id?: string
          kind: string
          mail_account_id?: string | null
          mail_from?: string | null
          mail_mailbox?: string | null
          mail_message_id?: string | null
          mail_uid?: number | null
          next_step?: string | null
          next_step_due?: string | null
          occurred_at?: string
          outcome?: string | null
          project_id?: string | null
          source?: string
          subject?: string | null
          summary_md?: string | null
          updated_at?: string
        }
        Update: {
          ai_summary_md?: string | null
          calendar_event_id?: string | null
          created_at?: string
          created_by?: string
          direction?: string | null
          duration_min?: number | null
          follow_up_task_id?: string | null
          id?: string
          kind?: string
          mail_account_id?: string | null
          mail_from?: string | null
          mail_mailbox?: string | null
          mail_message_id?: string | null
          mail_uid?: number | null
          next_step?: string | null
          next_step_due?: string | null
          occurred_at?: string
          outcome?: string | null
          project_id?: string | null
          source?: string
          subject?: string | null
          summary_md?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "interactions_calendar_event_id_fkey"
            columns: ["calendar_event_id"]
            isOneToOne: false
            referencedRelation: "calendar_events"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "interactions_follow_up_task_id_fkey"
            columns: ["follow_up_task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "interactions_mail_account_id_fkey"
            columns: ["mail_account_id"]
            isOneToOne: false
            referencedRelation: "mail_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "interactions_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "project_stats"
            referencedColumns: ["project_id"]
          },
          {
            foreignKeyName: "interactions_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      mail_accounts: {
        Row: {
          append_sent: boolean
          created_at: string
          email: string
          from_name: string | null
          id: string
          imap_host: string
          imap_port: number
          imap_tls: boolean
          label: string
          password_secret_id: string | null
          signature_html: string | null
          smtp_host: string
          smtp_port: number
          smtp_tls: boolean
          sort_order: number
          updated_at: string
          username: string
        }
        Insert: {
          append_sent?: boolean
          created_at?: string
          email: string
          from_name?: string | null
          id?: string
          imap_host: string
          imap_port?: number
          imap_tls?: boolean
          label: string
          password_secret_id?: string | null
          signature_html?: string | null
          smtp_host: string
          smtp_port?: number
          smtp_tls?: boolean
          sort_order?: number
          updated_at?: string
          username: string
        }
        Update: {
          append_sent?: boolean
          created_at?: string
          email?: string
          from_name?: string | null
          id?: string
          imap_host?: string
          imap_port?: number
          imap_tls?: boolean
          label?: string
          password_secret_id?: string | null
          signature_html?: string | null
          smtp_host?: string
          smtp_port?: number
          smtp_tls?: boolean
          sort_order?: number
          updated_at?: string
          username?: string
        }
        Relationships: []
      }
      mail_agent_accounts: {
        Row: {
          account_id: string
          allowed_at: string
          allowed_by: string | null
        }
        Insert: {
          account_id: string
          allowed_at?: string
          allowed_by?: string | null
        }
        Update: {
          account_id?: string
          allowed_at?: string
          allowed_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "mail_agent_accounts_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: true
            referencedRelation: "mail_accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      mail_digests: {
        Row: {
          digest: Json | null
          finished_at: string | null
          grant_id: string | null
          id: string
          reason: string | null
          slot_at: string
          started_at: string
          status: string
        }
        Insert: {
          digest?: Json | null
          finished_at?: string | null
          grant_id?: string | null
          id?: string
          reason?: string | null
          slot_at: string
          started_at?: string
          status?: string
        }
        Update: {
          digest?: Json | null
          finished_at?: string | null
          grant_id?: string | null
          id?: string
          reason?: string | null
          slot_at?: string
          started_at?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "mail_digests_grant_id_fkey"
            columns: ["grant_id"]
            isOneToOne: false
            referencedRelation: "mail_grants"
            referencedColumns: ["id"]
          },
        ]
      }
      mail_grant_uses: {
        Row: {
          account_id: string | null
          action: string
          api_key_id: string | null
          at: string
          draft_message_id: string | null
          folder: string | null
          grant_id: string | null
          id: number
          messages: number
          outcome: Database["public"]["Enums"]["audit_outcome"]
          reason: string | null
          repeats: number
          uids: number[] | null
        }
        Insert: {
          account_id?: string | null
          action: string
          api_key_id?: string | null
          at?: string
          draft_message_id?: string | null
          folder?: string | null
          grant_id?: string | null
          id?: never
          messages: number
          outcome: Database["public"]["Enums"]["audit_outcome"]
          reason?: string | null
          repeats?: number
          uids?: number[] | null
        }
        Update: {
          account_id?: string | null
          action?: string
          api_key_id?: string | null
          at?: string
          draft_message_id?: string | null
          folder?: string | null
          grant_id?: string | null
          id?: never
          messages?: number
          outcome?: Database["public"]["Enums"]["audit_outcome"]
          reason?: string | null
          repeats?: number
          uids?: number[] | null
        }
        Relationships: [
          {
            foreignKeyName: "mail_grant_uses_grant_id_fkey"
            columns: ["grant_id"]
            isOneToOne: false
            referencedRelation: "mail_grants"
            referencedColumns: ["id"]
          },
        ]
      }
      mail_grants: {
        Row: {
          account_ids: string[]
          api_key_id: string
          bodies_read: number
          closed_at: string | null
          closed_reason: string | null
          closing_notified_at: string | null
          decided_at: string | null
          decided_via:
            | Database["public"]["Enums"]["mail_grant_decided_via"]
            | null
          drafts_saved: number
          expires_at: string | null
          headers_listed: number
          id: string
          minutes: number
          opened_at: string | null
          opened_by: string
          pending_until: string
          reason: string | null
          requested_at: string
          scope: Database["public"]["Enums"]["mail_grant_scope"]
          status: Database["public"]["Enums"]["mail_grant_status"]
        }
        Insert: {
          account_ids: string[]
          api_key_id: string
          bodies_read?: number
          closed_at?: string | null
          closed_reason?: string | null
          closing_notified_at?: string | null
          decided_at?: string | null
          decided_via?:
            | Database["public"]["Enums"]["mail_grant_decided_via"]
            | null
          drafts_saved?: number
          expires_at?: string | null
          headers_listed?: number
          id?: string
          minutes: number
          opened_at?: string | null
          opened_by: string
          pending_until?: string
          reason?: string | null
          requested_at?: string
          scope: Database["public"]["Enums"]["mail_grant_scope"]
          status?: Database["public"]["Enums"]["mail_grant_status"]
        }
        Update: {
          account_ids?: string[]
          api_key_id?: string
          bodies_read?: number
          closed_at?: string | null
          closed_reason?: string | null
          closing_notified_at?: string | null
          decided_at?: string | null
          decided_via?:
            | Database["public"]["Enums"]["mail_grant_decided_via"]
            | null
          drafts_saved?: number
          expires_at?: string | null
          headers_listed?: number
          id?: string
          minutes?: number
          opened_at?: string | null
          opened_by?: string
          pending_until?: string
          reason?: string | null
          requested_at?: string
          scope?: Database["public"]["Enums"]["mail_grant_scope"]
          status?: Database["public"]["Enums"]["mail_grant_status"]
        }
        Relationships: [
          {
            foreignKeyName: "mail_grants_api_key_id_fkey"
            columns: ["api_key_id"]
            isOneToOne: false
            referencedRelation: "api_keys"
            referencedColumns: ["id"]
          },
        ]
      }
      mail_message_tags: {
        Row: {
          account_id: string
          created_at: string
          from_addr: string | null
          from_name: string | null
          mailbox: string
          message_id: string
          sent_at: string | null
          subject: string | null
          tag_id: string
          uid: number
        }
        Insert: {
          account_id: string
          created_at?: string
          from_addr?: string | null
          from_name?: string | null
          mailbox: string
          message_id: string
          sent_at?: string | null
          subject?: string | null
          tag_id: string
          uid: number
        }
        Update: {
          account_id?: string
          created_at?: string
          from_addr?: string | null
          from_name?: string | null
          mailbox?: string
          message_id?: string
          sent_at?: string | null
          subject?: string | null
          tag_id?: string
          uid?: number
        }
        Relationships: [
          {
            foreignKeyName: "mail_message_tags_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "mail_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "mail_message_tags_tag_id_fkey"
            columns: ["tag_id"]
            isOneToOne: false
            referencedRelation: "mail_tags"
            referencedColumns: ["id"]
          },
        ]
      }
      mail_outbox: {
        Row: {
          account_id: string
          bcc_addrs: string[]
          cc_addrs: string[]
          claimed_at: string | null
          created_at: string
          envelope_to: string[]
          id: string
          message_id: string
          reason: string | null
          send_at: string
          sent_at: string | null
          size_bytes: number
          status: string
          storage_path: string | null
          subject: string
          to_addrs: string[]
          updated_at: string
        }
        Insert: {
          account_id: string
          bcc_addrs?: string[]
          cc_addrs?: string[]
          claimed_at?: string | null
          created_at?: string
          envelope_to: string[]
          id: string
          message_id: string
          reason?: string | null
          send_at: string
          sent_at?: string | null
          size_bytes: number
          status?: string
          storage_path?: string | null
          subject?: string
          to_addrs?: string[]
          updated_at?: string
        }
        Update: {
          account_id?: string
          bcc_addrs?: string[]
          cc_addrs?: string[]
          claimed_at?: string | null
          created_at?: string
          envelope_to?: string[]
          id?: string
          message_id?: string
          reason?: string | null
          send_at?: string
          sent_at?: string | null
          size_bytes?: number
          status?: string
          storage_path?: string | null
          subject?: string
          to_addrs?: string[]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "mail_outbox_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "mail_accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      mail_rule_cursors: {
        Row: {
          account_id: string
          last_uid: number
          uidvalidity: number
          updated_at: string
        }
        Insert: {
          account_id: string
          last_uid: number
          uidvalidity: number
          updated_at?: string
        }
        Update: {
          account_id?: string
          last_uid?: number
          uidvalidity?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "mail_rule_cursors_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: true
            referencedRelation: "mail_accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      mail_rules: {
        Row: {
          account_id: string | null
          created_at: string
          enabled: boolean
          from_contains: string | null
          has_attachment: boolean | null
          id: string
          link_project_id: string | null
          mark_read: boolean
          match: string
          move_to: string | null
          name: string
          sort_order: number
          subject_contains: string | null
          tag_id: string | null
          to_contains: string | null
          updated_at: string
        }
        Insert: {
          account_id?: string | null
          created_at?: string
          enabled?: boolean
          from_contains?: string | null
          has_attachment?: boolean | null
          id?: string
          link_project_id?: string | null
          mark_read?: boolean
          match?: string
          move_to?: string | null
          name: string
          sort_order?: number
          subject_contains?: string | null
          tag_id?: string | null
          to_contains?: string | null
          updated_at?: string
        }
        Update: {
          account_id?: string | null
          created_at?: string
          enabled?: boolean
          from_contains?: string | null
          has_attachment?: boolean | null
          id?: string
          link_project_id?: string | null
          mark_read?: boolean
          match?: string
          move_to?: string | null
          name?: string
          sort_order?: number
          subject_contains?: string | null
          tag_id?: string | null
          to_contains?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "mail_rules_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "mail_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "mail_rules_link_project_id_fkey"
            columns: ["link_project_id"]
            isOneToOne: false
            referencedRelation: "project_stats"
            referencedColumns: ["project_id"]
          },
          {
            foreignKeyName: "mail_rules_link_project_id_fkey"
            columns: ["link_project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "mail_rules_tag_id_fkey"
            columns: ["tag_id"]
            isOneToOne: false
            referencedRelation: "mail_tags"
            referencedColumns: ["id"]
          },
        ]
      }
      mail_tags: {
        Row: {
          created_at: string
          id: string
          name: string
        }
        Insert: {
          created_at?: string
          id?: string
          name: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
        }
        Relationships: []
      }
      mandate_templates: {
        Row: {
          allowed_models: string[]
          capabilities: Database["public"]["Enums"]["mandate_capability"][]
          description: string
          eur_per_day: number | null
          eur_per_month: number | null
          eur_per_run: number | null
          label: string
          meter: Database["public"]["Enums"]["usage_meter"]
          role: Database["public"]["Enums"]["mandate_role"]
          tokens_per_minute: number | null
          updated_at: string
        }
        Insert: {
          allowed_models?: string[]
          capabilities?: Database["public"]["Enums"]["mandate_capability"][]
          description?: string
          eur_per_day?: number | null
          eur_per_month?: number | null
          eur_per_run?: number | null
          label: string
          meter?: Database["public"]["Enums"]["usage_meter"]
          role: Database["public"]["Enums"]["mandate_role"]
          tokens_per_minute?: number | null
          updated_at?: string
        }
        Update: {
          allowed_models?: string[]
          capabilities?: Database["public"]["Enums"]["mandate_capability"][]
          description?: string
          eur_per_day?: number | null
          eur_per_month?: number | null
          eur_per_run?: number | null
          label?: string
          meter?: Database["public"]["Enums"]["usage_meter"]
          role?: Database["public"]["Enums"]["mandate_role"]
          tokens_per_minute?: number | null
          updated_at?: string
        }
        Relationships: []
      }
      mandates: {
        Row: {
          agent_id: string
          allowed_models: string[]
          capabilities: Database["public"]["Enums"]["mandate_capability"][]
          created_at: string
          created_by: string | null
          eur_per_day: number | null
          eur_per_month: number | null
          eur_per_run: number | null
          expires_at: string
          gateway_key_id: string | null
          id: string
          meter: Database["public"]["Enums"]["usage_meter"]
          paused_reason: string | null
          project_ids: string[]
          role: Database["public"]["Enums"]["mandate_role"] | null
          status: Database["public"]["Enums"]["mandate_status"]
          status_changed_at: string | null
          tokens_per_minute: number | null
          updated_at: string
        }
        Insert: {
          agent_id: string
          allowed_models?: string[]
          capabilities?: Database["public"]["Enums"]["mandate_capability"][]
          created_at?: string
          created_by?: string | null
          eur_per_day?: number | null
          eur_per_month?: number | null
          eur_per_run?: number | null
          expires_at?: string
          gateway_key_id?: string | null
          id?: string
          meter?: Database["public"]["Enums"]["usage_meter"]
          paused_reason?: string | null
          project_ids?: string[]
          role?: Database["public"]["Enums"]["mandate_role"] | null
          status?: Database["public"]["Enums"]["mandate_status"]
          status_changed_at?: string | null
          tokens_per_minute?: number | null
          updated_at?: string
        }
        Update: {
          agent_id?: string
          allowed_models?: string[]
          capabilities?: Database["public"]["Enums"]["mandate_capability"][]
          created_at?: string
          created_by?: string | null
          eur_per_day?: number | null
          eur_per_month?: number | null
          eur_per_run?: number | null
          expires_at?: string
          gateway_key_id?: string | null
          id?: string
          meter?: Database["public"]["Enums"]["usage_meter"]
          paused_reason?: string | null
          project_ids?: string[]
          role?: Database["public"]["Enums"]["mandate_role"] | null
          status?: Database["public"]["Enums"]["mandate_status"]
          status_changed_at?: string | null
          tokens_per_minute?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "mandates_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      organization_domains: {
        Row: {
          created_at: string
          domain: string
          organization_id: string
        }
        Insert: {
          created_at?: string
          domain: string
          organization_id: string
        }
        Update: {
          created_at?: string
          domain?: string
          organization_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "organization_domains_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      organizations: {
        Row: {
          archived_at: string | null
          created_at: string
          created_by: string
          id: string
          kind: string
          name: string
          notes_md: string | null
          phone: string | null
          tags: string[]
          tax_id: string | null
          updated_at: string
          website: string | null
        }
        Insert: {
          archived_at?: string | null
          created_at?: string
          created_by?: string
          id?: string
          kind?: string
          name: string
          notes_md?: string | null
          phone?: string | null
          tags?: string[]
          tax_id?: string | null
          updated_at?: string
          website?: string | null
        }
        Update: {
          archived_at?: string | null
          created_at?: string
          created_by?: string
          id?: string
          kind?: string
          name?: string
          notes_md?: string | null
          phone?: string | null
          tags?: string[]
          tax_id?: string | null
          updated_at?: string
          website?: string | null
        }
        Relationships: []
      }
      profiles: {
        Row: {
          closed_at: string | null
          created_at: string
          email: string
          id: string
          name: string | null
          role: string
        }
        Insert: {
          closed_at?: string | null
          created_at?: string
          email: string
          id: string
          name?: string | null
          role?: string
        }
        Update: {
          closed_at?: string | null
          created_at?: string
          email?: string
          id?: string
          name?: string | null
          role?: string
        }
        Relationships: []
      }
      project_contacts: {
        Row: {
          contact_id: string
          created_at: string
          is_primary: boolean
          project_id: string
          role: string
        }
        Insert: {
          contact_id: string
          created_at?: string
          is_primary?: boolean
          project_id: string
          role?: string
        }
        Update: {
          contact_id?: string
          created_at?: string
          is_primary?: boolean
          project_id?: string
          role?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_contacts_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_contacts_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "project_stats"
            referencedColumns: ["project_id"]
          },
          {
            foreignKeyName: "project_contacts_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      project_edges: {
        Row: {
          created_at: string
          id: string
          kind: Database["public"]["Enums"]["edge_kind"]
          label: string | null
          source_id: string
          style: Json
          target_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          kind?: Database["public"]["Enums"]["edge_kind"]
          label?: string | null
          source_id: string
          style?: Json
          target_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          kind?: Database["public"]["Enums"]["edge_kind"]
          label?: string | null
          source_id?: string
          style?: Json
          target_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_edges_source_id_fkey"
            columns: ["source_id"]
            isOneToOne: false
            referencedRelation: "project_stats"
            referencedColumns: ["project_id"]
          },
          {
            foreignKeyName: "project_edges_source_id_fkey"
            columns: ["source_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_edges_target_id_fkey"
            columns: ["target_id"]
            isOneToOne: false
            referencedRelation: "project_stats"
            referencedColumns: ["project_id"]
          },
          {
            foreignKeyName: "project_edges_target_id_fkey"
            columns: ["target_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      project_links: {
        Row: {
          created_at: string
          id: string
          kind: Database["public"]["Enums"]["link_kind"]
          label: string | null
          meta: Json
          project_id: string
          sort_order: number
          url: string
        }
        Insert: {
          created_at?: string
          id?: string
          kind?: Database["public"]["Enums"]["link_kind"]
          label?: string | null
          meta?: Json
          project_id: string
          sort_order?: number
          url: string
        }
        Update: {
          created_at?: string
          id?: string
          kind?: Database["public"]["Enums"]["link_kind"]
          label?: string | null
          meta?: Json
          project_id?: string
          sort_order?: number
          url?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_links_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "project_stats"
            referencedColumns: ["project_id"]
          },
          {
            foreignKeyName: "project_links_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      project_money: {
        Row: {
          agreed_value: number | null
          created_at: string
          currency: string
          note_md: string
          project_id: string
          updated_at: string
        }
        Insert: {
          agreed_value?: number | null
          created_at?: string
          currency?: string
          note_md?: string
          project_id: string
          updated_at?: string
        }
        Update: {
          agreed_value?: number | null
          created_at?: string
          currency?: string
          note_md?: string
          project_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_money_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: true
            referencedRelation: "project_stats"
            referencedColumns: ["project_id"]
          },
          {
            foreignKeyName: "project_money_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: true
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      project_money_lines: {
        Row: {
          amount: number
          created_at: string
          created_by: string
          document_url: string | null
          due_on: string | null
          id: string
          issued_on: string | null
          kind: string
          label: string
          paid_on: string | null
          project_id: string
          status: string
          updated_at: string
        }
        Insert: {
          amount: number
          created_at?: string
          created_by?: string
          document_url?: string | null
          due_on?: string | null
          id?: string
          issued_on?: string | null
          kind: string
          label: string
          paid_on?: string | null
          project_id: string
          status?: string
          updated_at?: string
        }
        Update: {
          amount?: number
          created_at?: string
          created_by?: string
          document_url?: string | null
          due_on?: string | null
          id?: string
          issued_on?: string | null
          kind?: string
          label?: string
          paid_on?: string | null
          project_id?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_money_lines_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "project_stats"
            referencedColumns: ["project_id"]
          },
          {
            foreignKeyName: "project_money_lines_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      project_notes: {
        Row: {
          author_kind: string
          author_label: string
          author_profile_id: string | null
          author_token_hash: string | null
          body_md: string
          category: Database["public"]["Enums"]["note_category"]
          created_at: string
          id: string
          is_money: boolean
          project_id: string
          share_link_id: string | null
          source: string
          tags: string[]
          updated_at: string
        }
        Insert: {
          author_kind?: string
          author_label?: string
          author_profile_id?: string | null
          author_token_hash?: string | null
          body_md: string
          category?: Database["public"]["Enums"]["note_category"]
          created_at?: string
          id?: string
          is_money?: boolean
          project_id: string
          share_link_id?: string | null
          source?: string
          tags?: string[]
          updated_at?: string
        }
        Update: {
          author_kind?: string
          author_label?: string
          author_profile_id?: string | null
          author_token_hash?: string | null
          body_md?: string
          category?: Database["public"]["Enums"]["note_category"]
          created_at?: string
          id?: string
          is_money?: boolean
          project_id?: string
          share_link_id?: string | null
          source?: string
          tags?: string[]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_notes_author_profile_id_fkey"
            columns: ["author_profile_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_notes_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "project_stats"
            referencedColumns: ["project_id"]
          },
          {
            foreignKeyName: "project_notes_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_notes_share_link_id_fkey"
            columns: ["share_link_id"]
            isOneToOne: false
            referencedRelation: "share_links"
            referencedColumns: ["id"]
          },
        ]
      }
      project_phase_history: {
        Row: {
          actor: string
          changed_at: string
          evidence_url: string | null
          from_phase: Database["public"]["Enums"]["project_phase"]
          id: number
          mandate_id: string | null
          note: string | null
          project_id: string
          to_phase: Database["public"]["Enums"]["project_phase"]
        }
        Insert: {
          actor: string
          changed_at?: string
          evidence_url?: string | null
          from_phase: Database["public"]["Enums"]["project_phase"]
          id?: never
          mandate_id?: string | null
          note?: string | null
          project_id: string
          to_phase: Database["public"]["Enums"]["project_phase"]
        }
        Update: {
          actor?: string
          changed_at?: string
          evidence_url?: string | null
          from_phase?: Database["public"]["Enums"]["project_phase"]
          id?: never
          mandate_id?: string | null
          note?: string | null
          project_id?: string
          to_phase?: Database["public"]["Enums"]["project_phase"]
        }
        Relationships: [
          {
            foreignKeyName: "project_phase_history_mandate_id_fkey"
            columns: ["mandate_id"]
            isOneToOne: false
            referencedRelation: "mandates"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_phase_history_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "project_stats"
            referencedColumns: ["project_id"]
          },
          {
            foreignKeyName: "project_phase_history_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      project_repos: {
        Row: {
          created_at: string
          id: string
          ordinal: number
          project_id: string
          repo_name: string
          repo_url: string
        }
        Insert: {
          created_at?: string
          id?: string
          ordinal?: number
          project_id: string
          repo_name: string
          repo_url: string
        }
        Update: {
          created_at?: string
          id?: string
          ordinal?: number
          project_id?: string
          repo_name?: string
          repo_url?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_repos_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "project_stats"
            referencedColumns: ["project_id"]
          },
          {
            foreignKeyName: "project_repos_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      project_tags: {
        Row: {
          created_at: string
          project_id: string
          tag_id: string
        }
        Insert: {
          created_at?: string
          project_id: string
          tag_id: string
        }
        Update: {
          created_at?: string
          project_id?: string
          tag_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_tags_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "project_stats"
            referencedColumns: ["project_id"]
          },
          {
            foreignKeyName: "project_tags_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_tags_tag_id_fkey"
            columns: ["tag_id"]
            isOneToOne: false
            referencedRelation: "tags"
            referencedColumns: ["id"]
          },
        ]
      }
      projects: {
        Row: {
          archived_at: string | null
          context_md: string
          cover_opacity: number
          cover_path: string | null
          cover_thumb_path: string | null
          created_at: string
          goals_md: string
          id: string
          name: string
          node_size: number | null
          phase: Database["public"]["Enums"]["project_phase"]
          phase_note: string | null
          phase_updated_at: string | null
          phase_updated_by: string | null
          position_x: number
          position_y: number
          slug: string
          status: string
          summary: string | null
          updated_at: string
        }
        Insert: {
          archived_at?: string | null
          context_md?: string
          cover_opacity?: number
          cover_path?: string | null
          cover_thumb_path?: string | null
          created_at?: string
          goals_md?: string
          id?: string
          name: string
          node_size?: number | null
          phase?: Database["public"]["Enums"]["project_phase"]
          phase_note?: string | null
          phase_updated_at?: string | null
          phase_updated_by?: string | null
          position_x?: number
          position_y?: number
          slug: string
          status?: string
          summary?: string | null
          updated_at?: string
        }
        Update: {
          archived_at?: string | null
          context_md?: string
          cover_opacity?: number
          cover_path?: string | null
          cover_thumb_path?: string | null
          created_at?: string
          goals_md?: string
          id?: string
          name?: string
          node_size?: number | null
          phase?: Database["public"]["Enums"]["project_phase"]
          phase_note?: string | null
          phase_updated_at?: string | null
          phase_updated_by?: string | null
          position_x?: number
          position_y?: number
          slug?: string
          status?: string
          summary?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      regions: {
        Row: {
          colour: Database["public"]["Enums"]["tag_colour"]
          created_at: string
          height: number
          id: string
          opacity: number
          title: string
          updated_at: string
          width: number
          x: number
          y: number
          z_index: number
        }
        Insert: {
          colour?: Database["public"]["Enums"]["tag_colour"]
          created_at?: string
          height: number
          id?: string
          opacity?: number
          title?: string
          updated_at?: string
          width: number
          x: number
          y: number
          z_index?: number
        }
        Update: {
          colour?: Database["public"]["Enums"]["tag_colour"]
          created_at?: string
          height?: number
          id?: string
          opacity?: number
          title?: string
          updated_at?: string
          width?: number
          x?: number
          y?: number
          z_index?: number
        }
        Relationships: []
      }
      reports: {
        Row: {
          author_agent_id: string | null
          author_kind: string
          author_mandate_id: string | null
          body_md: string
          created_at: string
          id: string
          is_money: boolean
          project_id: string
          series_id: string
          superseded_by: string | null
          task_id: string | null
          title: string
          version: number
        }
        Insert: {
          author_agent_id?: string | null
          author_kind: string
          author_mandate_id?: string | null
          body_md: string
          created_at?: string
          id?: string
          is_money?: boolean
          project_id: string
          series_id?: string
          superseded_by?: string | null
          task_id?: string | null
          title: string
          version?: number
        }
        Update: {
          author_agent_id?: string | null
          author_kind?: string
          author_mandate_id?: string | null
          body_md?: string
          created_at?: string
          id?: string
          is_money?: boolean
          project_id?: string
          series_id?: string
          superseded_by?: string | null
          task_id?: string | null
          title?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "reports_author_agent_id_fkey"
            columns: ["author_agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reports_author_mandate_id_fkey"
            columns: ["author_mandate_id"]
            isOneToOne: false
            referencedRelation: "mandates"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reports_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "project_stats"
            referencedColumns: ["project_id"]
          },
          {
            foreignKeyName: "reports_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reports_superseded_by_fkey"
            columns: ["superseded_by"]
            isOneToOne: false
            referencedRelation: "reports"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reports_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      sentinel_events: {
        Row: {
          action_taken: Database["public"]["Enums"]["sentinel_action"]
          created_at: string
          detail: Json
          id: number
          notified_at: string | null
          resolved_at: string | null
          rule: string
          severity: Database["public"]["Enums"]["sentinel_severity"]
          subject_agent_id: string | null
          subject_mandate_id: string | null
          subject_project_id: string | null
        }
        Insert: {
          action_taken?: Database["public"]["Enums"]["sentinel_action"]
          created_at?: string
          detail?: Json
          id?: never
          notified_at?: string | null
          resolved_at?: string | null
          rule: string
          severity: Database["public"]["Enums"]["sentinel_severity"]
          subject_agent_id?: string | null
          subject_mandate_id?: string | null
          subject_project_id?: string | null
        }
        Update: {
          action_taken?: Database["public"]["Enums"]["sentinel_action"]
          created_at?: string
          detail?: Json
          id?: never
          notified_at?: string | null
          resolved_at?: string | null
          rule?: string
          severity?: Database["public"]["Enums"]["sentinel_severity"]
          subject_agent_id?: string | null
          subject_mandate_id?: string | null
          subject_project_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "sentinel_events_subject_agent_id_fkey"
            columns: ["subject_agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sentinel_events_subject_mandate_id_fkey"
            columns: ["subject_mandate_id"]
            isOneToOne: false
            referencedRelation: "mandates"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sentinel_events_subject_project_id_fkey"
            columns: ["subject_project_id"]
            isOneToOne: false
            referencedRelation: "project_stats"
            referencedColumns: ["project_id"]
          },
          {
            foreignKeyName: "sentinel_events_subject_project_id_fkey"
            columns: ["subject_project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      service_heartbeats: {
        Row: {
          beat_at: string
          beats: number
          detail: Json
          prev_beat_at: string | null
          service: string
        }
        Insert: {
          beat_at?: string
          beats?: number
          detail?: Json
          prev_beat_at?: string | null
          service: string
        }
        Update: {
          beat_at?: string
          beats?: number
          detail?: Json
          prev_beat_at?: string | null
          service?: string
        }
        Relationships: []
      }
      share_links: {
        Row: {
          can_complete: boolean
          can_notes: boolean
          created_at: string
          expires_at: string | null
          id: string
          label: string
          last_used_at: string | null
          project_id: string | null
          revoked_at: string | null
          scope: Database["public"]["Enums"]["share_scope"]
          task_ids: string[] | null
          token_hash: string
          uses: number
        }
        Insert: {
          can_complete?: boolean
          can_notes?: boolean
          created_at?: string
          expires_at?: string | null
          id?: string
          label: string
          last_used_at?: string | null
          project_id?: string | null
          revoked_at?: string | null
          scope: Database["public"]["Enums"]["share_scope"]
          task_ids?: string[] | null
          token_hash: string
          uses?: number
        }
        Update: {
          can_complete?: boolean
          can_notes?: boolean
          created_at?: string
          expires_at?: string | null
          id?: string
          label?: string
          last_used_at?: string | null
          project_id?: string | null
          revoked_at?: string | null
          scope?: Database["public"]["Enums"]["share_scope"]
          task_ids?: string[] | null
          token_hash?: string
          uses?: number
        }
        Relationships: [
          {
            foreignKeyName: "share_links_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "project_stats"
            referencedColumns: ["project_id"]
          },
          {
            foreignKeyName: "share_links_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      tags: {
        Row: {
          colour: Database["public"]["Enums"]["tag_colour"]
          created_at: string
          id: string
          name: string
          position: Json
          slug: string
        }
        Insert: {
          colour?: Database["public"]["Enums"]["tag_colour"]
          created_at?: string
          id?: string
          name: string
          position?: Json
          slug: string
        }
        Update: {
          colour?: Database["public"]["Enums"]["tag_colour"]
          created_at?: string
          id?: string
          name?: string
          position?: Json
          slug?: string
        }
        Relationships: []
      }
      task_attachments: {
        Row: {
          created_at: string
          created_by: string
          height: number | null
          id: string
          kind: Database["public"]["Enums"]["attachment_kind"]
          label: string | null
          mime: string | null
          size_bytes: number | null
          storage_path: string | null
          task_id: string
          thumb_path: string | null
          url: string | null
          width: number | null
        }
        Insert: {
          created_at?: string
          created_by?: string
          height?: number | null
          id?: string
          kind: Database["public"]["Enums"]["attachment_kind"]
          label?: string | null
          mime?: string | null
          size_bytes?: number | null
          storage_path?: string | null
          task_id: string
          thumb_path?: string | null
          url?: string | null
          width?: number | null
        }
        Update: {
          created_at?: string
          created_by?: string
          height?: number | null
          id?: string
          kind?: Database["public"]["Enums"]["attachment_kind"]
          label?: string | null
          mime?: string | null
          size_bytes?: number | null
          storage_path?: string | null
          task_id?: string
          thumb_path?: string | null
          url?: string | null
          width?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "task_attachments_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      task_events: {
        Row: {
          actor: string
          created_at: string
          id: number
          payload: Json
          task_id: string
          type: string
        }
        Insert: {
          actor: string
          created_at?: string
          id?: never
          payload?: Json
          task_id: string
          type: string
        }
        Update: {
          actor?: string
          created_at?: string
          id?: never
          payload?: Json
          task_id?: string
          type?: string
        }
        Relationships: [
          {
            foreignKeyName: "task_events_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      tasks: {
        Row: {
          archived_at: string | null
          assignee_id: string | null
          assignee_type: Database["public"]["Enums"]["assignee_type"]
          completed_at: string | null
          created_at: string
          created_by: string | null
          deadline_at: string | null
          deleted_at: string | null
          description_md: string
          edited_by: string | null
          external_ref: string | null
          id: string
          idempotency_key: string | null
          is_ai_blocker: boolean
          metadata: Json
          origin: Database["public"]["Enums"]["task_origin"]
          parent_task_id: string | null
          priority: Database["public"]["Enums"]["task_priority"]
          project_id: string | null
          repo_id: string | null
          result_md: string | null
          sort_order: number
          source: string | null
          started_at: string | null
          status: Database["public"]["Enums"]["task_status"]
          title: string
          updated_at: string
        }
        Insert: {
          archived_at?: string | null
          assignee_id?: string | null
          assignee_type?: Database["public"]["Enums"]["assignee_type"]
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          deadline_at?: string | null
          deleted_at?: string | null
          description_md?: string
          edited_by?: string | null
          external_ref?: string | null
          id?: string
          idempotency_key?: string | null
          is_ai_blocker?: boolean
          metadata?: Json
          origin?: Database["public"]["Enums"]["task_origin"]
          parent_task_id?: string | null
          priority?: Database["public"]["Enums"]["task_priority"]
          project_id?: string | null
          repo_id?: string | null
          result_md?: string | null
          sort_order?: number
          source?: string | null
          started_at?: string | null
          status?: Database["public"]["Enums"]["task_status"]
          title: string
          updated_at?: string
        }
        Update: {
          archived_at?: string | null
          assignee_id?: string | null
          assignee_type?: Database["public"]["Enums"]["assignee_type"]
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          deadline_at?: string | null
          deleted_at?: string | null
          description_md?: string
          edited_by?: string | null
          external_ref?: string | null
          id?: string
          idempotency_key?: string | null
          is_ai_blocker?: boolean
          metadata?: Json
          origin?: Database["public"]["Enums"]["task_origin"]
          parent_task_id?: string | null
          priority?: Database["public"]["Enums"]["task_priority"]
          project_id?: string | null
          repo_id?: string | null
          result_md?: string | null
          sort_order?: number
          source?: string | null
          started_at?: string | null
          status?: Database["public"]["Enums"]["task_status"]
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tasks_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_assignee_id_fkey"
            columns: ["assignee_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_parent_task_id_fkey"
            columns: ["parent_task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "project_stats"
            referencedColumns: ["project_id"]
          },
          {
            foreignKeyName: "tasks_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_repo_id_fkey"
            columns: ["repo_id"]
            isOneToOne: false
            referencedRelation: "project_repos"
            referencedColumns: ["id"]
          },
        ]
      }
      team_members: {
        Row: {
          created_at: string
          profile_id: string
          team_id: string
        }
        Insert: {
          created_at?: string
          profile_id: string
          team_id: string
        }
        Update: {
          created_at?: string
          profile_id?: string
          team_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "team_members_profile_id_fkey"
            columns: ["profile_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "team_members_team_id_fkey"
            columns: ["team_id"]
            isOneToOne: false
            referencedRelation: "teams"
            referencedColumns: ["id"]
          },
        ]
      }
      teams: {
        Row: {
          created_at: string
          id: string
          name: string
        }
        Insert: {
          created_at?: string
          id?: string
          name: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
        }
        Relationships: []
      }
      usage_ledger: {
        Row: {
          agent_id: string | null
          cached_tokens: number
          cost_eur: number
          external_id: string | null
          five_hour_pct: number | null
          id: number
          input_tokens: number
          latency_ms: number | null
          mandate_id: string | null
          meter: Database["public"]["Enums"]["usage_meter"]
          model: string | null
          occurred_at: string
          outcome: Database["public"]["Enums"]["usage_outcome"]
          output_tokens: number
          project_id: string | null
          provider: string
          recorded_at: string
          resets_at: string | null
          seven_day_pct: number | null
          seven_day_resets_at: string | null
          source: Database["public"]["Enums"]["usage_source"]
        }
        Insert: {
          agent_id?: string | null
          cached_tokens?: number
          cost_eur?: number
          external_id?: string | null
          five_hour_pct?: number | null
          id?: never
          input_tokens?: number
          latency_ms?: number | null
          mandate_id?: string | null
          meter: Database["public"]["Enums"]["usage_meter"]
          model?: string | null
          occurred_at?: string
          outcome?: Database["public"]["Enums"]["usage_outcome"]
          output_tokens?: number
          project_id?: string | null
          provider: string
          recorded_at?: string
          resets_at?: string | null
          seven_day_pct?: number | null
          seven_day_resets_at?: string | null
          source: Database["public"]["Enums"]["usage_source"]
        }
        Update: {
          agent_id?: string | null
          cached_tokens?: number
          cost_eur?: number
          external_id?: string | null
          five_hour_pct?: number | null
          id?: never
          input_tokens?: number
          latency_ms?: number | null
          mandate_id?: string | null
          meter?: Database["public"]["Enums"]["usage_meter"]
          model?: string | null
          occurred_at?: string
          outcome?: Database["public"]["Enums"]["usage_outcome"]
          output_tokens?: number
          project_id?: string | null
          provider?: string
          recorded_at?: string
          resets_at?: string | null
          seven_day_pct?: number | null
          seven_day_resets_at?: string | null
          source?: Database["public"]["Enums"]["usage_source"]
        }
        Relationships: [
          {
            foreignKeyName: "usage_ledger_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "usage_ledger_mandate_id_fkey"
            columns: ["mandate_id"]
            isOneToOne: false
            referencedRelation: "mandates"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "usage_ledger_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "project_stats"
            referencedColumns: ["project_id"]
          },
          {
            foreignKeyName: "usage_ledger_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      project_stats: {
        Row: {
          ai_working_count: number | null
          archived_count: number | null
          done_count: number | null
          highest_priority: Database["public"]["Enums"]["task_priority"] | null
          hitl_count: number | null
          nearest_deadline: string | null
          pending_count: number | null
          project_id: string | null
        }
        Relationships: []
      }
    }
    Functions: {
      agent_attach_report: {
        Args: {
          p_body_md: string
          p_idempotency_key?: string
          p_key_hash: string
          p_project_id: string
          p_request_id?: string
          p_series_id?: string
          p_task_id?: string
          p_title: string
        }
        Returns: Json
      }
      agent_audit: {
        Args: {
          p_action: string
          p_auth: Json
          p_ip?: unknown
          p_metadata?: Json
          p_outcome: Database["public"]["Enums"]["audit_outcome"]
          p_project_id: string
          p_reason: string
          p_request_id: string
          p_resource: string
        }
        Returns: undefined
      }
      agent_grant_check: {
        Args: {
          p_capability: Database["public"]["Enums"]["mandate_capability"]
          p_key_hash: string
        }
        Returns: Json
      }
      agent_holds_task: { Args: { p_task_id: string }; Returns: boolean }
      agent_key_check: { Args: { p_key_hash: string }; Returns: Json }
      agent_mcp_session: {
        Args: {
          p_action?: string
          p_audit_allowed?: boolean
          p_ip?: unknown
          p_key_hash: string
          p_request_id?: string
          p_tool?: string
        }
        Returns: Json
      }
      agent_money_recent: { Args: { p_agent_id: string }; Returns: number[] }
      agent_names: {
        Args: never
        Returns: {
          active: boolean
          id: string
          kind: Database["public"]["Enums"]["agent_kind"]
          name: string
          profile_id: string
        }[]
      }
      agent_parse_ts: { Args: { p_value: string }; Returns: string }
      agent_project_get: {
        Args: {
          p_key_hash: string
          p_project_id?: string
          p_request_id?: string
        }
        Returns: Json
      }
      agent_receipt_replay: {
        Args: {
          p_action: string
          p_key: string
          p_mandate_id: string
          p_sha256: string
        }
        Returns: Json
      }
      agent_record_subscription_sample: {
        Args: {
          p_five_hour_pct?: number
          p_five_hour_resets_at?: string
          p_ip?: unknown
          p_key_hash: string
          p_observed_at?: string
          p_request_id?: string
          p_seven_day_pct?: number
          p_seven_day_resets_at?: string
        }
        Returns: Json
      }
      agent_request_approval: {
        Args: {
          p_context_md?: string
          p_deadline_at?: string
          p_idempotency_key?: string
          p_key_hash: string
          p_options?: string[]
          p_project_id: string
          p_question: string
          p_request_id?: string
          p_task_id?: string
        }
        Returns: Json
      }
      agent_session_event: {
        Args: {
          p_cwd_name?: string
          p_end_reason?: string
          p_event: string
          p_ip?: unknown
          p_key_hash: string
          p_model?: string
          p_project_id?: string
          p_request_id?: string
          p_session_id: string
          p_source?: string
          p_stop_hook_active?: boolean
          p_task_id?: string
          p_todo_kind?: string
        }
        Returns: Json
      }
      agent_set_phase: {
        Args: {
          p_evidence_url?: string
          p_key_hash: string
          p_note?: string
          p_phase: Database["public"]["Enums"]["project_phase"]
          p_project_id: string
          p_request_id?: string
        }
        Returns: Json
      }
      agent_sha256: { Args: { p_input: Json }; Returns: string }
      agent_task_comment: {
        Args: {
          p_body_md: string
          p_idempotency_key?: string
          p_key_hash: string
          p_request_id?: string
          p_task_id: string
        }
        Returns: Json
      }
      agent_task_create: {
        Args: {
          p_assignee?: string
          p_deadline_at?: string
          p_description_md?: string
          p_external_ref?: string
          p_idempotency_key?: string
          p_key_hash: string
          p_parent_task_id?: string
          p_priority?: string
          p_project_id: string
          p_request_id?: string
          p_title: string
        }
        Returns: Json
      }
      agent_task_json: {
        Args: { p_body_max?: number; p_detail?: boolean; p_task: Json }
        Returns: Json
      }
      agent_task_list: {
        Args: {
          p_assignee?: string
          p_detail?: boolean
          p_hitl?: boolean
          p_include_closed?: boolean
          p_key_hash: string
          p_limit?: number
          p_offset?: number
          p_parent_task_id?: string
          p_priority?: string[]
          p_project_id: string
          p_query?: string
          p_request_id?: string
          p_status?: string[]
          p_task_ids?: string[]
        }
        Returns: Json
      }
      agent_task_update: {
        Args: {
          p_key_hash: string
          p_patch: Json
          p_request_id?: string
          p_task_id: string
        }
        Returns: Json
      }
      agent_tasks_matching: {
        Args: {
          p_assignee: string
          p_hitl: boolean
          p_include_closed: boolean
          p_parent_task_id: string
          p_priority: string[]
          p_project_id: string
          p_query: string
          p_status: string[]
          p_task_ids: string[]
        }
        Returns: {
          archived_at: string | null
          assignee_id: string | null
          assignee_type: Database["public"]["Enums"]["assignee_type"]
          completed_at: string | null
          created_at: string
          deadline_at: string | null
          deleted_at: string | null
          description_md: string
          external_ref: string | null
          id: string
          idempotency_key: string | null
          is_ai_blocker: boolean
          metadata: Json
          origin: Database["public"]["Enums"]["task_origin"]
          parent_task_id: string | null
          priority: Database["public"]["Enums"]["task_priority"]
          project_id: string | null
          repo_id: string | null
          result_md: string | null
          sort_order: number
          source: string | null
          started_at: string | null
          status: Database["public"]["Enums"]["task_status"]
          title: string
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "tasks"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      append_audit: {
        Args: {
          p_action: string
          p_actor_agent_id?: string
          p_actor_key_prefix?: string
          p_actor_kind: Database["public"]["Enums"]["audit_actor_kind"]
          p_actor_mandate_id?: string
          p_ip?: unknown
          p_metadata?: Json
          p_outcome: Database["public"]["Enums"]["audit_outcome"]
          p_project_id?: string
          p_reason?: string
          p_request_id?: string
          p_resource?: string
        }
        Returns: number
      }
      approval_voice_decide: {
        Args: {
          p_affirmed: boolean
          p_args: Json
          p_call_id: string
          p_confirm_id: string
          p_heard: boolean
          p_turn_seq: number
          p_ui_nonce: string
          p_user_turn: string
        }
        Returns: Json
      }
      archive_done_tasks: { Args: { older_than?: string }; Returns: number }
      atlas_call_args_sha256: {
        Args: { p_args: Json; p_tool: string }
        Returns: string
      }
      atlas_call_confirm_held: {
        Args: { p_key: string; p_target: string; p_tool: string }
        Returns: boolean
      }
      atlas_call_confirm_issue: {
        Args: {
          p_args: Json
          p_call_id: string
          p_confirm_id: string
          p_readback: string
          p_require_tap: boolean
          p_tool: string
          p_turn_seq: number
          p_ui_nonce: string
        }
        Returns: Json
      }
      atlas_call_confirm_spend: {
        Args: {
          p_affirmed: boolean
          p_args: Json
          p_call_id: string
          p_confirm_id: string
          p_heard: boolean
          p_tool: string
          p_turn_seq: number
          p_ui_nonce: string
          p_user_turn: string
        }
        Returns: Json
      }
      atlas_call_is_mail_marker: { Args: { p_text: string }; Returns: boolean }
      atlas_call_record_usage: { Args: { p_call_id: string }; Returns: Json }
      atlas_call_transcript_redacted: {
        Args: { p_transcript: Json }
        Returns: boolean
      }
      atlas_call_voice_stopped: {
        Args: never
        Returns: boolean
      }
      atlas_money_access: { Args: { p_allowed: boolean }; Returns: number }
      atlas_money_read: {
        Args: { p_key_id: string; p_person: string; p_project?: string }
        Returns: Json
      }
      atlas_money_recent: { Args: { p_key_id: string }; Returns: number[] }
      atlas_money_remember: {
        Args: { p_amounts: number[]; p_key_id: string; p_person: string }
        Returns: undefined
      }
      atlas_notify: { Args: { payload: Json }; Returns: undefined }
      decide_approval: {
        Args: {
          p_actor: string
          p_answer_md: string
          p_approval_id: string
          p_decided_at: string
          p_decided_via: Database["public"]["Enums"]["decided_via"]
          p_decision: Database["public"]["Enums"]["approval_decision"]
          p_payload: Json
        }
        Returns: Json
      }
      expire_mandates: { Args: never; Returns: number }
      gateway_key_context: { Args: { p_gateway_key_id: string }; Returns: Json }
      global_keys_resume: { Args: { p_note?: string }; Returns: Json }
      ingest_approval_request: {
        Args: {
          p_blocked_actor: string
          p_blocked_payload: Json
          p_blocked_task_id: string
          p_created_actor: string
          p_created_payload: Json
          p_options: Json
          p_question: string
          p_task: Json
        }
        Returns: Json
      }
      is_admin: { Args: never; Returns: boolean }
      is_member: { Args: never; Returns: boolean }
      kill_switch: { Args: { p_reason?: string }; Returns: Json }
      ledger_heartbeat: { Args: { p_detail?: Json }; Returns: Json }
      ledger_spend_since: {
        Args: { p_mandate_id: string; p_since: string }
        Returns: number
      }
      mail_account_password: { Args: { p_account_id: string }; Returns: string }
      mail_account_set_atlas_access: {
        Args: { p_account_id: string; p_allowed: boolean }
        Returns: Json
      }
      mail_account_set_password: {
        Args: { p_account_id: string; p_password: string }
        Returns: undefined
      }
      mail_digest_begin: {
        Args: { p_account_ids: string[]; p_slot_at: string }
        Returns: Json
      }
      mail_digest_finish: {
        Args: {
          p_digest?: Json
          p_reason?: string
          p_run_id: string
          p_status: string
        }
        Returns: Json
      }
      mail_digest_use: {
        Args: {
          p_account_id: string
          p_folder: string
          p_run_id: string
          p_uids: number[]
        }
        Returns: Json
      }
      mail_draft_use: {
        Args: {
          p_account_id: string
          p_draft_message_id: string
          p_folder: string
          p_key_hash: string
          p_reply_uid: number
        }
        Returns: Json
      }
      mail_grant_bot_decide: { Args: { p_nonce: string }; Returns: Json }
      mail_grant_bot_issue: {
        Args: { p_buttons: Json; p_grant_id: string }
        Returns: Json
      }
      mail_grant_close: { Args: { p_grant_id: string }; Returns: Json }
      mail_grant_closing_claim: { Args: { p_limit?: number }; Returns: Json }
      mail_grant_decide: {
        Args: {
          p_allow: boolean
          p_grant_id: string
          p_minutes?: number
          p_scope?: Database["public"]["Enums"]["mail_grant_scope"]
        }
        Returns: Json
      }
      mail_grant_decide_core: {
        Args: {
          p_allow: boolean
          p_grant_id: string
          p_minutes: number
          p_scope: Database["public"]["Enums"]["mail_grant_scope"]
          p_via: Database["public"]["Enums"]["mail_grant_decided_via"]
        }
        Returns: Json
      }
      mail_grant_open: {
        Args: {
          p_account_ids: string[]
          p_minutes?: number
          p_note?: string
          p_scope: Database["public"]["Enums"]["mail_grant_scope"]
        }
        Returns: Json
      }
      mail_grant_request: {
        Args: {
          p_account_ids: string[]
          p_key_hash: string
          p_minutes?: number
          p_reason?: string
          p_scope: Database["public"]["Enums"]["mail_grant_scope"]
        }
        Returns: Json
      }
      mail_grant_use: {
        Args: {
          p_account_id: string
          p_action: string
          p_folder?: string
          p_key_hash: string
          p_messages: number
          p_uids?: number[]
        }
        Returns: Json
      }
      mail_grant_voice_decide: {
        Args: {
          p_affirmed: boolean
          p_args: Json
          p_call_id: string
          p_confirm_id: string
          p_heard: boolean
          p_turn_seq: number
          p_ui_nonce: string
          p_user_turn: string
        }
        Returns: Json
      }
      mail_key_check: { Args: { p_key_hash: string }; Returns: Json }
      mail_rules_reorder: {
        Args: { p_ids: string[] }
        Returns: undefined
      }
      mandate_authorize: {
        Args: {
          p_capability: Database["public"]["Enums"]["mandate_capability"]
          p_key_hash: string
          p_project_id: string
        }
        Returns: Json
      }
      mandate_bind_gateway_key: {
        Args: { p_gateway_key_id: string; p_mandate_id: string }
        Returns: Json
      }
      mandate_resume: {
        Args: { p_mandate_id: string; p_note?: string }
        Returns: Json
      }
      mandate_rotate_key: {
        Args: { p_mandate_id: string; p_name?: string }
        Returns: Json
      }
      mandate_set_budget: {
        Args: {
          p_eur_per_day: number
          p_eur_per_month: number
          p_mandate_id: string
          p_note?: string
          p_tokens_per_minute: number
        }
        Returns: Json
      }
      mandate_spend: {
        Args: { p_mandate_id: string; p_period?: string }
        Returns: number
      }
      member_projects: {
        Args: {
          p_level: Database["public"]["Enums"]["access_level"]
          p_part: Database["public"]["Enums"]["access_part"]
          p_person: string
        }
        Returns: string[]
      }
      may_write_task: { Args: { p_task_id: string }; Returns: boolean }
      mint_mandate_key: {
        Args: { p_mandate_id: string; p_name?: string }
        Returns: Json
      }
      my_access: {
        Args: never
        Returns: {
          clients: Database["public"]["Enums"]["access_level"]
          docs: Database["public"]["Enums"]["access_level"]
          lead: boolean
          money: Database["public"]["Enums"]["access_level"]
          project_id: string
          work: Database["public"]["Enums"]["access_level"]
        }[]
      }
      my_contacts: {
        Args: { p_level: Database["public"]["Enums"]["access_level"] }
        Returns: string[]
      }
      my_new_contact: {
        Args: { p_created_at: string; p_created_by: string; p_id: string }
        Returns: boolean
      }
      my_new_organization: {
        Args: { p_created_at: string; p_created_by: string; p_id: string }
        Returns: boolean
      }
      my_organizations: {
        Args: { p_level: Database["public"]["Enums"]["access_level"] }
        Returns: string[]
      }
      my_projects: {
        Args: {
          p_level: Database["public"]["Enums"]["access_level"]
          p_part: Database["public"]["Enums"]["access_part"]
        }
        Returns: string[]
      }
      my_tasks: {
        Args: { p_level: Database["public"]["Enums"]["access_level"] }
        Returns: string[]
      }
      person_admit: {
        Args: { p_name: string; p_profile_id: string }
        Returns: undefined
      }
      person_can: {
        Args: {
          p_level: Database["public"]["Enums"]["access_level"]
          p_part: Database["public"]["Enums"]["access_part"]
          p_person: string
          p_project: string
        }
        Returns: boolean
      }
      person_close: {
        Args: { p_profile_id: string; p_tasks_to?: string }
        Returns: number
      }
      person_new_contact: {
        Args: {
          p_emails: string[]
          p_is_primary: boolean
          p_job_title: string | null
          p_name: string
          p_phones: string[]
          p_project_id: string
          p_role: string
        }
        Returns: string
      }
      person_task_event: {
        Args: { p_payload?: Json; p_task_id: string; p_type: string }
        Returns: undefined
      }
      promote_admin:
        | { Args: { email: string }; Returns: undefined }
        | { Args: { user_id: string }; Returns: undefined }
      reconciler_heartbeat: { Args: { p_detail?: Json }; Returns: Json }
      record_usage: {
        Args: {
          p_agent_id?: string
          p_cached_tokens?: number
          p_cost_eur?: number
          p_external_id?: string
          p_five_hour_pct?: number
          p_input_tokens?: number
          p_latency_ms?: number
          p_mandate_id?: string
          p_meter: Database["public"]["Enums"]["usage_meter"]
          p_model?: string
          p_occurred_at?: string
          p_outcome?: Database["public"]["Enums"]["usage_outcome"]
          p_output_tokens?: number
          p_project_id?: string
          p_provider: string
          p_resets_at?: string
          p_seven_day_pct?: number
          p_source: Database["public"]["Enums"]["usage_source"]
        }
        Returns: Json
      }
      sees_every_project: { Args: never; Returns: boolean }
      sentinel_briefing: {
        Args: { p_expiring_days?: number; p_now?: string; p_time_zone?: string }
        Returns: Json
      }
      sentinel_event_resolve: {
        Args: { p_event_id: number; p_note?: string }
        Returns: Json
      }
      sentinel_heartbeat: { Args: { p_detail?: Json }; Returns: Json }
      sentinel_mark_notified: { Args: { p_event_id: number }; Returns: boolean }
      sentinel_pause_mandate: {
        Args: { p_mandate_id: string; p_reason: string }
        Returns: Json
      }
      sentinel_revoke_mandate: {
        Args: { p_mandate_id: string; p_reason: string }
        Returns: Json
      }
      sentinela_overview: { Args: { p_now?: string }; Returns: Json }
      service_heartbeat_write: {
        Args: { p_detail: Json; p_service: string }
        Returns: Json
      }
      set_atlas_webhook: {
        Args: { p_monitor_url?: string; p_secret?: string }
        Returns: Json
      }
      show_limit: { Args: never; Returns: number }
      show_trgm: { Args: { "": string }; Returns: string[] }
    }
    Enums: {
      access_level: "none" | "read" | "write"
      access_part: "base" | "work" | "docs" | "clients" | "money"
      agent_kind: "human" | "ai"
      approval_decision: "pending" | "approved" | "rejected" | "answered"
      assignee_type: "admin" | "human" | "ai" | "guest" | "unassigned"
      atlas_verdict: "critical" | "notify" | "ignore"
      attachment_kind: "image" | "file" | "url"
      audit_actor_kind: "owner" | "agent" | "sentinel" | "gateway" | "system"
      audit_outcome: "allowed" | "refused"
      decided_via: "web" | "telegram" | "atlas" | "api" | "voice"
      edge_kind: "depends_on" | "relates_to" | "blocks"
      link_kind: "github" | "website" | "docs" | "other"
      mail_grant_decided_via: "web" | "telegram_torrelume" | "schedule" | "voice"
      mail_grant_scope: "headers" | "content"
      mail_grant_status: "pending" | "open" | "refused" | "closed"
      mandate_capability:
        | "project.read"
        | "task.read"
        | "task.write"
        | "note.write"
        | "report.write"
        | "phase.write"
        | "approval.request"
        | "check.report"
        | "session.open"
        | "calendar.read"
        | "calendar.write"
      mandate_role:
        | "builder"
        | "reviewer"
        | "checker"
        | "coordinator"
        | "mac_sessions"
        | "ci_claude"
      mandate_status: "active" | "paused" | "revoked" | "expired"
      note_category: "note" | "decision" | "meeting" | "idea" | "issue"
      project_phase:
        | "idea"
        | "discovery"
        | "proposal"
        | "build"
        | "review"
        | "launch"
        | "maintain"
        | "paused"
      sentinel_action: "none" | "paused_mandate" | "paused_all" | "kill_switch"
      sentinel_severity: "digest" | "alert" | "critical"
      share_scope: "project" | "task_list"
      tag_colour: "teal" | "terracotta" | "orange" | "muted"
      task_origin:
        | "ui"
        | "webhook"
        | "hermes"
        | "atlas"
        | "share"
        | "seed"
        | "mcp"
      task_priority: "urgent" | "high" | "medium" | "low"
      task_status:
        | "inbox"
        | "todo"
        | "in_progress"
        | "blocked"
        | "review"
        | "done"
        | "cancelled"
      usage_meter: "api" | "subscription" | "voice"
      usage_outcome:
        | "ok"
        | "refused_budget"
        | "refused_rate"
        | "refused_mandate"
        | "refused_paused"
        | "error"
      usage_source:
        | "gateway"
        | "claude_statusline"
        | "otel"
        | "provider_report"
        | "atlas_call"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  graphql_public: {
    Enums: {},
  },
  public: {
    Enums: {
      access_level: ["none", "read", "write"],
      access_part: ["base", "work", "docs", "clients", "money"],
      agent_kind: ["human", "ai"],
      approval_decision: ["pending", "approved", "rejected", "answered"],
      assignee_type: ["admin", "human", "ai", "guest", "unassigned"],
      atlas_verdict: ["critical", "notify", "ignore"],
      attachment_kind: ["image", "file", "url"],
      audit_actor_kind: ["owner", "agent", "sentinel", "gateway", "system"],
      audit_outcome: ["allowed", "refused"],
      decided_via: ["web", "telegram", "atlas", "api", "voice"],
      edge_kind: ["depends_on", "relates_to", "blocks"],
      link_kind: ["github", "website", "docs", "other"],
      mail_grant_decided_via: ["web", "telegram_torrelume", "schedule", "voice"],
      mail_grant_scope: ["headers", "content"],
      mail_grant_status: ["pending", "open", "refused", "closed"],
      mandate_capability: [
        "project.read",
        "task.read",
        "task.write",
        "note.write",
        "report.write",
        "phase.write",
        "approval.request",
        "check.report",
        "session.open",
        "calendar.read",
        "calendar.write",
      ],
      mandate_role: [
        "builder",
        "reviewer",
        "checker",
        "coordinator",
        "mac_sessions",
        "ci_claude",
      ],
      mandate_status: ["active", "paused", "revoked", "expired"],
      note_category: ["note", "decision", "meeting", "idea", "issue"],
      project_phase: [
        "idea",
        "discovery",
        "proposal",
        "build",
        "review",
        "launch",
        "maintain",
        "paused",
      ],
      sentinel_action: ["none", "paused_mandate", "paused_all", "kill_switch"],
      sentinel_severity: ["digest", "alert", "critical"],
      share_scope: ["project", "task_list"],
      tag_colour: ["teal", "terracotta", "orange", "muted"],
      task_origin: ["ui", "webhook", "hermes", "atlas", "share", "seed", "mcp"],
      task_priority: ["urgent", "high", "medium", "low"],
      task_status: [
        "inbox",
        "todo",
        "in_progress",
        "blocked",
        "review",
        "done",
        "cancelled",
      ],
      usage_meter: ["api", "subscription", "voice"],
      usage_outcome: [
        "ok",
        "refused_budget",
        "refused_rate",
        "refused_mandate",
        "refused_paused",
        "error",
      ],
      usage_source: [
        "gateway",
        "claude_statusline",
        "otel",
        "provider_report",
        "atlas_call",
      ],
    },
  },
} as const
