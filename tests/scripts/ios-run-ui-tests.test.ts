// tests/scripts/ios-run-ui-tests.test.ts
//
// The shape of the iOS UI-test run, #432. Neither of these files can be
// executed here (Xcode and a booted simulator are macOS-only; `ios-tests`
// runs them on pull requests that touch ios/, in ci.yml), so
// what a Linux box can check is the invariants whose loss brings the launch
// timeout back: the build and the test run must be built for the same
// destination, the warm-up must never be able to fail the suite, and the
// leave test must only ever launch an app that is properly down.
// See ios/README.md's "UI tests".

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..', '..');
const script = readFileSync(join(root, 'ios', 'scripts', 'run-ui-tests.sh'), 'utf8');
const leaveTest = readFileSync(join(root, 'ios', 'RabbleUITests', 'LeaveConfirmationUITests.swift'), 'utf8');

/** The body of the warm-up function, from its declaration to its closing brace. */
const warmUp = script.slice(
  script.indexOf('warm_launch() {'),
  script.indexOf('\n}', script.indexOf('warm_launch() {')) + 2,
);

describe('the XCUITest build and test run', () => {
  it('builds and tests through one shared flag set', () => {
    // test-without-building rejects a destination or derived data the build
    // wasn't made for, so passing them twice — or letting one call drift —
    // would break the job outright instead of flaking it.
    expect(script).toMatch(/FLAGS=\(/);
    expect(script).toMatch(/xcodebuild build-for-testing "\$\{FLAGS\[@\]\}"/);
    expect(script).toMatch(/xcodebuild test-without-building "\$\{FLAGS\[@\]\}"/);
    for (const invocation of script.match(/xcodebuild (build-for-testing|test-without-building)[^\n]*/g) ?? []) {
      expect(invocation).not.toMatch(/-destination|-derivedDataPath|RABBLE_BASE_URL/);
    }
  });

  it('falls back to the single-step run rather than failing the job', () => {
    // build-for-testing can fail on things the suite is fine with — a result
    // bundle a cancelled run left behind, a device it won't create itself —
    // and warming must never turn into a hard failure of the deploy job.
    const buildBlock = script.slice(script.indexOf('BUILD_STATUS=1'), script.indexOf('warm_launch()'));
    expect(buildBlock).toContain('building and testing in one step');
    expect(buildBlock).not.toMatch(/^\s*exit\b/m);
    expect(script).toContain('xcodebuild test "${FLAGS[@]}" -resultBundlePath "$RESULT_BUNDLE"');
  });

  it('only creates a device that really is the one it asked for', () => {
    // xcrun simctl create makes the device xcodebuild then runs the suite on,
    // so a right-name-wrong-type shortcut (iPhone 18 Pro is some runtimes'
    // iPhone 17 Pro) would quietly change which simulator CI tests against.
    const creating = script.slice(script.indexOf('device_ready=no'), script.indexOf('BUILD_STATUS=1'));
    expect(creating).toContain('simctl list devicetypes');
    expect(creating).toContain('if [[ -n "$device_type" ]]');
    expect(creating).toContain('grep -q "^    $RABBLE_SIMULATOR ("');
    // A device that won't come up is no warm-up, not a failed run.
    expect(creating).toContain('if xcrun simctl bootstatus "$RABBLE_SIMULATOR" -b >/dev/null 2>&1; then');
  });

  it('still reports the test run, and only the test run, as the suite result', () => {
    const buildStart = script.indexOf('xcodebuild build-for-testing');
    const build = script.slice(
      buildStart,
      script.indexOf('test-without-building', buildStart),
    );
    expect(build).toMatch(/BUILD_STATUS=\$pipestatus\[1\]/);
    expect(script.slice(script.indexOf('test-without-building'))).toMatch(/STATUS=\$pipestatus\[1\]/);
    expect(script).toMatch(/exit \$STATUS/);
  });
});

describe("the app's cold first launch is paid before XCTest starts", () => {
  it('exists and is best effort only', () => {
    expect(warmUp).toContain('simctl install');
    expect(warmUp).toContain('simctl launch');
    // Nothing in a warm-up may end the job: it either explains what it
    // skipped or succeeds.
    expect(warmUp.trimEnd()).toMatch(/return 0\n\}$/);
    expect(warmUp).not.toMatch(/^\s*exit\b/m);
    expect(script).toMatch(/^\s*warm_launch "default-locale"$/m);
  });

  it('also warms a Japanese-locale launch, so the CJK glyph cost isn\'t paid inside XCTest (#624)', () => {
    // JapaneseLocalizationUITests switches -AppleLanguages, which makes its
    // launch the first one to load CJK glyphs — a cost the default-locale
    // warm-up above never touches — unless this second warm-up pays it first.
    expect(script).toMatch(/^\s*warm_launch "ja-locale" -AppleLanguages "\(ja\)" -AppleLocale ja_JP$/m);
  });

  it('launches the app and tears it down again', () => {
    // XCTest launching an app that is still running is the other half of the
    // launch-progress timeout, so the warm-up must not leave one up.
    expect(warmUp).toMatch(/simctl terminate "\$RABBLE_SIMULATOR" "\$BUNDLE_ID"/);
  });

  it('warms the device that will actually run the suite', () => {
    // `booted` resolves among whatever simulators are up, which on the Mac mini
    // or a self-hosted IOS_RUNNER needn't be the one -destination picks: the
    // suite's device would go unwarmed while the log said it wasn't.
    expect(warmUp).not.toMatch(/simctl (install|launch|spawn|terminate) booted/);
    expect(warmUp).toContain('simctl install "$RABBLE_SIMULATOR"');
  });

  it('says so when the app never came up', () => {
    // This echo is the warm-up's only record in the job log, and an app that
    // died just after spawn has to read differently from one that came up —
    // it's what #432 gets triaged from.
    expect(warmUp).toContain('seen=yes');
    expect(warmUp).toContain('warm-up incomplete');
  });
});

