module BillieCommand
  module Handlers
    # Shared by the fixed_asset.* / financing.* handlers (BillieCommand::FixedAssetCommands). Writes go through
    # Finance::FixedAssets::Operations; labels are localized here (billie.fixed_assets.command.*) so every surface
    # (command bar, Ask Billie, the Fixed Assets page) shows the same card.
    module FixedAssetSupport
      private

      def operations = @operations ||= Finance::FixedAssets::Operations.new(user, today: today)

      def t(key, **options) = I18n.t("billie.fixed_assets.command.#{key}", **options)

      # [asset, nil] or [nil, Outcome with a clarification listing the person's own assets].
      def asset_for(step, include_disposed: false)
        reference = step.params["asset_id"].presence || step.params["asset"]
        asset, candidates = operations.find(reference, include_disposed: include_disposed)
        return [asset, nil] if asset
        # Several assets matching the name is a choice between them. A name that matches nothing is unknown;
        # the person's assets are then listed as suggestions, never as a disambiguation of that name.
        code = if reference.to_s.strip.empty?
          "missing"
        else
          ((candidates.size > 1) ? "ambiguous" : "asset_unknown")
        end
        candidates = operations.find(nil, include_disposed: include_disposed).last if candidates.empty?
        [nil, Base::Outcome.new(clarifications: [clarification("asset", code, options: candidates.map { |a| {value: a.id.to_s, label: a.name.to_s.first(60)} })])]
      end

      def money_label(amount, currency)
        return t("unknown") if amount.nil?
        ApplicationController.helpers.finance_money(amount, currency)
      end

      # Same-site paths of the Fixed Assets module's own pages, built from fixed route names (never from input). Not every
      # one is in Finance::BillieCommandsController::URLS (claimed by another session), so they are built here.
      OWN_PAGES = %w[finance_fixed_asset finance_fixed_assets finance_financing].freeze

      def own_path(name, **params)
        raise ArgumentError, "unknown destination" unless OWN_PAGES.include?(name.to_s)
        Rails.application.routes.url_helpers.public_send("#{name}_path", **params.compact.reject { |_k, v| v.to_s.empty? })
      end

      def asset_url(asset, anchor: nil) = own_path(:finance_fixed_asset, id: asset.id, anchor: anchor)

      def type_label(type) = type ? I18n.t("billie.fixed_assets.types.#{type}", default: type.to_s.humanize) : t("not_specified")

      def use_label(use) = I18n.t("billie.fixed_assets.asset_uses.#{use}", default: use.to_s.humanize)

      # Asset words in Chinese/Japanese/Korean (Taxonomy.guess_type reads Latin words only). First match wins.
      CJK_TYPES = [
        [/土地|地皮|宅地|토지/, "land"], [/商铺|商鋪|写字楼|寫字樓|办公楼|辦公樓|商业地产|商業地產|店铺|店舖/, "commercial_property"],
        [/出租房|投资房|投資房|收租/, "investment_property"],
        [/房产|房產|房子|公寓|别墅|別墅|住宅|一套房|マンション|一戸建て|不動産|아파트|주택|부동산/, "residential_property"],
        [/摩托|機車|バイク|오토바이/, "motorcycle"], [/货车|貨車|卡车|卡車|トラック|트럭/, "commercial_vehicle"],
        [/汽车|汽車|轿车|轎車|车|車|特斯拉|宝马|寶馬|奔驰|賓士|丰田|豐田|自動車|자동차|차량/, "car"],
        [/电脑|電腦|笔记本|筆記本|パソコン|컴퓨터|노트북/, "computer"], [/手机|手機|平板|スマホ|휴대폰|태블릿/, "phone_tablet"],
        [/相机|相機|カメラ|카메라/, "camera"], [/手表|手錶|腕時計|시계/, "watch"], [/珠宝|珠寶|首饰|首飾|钻戒|鑽戒|宝石|ジュエリー|보석/, "jewelry"],
        [/黄金|黃金|金条|金條|白银|白銀|金貨|금괴/, "precious_metal"], [/画|畫|艺术品|藝術品|絵画|미술품/, "artwork"],
        [/家具|沙发|沙發|家具|가구/, "furniture"], [/机器|機器|设备|設備|機械|장비/, "machinery"]
      ].freeze

      def guess_type(text)
        Finance::FixedAssets::Taxonomy.guess_type(text) || CJK_TYPES.find { |pattern, _| pattern.match?(text.to_s) }&.last
      end

      def refuse_operation(error) = raise(Refused, "fixed_asset_#{error.code}")
    end
  end
end
