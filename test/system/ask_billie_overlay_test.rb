require "application_system_test_case"

class AskBillieOverlayTest < ApplicationSystemTestCase
  test "opening and minimizing the assistant leaves the workspace in place on desktop and mobile" do
    login_as(create(:onboarded_user), scope: :user)
    visit finance_transactions_path(locale: "en")
    browser = page.driver.browser
    browser.execute_cdp("Emulation.setEmulatedMedia", features: [{name: "prefers-reduced-motion", value: "reduce"}])

    [[1280, 800], [390, 680]].each do |width, height|
      browser.execute_cdp("Emulation.setDeviceMetricsOverride", width: width, height: height, deviceScaleFactor: 1, mobile: false)
      launcher = find_button("Ask Billie", exact: true)
      panel_selector = "##{launcher["aria-controls"]}"
      assert_no_selector panel_selector
      before = geometry("#main-content")
      button = geometry(launcher)
      assert_equal [56, 56], button.values_at("width", "height")
      assert_in_delta width, button["right"], 40
      if width <= 760
        assert_operator button["bottom"], :<=, geometry("#bw-sidebar .bw-nav")["top"]
      else
        assert_in_delta height, button["bottom"], 40
      end

      launcher.click
      assert_selector panel_selector
      panel = geometry(panel_selector)
      assert_equal before, geometry("#main-content")
      assert_operator panel["left"], :>, 0
      assert_operator panel["top"], :>, 0
      assert_operator panel["bottom"], :<, button["top"]
      assert_operator panel["right"], :<=, width
      if width > 400
        assert_in_delta 380, panel["width"], 12
        assert_in_delta 520, panel["height"], 12
      end
      assert_equal "rgb(255, 255, 255)", page.evaluate_script("getComputedStyle(arguments[0]).backgroundColor", find(panel_selector))

      within(panel_selector) { click_button "Minimize" }
      assert_no_selector panel_selector
      assert_equal before, geometry("#main-content")
    end
  ensure
    browser&.execute_cdp("Emulation.clearDeviceMetricsOverride")
    browser&.execute_cdp("Emulation.setEmulatedMedia", features: [])
  end

  private

  def geometry(element)
    node = element.is_a?(String) ? find(element) : element
    page.evaluate_script("arguments[0].getBoundingClientRect().toJSON()", node)
  end
end
