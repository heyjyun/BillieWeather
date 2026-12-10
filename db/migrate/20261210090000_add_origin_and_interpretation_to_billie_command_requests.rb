# Billie Command request integrity (Fable deep architecture, WS09). Additive only: three nullable columns.
#
#   origin          who produced the plan: NULL = the person typed it, "agent" = an AI agent proposed it (structured
#                   tool call OR the free-text tool). The confirmation re-checks the agent read-only switch from this,
#                   and handlers apply their agent safeguards, whatever route interpreted the text.
#   interpretation  the interpret-only result (plan, route, rule id) returned to a local-first app, so a retry of the
#                   same request id after a lost response gets the original plan back without a second provider call.
#                   Erased by BillieCommand::Observability::Retention at interpretation_expires_at (one day).
#
# No backfill: existing rows keep NULL (agent rows already carry route = 'agent', which the code still honours).
# Rollback: drop the three columns (no other object depends on them).
class AddOriginAndInterpretationToBillieCommandRequests < ActiveRecord::Migration[8.1]
  def change
    add_column :billie_command_requests, :origin, :string, limit: 16
    add_column :billie_command_requests, :interpretation, :jsonb
    add_column :billie_command_requests, :interpretation_expires_at, :datetime
  end
end
