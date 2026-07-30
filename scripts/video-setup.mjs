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
const result = spawnSync(
  cargo,
  ['run', '-p', 'zhow-video', '--features', 'download-ffmpeg', '--bin', 'zhow-video-setup'],
  {
    stdio: 'inherit',
    env: { ...process.env, KEEP_ONLY_FFMPEG: '1' },
  },
);
if (result.error) {
  console.error(`Unable to start Cargo at "${cargo}": ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
