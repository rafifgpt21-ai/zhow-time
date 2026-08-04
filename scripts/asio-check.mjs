import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createAsioCargoEnvironment, describeAsioEnvironment } from './asio-env.mjs';

if (process.platform !== 'win32') {
  console.error('The optional ASIO engine build is supported only on Windows.');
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
const result = spawnSync(
  cargo,
  ['check', '-p', 'zhow-engine', '--all-targets', '--features', 'asio'],
  { stdio: 'inherit', env: environment },
);

if (result.error) {
  console.error(`Unable to start Cargo at "${cargo}": ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
