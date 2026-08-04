import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createAsioCargoEnvironment, describeAsioEnvironment } from './asio-env.mjs';

if (process.platform !== 'win32') {
  console.error('The optional ASIO release build is supported only on Windows.');
  process.exit(1);
}

let environment;
try {
  environment = createAsioCargoEnvironment();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
console.log(describeAsioEnvironment(environment));

const userCargo = join(homedir(), '.cargo', 'bin', 'cargo.exe');
const cargo = existsSync(userCargo) ? userCargo : 'cargo';
const cargoResult = spawnSync(
  cargo,
  ['build', '--release', '-p', 'zhow-engine', '--features', 'asio'],
  { stdio: 'inherit', env: environment },
);

if (cargoResult.error) {
  console.error(`Unable to start Cargo at "${cargo}": ${cargoResult.error.message}`);
  process.exit(1);
}
if (cargoResult.status !== 0) process.exit(cargoResult.status ?? 1);

const tauri = join(process.cwd(), 'node_modules', '.bin', 'tauri.cmd');
const tauriResult = spawnSync(existsSync(tauri) ? tauri : 'tauri', ['build'], {
  stdio: 'inherit',
  env: environment,
  shell: process.platform === 'win32',
});

if (tauriResult.error) {
  console.error(`Unable to start Tauri CLI: ${tauriResult.error.message}`);
  process.exit(1);
}
process.exit(tauriResult.status ?? 1);
