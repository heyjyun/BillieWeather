require "test_helper"

# VL2-f adversarial checks for 935a28af (PWA-143). Copy into test/services/finance/ to run.
class Finance::QuickEntryAdversarialTest < ActiveSupport::TestCase
  test "upper-case accented Spanish keywords keep their direction" do
    assert_equal "expense", Finance::QuickEntry.parse("GASTÉ 3 a")&.dig(:kind)
    assert_equal "income", Finance::QuickEntry.parse("RECIBÍ 3 a")&.dig(:kind)
    assert_equal "income", Finance::QuickEntry.parse("Cobré 3 a")&.dig(:kind)
  end

  test "decomposed accents (macOS NFD input) are accepted like composed ones" do
    assert_equal "expense", Finance::QuickEntry.parse("gasté 3 a")&.dig(:kind)
    assert_equal "income", Finance::QuickEntry.parse("recibí 3 a")&.dig(:kind)
  end

  test "Spanish comma decimals and full-width Japanese spaces" do
    assert_equal({kind: "expense", amount: "12.34", description: "almuerzo"}, Finance::QuickEntry.parse("gasto 12,34 almuerzo"))
    assert_equal "expense", Finance::QuickEntry.parse("支出　12.34　ランチ")&.dig(:kind)
  end

  test "keywords only match whole words" do
    assert_nil Finance::QuickEntry.parse("pagues 3 a")
    assert_nil Finance::QuickEntry.parse("ingresos 3 a")
  end
end
