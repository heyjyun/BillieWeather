# Coarse device, operating system, browser and client platform from a User-Agent header. Only these derived
# labels are stored; the header itself is not. Requests to the app API (/api/client/...) come from the
# BillieWeather desktop or mobile app, whose web view reports the operating system but no browser name.
module LoginEvents
  module UserAgent
    Result = Data.define(:device_type, :operating_system, :browser, :client_platform)

    APP_PATH = %r{\A/api/client/}

    module_function

    def parse(agent, path: nil)
      agent = agent.to_s[0, 512]
      app = path.to_s.match?(APP_PATH)
      os = operating_system(agent)
      Result.new(
        device_type: device_type(agent),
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

    def app_platform(os)
      {"macOS" => "macos", "Windows" => "windows", "Linux" => "linux", "iOS" => "ios", "Android" => "android"}.fetch(os, "unknown")
    end
  end
end
