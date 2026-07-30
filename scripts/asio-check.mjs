import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

if (process.platform !== 'win32') {
  console.error('The optional ASIO engine build is supported only on Windows.');
  process.exit(1);
}

if (!process.env.LIBCLANG_PATH) {
  console.error(
    'LIBCLANG_PATH is required for the optional ASIO build. Point it to the LLVM bin directory.',
  );
  process.exit(1);
}

const userCargo = join(homedir(), '.cargo', 'bin', 'cargo.exe');
const cargo = existsSync(userCargo) ? userCargo : 'cargo';
const result = spawnSync(
  cargo,
  ['check', '-p', 'zhow-engine', '--all-targets', '--features', 'asio'],
  { stdio: 'inherit' },
);

if (result.error) {
  console.error(`Unable to start Cargo at "${cargo}": ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
