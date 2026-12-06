module BillieCommand
  module Handlers
    # fixed_asset.loan.link: links one of the person's loan accounts to one asset (shared loans: optional allocation).
    # Nothing is paid or moved; the loan is counted once in Outstanding Debt. Undo removes the link.
    class FixedAssetLoanLink < Base
      include FixedAssetSupport

      def prepare(step, lock: false)
        asset, ask = asset_for(step)
        return ask if ask
        loans = resolver.all_accounts.select { |account| account.liability? && account.archived_at.nil? }
        resolution = resolver.account(step.params["account"])
        loan = resolution.found? ? resolution.value : nil
        unless loan && loans.include?(loan)
          return Outcome.new(clarifications: [clarification("account", loan ? "account_not_a_loan" : "account_unknown",
            options: loans.map { |account| {value: account.id.to_s, label: account_label(account)} })])
        end
        return Outcome.new(clarifications: [clarification("account", "loan_already_linked")]) if asset.liability_links.exists?(bank_account_id: loan.id)
        allocation = step.params["allocation_percent"]
        if allocation && !BigDecimal(allocation.to_s).between?(BigDecimal("0.01"), 100)
          return Outcome.new(clarifications: [clarification("allocation_percent", "allocation_invalid")])
        end
        shared = Finance::FixedAssetLiability.where(user_id: user.id, bank_account_id: loan.id).count
        rows = [{label: t("fields.loan"), before: nil, after: account_label(loan)},
          {label: t("fields.financing"), before: t("financing.#{asset.financing_status}", default: asset.financing_status), after: t("financing.financed")}]
        rows << {label: t("fields.allocation"), before: nil, after: if allocation
                                                                      "#{allocation}%"
                                                                    else
                                                                      (shared.positive? ? t("allocation_unknown") : "100%")
        end}
        Outcome.new(card: {type: "change", entity: "fixed_asset_loan", label: asset.name, changes: rows},
          operations: [{op: "create", target: {kind: "fixed_asset_liability", id: "new", label: asset.name}, before: {}, after: {loan: account_label(loan), allocation_percent: allocation&.to_s}}],
          versions: {"fixed_asset:#{asset.id}" => version_of(asset), "account:#{loan.id}" => version_of(loan)},
          data: {asset_id: asset.id, account_id: loan.id, allocation_percent: allocation&.to_s})
      end

      def execute(prepared)
        data = prepared.data
        asset = Finance::FixedAsset.find_by!(user_id: user.id, id: data[:asset_id])
        account = Finance::BankAccount.find_by!(user_id: user.id, id: data[:account_id])
        link = operations.link_loan!(asset, account, allocation_percent: data[:allocation_percent])
        Outcome.new(card: prepared.card.merge(saved: true, url: asset_url(asset, anchor: "asset-financing")),
          undo: {"link_id" => link.id, "asset_id" => asset.id, "version" => version_of(link)})
      rescue Finance::FixedAssets::Operations::Invalid => error
        refuse_operation(error)
      end

      def undo(payload)
        link = Finance::FixedAssetLiability.find_by(user_id: user.id, id: payload["link_id"])
        raise Conflict if link.nil? || version_of(link) != payload["version"]
        operations.unlink_loan!(link.fixed_asset, link)
        {type: "undone", count: 1}
      end
    end
  end
end
