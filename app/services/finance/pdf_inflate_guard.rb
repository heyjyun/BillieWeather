require "zlib"

module Finance
  # Bounds how much a PDF's compressed streams inflate to before pdf-reader sees the file
  # (docs/qa/ocr/DEFECTS.md D-02). pdf-reader inflates every content stream it reads in one piece, so a
  # small upload of deflated zeros becomes gigabytes in memory and then burns CPU in pdf-reader's
  # tokenizer: 200 KB inflating to 200 MB took about 30 s of CPU. This check inflates each Flate stream
  # in small chunks and stops as soon as the running total passes the limit.
  #
  # Image streams are skipped: pdf-reader does not decode images to extract text, and scanned pages
  # legitimately inflate to tens of MB of pixels. Streams that do not inflate as plain zlib (encrypted
  # PDFs, other filters first) are left to pdf-reader; callers keep a time limit for those.
  module PdfInflateGuard
    LIMIT = 32 * 1024 * 1024
    CHUNK = 4 * 1024
    STREAM = /stream\r?\n/n
    ENDSTREAM = "endstream".b
    IMAGE = %r{/Subtype\s*/Image}n
    FLATE = %r{/FlateDecode\b}n
    # How far back from `stream` the stream's dictionary is searched for.
    DICTIONARY_WINDOW = 4096

    module_function

    # True when the non-image Flate streams of `bytes` inflate to at most `limit` bytes in total.
    def within_limit?(bytes, limit: LIMIT)
      data = bytes.to_s.b
      total = 0
      position = 0
      while (match = STREAM.match(data, position))
        start = match.end(0)
        finish = data.index(ENDSTREAM, start) || data.bytesize
        position = finish + ENDSTREAM.bytesize
        dictionary = data.byteslice([match.begin(0) - DICTIONARY_WINDOW, 0].max...match.begin(0))
        dictionary = dictionary.byteslice((dictionary.rindex("obj".b) || 0)..)
        next unless dictionary.match?(FLATE) && !dictionary.match?(IMAGE)
        total += inflated_size(data, start, finish, limit - total)
        return false if total > limit
      end
      true
    end

    # Inflates data[start...finish] chunk by chunk; stops once more than `budget` bytes came out.
    # A stream that is not valid zlib counts as zero (pdf-reader reports it, or the time limit applies).
    def inflated_size(data, start, finish, budget)
      inflater = Zlib::Inflate.new
      size = 0
      offset = start
      while offset < finish
        size += inflater.inflate(data.byteslice(offset, [CHUNK, finish - offset].min)).bytesize
        return size if size > budget
        offset += CHUNK
      end
      size
    rescue Zlib::Error
      size
    ensure
      inflater&.close
    end
  end
end
