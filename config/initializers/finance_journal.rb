# Business journal consistency (docs/architecture/journal-consistency.md §4).
#
# Finance::Category is a journal dimension: its tree decides the income or expense account of the entries filed
# under it. The concern is attached here rather than by an `include` line in app/models/finance/category.rb so
# that it holds whichever workstream is editing that file; an `include Finance::JournalDimension` in the model is
# equivalent (including twice is a no-op) and may replace this block.
Rails.application.config.to_prepare do
  Finance::Category.include(Finance::JournalDimension) unless Finance::Category.include?(Finance::JournalDimension)
end
