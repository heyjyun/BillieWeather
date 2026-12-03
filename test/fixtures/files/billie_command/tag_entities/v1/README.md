# Synthetic transaction tag lookup

These developer-authored candidate cases start with a tag name extracted for the registered tag.apply command. Each synthetic owner has one matching transaction and a separate tag directory. Both owners have a tag named Field Notes. Their tag identities differ.

The case-insensitive lookup and missing-tag scenarios derive from test/services/billie_command/handlers/tag_handlers_test.rb at commit 63198ffa. The other scenarios exercise whitespace, non-Latin spelling, partial names and owner isolation. Exact spelling, mixed case and whitespace variants for the studio tag share one incident. Eight cases represent six distinct incidents. There is no independent labeling or production traffic sample.

The runner grades preview-time identity selection. It excludes first-turn language understanding, implicit creation, standing rules, transaction selection without a match, confirmation and writes.
