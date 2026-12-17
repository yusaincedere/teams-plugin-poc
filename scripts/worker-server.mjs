// Runs the transcription worker on this computer for a plugin deployed with deploy/server.
//   SERVER_SSH="-p 2222 -i ~/.ssh/key root@example.com" npm run worker:server     (the speech engine must be running)
// It connects out over SSH, so nothing on this computer is open to the internet. The server's passwords are read
// at start and kept only in memory.
import { execFileSync, spawn } from 'node:child_process';
import { homedir } from 'node:os';

const target = (process.env.SERVER_SSH ?? '').replaceAll('~', homedir()).split(' ').filter(Boolean);
if (!target.length) throw new Error('Set SERVER_SSH, for example "-p 2222 root@example.com".');
const dir = process.env.SERVER_DIR ?? '/opt/notes';
const options = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10'];
const settings = Object.fromEntries(execFileSync('ssh', [...options, ...target, `cat '${dir}/deploy/server/.env'`], { encoding: 'utf8' })
  .split('\n').map((line) => line.match(/^([A-Z_]+)=(.*)$/)?.slice(1)).filter(Boolean));

const DB = 25434, REDIS = 26381;
let stopping = false;
let tunnel;
function connect() {
  const started = Date.now();
  tunnel = spawn('ssh', [...options, '-N', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=3',
    '-L', `127.0.0.1:${DB}:127.0.0.1:${settings.NOTES_DB_PORT ?? 5434}`, '-L', `127.0.0.1:${REDIS}:127.0.0.1:${settings.NOTES_REDIS_PORT ?? 6381}`, ...target], { stdio: ['ignore', 'inherit', 'inherit'] });
  tunnel.on('exit', () => {
    if (stopping) return;
    console.log(`Connection to the server lost after ${Math.round((Date.now() - started) / 1000)} s, reconnecting…`);
    setTimeout(connect, 2000);
  });
}
connect();
await new Promise((r) => setTimeout(r, 3000));

// Keeps the Mac from falling asleep while it is transcribing for others.
const awake = process.platform === 'darwin' ? spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }) : undefined;
let worker;
function work() {
  worker = spawn(process.execPath, ['server/worker.ts'], { stdio: 'inherit', env: {
    ...process.env, ENGINE_MODEL: process.env.ENGINE_MODEL ?? 'bitig-large-v1.0',
    DATABASE_URL: `postgres://notes:${settings.POSTGRES_PASSWORD}@127.0.0.1:${DB}/notes`, REDIS_URL: `redis://:${settings.REDIS_PASSWORD}@127.0.0.1:${REDIS}`,
  } });
  worker.on('exit', (code) => { if (!stopping) { console.log(`Worker stopped (${code}), starting again…`); setTimeout(work, 3000); } });
}
work();
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stopping = true; worker.kill(); tunnel.kill(); awake?.kill(); });
