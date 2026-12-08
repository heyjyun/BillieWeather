require "application_system_test_case"

class SidebarAppearanceTest < ApplicationSystemTestCase
  test "Sidebar Appearance switches Expanded/Icons Only/Hidden at once, and Hidden restores from the header" do
    # Desktop width: below 761px the sidebar is a different, non-resizable mobile layout by design (the
    # resize handle, toggle and hide controls are all desktop-only; see billie.css's 761px media query).
    page.driver.browser.manage.window.resize_to(1400, 1000) unless use_cuprite?
    page.driver.resize(1400, 1000) if use_cuprite?
    login_as(create(:onboarded_user, usage_region: "US"), scope: :user)
    visit finance_dashboard_path(locale: "en")

    assert_selector "#bw-sidebar"
    assert_selector "[data-sidebar-toggle]"
    assert_selector "[data-sidebar-hide]"
    assert_no_selector "[data-sidebar-restore]", visible: true

    find("[data-sidebar-toggle]").click
    assert_selector "html[data-sidebar='collapsed']"
    wait_for_sidebar_layout_to_settle # the header buttons move while the sidebar width transitions
    find("[data-sidebar-toggle]").click
    assert_no_selector "html[data-sidebar]"
    wait_for_sidebar_layout_to_settle

    find("[data-sidebar-hide]").click
    assert_selector "html[data-sidebar='hidden']"
    assert_no_selector "#bw-sidebar", visible: true
    assert_selector "[data-sidebar-restore]", visible: true

    wait_for_sidebar_layout_to_settle # Hide animates the main shell, which carries the topbar Show button
    find("[data-sidebar-restore]").click
    assert_no_selector "html[data-sidebar]"
    assert_selector "#bw-sidebar"

    visit finance_settings_category_path("appearance", locale: "en")
    within("#settings-sidebar-appearance") do
      find("label", text: "Icons Only").click # a custom-styled radio (input visually hidden, label is the control)
    end
    assert_selector "html[data-sidebar='collapsed']"
    wait_for_sidebar_layout_to_settle
    within("#settings-sidebar-appearance") do
      click_button "Reset Sidebar Layout"
    end
    assert_no_selector "html[data-sidebar]"
  end

  private

  # billie.css animates `.bw-sidebar` width and `.bw-main-shell` margin-left. A click made mid-transition can
  # land on a neighbouring element (a resize handle over a header button, or the topbar Show button while it
  # slides), so wait until the browser reports no running animation on either element.
  def wait_for_sidebar_layout_to_settle
    page.document.synchronize do
      running = page.evaluate_script(<<~JS)
        Array.from(document.querySelectorAll("#bw-sidebar, .bw-main-shell"))
          .reduce(function (count, element) { return count + element.getAnimations().length; }, 0)
      JS
      raise Capybara::ExpectationNotMet, "sidebar layout is still transitioning" unless running.zero?
    end
  end
end
