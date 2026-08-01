import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

if (process.platform !== 'win32') {
  console.error('The optional ASIO engine build is supported only on Windows.');
  process.exit(1);
}

const libclangPath = process.env.LIBCLANG_PATH;
if (
  !libclangPath ||
  (!existsSync(join(libclangPath, 'libclang.dll')) && !existsSync(join(libclangPath, 'clang.dll')))
) {
  console.error(
    'LIBCLANG_PATH must point to an LLVM bin directory containing libclang.dll (or clang.dll).',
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
