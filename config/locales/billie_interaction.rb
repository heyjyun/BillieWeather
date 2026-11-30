contract = JSON.parse(File.read(Rails.root.join("packages/design-tokens/src/interaction.json")))
contract.fetch("messages").to_h do |locale, labels|
  [locale, {billie: {interaction: labels.merge("slowMs" => contract.fetch("slowMs"), "timeoutMs" => contract.fetch("timeoutMs"))},
            devise: {failure: {user: {invalid: labels.fetch("invalid"), not_found_in_database: labels.fetch("invalid")}}}}]
end
