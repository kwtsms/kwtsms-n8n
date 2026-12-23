# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Clear messages for error codes ERR034 (banned proxy or VPN), ERR035 (daily international SMS limit) and ERR036 (emoji not supported).
- Error code ERR037 (HTTPS required).

### Fixed

- Retry On Fail no longer sends an SMS again to numbers that kwtSMS already accepted; a retry sends only the rest.
- When kwtSMS does not confirm a send, the error says that the SMS may already be sent, and a retry does not send it again.
- When a later batch fails, the error says how many numbers were already accepted.
- Send SMS now reads your active country list from the coverage check, so numbers in countries without coverage are skipped before sending.

## [0.4.1] - 2026-11-27

### Fixed

- Icon now has light and dark variants, so it renders well on both n8n themes.
- Message ID field description wording.

## [0.4.0] - 2026-11-18

### Added

- SMS Get Status and Get Delivery Report operations: look up a sent message by its message ID.

## [0.3.0] - 2026-11-06

### Changed

- Sender ID and Test Mode moved into an Options collection (node version 2). Existing workflows keep their settings.

## [0.2.2] - 2026-11-06

### Changed

- Bug fixes.

## [0.2.1] - 2026-11-06

### Added

- Integration name and version sent with requests.

### Changed

- Bug fixes.

## [0.2.0] - 2026-04-19

### Added

- Automated checks on every push.
- More details in send results.

### Changed

- Phone number input accepts more separators.
- Resource dropdown sorted alphabetically with descriptions.
- Bug fixes.

## [0.1.4] - 2026-03-19

### Changed

- Test Mode is now a top-level parameter.

## [0.1.3] - 2026-03-19

### Changed

- Test Mode is on by default.

## [0.1.2] - 2026-03-19

### Changed

- Bug fixes.

## [0.1.1] - 2026-03-19

### Added

- Automated dependency updates and CI.

### Changed

- Bug fixes.

## [0.1.0] - 2026-03-19

### Added

- Send SMS (single and bulk), check balance, list sender IDs, get coverage, validate phone numbers.
- kwtSMS API credential type.
- Test mode.
- English and Arabic support.

[Unreleased]: https://github.com/kwtsms/kwtsms-n8n/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/kwtsms/kwtsms-n8n/compare/v0.1.4...v0.2.0
[0.1.4]: https://github.com/kwtsms/kwtsms-n8n/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/kwtsms/kwtsms-n8n/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/kwtsms/kwtsms-n8n/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/kwtsms/kwtsms-n8n/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/kwtsms/kwtsms-n8n/releases/tag/v0.1.0
