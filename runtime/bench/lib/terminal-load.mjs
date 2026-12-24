// The load side of `bench-terminal.mjs` (design 08 section 7): WebSocket clients of the terminal socket written on `node:net`
// and `node:crypto` only, and a process listing. Unlike the testkit's `RawWsClient` they keep no output: a burst of many MiB is
// counted, hashed and searched as it streams, so that the measuring client does not become the slowest part of the figure.
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

const SUBPROTOCOL = 'caw.terminal.v1';
const HEAD_END = Buffer.from('\r\n\r\n');
const OP_TEXT = 1;
const OP_BINARY = 2;
const OP_CLOSE = 8;
const OP_PING = 9;
const OP_PONG = 10;

// ---- frames ------------------------------------------------------------------------------------------------------------------

/**
 * Splits the server's byte stream into frames: `push(chunk)` calls `onFrame(opcode, payload)` for every complete one. The server
 * sends whole messages (no fragmentation) and never masks. The payload may be a view into the chunk.
 */
export function createFrameReader(onFrame) {
  let buffer = Buffer.alloc(0);
  return {
    push(chunk) {
      buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
      for (;;) {
        if (buffer.length < 2) return;
        let length = buffer.readUInt8(1) & 0x7f;
        let offset = 2;
        if (length === 126) {
          if (buffer.length < 4) return;
          length = buffer.readUInt16BE(2);
          offset = 4;
        } else if (length === 127) {
          if (buffer.length < 10) return;
          length = Number(buffer.readBigUInt64BE(2));
          offset = 10;
        }
        if (buffer.length < offset + length) return;
        const opcode = buffer.readUInt8(0) & 0x0f;
        const payload = buffer.subarray(offset, offset + length);
        buffer = buffer.subarray(offset + length);
        onFrame(opcode, payload);
      }
    },
  };
}

/** One masked client frame (payloads below 64 KiB, which is all a benchmark sends). */
function clientFrame(opcode, payload) {
  const short = payload.length < 126;
  const head = Buffer.alloc(short ? 2 : 4);
  head.writeUInt8(0x80 | opcode, 0);
  if (short) head.writeUInt8(0x80 | payload.length, 1);
  else {
    head.writeUInt8(0x80 | 126, 1);
    head.writeUInt16BE(payload.length, 2);
  }
  const mask = randomBytes(4);
  const body = Buffer.from(payload);
  for (let i = 0; i < body.length; i += 1) body[i] ^= mask[i % 4];
  return Buffer.concat([head, mask, body]);
}

// ---- waiting for a marker in a stream ------------------------------------------------------------------------------------------

/**
 * Watches a byte stream without keeping it. `until(needle, { count, timeoutMs })` looks at the bytes fed after the call and
 * resolves at the `count`-th occurrence of `needle` with `{ at, bytes, digest }`: the `performance.now()` of that moment, the
 * bytes from the call to the end of the occurrence, and their SHA-1 (equal for equal streams, however they were cut into
 * chunks). `fail(reason)` rejects every waiter, and every later one.
 */
export function createStreamWatch() {
  const waiters = new Set();
  let failure = null;

  const settle = (waiter) => {
    waiters.delete(waiter);
    clearTimeout(waiter.timer);
  };

  function feedOne(waiter, chunk) {
    const window = waiter.carry.length === 0 ? chunk : Buffer.concat([waiter.carry, chunk]);
    let from = 0;
    for (;;) {
      const found = window.indexOf(waiter.needle, from);
      if (found < 0) break;
      from = found + waiter.needle.length;
      waiter.left -= 1;
      if (waiter.left > 0) continue;
      const used = from - waiter.carry.length;
      waiter.hash.update(chunk.subarray(0, used));
      settle(waiter);
      waiter.resolve({ at: performance.now(), bytes: waiter.bytes + used, digest: waiter.hash.digest('hex') });
      return;
    }
    waiter.hash.update(chunk);
    waiter.bytes += chunk.length;
    // shorter than the needle: an occurrence that was counted cannot be found in it again
    const keep = Math.min(window.length, waiter.needle.length - 1);
    waiter.carry = Buffer.from(window.subarray(window.length - keep));
  }

  return {
    feed(chunk) {
      for (const waiter of [...waiters]) feedOne(waiter, chunk);
    },
    until(needle, { count = 1, timeoutMs = 60_000 } = {}) {
      if (failure !== null) return Promise.reject(new Error(failure));
      const promise = new Promise((resolve, reject) => {
        const waiter = {
          needle: Buffer.from(needle),
          left: count,
          bytes: 0,
          carry: Buffer.alloc(0),
          hash: createHash('sha1'),
          resolve,
          reject,
          timer: null,
        };
        waiter.timer = setTimeout(() => {
          settle(waiter);
          reject(
            new Error(`timed out after ${String(timeoutMs)} ms waiting for output (${String(waiter.bytes)} bytes)`),
          );
        }, timeoutMs);
        waiters.add(waiter);
      });
      // the caller may await it only after other work: a rejection in between is not unhandled
      promise.catch(() => undefined);
      return promise;
    },
    fail(reason) {
      failure ??= reason;
      for (const waiter of [...waiters]) {
        settle(waiter);
        waiter.reject(new Error(failure));
      }
    },
  };
}

// ---- one client --------------------------------------------------------------------------------------------------------------

/**
 * Opens the socket of the session `name` and resolves after the server's `live` frame. `watch` (default: a new one) is fed every
 * binary byte, the replay included, so a waiter registered before the call sees it. Resolves
 * `{ watch, until, send, pause, resume, replayBytes, liveAt, closed, closeCode, waitClosed, close, destroy }`; `replayBytes`
 * is what arrived before `live`, `closeCode` the code of the server's close frame (null without one). Rejects when the upgrade is
 * refused (the error names the status) or the socket ends before `live`.
 */
