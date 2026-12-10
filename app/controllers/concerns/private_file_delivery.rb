# Serves a file from private storage (receipt originals, fixed-asset documents) after the controller has
# authenticated the person and found the file among their own records.
#
# * Never stored: Cache-Control stays "private, no-store", as for every financial page. A receipt or an asset
#   document is a financial record; a browser copy would outlive sign-out on a shared computer, and sign-out
#   does not send Clear-Site-Data. (Revalidation caching, "max-age=0, private, must-revalidate", was
#   considered and rejected for that reason in the pre-Fable triage of WS11; it can be revisited once
#   sign-out clears the browser cache.)
# * A strong ETag (the blob's checksum, type, name and the disposition) is still sent, and a matching
#   If-None-Match answers 304 without reading the file, for clients that keep their own copy (range readers,
#   download managers). Authentication and the ownership lookup run on every request, before this method,
#   so a 304 is never given to anyone who could not get the 200, and the ETag of another person's file is
#   never sent.
# * Streaming: the body is read lazily from the storage service, CHUNK_BYTES per statement, while Rack
#   writes it out (ActiveStorage::Service::PrivateDatabaseService#download with a block). Rack::ETag leaves
#   the body alone because the ETag is already set, and the body does not respond to #to_ary.
# * One byte range (Range: bytes=a-b, a-, -n) answers 206 from substring reads of that range only; an
#   unsatisfiable range answers 416; several ranges are ignored (200 with the whole file).
module PrivateFileDelivery
  extend ActiveSupport::Concern

  CHUNK_BYTES = 512 * 1024
  CACHE_CONTROL = "private, no-store" # Finance::BaseController#prevent_financial_page_caching, in the order Rails writes it
  ETAG_VERSION = "private-file-delivery-1"

  private

  def send_private_blob(blob, disposition:)
    etag = private_blob_etag(blob, disposition)
    size = blob.byte_size
    response.headers["ETag"] = etag
    response.headers["Cache-Control"] = CACHE_CONTROL
    response.headers["Accept-Ranges"] = "bytes"

    if private_blob_not_modified?(etag)
      self.status = :not_modified
      self.response_body = []
      return
    end

    # If-Range with another validator means the client's partial copy is of an older file: send it whole.
    if_range = request.headers["If-Range"]
    range_wanted = request.headers["Range"].present? && (if_range.blank? || if_range == etag)
    ranges = range_wanted ? Rack::Utils.get_byte_ranges(request.headers["Range"], size) : nil
    if ranges&.empty?
      response.headers["Content-Range"] = "bytes */#{size}"
      self.status = :range_not_satisfiable
      self.response_body = []
      return
    end

    send_file_headers!(type: blob.content_type, disposition: disposition, filename: blob.filename.to_s)
    if ranges&.one?
      range = ranges.first
      self.status = :partial_content
      response.headers["Content-Range"] = "bytes #{range.begin}-#{range.end}/#{size}"
      response.headers["Content-Length"] = range.size.to_s
      self.response_body = request.head? ? [] : private_blob_range_body(blob, range)
    else
      self.status = :ok
      response.headers["Content-Length"] = size.to_s
      self.response_body = request.head? ? [] : private_blob_body(blob)
    end
  end

  def private_blob_etag(blob, disposition)
    %("#{Digest::SHA256.hexdigest([ETAG_VERSION, blob.checksum, blob.content_type, blob.filename.to_s, disposition].join("\0"))}")
  end

  # Weak comparison (RFC 9110 13.1.2): W/"x" matches "x"; "*" matches any current file.
  def private_blob_not_modified?(etag)
    header = request.headers["If-None-Match"].to_s
    return false if header.blank?
    tags = header.split(",").map { |tag| tag.strip.delete_prefix("W/") }
    tags.include?("*") || tags.include?(etag)
  end

  def private_blob_body(blob)
    service, key = blob.service, blob.key
    Enumerator.new { |out| service.download(key) { |chunk| out << chunk } }
  end

  def private_blob_range_body(blob, range)
    service, key = blob.service, blob.key
    Enumerator.new do |out|
      offset = range.begin
      while offset <= range.end
        stop = [offset + CHUNK_BYTES, range.end + 1].min
        out << service.download_chunk(key, offset...stop)
        offset = stop
      end
    end
  end
end
