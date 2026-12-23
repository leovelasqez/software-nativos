import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { mkdir, readFile, writeFile, access, unlink, realpath } from 'node:fs/promises';
import { resolve, join, relative } from 'node:path';
import { userInfo } from 'node:os';
import { createServer } from 'node:net';
import { Pool } from 'pg';

const exec = promisify(execFile);
async function control(binary: string, args: string[]) {
  // Detached postgres must not inherit captured pipes and hold the launcher open.
  await new Promise<void>((resolve, reject) => {
    const child = spawn(binary, args, { windowsHide: true, stdio: 'ignore' });
    const timer = setTimeout(() => { child.kill(); reject(new Error('postgres_control_timeout')); }, 60_000);
    child.once('error', () => { clearTimeout(timer); reject(new Error('postgres_control_unavailable')); });
    child.once('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error('postgres_control_failed')); });
  });
}
async function exists(path: string) { try { await access(path); return true; } catch { return false; } }
export async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('port_unavailable');
  const port = address.port; await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve())); return port;
}
async function dpapi(value: string, decrypt = false) {
  const command = decrypt
    ? '$v=[Console]::In.ReadToEnd(); $s=ConvertTo-SecureString $v; $p=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($s); try {[Console]::Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($p))} finally {[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p)}'
    : '$v=[Console]::In.ReadToEnd(); $s=ConvertTo-SecureString $v -AsPlainText -Force; [Console]::Write((ConvertFrom-SecureString $s))';
  return new Promise<string>((resolve, reject) => {
    const env = { ...process.env };
    // PowerShell 7's inherited module path can shadow Windows PowerShell 5 modules.
    delete env.PSModulePath;
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = ''; child.stdout.on('data', data => { output += data.toString(); });
    child.on('error', () => reject(new Error('credential_protection_unavailable')));
    child.stderr.resume(); child.on('close', code => code === 0 ? resolve(output.trim()) : reject(new Error('credential_protection_failed')));
    child.stdin.end(value);
  });
}
/** Base de una prueba: directamente en .local y con un UUID al final. .local/development y .local/pilot no coinciden. */
export function isTemporaryCluster(directory: string) {
  return /^[a-z0-9]+(-[a-z0-9]+)*-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(relative(resolve('.local'), resolve(directory)));
}
/** Cada base ocupa unos 45 MB: se borra al terminar bien el proceso y se conserva para revisarla si algo falló. */
const stoppedClusters = new Set<string>();
process.once('exit', code => {
  if (code === 0) for (const base of stoppedClusters) {
    // Windows puede tardar en soltar los archivos: si no se logra, la carpeta queda, pero la prueba no falla por eso.
    try { rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* se puede borrar a mano */ }
  }
});

export async function startLocalPostgres(directory: string, options: { port?: number; password?: string } = {}) {
  const base = resolve(directory); stoppedClusters.delete(base); await mkdir(base, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') {
    const account = `${process.env.USERDOMAIN ?? '.'}\\${userInfo().username}`;
    await exec('icacls.exe', [base, '/inheritance:r', '/grant:r', `${account}:(OI)(CI)F`], { windowsHide: true });
  }
  let password = options.password;
  if (!password) {
    const secretPath = join(base, process.platform === 'win32' ? 'db-secret.dpapi' : 'db-secret');
    if (await exists(secretPath)) {
      const saved = await readFile(secretPath, 'utf8'); password = process.platform === 'win32' ? await dpapi(saved, true) : saved;
    } else {
      password = randomBytes(32).toString('base64url');
      await writeFile(secretPath, process.platform === 'win32' ? await dpapi(password) : password, { mode: 0o600, flag: 'wx' });
    }
  }
  const packageName = `@embedded-postgres/${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch}`;
  const bin = await import(packageName) as { postgres: string; initdb: string; pg_ctl: string };
  const dir = join(base, 'pgdata'); const port = options.port ?? await freePort();
  if (!(await exists(join(dir, 'PG_VERSION')))) {
    const passwordFile = join(base, 'init-password.tmp');
    await writeFile(passwordFile, password, { mode: 0o600, flag: 'wx' });
    try {
      await exec(bin.initdb, ['-D', dir, '-U', 'nativos_local', '--auth=scram-sha-256', `--pwfile=${passwordFile}`, '--encoding=UTF8', '--locale=C'], { windowsHide: true, timeout: 60_000 });
    } finally { await unlink(passwordFile); }
  }
  let running = false;
  if (options.port && await exists(join(dir, 'postmaster.pid'))) {
    try { await control(bin.pg_ctl, ['-D', dir, 'status']); running = true; } catch { /* A stale PID is handled by PostgreSQL itself. */ }
  }
  if (!running) await control(bin.pg_ctl, ['-D', dir, '-l', join(base, 'postgres.log'), '-o', `-h 127.0.0.1 -p ${port}`, '-w', 'start']);
  const pool = new Pool({ host: '127.0.0.1', port, user: 'nativos_local', password, database: 'postgres', max: 8 });
  pool.on('error', () => { /* requests receive controlled errors; never log credentials */ });
  if (running) {
    try { const result = await pool.query('SHOW data_directory'); if ((await realpath(result.rows[0].data_directory)) !== (await realpath(dir))) throw new Error('postgres_directory_mismatch'); } catch (e) { await pool.end(); throw e; }
  }
  let stopped = false;
  return { pool, port, connection: { host: '127.0.0.1', port, user: 'nativos_local', password }, async stop() {
    if (stopped) return; stopped = true;
    await pool.end(); await control(bin.pg_ctl, ['-D', dir, '-m', 'fast', '-w', 'stop']);
    if (isTemporaryCluster(base)) stoppedClusters.add(base);
  } };
}

// Playwright on Windows can terminate Node without delivering SIGTERM.
// Explicit teardown only accepts a test cluster directly below this workspace's .local.
export async function stopTestPostgres(directory: string) {
  const root = await realpath(resolve('.local')); const actual = await realpath(directory);
  if (!/^(e2e|test)-[a-f0-9-]+$/.test(relative(root, actual))) throw new Error('not_a_test_cluster');
  const dir = join(actual, 'pgdata');
  if (!(await exists(join(dir, 'postmaster.pid')))) return;
  const packageName = `@embedded-postgres/${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch}`;
  const bin = await import(packageName) as { pg_ctl: string };
  await control(bin.pg_ctl, ['-D', dir, '-m', 'fast', '-w', 'stop']);
}
