import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const localSdkPath = join(repositoryRoot, '.asio', 'ASIOSDK');
const sdkHeaders = ['common/asio.h', 'common/asiosys.h', 'host/asiodrivers.h'];

const defaultLlvmPaths = [
  join(repositoryRoot, '.asio', 'LLVM', 'bin'),
  join(repositoryRoot, '.asio', 'libclang-runtime', 'clang', 'native'),
  'C:\\Program Files\\LLVM\\bin',
  'C:\\Program Files\\LLVM\\bin64',
  'C:\\Program Files (x86)\\LLVM\\bin',
  'C:\\ProgramData\\chocolatey\\lib\\llvm\\tools\\llvm\\bin',
  'C:\\Program Files\\Microsoft Visual Studio\\2022\\Community\\VC\\Tools\\Llvm\\x64\\bin',
  'C:\\Program Files\\Microsoft Visual Studio\\2022\\Professional\\VC\\Tools\\Llvm\\x64\\bin',
  'C:\\Program Files\\Microsoft Visual Studio\\2022\\Enterprise\\VC\\Tools\\Llvm\\x64\\bin',
  'C:\\Program Files (x86)\\Microsoft Visual Studio\\2019\\BuildTools\\VC\\Tools\\Llvm\\x64\\bin',
];

function hasAsioSdk(path) {
  return Boolean(path) && sdkHeaders.every((header) => existsSync(join(path, header)));
}

function hasLibclang(path) {
  return (
    Boolean(path) && (existsSync(join(path, 'libclang.dll')) || existsSync(join(path, 'clang.dll')))
  );
}

function commandPath(command) {
  const lookup = process.platform === 'win32' ? 'where.exe' : 'which';
  const result = spawnSync(lookup, [command], { encoding: 'utf8' });
  if (result.status !== 0 || !result.stdout) return null;
  return result.stdout.split(/\r?\n/).find(Boolean) ?? null;
}

function configuredPath(name) {
  const value = process.env[name]?.trim();
  return value ? resolve(value) : null;
}

export function resolveAsioSdkPath() {
  const configured = configuredPath('CPAL_ASIO_DIR');
  if (configured) {
    if (!hasAsioSdk(configured)) {
      throw new Error(
        `CPAL_ASIO_DIR does not contain the expected ASIO SDK headers: ${configured}`,
      );
    }
    return configured;
  }

  return hasAsioSdk(localSdkPath) ? resolve(localSdkPath) : null;
}

export function resolveLibclangPath() {
  const configured = configuredPath('LIBCLANG_PATH');
  if (configured) {
    if (!hasLibclang(configured)) {
      throw new Error(
        `LIBCLANG_PATH must point to a directory containing libclang.dll or clang.dll: ${configured}`,
      );
    }
    return configured;
  }

  const clangPath = commandPath(process.platform === 'win32' ? 'clang.exe' : 'clang');
  const candidates = [
    process.env.LLVM_PATH,
    process.env.LLVM_HOME,
    clangPath ? dirname(clangPath) : null,
    ...defaultLlvmPaths,
  ]
    .filter(Boolean)
    .map((path) => resolve(path));

  return candidates.find(hasLibclang) ?? null;
}

export function createAsioCargoEnvironment() {
  const sdkPath = resolveAsioSdkPath();
  const libclangPath = resolveLibclangPath();
  if (!libclangPath) {
    throw new Error(
      'LLVM/Clang with libclang.dll is required for ASIO bindgen. Install LLVM or set LIBCLANG_PATH to its bin directory.',
    );
  }

  return {
    ...process.env,
    ...(sdkPath ? { CPAL_ASIO_DIR: sdkPath } : {}),
    LIBCLANG_PATH: libclangPath,
  };
}

export function describeAsioEnvironment(environment) {
  return [
    `ASIO SDK: ${environment.CPAL_ASIO_DIR ?? 'asio-sys automatic download'}`,
    `libclang: ${environment.LIBCLANG_PATH}`,
  ].join('\n');
}
