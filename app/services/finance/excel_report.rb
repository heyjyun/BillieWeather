require "caxlsx"
require "zlib"

module Finance
  # Builds the .xlsx version of a Finance::Report.
  # Money stays numeric (with a currency number format) so the workbook can be summed and charted.
  # Every text cell is typed as a string with formula escaping on, so a description such as
  # "=HYPERLINK(...)" is stored as plain text and never runs as a formula.
  #
  # The Transactions sheet is not held in memory as cells. Its rows are serialized as they are read, one batch
  # of the ledger at a time, into a compressed spool (StreamedRows); the package then writes the spool where the
  # sheet's rows belong. The workbook is byte for byte the one caxlsx builds from in-memory rows
  # (test/services/finance/report_streaming_test.rb keeps that reference and compares every part).
  class ExcelReport
    CURRENCY_UNITS = {"USD" => "$", "CAD" => "CA$", "EUR" => "€", "GBP" => "£", "AUD" => "A$", "CNY" => "¥"}.freeze
    def initialize(report, sheets: Report::SHEETS)
      @report = report
      @sheets = Report::SHEETS & Array(sheets)
      raise ArgumentError, "choose at least one worksheet" if @sheets.empty?
    end

    def to_stream
      package = Axlsx::Package.new
      package.use_shared_strings = true
      package.workbook.escape_formulas = true if package.workbook.respond_to?(:escape_formulas=)
      @workbook_styles = package.workbook.styles
      @styles = build_styles(@workbook_styles)
      @sheets.each { |sheet| send(:"add_#{sheet}", package.workbook) }
      package.to_stream
    end

    def to_xlsx
      to_stream.read
    end

    private

    attr_reader :report

    def t(key, **options)
      I18n.t("billie.export.workbook.#{key}", **options)
    end

    def sheet_name(key)
      t("sheets.#{key}").gsub(%r{[\[\]:*?/\\]}, " ").strip.first(31)
    end

    # Default categories that were not renamed show their translation; every other name verbatim.
    def category_label(name)
      DefaultCategories.label(name.to_s)
    end

    def yes_no(value)
      value ? t("yes") : t("no")
    end

    def currency_format(currency)
      unit = CURRENCY_UNITS.fetch(currency, "#{currency} ").delete('"')
      digits = Fx::Registry::UNITS.fetch(currency, 2)
      pattern = digits.zero? ? "#,##0" : "#,##0." + "0" * digits
      %("#{unit}"#{pattern};[Red]-"#{unit}"#{pattern})
    end

    def build_styles(styles)
      border = {style: :thin, color: "D8DFDA", edges: [:bottom]}
      money = currency_format(report.currency)
      {
        title: styles.add_style(b: true, sz: 16, fg_color: "2F4F3A"),
        subtitle: styles.add_style(sz: 10, fg_color: "6A765E"),
        header: styles.add_style(b: true, fg_color: "FFFFFF", bg_color: "356B4F", alignment: {vertical: :center, wrap_text: true}),
        label: styles.add_style(b: true, fg_color: "455A42"),
        text: styles.add_style(alignment: {vertical: :top, wrap_text: false}),
        money: styles.add_style(format_code: money),
        money_bold: styles.add_style(format_code: money, b: true, border: border),
        percent: styles.add_style(num_fmt: 10),
        date: styles.add_style(format_code: "yyyy-mm-dd", alignment: {horizontal: :left}),
        month: styles.add_style(format_code: "yyyy-mm", alignment: {horizontal: :left}),
        integer: styles.add_style(num_fmt: 3, alignment: {horizontal: :left}),
        total_label: styles.add_style(b: true, border: border),
        note: styles.add_style(i: true, sz: 9, fg_color: "6A765E")
      }
    end

    # Adds a row of [value, type, style] cells.
    def row(sheet, cells, height: nil)
      values = cells.map { |cell| cell[0] }
      types = cells.map { |cell| cell[1] }
      styles = cells.map { |cell| cell[2] && @styles.fetch(cell[2]) }
      options = {types: types, style: styles, escape_formulas: true}
      options[:height] = height if height
      sheet.add_row(values, **options)
    end

    def text(value, style = :text)
      [value.to_s, :string, style]
    end

    def money(value, style = :money, currency: report.currency)
      return [t("not_available"), :string, :text] if value.nil?
      if currency != report.currency
        return [value.to_d.to_s("F"), :string, :text] if currency.blank?
        key = [:money, currency]
        @styles[key] ||= @workbook_styles.add_style(format_code: currency_format(currency))
        style = key
      end
      [value.to_d, :float, style]
    end

    def date(value, style = :date)
      value.nil? ? ["", :string, :text] : [value, :date, style]
    end

    def integer(value)
      [value.to_i, :integer, :integer]
    end

    def header(sheet, keys)
      row(sheet, keys.map { |key| text(t("columns.#{key}"), :header) }, height: 22)
    end

    def period_text
      period = report.period
      if period.start_date && period.end_date
        "#{period.start_date.iso8601} – #{period.end_date.iso8601}"
      else
        t("all_time")
      end
    end

    def balance_source_text
      return t("not_available") if report.available_balance.nil?
      t(report.profile.manual_balance? ? "balance_manual" : "balance_statements")
    end

    def add_overview(workbook)
      snapshot = report.snapshot
      overview = report.account_overview
      workbook.add_worksheet(name: sheet_name(:overview)) do |sheet|
        row(sheet, [text(t("title"), :title)], height: 24)
        row(sheet, [text(t("generated_at", time: I18n.l(Time.current, format: :long)), :subtitle)])
        sheet.add_row []
        row(sheet, [text(t("rows.period"), :label), text(period_text)])
        row(sheet, [text(t("rows.data_range"), :label), text([snapshot[:period_start], snapshot[:period_end]].compact.map(&:iso8601).uniq.join(" – ").presence || t("no_transactions"))])
        row(sheet, [text(t("rows.currency"), :label), text(report.currency)])
        sheet.add_row []
        row(sheet, [text(t("rows.total_income"), :label), money(snapshot[:income])])
        row(sheet, [text(t("rows.total_expenses"), :label), money(snapshot[:expenses])])
        row(sheet, [text(t("rows.net_cash_flow"), :label), money(snapshot[:net], :money_bold)])
        row(sheet, [text(t("totals_note"), :note)])
        sheet.add_row []
        row(sheet, [text(t("rows.available_balance"), :label), money(report.available_balance, :money_bold)])
        row(sheet, [text(t("rows.balance_as_of"), :label), date(report.balance_as_of)])
        row(sheet, [text(t("rows.balance_source"), :label), text(balance_source_text)])
        row(sheet, [text(t("rows.cash_on_hand"), :label), money(report.in_reporting_currency(overview.cash_on_hand))])
        row(sheet, [text(t("rows.owed_on_credit_cards"), :label), money(report.in_reporting_currency(overview.credit_total))])
        row(sheet, [text(t("balance_note"), :note)])
        sheet.add_row []
        row(sheet, [text(t("rows.transactions"), :label), integer(snapshot[:transaction_count])])
        row(sheet, [text(t("rows.statements"), :label), integer(snapshot[:statement_count])])
        row(sheet, [text(t("rows.uncategorized"), :label), integer(snapshot[:uncategorized_count])])
        row(sheet, [text(t("rows.transfers"), :label), integer(snapshot[:transfer_count])])
        row(sheet, [text(t("rows.excluded"), :label), integer(snapshot[:excluded_count])])
        sheet.add_row []
        row(sheet, [text(t("monthly_heading"), :label)])
        header(sheet, %w[month income expenses net])
        if snapshot[:monthly].empty?
          row(sheet, [text(t("no_transactions"), :note)])
        else
          snapshot[:monthly].each do |month|
            row(sheet, [date(month[:month], :month), money(month[:income]), money(month[:expenses]), money(month[:net])])
          end
        end
        sheet.column_widths 34, 22, 18, 18
      end
    end

    def add_accounts(workbook)
      summary = report.balance_summary
      overview = report.account_overview
      workbook.add_worksheet(name: sheet_name(:accounts)) do |sheet|
        header(sheet, %w[account bank type last4 balance amount_owed as_of status])
        accounts = Array(summary[:accounts])
        accounts.each do |item|
          account = item[:account]
          row(sheet, [text(account.display_name), text(account.bank_name), text(t("account_kinds.#{account.kind}", default: account.kind)),
            text(account.last4), (item[:balance].nil? ? text("") : money(item[:balance], currency: item[:statement].currency)),
            (item[:credit_balance].nil? ? text("") : money(item[:credit_balance], currency: item[:statement].currency)), date(item[:as_of]),
            text(t("account_statuses.#{item[:status]}", default: item[:status].to_s))])
        end
        row(sheet, [text(t("rows.cash_on_hand")), text(""), text(t("account_kinds.cash")), text(""), money(report.in_reporting_currency(overview.cash_on_hand)),
          text(""), date(report.profile.cash_on_hand_on), text("")])
        row(sheet, [text(t("rows.total_cash"), :total_label), text("", :total_label), text("", :total_label), text("", :total_label),
          money(report.in_reporting_currency(overview.total_cash), :money_bold), money(report.in_reporting_currency(overview.credit_total || 0), :money_bold), text("", :total_label), text("", :total_label)])
        if accounts.empty?
          row(sheet, [text(t("no_accounts"), :note)])
        end
        if report.snapshot[:missing_valuations].positive?
          row(sheet, [text(I18n.t("billie.fx.known_only"), :note)])
        end
        if overview.cash_total_partial?
          row(sheet, [text(t("partial_total_note"), :note)])
        end
        if overview.unassigned_count.positive?
          row(sheet, [text(t("unassigned_note", count: overview.unassigned_count), :note)])
        end
        sheet.column_widths 38, 20, 14, 8, 16, 16, 14, 30
        sheet.sheet_view.pane { |pane|
          pane.top_left_cell = "A2"
          pane.state = :frozen
          pane.y_split = 1
        }
      end
    end

    def add_categories(workbook)
      categories = report.categories
      workbook.add_worksheet(name: sheet_name(:categories)) do |sheet|
        header(sheet, %w[category amount share])
        categories.each do |category|
          share = category[:share].nil? ? text("") : [category[:share].round(6).to_f, :float, :percent]
          row(sheet, [text(category_label(category[:name])), money(category[:amount]), share])
        end
        if categories.empty?
          row(sheet, [text(t("no_expenses"), :note)])
        else
          row(sheet, [text(t("rows.total_expenses"), :total_label), money(report.snapshot[:expenses], :money_bold), [1.0, :float, :percent]])
        end
        row(sheet, [text(t("totals_note"), :note)])
        sheet.column_widths 28, 18, 18
      end
    end

    def add_transactions(workbook)
      workbook.add_worksheet(name: sheet_name(:transactions)) do |sheet|
        header(sheet, %w[date account merchant description category amount currency tax_review excluded counted])
        rows = StreamedRows.new(workbook, sheet)
        report.each_transaction_batch do |batch|
          batch.each do |item|
            rows.add(transaction_cells(item).map { |value, type, style| [value, type, @styles.fetch(style)] })
          end
        end
        if rows.count.zero?
          row(sheet, [text(t("no_transactions"), :note)])
        else
          sheet.auto_filter = "A1:J#{rows.count + 1}"
          rows.attach!
        end
        sheet.column_widths 12, 34, 22, 48, 18, 14, 10, 11, 10, 16
        sheet.sheet_view.pane { |pane|
          pane.top_left_cell = "A2"
          pane.state = :frozen
          pane.y_split = 1
        }
      end
    end

    def transaction_cells(item)
      [date(item.booked_on), text(item.account), text(item.merchant), text(item.description), text(category_label(item.category)),
        money(item.amount, currency: item.currency), text(item.currency), text(yes_no(item.tax_review)), text(yes_no(item.excluded)), text(yes_no(item.counted))]
    end

    # Data rows of one worksheet, serialized as they arrive instead of being kept as Axlsx cells
    # (about 230 objects a row). It must be the last sheet added, and its rows the last rows added: text is
    # numbered in the shared strings table in the order caxlsx itself would number it.
    #
    # Relies on caxlsx internals (SharedStringsTable#resolve, Worksheet#sheet_data, Dimension#sqref,
    # Workbook#shared_strings, CellSerializer). The reference comparison in the test fails if an upgrade moves them.
    class StreamedRows
      FLUSH_BYTES = 256.kilobytes
      ROW_LIMIT = 1_048_576 # rows in one worksheet (Excel, Numbers, LibreOffice)

      class TooManyRows < StandardError; end

      # caxlsx's table, with cells added after it was built.
      class Strings < Axlsx::SharedStringsTable
        # Numbers the cell's text (cell.ssti) when it belongs in the table; says whether it does.
        def add(cell)
          return false unless cell.plain_string? || cell.contains_rich_text?
          @count += 1
          resolve([cell])
          true
        end

        # Another cell with text that is already numbered.
        def repeat = @count += 1
      end

      # Stands in for Axlsx::SheetData: the rows the sheet holds, then the spooled ones.
      class SheetData
        def initialize(sheet, spool)
          @sheet = sheet
          @spool = spool
        end

        def to_xml_string(str = +"")
          str << "<sheetData>"
          @sheet.rows.each_with_index { |row, index| row.to_xml_string(index, str) }
          inflater = Zlib::Inflate.new
          offset = 0
          while offset < @spool.bytesize
            str << inflater.inflate(@spool.byteslice(offset, FLUSH_BYTES)).force_encoding(Encoding::UTF_8)
            offset += FLUSH_BYTES
          end
          str << inflater.finish.force_encoding(Encoding::UTF_8)
          inflater.close
          str << "</sheetData>"
        end
      end

      attr_reader :count

      def initialize(workbook, sheet)
        @workbook = workbook
        @sheet = sheet
        @first_index = sheet.rows.size
        @anchor = sheet.rows.last
        @strings = Strings.new(workbook.worksheets.collect(&:cells), workbook.xml_space)
        @text = {}
        @columns = Hash.new { |names, index| names[index] = Axlsx.col_ref(index) }
        @deflater = Zlib::Deflate.new(Zlib::BEST_SPEED)
        @spool = +"".b
        @buffer = +""
        @width = 0
        @count = 0
      end

      # `cells`: [value, type, style index] per column, as Finance::ExcelReport#row passes them to add_row.
      def add(cells)
        index = @first_index + @count
        raise TooManyRows if index >= ROW_LIMIT
        reference = Axlsx.row_ref(index)
        @buffer << '<row r="' << reference << '" >'
        cells.each_with_index do |(value, type, style), column|
          @buffer << '<c r="' << @columns[column] << reference << '" s="' << style.to_s << '" ' << content(value, type) << "</c>"
        end
        @buffer << "</row>"
        @width = cells.size if cells.size > @width
        @count += 1
        flush if @buffer.bytesize >= FLUSH_BYTES
      end

      # Makes the package write these rows: after the sheet's own rows, with the sheet's size and the
      # workbook's shared strings including them.
      def attach!
        flush
        @spool << @deflater.finish
        @deflater.close
        strings = @strings
        last = Axlsx.cell_r(@width - 1, @first_index + @count - 1)
        @workbook.define_singleton_method(:shared_strings) { strings }
        @sheet.instance_variable_set(:@sheet_data, SheetData.new(@sheet, @spool))
        @sheet.dimension.define_singleton_method(:sqref) { "#{first_cell_reference}:#{last}" }
        attach_filter_name
      end

      private

      # Axlsx::AutoFilter#defined_name looks up the cells at both ends of the filter range and, when a row is not an
      # Axlsx row (ours are spooled), adds empty rows to the sheet until it is: they would be written before the
      # spooled rows. The name is computed here as caxlsx computes it from existing cells ('Sheet'!$A$1:$J$n).
      def attach_filter_name
        filter = @sheet.auto_filter
        return unless filter.range
        sheet_name = @sheet.name.gsub("&apos;", "''")
        absolute = filter.range.split(":").map { |reference| "$#{reference[/\A[A-Z]+/]}$#{reference[/\d+\z/]}" }.join(":")
        filter.define_singleton_method(:defined_name) { "'#{sheet_name}'!#{absolute}" }
      end

      def flush
        @spool << @deflater.deflate(@buffer)
        @buffer.clear
      end

      # Everything of a cell after its style, as Axlsx::CellSerializer writes it.
      def content(value, type)
        case type
        when :string then text(value)
        when :float then %(t="n"><v>#{value.to_f}</v>)
        when :date then "><v>#{Axlsx::DateTimeConverter.date_to_serial(value)}</v>"
        else raise ArgumentError, "unsupported cell type #{type}"
        end
      end

      # Text is serialized by caxlsx itself, once per distinct value (escaping, control characters, the
      # shared-string number, the inline form of an empty cell).
      def text(value)
        content, shared = @text.fetch(value) do
          cell = Axlsx::Cell.new(@anchor, value, type: :string, escape_formulas: true)
          shared = @strings.add(cell)
          @text[value] = [Axlsx::CellSerializer.string(cell, +"").freeze, shared]
          return @text[value].first
        end
        @strings.repeat if shared
        content
      end
    end
  end
end
