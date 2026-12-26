-- docs/01-DATA-MODEL.md §3–§4
-- Extensions. Supabase keeps contrib extensions in the `extensions` schema,
-- which is on the default search_path for every role.
create schema if not exists extensions;

-- gen_random_uuid() is core since PG13; pgcrypto is kept for digest()/hmac() helpers.
create extension if not exists pgcrypto with schema extensions;

-- moddatetime powers the updated_at triggers (docs/01 §4).
create extension if not exists moddatetime with schema extensions;
