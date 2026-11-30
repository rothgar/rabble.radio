import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The iOS target ships iPhone-only: nothing in the build asks for the iPad
 * device family, and the shipped Info.plist locks the app to portrait, which
 * on iPad also rules out Split View and Stage Manager. `ios/project.yml` is
 * documentation only — the committed `Rabble.xcodeproj` is what CI archives
 * (`GENERATE_INFOPLIST_FILE = NO`, `INFOPLIST_FILE = Config/Info.plist`), so
 * a universal build needs the pbxproj and the plist moved in lockstep.
 * See ios/README.md for why this cannot be built or screenshotted off macOS.
 */

const root = join(__dirname, '..', '..');
const read = (...parts: string[]) => readFileSync(join(root, 'ios', ...parts), 'utf8');

const yml = read('project.yml');
const pbxproj = read('Rabble.xcodeproj', 'project.pbxproj');
const plist = read('Config', 'Info.plist');

describe('the iOS build installs on iPad', () => {
  it('targets the iPad device family in the XcodeGen spec', () => {
    expect(yml).toMatch(/TARGETED_DEVICE_FAMILY:\s*"?1,2"?/);
  });

  it('targets the iPad device family in the committed project', () => {
    // The Rabble Debug and Release configurations, not the UI-test target.
    expect(pbxproj.match(/TARGETED_DEVICE_FAMILY = 1,2;/g)).toHaveLength(2);
  });

  it('supports landscape on iPad, which multitasking needs', () => {
    const declared =
      plist.match(
        /<key>UISupportedInterfaceOrientations(?:~ipad)?<\/key>\s*<array>([\s\S]*?)<\/array>/,
      )?.[1] ?? 'no UISupportedInterfaceOrientations key';
    expect(declared).toContain('LandscapeRight');
  });
});
