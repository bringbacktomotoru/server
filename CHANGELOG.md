# Changelog

All notable changes to Tomoserver are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.1] - 2026-11-26

### Added

- Verify wire-protocol compatibility against a standalone `tools` checkout in CI.
- Notify the Builds repository after successful pushes to `main`.
- Link the local server verification guide.

### Changed

- Use the standalone tools checkout for CI protocol and asset tests.
- Update the server version to 0.1.1.

## [0.1.0] - 2026-11-26

### Added

- Add the Web-Standard fetch adapter for worker runtimes.

### Changed

- Adapt the server integration to the game repository.
- Document the Tomotoru server and its setup.

### Fixed

- Populate initial room furniture layouts and support `SKIP_TUTORIALS`.

[Unreleased]: https://github.com/bringbacktomotoru/server/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/bringbacktomotoru/server/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/bringbacktomotoru/server/releases/tag/v0.1.0
