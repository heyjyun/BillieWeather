// swift-tools-version:5.3
import PackageDescription

let package = Package(
  name: "tauri-plugin-billie-speech",
  platforms: [
    // SFSpeechRecognizer.supportsOnDeviceRecognition needs iOS 13.
    .iOS(.v13)
  ],
  products: [
    .library(
      name: "tauri-plugin-billie-speech",
      type: .static,
      targets: ["tauri-plugin-billie-speech"])
  ],
  dependencies: [
    // Populated by the tauri-plugin build helper when building the app for iOS.
    .package(name: "Tauri", path: "../.tauri/tauri-api")
  ],
  targets: [
    .target(
      name: "tauri-plugin-billie-speech",
      dependencies: [
        .byName(name: "Tauri")
      ],
      path: "Sources")
  ]
)