describe('LeaveConfirmationUITests', () => {
  it('reuses one application instance for the warm-up and the test', () => {
    // #365's retry loop made a fresh XCUIApplication per attempt and launched
    // it while the previous one was still being torn down; that is the launch
    // that never reports progress (#432).
    expect(leaveTest.match(/XCUIApplication\(\)/g)).toHaveLength(1);
    expect(leaveTest).toMatch(/private let app = XCUIApplication\(\)/);
  });

  it('terminates and waits for the process to be gone before every launch', () => {
    const launchRoom = leaveTest.slice(
      leaveTest.indexOf('private func launchRoom()'),
      leaveTest.indexOf('}', leaveTest.indexOf('private func launchRoom()')),
    );
    expect(launchRoom).toMatch(/stopRoom\(\)\s+app\.launch\(\)/);
    const stopRoom = leaveTest.slice(
      leaveTest.indexOf('private func stopRoom()'),
      leaveTest.indexOf('\n    }', leaveTest.indexOf('private func stopRoom()')),
    );
    // terminate() against an app that was never launched has thrown in
    // shipped Xcode versions, and setUp() calls this first — a throw there
    // fails every test in the class, not just one run.
    expect(stopRoom).toMatch(/if app\.state != \.notRunning \{\s*app\.terminate\(\)/);
    // Bounded, and checked before relaunching rather than retried after.
    expect(stopRoom).toMatch(/app\.state != \.notRunning/);
    expect(stopRoom).toMatch(/addingTimeInterval\(\d+\)/);
  });

  it('leaves nothing running for the suites that run after it', () => {
    // XCTest is not known to bring the app down between suites, and
    // RabbleUITests and ShowRoomUITests each launch their own instance.
    const tearDown = leaveTest.slice(
      leaveTest.indexOf('override func tearDown()'),
      leaveTest.indexOf('private func launchRoom()'),
    );
    expect(tearDown).toMatch(/stopRoom\(\)\s*super\.tearDown\(\)/);
  });

  it('keeps #365s warm-up: three untimed connection attempts, no assertions', () => {
    expect(leaveTest).toMatch(/for attempt in 1\.\.\.3/);
    expect(leaveTest.slice(0, leaveTest.indexOf('func testLeaveShowsConfirmation'))).not.toMatch(/XCTAssert/);
  });
});