export function openLoadClient({ port, name, cookie, watch = createStreamWatch(), timeoutMs = 30_000 }) {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.setNoDelay(true);
    let head = Buffer.alloc(0);
    let upgraded = false;
    let live = false;
    let replayBytes = 0;
    let closed = false;
    let closeCode = null;
    const closeWaiters = [];

    const fail = (message) => {
      clearTimeout(timer);
      socket.destroy();
      reject(new Error(message));
    };
    const timer = setTimeout(() => fail(`no live frame within ${String(timeoutMs)} ms`), timeoutMs);

    const write = (opcode, payload) => {
      if (!socket.destroyed && socket.writable) socket.write(clientFrame(opcode, payload));
    };

    const client = {
      watch,
      until: (needle, opts) => watch.until(needle, opts),
      send: (data) => write(OP_BINARY, Buffer.from(data)),
      pause: () => socket.pause(),
      resume: () => socket.resume(),
      get replayBytes() {
        return replayBytes;
      },
      liveAt: 0,
      get closed() {
        return closed;
      },
      get closeCode() {
        return closeCode;
      },
      /** Resolves true when the connection is closed, false when it still is open after `ms`. */
      waitClosed(ms = 10_000) {
        if (closed) return Promise.resolve(true);
        return new Promise((done) => {
          const give = setTimeout(() => done(false), ms);
          closeWaiters.push(() => {
            clearTimeout(give);
            done(true);
          });
        });
      },
      async close() {
        const status = Buffer.alloc(2);
        status.writeUInt16BE(1000, 0);
        write(OP_CLOSE, status);
        if (!(await client.waitClosed(5000))) socket.destroy();
      },
      destroy: () => socket.destroy(),
    };

    const reader = createFrameReader((opcode, payload) => {
      if (opcode === OP_BINARY) {
        if (!live) replayBytes += payload.length;
        watch.feed(payload);
      } else if (opcode === OP_TEXT) {
        if (!live && payload.toString('utf8').includes('"type":"live"')) {
          live = true;
          client.liveAt = performance.now();
          clearTimeout(timer);
          resolve(client);
        }
      } else if (opcode === OP_PING) {
        write(OP_PONG, payload);
      } else if (opcode === OP_CLOSE) {
        closeCode = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
        write(OP_CLOSE, payload.subarray(0, 2));
        socket.end();
      }
    });

    socket.once('connect', () => {
      const origin = `http://127.0.0.1:${String(port)}`;
      socket.write(
        [
          `GET /api/v3/terminal/sessions/${encodeURIComponent(name)}/socket HTTP/1.1`,
          `Host: 127.0.0.1:${String(port)}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}`,
          'Sec-WebSocket-Version: 13',
          `Sec-WebSocket-Protocol: ${SUBPROTOCOL}`,
          `Origin: ${origin}`,
          `Cookie: ${cookie}`,
          '',
          '',
        ].join('\r\n'),
      );
    });
    socket.on('data', (chunk) => {
      if (upgraded) {
        reader.push(chunk);
        return;
      }
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf(HEAD_END);
      if (end < 0) return;
      const status = /^HTTP\/1\.1 (\d{3})/.exec(head.subarray(0, end).toString('latin1'))?.[1] ?? 'unreadable';
      if (status !== '101') {
        fail(`the upgrade was refused with status ${status}`);
        return;
      }
      upgraded = true;
      reader.push(head.subarray(end + HEAD_END.length));
    });
    socket.on('error', () => undefined);
    socket.once('close', () => {
      closed = true;
      const ended = `the socket closed (code ${String(closeCode ?? 'none')})`;
      watch.fail(ended);
      for (const done of closeWaiters.splice(0)) done();
      if (!live) fail(`${ended} before live`);
    });
  });
}

// ---- processes ---------------------------------------------------------------------------------------------------------------

function run(file, args) {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { windowsHide: true, timeout: 60_000, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' },
      (error, stdout) => {
        if (error === null) resolve(stdout);
        else reject(new Error(`the process listing failed (${String(error.code ?? error.signal ?? 'error')})`));
      },
    );
  });
}

/** Every process as `{ pid, ppid, name, handles }` (`handles` null off Windows). No command line is read. */
export async function listProcesses() {
  if (process.platform === 'win32') {
    const full = join(
      process.env.SystemRoot ?? 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    );
    const script =
      'ConvertTo-Json -Compress -InputObject @(Get-CimInstance -ClassName Win32_Process | ForEach-Object { ' +
      '[pscustomobject]@{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; name = [string]$_.Name; handles = [int]$_.HandleCount } })';
    const out = await run(existsSync(full) ? full : 'powershell.exe', [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      script,
    ]);
    return JSON.parse(out);
  }
  const out = await run('ps', ['-eo', 'pid=,ppid=,comm=']);
  return out.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    return match === null ? [] : [{ pid: Number(match[1]), ppid: Number(match[2]), name: match[3], handles: null }];
  });
}

/** The rows below the process `root` (children, their children, ...), without `root` itself. */
export function descendantsOf(rows, root) {
  const seen = new Set([root]);
  const found = [];
  for (let added = true; added;) {
    added = false;
    for (const row of rows) {
      if (seen.has(row.pid) || !seen.has(row.ppid)) continue;
      seen.add(row.pid);
      found.push(row);
      added = true;
    }
  }
  return found;
}

/** True for the Windows console host of a pseudo console (the inbox `conhost.exe` or `OpenConsole.exe`). */
export function isConsoleHost(row) {
  return /^(?:conhost|openconsole)\.exe$/i.test(row.name);
}
