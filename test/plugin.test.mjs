import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  HOOK_EVENTS,
  HOOK_NAME,
  installHook,
  mergeHooksDoc,
  stripHooksDoc,
  syncHook,
  uninstallHook,
} from '../scripts/plugin.mjs';

test('mergeHooksDoc preserves user hooks and replaces previous herdr-mcode entries idempotently', () => {
  const existing = {
    enabled: false,
    customField: 'keep-me',
    hooks: {
      PreToolUse: [
        { matcher: 'write', hooks: [{ type: 'command', name: 'My linter', command: 'echo lint' }] },
        { hooks: [{ type: 'command', name: 'Herdr agent state', command: '"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\u\\.minimax\\herdr-mcode\\herdr-report.mjs"', timeout: 5 }] },
      ],
    },
  };
  const cmd = '"C:\\node.exe" "C:\\data\\herdr-mcode\\herdr-report.mjs"';
  const merged = mergeHooksDoc(existing, cmd);
  assert.equal(merged.enabled, true);
  assert.equal(merged.customField, 'keep-me');
  assert.equal(merged.hooks.PreToolUse.length, 2);
  assert.equal(merged.hooks.PreToolUse[0].hooks[0].name, 'My linter');
  assert.equal(merged.hooks.PreToolUse[1].hooks[0].name, HOOK_NAME);
  assert.equal(merged.hooks.PreToolUse[1].hooks[0].command, cmd);
  for (const ev of HOOK_EVENTS) {
    assert.ok(Array.isArray(merged.hooks[ev]) && merged.hooks[ev].length > 0);
  }
  const mergedAgain = mergeHooksDoc(merged, cmd);
  assert.equal(mergedAgain.hooks.PreToolUse.length, 2);
});

test('stripHooksDoc removes only plugin entries and preserves user hooks', () => {
  const cmd = '"/usr/bin/node" "/home/u/.minimax/herdr-mcode/herdr-report.mjs"';
  const merged = mergeHooksDoc({
    enabled: true,
    hooks: {
      Stop: [{ hooks: [{ type: 'command', name: 'Notify', command: 'echo done' }] }],
    },
  }, cmd);
  const { doc, removed } = stripHooksDoc(merged);
  assert.equal(removed, HOOK_EVENTS.length);
  assert.equal(doc.hooks.Stop.length, 1);
  assert.equal(doc.hooks.Stop[0].hooks[0].name, 'Notify');
  assert.equal(doc.hooks.SessionStart, undefined);
});

test('installHook -> syncHook -> uninstallHook full lifecycle in isolated temp dataDir', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'herdr-mcode-plugin-test-'));
  try {
    const env = { ...process.env, MINIMAX_DATA_DIR: dir };
    const installed = installHook({ env, version: '0.1.0' });
    assert.ok(existsSync(installed.paths.reportScript));
    assert.ok(existsSync(installed.paths.hooksFile));

    const upToDate = syncHook({ env, version: '0.1.0' });
    assert.equal(upToDate.action, 'up-to-date');

    const upgraded = syncHook({ env, version: '0.2.0' });
    assert.equal(upgraded.action, 'installed');
    assert.equal(upgraded.version, '0.2.0');

    const uninstalled = uninstallHook({ env });
    assert.equal(uninstalled.removed, HOOK_EVENTS.length);
    assert.equal(existsSync(installed.paths.runtimeDir), false);
    assert.ok(existsSync(installed.paths.uninstalledFlag));

    // After explicit uninstall, startup sync must not re-install.
    const skipped = syncHook({ env, version: '0.2.0' });
    assert.equal(skipped.action, 'skipped');

    // Invalid hooks.json must fail closed rather than overwriting user data.
    writeFileSync(installed.paths.hooksFile, '{not json', 'utf8');
    assert.throws(() => installHook({ env, version: '0.2.0' }), /invalid JSON/i);
    assert.equal(readFileSync(installed.paths.hooksFile, 'utf8'), '{not json');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
