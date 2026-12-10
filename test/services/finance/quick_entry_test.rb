require "test_helper"

class Finance::QuickEntryTest < ActiveSupport::TestCase
  LOCALE_FILE = Rails.root.join("config/locales/billie_quick_entry.yml")

  test "each locale's example parses as an expense with its amount and description" do
    data = YAML.safe_load_file(LOCALE_FILE)
    expected = {"en" => "lunch", "zh-CN" => "午餐", "zh-TW" => "午餐", "es" => "almuerzo", "ja" => "ランチ", "ko" => "점심"}
    assert_equal expected.keys.sort, data.keys.sort
    expected.each do |locale, description|
      example = data.dig(locale, "billie", "quick_entry", "example")
      assert_equal({kind: "expense", amount: "12.34", description: description}, Finance::QuickEntry.parse(example), locale)
    end
  end

  test "existing English and Chinese keywords keep their direction" do
    {"spent 5 coffee" => "expense", "Paid 5 coffee" => "expense", "expense 5 x" => "expense", "花了 5 咖啡" => "expense",
     "received 5 refund" => "income", "earned 5 tips" => "income", "INCOME 5 pay" => "income", "收入 5 工资" => "income", "收到 5 红包" => "income"}.each do |input, kind|
      assert_equal kind, Finance::QuickEntry.parse(input)[:kind], input
    end
    assert_equal "1.23", Finance::QuickEntry.parse("spent 1,23 lunch")[:amount]
    assert_equal "lunch", Finance::QuickEntry.parse("spent 3 on lunch")[:description]
  end

  test "Spanish, Japanese and Korean keywords map to the right direction" do
    {"gasto 3 a" => "expense", "Gasté 3 a" => "expense", "pagué 3 a" => "expense", "ingreso 3 a" => "income",
     "recibí 3 a" => "income", "cobré 3 a" => "income", "支出 3 a" => "expense", "収入 3 a" => "income",
     "지출 3 a" => "expense", "수입 3 a" => "income"}.each do |input, kind|
      assert_equal kind, Finance::QuickEntry.parse(input)[:kind], input
    end
  end

  test "parses full-width amounts without folding the description" do
    assert_equal({kind: "expense", amount: "12.34", description: "Ｃａｆé"}, Finance::QuickEntry.parse("支出　１２．３４　Ｃａｆé"))
    assert_equal({kind: "income", amount: "5.6", description: "Ａ社"}, Finance::QuickEntry.parse("received ５，6 from Ａ社"))
    assert_nil Finance::QuickEntry.parse("spent １２．３４５ lunch")
  end

  test "rejects malformed input" do
    [nil, 5, "", "lunch 12", "gasto lunch", "gasto 0 almuerzo", "spent 12", "spent 1,234.50 lunch", "x" * 196,
     "spent 5 #{"d" * 161}", "gastos 5 a"].each do |input|
      assert_nil Finance::QuickEntry.parse(input), input.inspect[0, 40]
    end
  end
end
