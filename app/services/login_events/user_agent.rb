# Coarse device, operating system, browser and client platform from a User-Agent header. Only these derived
# labels are stored; the header itself is not. Requests to the app API (/api/client/...) come from the
# BillieWeather desktop or mobile app, whose web view reports the operating system but no browser name. Some app
# requests arrive without a User-Agent, so the app also sends X-Billie-Client-Platform (a coarse label from its web
# view); only the allowlisted values below are accepted, and only on app paths. The User-Agent stays the fallback.
module LoginEvents
  module UserAgent
    Result = Data.define(:device_type, :operating_system, :browser, :client_platform)

    APP_PATH = %r{\A/api/client/}
    PLATFORM_HEADER = "HTTP_X_BILLIE_CLIENT_PLATFORM"
    HINT_OS = {"macos" => "macOS", "windows" => "Windows", "linux" => "Linux", "ios" => "iOS", "android" => "Android"}.freeze

    module_function

    def parse(agent, path: nil, platform_hint: nil)
      agent = agent.to_s[0, 512]
      app = path.to_s.match?(APP_PATH)
      hint = app ? HINT_OS[platform_hint.to_s.strip.downcase] : nil
      os = operating_system(agent) || hint
      device = device_type(agent)
      device = %w[iOS Android].include?(hint) ? "mobile" : "desktop" if hint && os == hint && [nil, "other"].include?(device)
      Result.new(
        device_type: device,
        operating_system: os,
        browser: app ? "BillieWeather app" : browser(agent),
        client_platform: app ? app_platform(os) : "web"
      )
    end

    def operating_system(agent)
      case agent
      when /iPhone|iPad|iPod/i then "iOS"
      when /Android/i then "Android"
      when /CrOS/i then "ChromeOS"
      when /Mac OS X|Macintosh/i then "macOS"
      when /Windows/i then "Windows"
      when /Linux/i then "Linux"
      end
    end

    def browser(agent)
      case agent
      when "" then nil
      when /Edg(e|A|iOS)?\//i then "Microsoft Edge"
      when /OPR\/|Opera/i then "Opera"
      when /Firefox\/|FxiOS/i then "Firefox"
      when /SamsungBrowser/i then "Samsung Internet"
      when /Chrome\/|CriOS/i then "Chrome"
      when /Version\/[\d.]+.*Safari\//i then "Safari"
      when /curl|wget|python|ruby|go-http|okhttp|node/i then "Script or tool"
      else "Other"
      end
    end

    def device_type(agent)
      case agent
      when "" then nil
      when /iPad|Tablet|Android(?!.*Mobile)/i then "tablet"
      when /Mobi|iPhone|iPod|Android/i then "mobile"
      when /Macintosh|Windows|X11|Linux|CrOS/i then "desktop"
      else "other"
      end
    end

    # From a Rack request: the User-Agent plus, for app requests, the app's own platform label.
    def from_request(request)
      parse(request.user_agent, path: request.path, platform_hint: request.get_header(PLATFORM_HEADER))
    end

    def app_platform(os)
      {"macOS" => "macos", "Windows" => "windows", "Linux" => "linux", "iOS" => "ios", "Android" => "android"}.fetch(os, "unknown")
    end
  end
end
