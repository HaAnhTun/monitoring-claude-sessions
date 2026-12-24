// A preload (`node --import`) of the processes a security test starts: it appends one JSON line to `SEC_PROBE_FILE` for every
// file the process opens or changes, every address it connects or listens to, every name it looks up and every child it
// starts. It records and then does what was asked: the process behaves as without it. SQLite opens its files natively, so the
// database is not seen here.
import childProcess from 'node:child_process';
import dns from 'node:dns';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LOG = process.env.SEC_PROBE_FILE;

if (LOG !== undefined && LOG !== '') {
  // opened before anything is wrapped, and written with the one call that is never wrapped
  const log = fs.openSync(LOG, 'a');
  const who = path.basename(process.argv[1] ?? 'node');
  const words = process.argv.slice(2);
  const record = (op, target) => {
    fs.writeSync(log, `${JSON.stringify({ pid: process.pid, who, words, op, target })}\n`);
  };

  const wrap = (object, name, note) => {
    const real = object[name];
    if (typeof real !== 'function') return;
    object[name] = function probed(...args) {
      note(args);
      return Reflect.apply(real, this, args);
    };
    // `promisify(exec)` and friends read a symbol of the original function
    Object.defineProperties(object[name], Object.getOwnPropertyDescriptors(real));
  };

  // the path of an argument that names a file; a descriptor or a stream is not one
  const named = (value) => {
    if (value instanceof URL) return value.protocol === 'file:' ? fileURLToPath(value) : value.href;
    return typeof value === 'string' || Buffer.isBuffer(value) ? String(value) : null;
  };
  const note = (op, ...positions) => {
    return (args) => {
      for (const position of positions) {
        const target = named(args[position]);
        if (target !== null) record(op, target);
      }
    };
  };
  const writes = (flags) =>
    typeof flags === 'number'
      ? (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT)) !== 0
      : typeof flags === 'string' && /[wa+]/.test(flags);
  const opened = (args) => {
    const target = named(args[0]);
    if (target !== null) record(writes(args[1]) ? 'write' : 'open', target);
  };

  // each name in the callback, the synchronous and the promise form
  for (const [object, suffix] of [
    [fs, ''],
    [fs, 'Sync'],
    [fs.promises, ''],
  ]) {
    wrap(object, `open${suffix}`, opened);
    wrap(object, `readFile${suffix}`, note('open', 0));
    for (const name of ['writeFile', 'appendFile', 'mkdir', 'mkdtemp', 'rm', 'rmdir', 'unlink', 'truncate', 'chmod']) {
      wrap(object, `${name}${suffix}`, note('write', 0));
    }
    wrap(object, `utimes${suffix}`, note('write', 0));
    wrap(object, `rename${suffix}`, note('write', 0, 1));
    wrap(object, `copyFile${suffix}`, (args) => {
      note('open', 0)(args);
      note('write', 1)(args);
    });
    wrap(object, `symlink${suffix}`, note('write', 1));
    wrap(object, `link${suffix}`, note('write', 1));
  }
  wrap(fs, 'createReadStream', note('open', 0));
  wrap(fs, 'createWriteStream', note('write', 0));

  const address = (args) => {
    // `net.connect` hands `socket.connect` its already normalised arguments as one array
    const [first, second] = Array.isArray(args[0]) ? args[0] : args;
    if (typeof first === 'object' && first !== null) {
      return first.path === undefined || first.path === null
        ? `${first.host ?? 'localhost'}:${first.port}`
        : `pipe:${first.path}`;
    }
    if (typeof first === 'number') return `${typeof second === 'string' ? second : 'localhost'}:${first}`;
    return `pipe:${String(first)}`;
  };
  wrap(net.Socket.prototype, 'connect', (args) => record('connect', address(args)));
  wrap(net.Server.prototype, 'listen', (args) => record('listen', address(args)));
  wrap(dns, 'lookup', note('lookup', 0));
  wrap(dns.promises, 'lookup', note('lookup', 0));

  for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
    wrap(childProcess, name, (args) => {
      record('spawn', [args[0], ...(Array.isArray(args[1]) ? args[1] : [])].join(' '));
    });
  }

  syncBuiltinESMExports();
  record('loaded', who);
}
