-- ═══════════════════════════════════════════════════════════════════
-- 026 — message failure reason
--
-- Meta sends statuses[].errors[] (code + title + details) when a
-- message fails. The webhook used to drop it, so a failed delivery in
-- the inbox showed a red ✗ with no cause. These columns keep it.
--
-- broadcast_recipients already has error_message (001); the webhook now
-- fills it on a failed status too.
--
-- The webhook writes these in a separate, fail-soft update, so deploying
-- the code before this migration is safe: the status still updates and
-- the reason is logged instead.
-- ═══════════════════════════════════════════════════════════════════

alter table public.messages add column if not exists error_code integer;
alter table public.messages add column if not exists error_message text;
