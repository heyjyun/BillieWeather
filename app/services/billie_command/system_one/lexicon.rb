module BillieCommand
  module SystemOne
    # Vocabulary of the deterministic parser (English, Simplified/Traditional Chinese, mixed). Literal words
    # only; the few patterns below are fixed, bounded expressions written here (never from data or a model).
    module Lexicon
      # Currency words. nil = names a currency only vaguely (块/元 alone: CNY in China, dollars for many
      # speakers abroad) — the parser then leaves the currency to the chosen account and the preview shows it.
      CURRENCY_WORDS = {
        "美元" => "USD", "美金" => "USD", "刀" => "USD", "dollars" => "USD", "dollar" => "USD", "bucks" => "USD", "usd" => "USD", "us$" => "USD", "$" => "USD",
        "人民币" => "CNY", "rmb" => "CNY", "cny" => "CNY", "¥" => nil, "元" => nil, "块" => nil, "块钱" => nil, "塊" => nil, "圓" => nil,
        "欧元" => "EUR", "歐元" => "EUR", "euro" => "EUR", "euros" => "EUR", "eur" => "EUR", "€" => "EUR",
        "英镑" => "GBP", "英鎊" => "GBP", "pounds" => "GBP", "pound" => "GBP", "gbp" => "GBP", "£" => "GBP",
        "日元" => "JPY", "日圓" => "JPY", "円" => "JPY", "yen" => "JPY", "jpy" => "JPY",
        "港币" => "HKD", "港幣" => "HKD", "hkd" => "HKD", "hk$" => "HKD",
        "台币" => "TWD", "新台币" => "TWD", "台幣" => "TWD", "新台幣" => "TWD", "twd" => "TWD", "ntd" => "TWD", "nt$" => "TWD",
        "韩元" => "KRW", "韓元" => "KRW", "krw" => "KRW", "원" => "KRW",
        "加元" => "CAD", "cad" => "CAD", "澳元" => "AUD", "aud" => "AUD", "新加坡元" => "SGD", "sgd" => "SGD"
      }.freeze
      # Explicit currency names that make 元 mean CNY ("人民币200元").
      CNY_CONTEXT = %w[人民币 rmb cny].freeze

      EXPENSE_VERBS = %w[花了 花 买了 买 付了 付 支付 消费 支出 刷了 吃了 打车 加油 记一笔 记账 记 spent spend paid pay bought buy expense purchase charged].freeze
      INCOME_VERBS = %w[收到 收入 进账 工资 薪水 奖金 报销 received receive earned earn salary paycheck income bonus refund\ received].freeze
      TRANSFER_VERBS = %w[转账 转 轉帳 轉 划转 transfer transferred move\ money].freeze
      RECATEGORIZE_VERBS = %w[归类为 归类到 归为 归到 分类为 分类到 改成 改为 标记为 歸類為 歸類到 recategorize categorize move mark].freeze
      DELETE_VERBS = %w[删除 删掉 删 刪除 delete remove].freeze
      UPDATE_VERBS = %w[修改 改一下 更改 change edit update fix].freeze
      NAVIGATION_VERBS = %w[打开 打開 进入 進入 去 跳转到 跳到 前往 显示页面 open go\ to goto navigate show\ me\ the].freeze
      QUERY_WORDS = %w[多少 几 幾 什么 什麼 哪些 哪个 怎么样 如何 查 查询 查詢 看看 统计 統計 总共 總共 一共 合计 比较 比較 对比 how\ much how\ many what show list compare total sum].freeze

      NEGATION = %w[不要 别 別 不用 不需要 无需 勿 取消 没有花 没花 不记 不算 don't dont do\ not never no\ need cancel not].freeze
      # "A不A" question forms contain 不/没 without negating anything.
      A_NOT_A = /(会不会|會不會|有没有|有沒有|是不是|能不能|要不要|够不够|夠不夠|对不对|對不對|行不行|可不可以|算不算)/
      QUESTION = %w[? 吗 嗎 么 麼 呢 多少 几 幾 什么 什麼 哪 如何 怎么 怎麼 会不会 會不會 有没有 有沒有 是不是 how what which when where why is\ it are\ there do\ i does can\ i].freeze
      HYPOTHETICAL = %w[如果 假如 要是 假设 假設 万一 萬一 if suppose what\ if would should\ i could\ i].freeze
      CORRECTION = %w[不对 不對 不是 我是说 我是說 应该是 應該是 actually i\ meant correction].freeze
      QUOTES = [%w[“ ”], %w[" "], %w[「 」], %w[『 』], %w[‘ ’], %w[' ']].freeze

      DAYS = {"今天" => "today", "今日" => "today", "today" => "today", "tonight" => "today", "昨天" => "yesterday", "昨日" => "yesterday", "昨晚" => "yesterday",
              "yesterday" => "yesterday", "前天" => "day_before_yesterday", "day before yesterday" => "day_before_yesterday"}.freeze
      PERIODS = {
        "本月" => "this_month", "这个月" => "this_month", "這個月" => "this_month", "当月" => "this_month", "this month" => "this_month",
        "上个月" => "last_month", "上個月" => "last_month", "上月" => "last_month", "last month" => "last_month", "previous month" => "last_month",
        "今年以来" => "year_to_date", "今年以來" => "year_to_date", "年初至今" => "year_to_date", "year to date" => "year_to_date", "ytd" => "year_to_date",
        "今年" => "this_year", "this year" => "this_year", "去年" => "last_year", "last year" => "last_year",
        "本周" => "this_week", "这周" => "this_week", "這週" => "this_week", "本週" => "this_week", "this week" => "this_week",
        "上周" => "last_week", "上週" => "last_week", "last week" => "last_week",
        "所有" => "all_time", "全部" => "all_time", "all time" => "all_time", "ever" => "all_time"
      }.freeze
      # "过去30天", "最近三个月", "last 3 months", "past 90 days", "未来90天" (forecast horizon).
      EN_NUMBERS = {"one" => 1, "two" => 2, "three" => 3, "four" => 4, "five" => 5, "six" => 6, "seven" => 7, "eight" => 8, "nine" => 9, "ten" => 10,
                    "eleven" => 11, "twelve" => 12, "fifteen" => 15, "thirty" => 30, "sixty" => 60, "ninety" => 90}.freeze
      RANGE = /(过去|過去|最近|近|前|last|past|previous|未来|未來|next|接下来|接下來)\s*(\d{1,3}|[一二两三四五六七八九十百]{1,4}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|thirty|sixty|ninety)\s*(个|個)?\s*(天|日|周|週|星期|个月|個月|月|年|days?|weeks?|months?|years?)/i

      PAGES = {
        "固定资产" => "fixed_assets", "固定資產" => "fixed_assets", "房产" => "fixed_assets", "fixed assets" => "fixed_assets", "fixed asset" => "fixed_assets",
        "交易" => "transactions", "流水" => "transactions", "transactions" => "transactions",
        "账户" => "accounts", "帳戶" => "accounts", "账户与资产" => "accounts", "accounts" => "accounts",
        "预算" => "budgets", "預算" => "budgets", "budgets" => "budgets", "budget" => "budgets",
        "类别" => "categories", "分类" => "categories", "類別" => "categories", "categories" => "categories",
        "报表" => "reports", "报告" => "reports", "報表" => "reports", "reports" => "reports", "report" => "reports",
        "预测" => "forecast", "現金流預測" => "forecast", "现金流预测" => "forecast", "forecast" => "forecast",
        "设置" => "settings", "設定" => "settings", "settings" => "settings",
        "导入" => "import", "導入" => "import", "账单导入" => "import", "import" => "import", "statements" => "import",
        "收据" => "receipts", "收據" => "receipts", "receipts" => "receipts",
        "总览" => "overview", "概览" => "overview", "首页" => "overview", "總覽" => "overview", "overview" => "overview", "dashboard" => "overview", "home" => "overview",
        "周期账单" => "recurring", "定期" => "recurring", "账单" => "recurring", "recurring" => "recurring", "bills" => "recurring",
        "数据管理" => "data_management", "數據管理" => "data_management", "data management" => "data_management",
        "ai insight" => "insights", "洞察" => "insights", "insights" => "insights"
      }.freeze

      # Everyday words → the default category they mean (only used when that category exists for the person).
      CATEGORY_WORDS = {
        "餐厅" => "Restaurants", "餐廳" => "Restaurants", "restaurant" => "Restaurants", "restaurants" => "Restaurants", "午饭" => "Restaurants", "午餐" => "Restaurants", "晚饭" => "Restaurants", "晚餐" => "Restaurants", "早餐" => "Restaurants", "早饭" => "Restaurants",
        "吃饭" => "Restaurants", "外卖" => "Takeout & delivery", "lunch" => "Restaurants", "dinner" => "Restaurants", "breakfast" => "Restaurants",
        "咖啡" => "Coffee & tea", "coffee" => "Coffee & tea", "奶茶" => "Coffee & tea", "星巴克" => "Coffee & tea", "starbucks" => "Coffee & tea",
        "打车" => "Taxi & rideshare", "打的" => "Taxi & rideshare", "taxi" => "Taxi & rideshare", "uber" => "Taxi & rideshare", "lyft" => "Taxi & rideshare", "滴滴" => "Taxi & rideshare",
        "加油" => "Fuel", "gas" => "Fuel", "停车" => "Parking & tolls", "parking" => "Parking & tolls", "地铁" => "Public transit", "公交" => "Public transit", "subway" => "Public transit",
        "超市" => "Groceries", "买菜" => "Groceries", "groceries" => "Groceries", "房租" => "Rent", "rent" => "Rent", "电费" => "Electricity", "水费" => "Water",
        "电影" => "Movies & events", "movie" => "Movies & events", "药" => "Pharmacy", "健身" => "Fitness", "gym" => "Fitness",
        "工资" => "Salary", "薪水" => "Salary", "salary" => "Salary", "paycheck" => "Salary", "奖金" => "Bonus", "bonus" => "Bonus",
        "餐饮" => "Food & dining", "餐飲" => "Food & dining", "dining" => "Food & dining", "food" => "Food & dining", "吃" => "Food & dining",
        "交通" => "Transport", "transportation" => "Transport", "transport" => "Transport", "购物" => "Shopping", "shopping" => "Shopping",
        "娱乐" => "Entertainment", "entertainment" => "Entertainment", "旅行" => "Travel", "旅游" => "Travel", "travel" => "Travel", "医疗" => "Health", "health" => "Health"
      }.freeze

      MERCHANT_ALIASES = {"星巴克" => "Starbucks", "麦当劳" => "McDonald's", "肯德基" => "KFC", "滴滴" => "DiDi", "优步" => "Uber", "亚马逊" => "Amazon", "开市客" => "Costco", "沃尔玛" => "Walmart",
                          "starbucks" => "Starbucks", "uber" => "Uber", "lyft" => "Lyft", "mcdonald's" => "McDonald's", "mcdonalds" => "McDonald's", "costco" => "Costco",
                          "walmart" => "Walmart", "amazon" => "Amazon", "target" => "Target", "trader joe's" => "Trader Joe's", "whole foods" => "Whole Foods", "chipotle" => "Chipotle"}.freeze
      # Buying or valuing an asset is not an everyday expense (no fixed-asset command is registered yet).
      ASSET_WORDS = %w[房产 房產 房子 一套 资产 資產 价值 價值 汽车 汽車 买车 買車 property house apartment condo asset worth vehicle].freeze

      # Words removed when what is left is read as a merchant or description.
      FILLERS = %w[今天 昨天 前天 在 用 使用 刷 了 的 一笔 一下 我 我的 帮我 請 请 记一笔 记账 记 添加 新增 加 add an a the for at on with using via my please record log expense
        spent spend paid pay bought buy 花了 花 买了 买 付了 付 支付 消费 支出 卡 信用卡 储蓄卡 credit card debit card].freeze

      CN_DIGITS = {"零" => 0, "一" => 1, "二" => 2, "两" => 2, "兩" => 2, "三" => 3, "四" => 4, "五" => 5, "六" => 6, "七" => 7, "八" => 8, "九" => 9}.freeze

      # Compile only fixed vocabulary. User account names and mutable rule keywords
      # follow the same matching rules without retaining them between requests.
      LATIN_WORD = /\A(?=[\x20-\x7e]*[a-z])[\x20-\x7e]+\z/i
      LATIN_PATTERNS = [CNY_CONTEXT, EXPENSE_VERBS, INCOME_VERBS, TRANSFER_VERBS, RECATEGORIZE_VERBS,
        DELETE_VERBS, UPDATE_VERBS, NAVIGATION_VERBS, QUERY_WORDS, NEGATION, QUESTION, HYPOTHETICAL,
        CORRECTION, DAYS.keys, PERIODS.keys, CATEGORY_WORDS.keys, PAGES.keys, MERCHANT_ALIASES.keys].flatten.uniq
        .select { |word| LATIN_WORD.match?(word) }
        .to_h { |word| [word, /(?<![a-z])#{Regexp.escape(word)}(?![a-z])/i] }.freeze

      module_function

      # 1..999 in Chinese numerals ("三" → 3, "十五" → 15, "九十" → 90, "一百二十" → 120); digits pass through.
      def number(text)
        return text.to_i if text.match?(/\A\d+\z/)
        return EN_NUMBERS[text.downcase] if EN_NUMBERS.key?(text.downcase)
        total = 0
        current = 0
        text.each_char do |char|
          if CN_DIGITS.key?(char) then current = CN_DIGITS[char]
          elsif char == "十" then total += (current.zero? ? 1 : current) * 10
                                  current = 0
          elsif char == "百" then total += (current.zero? ? 1 : current) * 100
                                  current = 0
          else return nil
          end
        end
        total + current
      end

      def includes_word?(text, words) = words.any? { |word| word_in?(text, word) }

      # Latin words match on word boundaries; CJK words match as substrings.
      def word_in?(text, word)
        if (pattern = LATIN_PATTERNS[word])
          text.match?(pattern)
        elsif word.ascii_only? && LATIN_WORD.match?(word)
          text.match?(/(?<![a-z])#{Regexp.escape(word)}(?![a-z])/i)
        else
          text.include?(word)
        end
      end
    end
  end
end
