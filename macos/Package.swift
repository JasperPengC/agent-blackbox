// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "AgentBlackboxApp",
    platforms: [.macOS(.v14)],
    products: [
        .executable(name: "AgentBlackboxApp", targets: ["AgentBlackboxApp"]),
    ],
    targets: [
        .executableTarget(
            name: "AgentBlackboxApp",
            path: "Sources/AgentBlackboxApp"
        ),
        .testTarget(
            name: "AgentBlackboxAppTests",
            dependencies: ["AgentBlackboxApp"],
            path: "Tests/AgentBlackboxAppTests"
        ),
    ]
)
