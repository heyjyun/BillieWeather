# PWA-155 privacy policy proposal (docs/legal/PRIVACY_POLICY.md is owner-authored; not edited)

Apply (owner decision): `git apply --check docs/campaigns/fable-deep-architecture/patches/ws10/PWA-155-privacy-policy.patch`, then `git apply` the same file. Checked against the working tree at authoring time. The page is rendered live at /privacy (app/services/web_policy.rb), so a commit changes the public policy; the policy fingerprint recorded at registration changes too.

## Hunks
1. Header (version 1.2 to 1.3, effective/last-updated dates set to December 10, 2026, one sentence in the version history). The dates are placeholders: the owner chooses the effective date.
2. New sections 1.10 Feedback reports and 1.11 Billie Command requests (added after 1.9 so no existing number or cross-reference changes).
3. Section 8 retention table: seven new rows.
4. Section 9: "Delete your financial data" now lists Billie Command records and says feedback reports are kept; "Delete your account" lists feedback reports and attachments.

## Evidence
- Feedback fields, limits: app/models/feedback/report.rb:8-25 (surfaces, kinds, 2000-char text, 3 attachments, types, 5 MB), :32 (private storage); db/schema.rb feedback_reports (description, expected_behavior, corrections, answers, diagnostics, diagnostics_consent, global_improvement_consent, consent_version, consented_at, reward_*, attachments_expire_at).
- Non-demo only, signed in: app/controllers/concerns/feedback_endpoints.rb:34. Owner-only reads: report.rb:52, endpoints :24.
- Diagnostics are a minimized fixed vocabulary previewed before consent: app/services/feedback/diagnostics.rb:1-12; preview digest binding submission.rb:9-10.
- Global lesson conditions (validated, separate consent, generalizable, sanitized, no attachments): app/services/feedback/signals.rb:8-14, 30-36; flag.rb:10.
- Attachment retention 30 days default, provisional, env-adjustable 1-365: app/services/feedback/retention.rb:2-8, submission.rb:74. Stored private: report.rb:30-32.
- Withdraw erases content, keeps status history; delete erases and leaves a content-free tombstone: lifecycle.rb:52-74, report.rb:48-50, tombstone.rb.
- Feedback survives "delete financial data", removed with the account: config/data_lifecycle.yml:77-79 (data_deletion keep, account_deletion delete).
- Command typed text: encrypted (command_request.rb:17), stored only when BILLIE_COMMAND_RAW_RETENTION_DAYS is 1..30, default 0 = never (observability/request_logger.rb:5-14, 26-34); digest and length always kept (:16-18, 30-33).
- Command retention constants: observability/retention.rb:21-23 (PLAN_DAYS 30, METADATA_DAYS 180), raw text erase :86, interpretation erase (1 day) :87 (REPLAY_TTL = 1.day, client_api/v1/commands_controller.rb:18), plan/result/undo scrub :88, request deletion :90, samples :91, turns :92.
- Turns: DEFAULT_TTL_MINUTES 30 (app/models/billie_command/turn.rb:19, configurable 1..1440), data-epoch rule :9-15.
- Samples: expires after Policy::SAMPLE_DAYS = 90 (app/services/billie_command/learning/policy.rb:8, sample_collector.rb:31); sanitized templates (models/billie_command/sample.rb:2-6).
- Manifest agrees: config/data_lifecycle.yml:28-29, 55-63.

## Open questions for the owner
1. Hosting (sections 4 and 5) NOT changed. The policy says Neon (Ohio), Cloud Run (Ohio), legacy Render (Oregon). AGENTS.md still says Cloud Run behind the Cloudflare Worker with Render as an unreachable fallback, while the campaign brief and docs/campaigns/local-first-production say Production moved to a Mac mini on 2026-12-10 with Neon/Cloud Run as the previous host. The repository does not state the final provider list (database location, backups, logs, who hosts, whether Neon/Render/Cloud Run still hold data or logs). The owner must supply it; sections 4, 5 and the backup and server-log rows in 8 then need a rewrite.
2. Is BILLIE_COMMAND_RAW_RETENTION_DAYS set in Production? The patch says "not stored by default, up to 30 days if switched on". If it is 0, the sentence can be simplified to "not stored".
3. Feedback attachment period: code marks 30 days PROVISIONAL (owner decision D05 pending). The patch states 30 days and reserves the right to change it with a policy update.
4. Is the Feedback feature live in Production (Feedback::Flag default on; BILLIE_FEEDBACK=0 turns it off), and is the reward-claim sentence in 1.10 wanted?
5. Command retention is scheduled locally (docs/campaigns/local-first-production/APP_CHANGES.md:94) but the Cloud Scheduler command-retention job was paused (COST_AUDIT.md:15). Confirm the daily job really runs before publishing the 30 and 180 day claims, as the policy already did for AI usage metadata (section 8 row, "until the retention job is deployed").
6. Not covered: whether Billie Command text is sent to Gemini (section 2 table lists Ask Billie but not Command). Verify from code of the system2 route before publishing; not claimed here.
7. The AI usage metadata row (90 days, "intended") could be firmed up if PrivacyRetention is verified running (config/data_lifecycle.yml:25); left unchanged.
