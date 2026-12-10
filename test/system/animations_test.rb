require "application_system_test_case"

class AnimationsTest < ApplicationSystemTestCase
  setup do
    @jane = create :onboarded_user, first_name: "Jane", last_name: "Smith"
    @team = @jane.current_team
  end

  test "mobile menu works properly" do
    # This test relies on Capybara's Selenium `obscured?`; the Cuprite driver does not implement it. Cuprite is not in
    # Gemfile.lock (application_system_test_case.rb then drives Selenium), so the test always runs. It used to skip itself
    # on any other driver, which hid the gap; if Cuprite is ever added this fails loudly on `obscured?` instead.
    display_details = {resolution: [750, 1334], mobile: true, high_dpi: true}
    animation_duration = 0.5
    resize_display(display_details)
    login_as(@jane, scope: :user)
    visit root_path
    if billing_enabled?
      unless freemium_enabled?
        complete_pricing_page
        sleep 2
      end
    end

    visit account_team_path(@jane.current_team)

    els = {
      open_button: first("#mobile-menu-open", visible: false),
      close_button: first("#mobile-menu-close", visible: false),
      backdrop: first("#mobile-menu-backdrop", visible: false)
    }

    3.times do |i|
      assert_not els[:open_button].obscured?, "open_button should not initially be obscured on iteration #{i}"
      [:close_button, :backdrop].each do |key|
        assert_not els[key].visible?, "#{key} should initially be hidden on iteration #{i}"
      end

      els[:open_button].click

      sleep(animation_duration)

      assert els[:open_button].obscured?, "open_button should be obscured after mobile menu open on iteration #{i}"
      [:close_button, :backdrop].each do |key|
        assert els[key].visible?, "#{key} should be visible after mobile menu open on iteration #{i}"
      end

      els[:close_button].click

      sleep(animation_duration)
    end
  end
end
