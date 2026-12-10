// Whether this build is signed with its developer's Developer ID. macOS shows a notification only
// from an app signed so: an ad-hoc signed build, which every build of Reviewer is today, gets
// Electron's `failed` within milliseconds of `show()`, and there is no API to ask macOS in advance
// which it will be (`main/queue-watch/tell.ts`). So the build says it, and Settings words the
// background check's line from it (`lib/queue-watch-words.ts`): on this build, that the Dock icon
// bounces once and the start page marks the pull request New, because macOS doesn't show
// notifications from this copy; on a signed one, that macOS asks to allow them the first time.
//
// A source constant rather than a value the build injects from the environment, so it is one line
// a person reads and one a diff shows. Flip it to `true` in the change that makes the release
// workflow sign with a Developer ID. `scripts/check-package.mjs` reads this line and holds it to
// `codesign -dvv` of the packaged app, so a signed build with the constant still false, or the
// reverse, fails CI rather than telling readers the wrong thing.

export const DEVELOPER_SIGNED: boolean = false;
