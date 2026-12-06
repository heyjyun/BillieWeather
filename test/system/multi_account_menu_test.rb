require "application_system_test_case"

# Multi-Account 1.0 selector layout (docs/architecture/multi-account.md §4).
class MultiAccountMenuTest < ApplicationSystemTestCase
  test "on a phone the account selector is the avatar alone and its menu stays on screen" do
    login_as(create(:onboarded_user), scope: :user)
    visit finance_transactions_path(locale: "en")
    browser = page.driver.browser
    browser.execute_cdp("Emulation.setDeviceMetricsOverride", width: 390, height: 680, deviceScaleFactor: 1, mobile: false)

    # A wider top bar adds a horizontal scrollbar on Linux Chrome, which shifts every fixed element (Ask Billie).
    # Compare with clientWidth, not 390: Linux Chrome's vertical scrollbar takes 15px of it (macOS overlays do not).
    assert_no_selector ".bw-account-trigger .bw-account-text", visible: true
    scroll_width, client_width = settled { page.evaluate_script("[document.documentElement.scrollWidth, document.documentElement.clientWidth]") }
    assert_operator scroll_width, :<=, client_width

    find(".bw-account-trigger").click
    assert_selector ".bw-account-popover", visible: true
    popover = settled { page.evaluate_script("document.querySelector('.bw-account-popover').getBoundingClientRect().toJSON()") }
    assert_operator popover["left"], :>=, 0
    assert_operator popover["right"], :<=, client_width
    assert_operator popover["bottom"], :<=, 680
  ensure
    browser&.execute_cdp("Emulation.clearDeviceMetricsOverride")
  end

  private

  # Layout reads after a viewport change: retry until two consecutive reads agree (Capybara's wait time).
  def settled
    previous = nil
    page.document.synchronize do
      value = yield
      stable = value == previous
      previous = value
      raise Capybara::ExpectationNotMet, "layout still changing" unless stable
      value
    end
  end
end
