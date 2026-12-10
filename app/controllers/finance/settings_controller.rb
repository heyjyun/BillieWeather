module Finance
  class SettingsController < BaseController
    before_action :load_user, except: [:remove_rule, :update_rule, :rename_user_institution, :merge_user_institution,
      :remove_user_institution, :rename_account_category, :remove_account_category, :restore_account_category_defaults,
      :rename_account_tag, :remove_account_tag]
    # Panels that fail validation are shown again in their own tab.
    FAILED_SECTION_CATEGORY = {region: "account", nickname: "account", password: "account", database: "data"}.freeze
    helper_method :settings_category

    # One Settings tab (Finance::SettingsRegistry): /app/settings opens Features & Sidebar.
    def show
      @category = SettingsRegistry.category_id(params[:category])
      @filter = params[:filter].presence_in(FeatureLibraryController::FILTERS) || "all"
    end

    def data
    end

    def update
      # Country / Region is optional: "" clears it (Not set). A missing or malformed value is refused rather
      # than silently clearing the saved choice.
      region = params.require(:user)[:usage_region]
      @user.errors.add(:usage_region, :inclusion) unless region.is_a?(String)
      if region.is_a?(String) && @user.update(usage_region: region)
        redirect_to settings_anchor_path("settings-region"), status: :see_other, notice: t("billie.region.saved")
      else
        @failed_section = :region
        render :show, status: :unprocessable_entity
      end
    end

    # Saves the nickname from account settings or from the dashboard suggestion (return_to=dashboard).
    # A nickname can be changed at any time but not cleared: blank, whitespace-only or invisible input is refused.
    def nickname
      first_nickname = @user.nickname.blank?
      @user.editing_nickname = true
      from_dashboard = params[:return_to] == "dashboard"
      if @user.update(params.require(:user).permit(:nickname))
        session.delete(:nickname_prompt_dismissed)
        notice = first_nickname ? t("billie.personalization.nickname_prompt.saved", name: @user.nickname) : t("billie.account.nickname_saved")
        redirect_to (from_dashboard ? finance_dashboard_path : settings_anchor_path("settings-profile")), status: :see_other, notice: notice
      elsif from_dashboard
        redirect_to finance_dashboard_path, status: :see_other, alert: @user.errors.full_messages.to_sentence
      else
        @failed_section = :nickname
        render :show, status: :unprocessable_entity
      end
    end

    # "Maybe later" on the dashboard nickname suggestion: hidden for the rest of this browser session.
    def dismiss_nickname_prompt
      session[:nickname_prompt_dismissed] = true
      redirect_to finance_dashboard_path, status: :see_other
    end

    # Names the cloud database (the one the website and every app share).
    def database_name
      if @user.update(cloud_database_name: params.dig(:user, :cloud_database_name))
        redirect_to settings_anchor_path("settings-database"), status: :see_other, notice: t("billie.database.name_saved")
      else
        @failed_section = :database
        render :show, status: :unprocessable_entity
      end
    end

    # A Founding Patron's explicit opt-in to list their nickname on the Features & Membership page.
    def supporter_recognition
      public_listing = params.dig(:user, :supporter_recognition_public) == "1"
      return head :forbidden if public_listing && !@user.founding_patron?
      @user.update!(supporter_recognition_public: public_listing)
      redirect_to settings_anchor_path("settings-community"), status: :see_other, notice: t("billie.community.settings.recognition_saved")
    end

    # Changing the password always needs the current one, so an unattended
    # signed-in browser cannot be used to take over the account.
    def password
      attributes = params.require(:user).permit(:current_password, :password, :password_confirmation)
      if attributes[:password].blank?
        @user.errors.add(:password, :blank)
      elsif @user.update_with_password(attributes)
        bypass_sign_in(@user)
        return redirect_to settings_anchor_path("settings-password"), status: :see_other, notice: t("billie.account.password_changed")
      end
      @user.clean_up_passwords
      @failed_section = :password
      render :show, status: :unprocessable_entity
    rescue BilliePostmarkDelivery::Error
      # Devise sends the password-change notice inside the update, so a delivery failure rolls the change back.
      # Say so instead of returning a 500; the old password stays valid.
      Rails.logger.warn("Password change notification could not be sent; the password was not changed.")
      @user.reload
      @user.errors.add(:base, t("billie.account.password_change_failed"))
      @failed_section = :password
      render :show, status: :unprocessable_entity
    end

    # Signs out every other browser and app of this account. This browser stays signed in.
    def sessions
      UserSession.revoke_all!(@user, reason: "signed_out_elsewhere", keep: UserWebSession.current(request.env["warden"]))
      redirect_to settings_anchor_path("settings-sessions"), status: :see_other, notice: t("billie.account.sessions_signed_out")
    end

    # Google accounts get a random password at sign-up; this lets them choose one by email.
    def password_reset
      raise "mail delivery suspended" if MailDeliveryState.suspended?
      @user.send_reset_password_instructions
      redirect_to settings_anchor_path("settings-password"), status: :see_other, notice: t("billie.account.password_reset_sent", email: @user.email)
    rescue => error
      Rails.logger.warn("Password reset email could not be sent: #{error.class}")
      redirect_to settings_anchor_path("settings-password"), status: :see_other, alert: t("billie.account.password_reset_failed")
    end

    def update_rule
      rule = current_user.finance_merchant_rules.find(params[:rule_id])
      message = rule.with_lock do
        next t("billie.ai.ask.stale") unless params[:version] == rule.cache_key_with_version
        rule.errors.full_messages.to_sentence unless rule.update(category: params[:category])
      end
      redirect_to settings_anchor_path("settings-rules"), status: :see_other, alert: message
    end

    def remove_rule
      MerchantRule.where(user_id: current_user.id).find(params[:rule_id]).destroy!
      redirect_to settings_anchor_path("settings-rules"), status: :see_other
    end

    # Settings → Transactions & Classification Rules → Financial Institutions (spec §18). Renaming or
    # merging a personal institution never touches the global registry (InstitutionDomain is read-only
    # reference data) or destroys the accounts that reference it.
    def rename_user_institution
      institution = current_user.finance_user_institutions.find(params[:institution_id])
      alert = institution.update(name: params[:name]) ? nil : institution.errors.full_messages.to_sentence
      redirect_to settings_anchor_path("settings-financial-institutions"), status: :see_other, alert: alert
    end

    def merge_user_institution
      institution = current_user.finance_user_institutions.find(params[:institution_id])
      other = current_user.finance_user_institutions.find(params[:target_id])
      institution.merge_into!(other)
      redirect_to settings_anchor_path("settings-financial-institutions"), status: :see_other
    rescue ActiveRecord::RecordNotFound
      redirect_to settings_anchor_path("settings-financial-institutions"), status: :see_other, alert: t("billie.accounts_redesign.settings.merge_target_missing")
    end

    def remove_user_institution
      institution = current_user.finance_user_institutions.find(params[:institution_id])
      institution.bank_accounts.update_all(user_institution_id: nil)
      institution.destroy!
      redirect_to settings_anchor_path("settings-financial-institutions"), status: :see_other
    end

    # Settings → Transactions & Classification Rules → Account Categories (spec §9/§18). Renaming,
    # removing and restoring defaults reuse the same model methods the Quick Add category picker uses
    # (app/models/finance/account_category.rb) — category changes never reach account_type/account_subtype.
    def rename_account_category
      category = current_user.finance_account_categories.find(params[:category_id])
      category.rename!(params[:name])
      redirect_to settings_anchor_path("settings-account-categories"), status: :see_other
    rescue ActiveRecord::RecordInvalid => e
      redirect_to settings_anchor_path("settings-account-categories"), status: :see_other, alert: e.record.errors.full_messages.to_sentence
    end

    # Never destroys accounts or subcategories: AccountCategory#remove! reassigns them (spec §9).
    def remove_account_category
      current_user.finance_account_categories.find(params[:category_id]).remove!
      redirect_to settings_anchor_path("settings-account-categories"), status: :see_other
    end

    def restore_account_category_defaults
      AccountCategory.restore_defaults!(current_user)
      redirect_to settings_anchor_path("settings-account-categories"), status: :see_other
    end

    # Settings → Transactions & Classification Rules → Account Tags (spec §10/§18). Finance::Tag is
    # shared with transaction tags — renaming or removing here affects both (by design: one tag list).
    def rename_account_tag
      tag = current_user.finance_tags.find(params[:tag_id])
      alert = tag.update(name: params[:name]) ? nil : tag.errors.full_messages.to_sentence
      redirect_to settings_anchor_path("settings-account-tags"), status: :see_other, alert: alert
    end

    def remove_account_tag
      current_user.finance_tags.find(params[:tag_id]).destroy!
      redirect_to settings_anchor_path("settings-account-tags"), status: :see_other
    end

    private

    def settings_category
      @category || FAILED_SECTION_CATEGORY.fetch(@failed_section, SettingsRegistry::DEFAULT_CATEGORY)
    end

    def current_module_id = (action_name == "data") ? "data_management" : super

    def load_user
      @user = current_user
      @merchant_rules = MerchantRule.where(user_id: @user.id).order(:merchant_key, :income)
      @user_institutions = @user.finance_user_institutions.order(:name)
      AccountCategory.restore_defaults!(@user) unless @user.finance_account_categories.exists?
      @account_categories = @user.finance_account_categories.ordered.includes(:children)
      @account_tags = @user.finance_tags.order(:name)
      web_session = UserWebSession.current(request.env["warden"])
      @account_deletion = AccountDeletion.new(@user, user_session: web_session)
      @data_deletion_reauthentication = RecentAuthentication::Check.new(@user, purpose: "financial_data_deletion", user_session: web_session)
      @database = DatabaseOverview.new(@user)
      # What the person's apps reported about their local databases (display only).
      # One card per device; only active records are part of a card. Review records (legacy or
      # ambiguous identity) and archived snapshots are listed separately, never as cards.
      live = LocalDatabaseReport.where(user_id: @user.id).live.order(:name, :id).to_a
      @local_devices = LocalDevice.where(user_id: @user.id).index_by(&:device_id)
      @local_reports = live.select { |report| report.status == "active" }
      @local_cards = @local_reports.group_by(&:device_id)
        .sort_by { |device_id, reports| [-reports.map(&:reported_at).max.to_f, device_id] }
        .map { |device_id, reports| [@local_devices[device_id], reports] }
      @local_review = live.select { |report| report.status == "review" }.sort_by { |report| [-report.reported_at.to_f, report.id] }
      @local_archived = live.select { |report| report.status == "archived" }.sort_by { |report| [-report.reported_at.to_f, report.id] }
      # Everything the person can remove from this website, in the order the page shows it.
      @local_manage = @local_cards.flat_map(&:last) + @local_review + @local_archived
      @privacy_counts = {statements: @user.finance_statements.count, transactions: @user.finance_transactions.count,
                         accounts: @user.finance_bank_accounts.count}
    end
  end
end
