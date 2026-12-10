// Whether this build is signed with its developer's Developer ID. macOS shows a notification only
// from an app signed so: an ad-hoc signed build, which every build of Reviewer is today, gets
// Electron's `failed` within milliseconds of `show()`, and there is no API to ask macOS in advance
// which it will be (`main/queue-watch/tell.ts`). So the build says it, and Settings words the
// background check's line from it: on this build, "new requests show on the Dock icon"; on a
// signed one, "the first time, macOS asks".
//
// A source constant rather than a value the build injects from the environment, so it is one line
// a person reads and one a diff shows. Flip it to `true` in the change that makes the release
// workflow sign with a Developer ID. `scripts/check-package.mjs` reads this line and holds it to
// `codesign -dvv` of the packaged app, so a signed build with the constant still false, or the
// reverse, fails CI rather than telling readers the wrong thing.

export const DEVELOPER_SIGNED: boolean = false;
