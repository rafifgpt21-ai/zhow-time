import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const userCargo = join(
  homedir(),
  '.cargo',
  'bin',
  process.platform === 'win32' ? 'cargo.exe' : 'cargo',
);
const cargo = existsSync(userCargo) ? userCargo : 'cargo';
const checks = [
  ['fmt', '--all', '--check'],
  ['clippy', '--workspace', '--all-targets', '--', '-D', 'warnings'],
  ['test', '--workspace'],
];

for (const arguments_ of checks) {
  const result = spawnSync(cargo, arguments_, { stdio: 'inherit' });
  if (result.error) {
    console.error(`Unable to start Cargo at "${cargo}": ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}
