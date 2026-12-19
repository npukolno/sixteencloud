import { EventEmitter } from 'events';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';

const SOCKET_PREFIX = 'discord-ipc-';
const MAX_SOCKET_INDEX = 9;
const MAX_CANDIDATES = 96;
// Windows named pipes with a single-instance accept loop (Discord Phoenix) may
// briefly wait inside libuv's WaitNamedPipe before accepting.
const CONNECT_TIMEOUT_MS = 3000;
// After the socket accepts us, Discord Phoenix enforces up to a ~30 s
// per-client_id reconnect cooldown before replying READY, and arRPC (Vesktop)
// validates the app id against Discord's API before answering.
const READY_TIMEOUT_MS = 35000;
const REQUEST_TIMEOUT_MS = 5000;
const PIPE_BUSY_RETRY_DELAYS_MS = [25, 60, 120, 250];

const OPCodes = {
  HANDSHAKE: 0,
  FRAME: 1,
  CLOSE: 2,
  PING: 3,
  PONG: 4,
} as const;

export type DiscordIpcFailureReason =
  | 'none'
  | 'no_pipe'
  | 'access_denied'
  | 'pipe_busy'
  | 'handshake_timeout'
  | 'rejected'
  | 'error';

export interface DiscordIpcAttempt {
  path: string;
  reason: DiscordIpcFailureReason;
  code?: string | number;
  detail?: string;
}

export interface DiscordIpcDiagnostics {
  reason: DiscordIpcFailureReason;
  detail: string;
  attempts: DiscordIpcAttempt[];
}

export interface DiscordIpcClientOptions {
  connectTimeoutMs?: number;
  readyTimeoutMs?: number;
  requestTimeoutMs?: number;
  pipeBusyRetryDelaysMs?: number[];
}

export interface DiscordRpcError extends Error {
  code?: number;
  isProtocolError?: boolean;
}

interface RpcMessage {
  cmd?: string;
  evt?: string;
  nonce?: string;
  code?: number;
  message?: string;
  data?: any;
}

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface AttemptResult {
  ok: boolean;
  attempt?: DiscordIpcAttempt;
  retryableBusy?: boolean;
}

const FAILURE_PRIORITY: Record<DiscordIpcFailureReason, number> = {
  none: 0,
  no_pipe: 1,
  error: 2,
  pipe_busy: 3,
  handshake_timeout: 4,
  rejected: 5,
  access_denied: 6,
};

function compareDiscordPipeNames(a: string, b: string): number {
  const numA = /^discord-ipc-(\d+)$/i.exec(a);
  const numB = /^discord-ipc-(\d+)$/i.exec(b);
  if (numA && numB) return Number(numA[1]) - Number(numB[1]);
  if (numA) return -1;
  if (numB) return 1;
  return a.localeCompare(b);
}

function classifySocketError(err: NodeJS.ErrnoException): {
  reason: DiscordIpcFailureReason;
  retryableBusy: boolean;
} {
  const code = err.code || '';
  if (code === 'EACCES' || code === 'EPERM') {
    return { reason: 'access_denied', retryableBusy: false };
  }
  if (code === 'EBUSY' || (process.platform === 'win32' && code === 'EINVAL')) {
    return { reason: 'pipe_busy', retryableBusy: true };
  }
  if (code === 'ENOENT' || code === 'ECONNREFUSED' || code === 'ENOTDIR') {
    return { reason: 'no_pipe', retryableBusy: false };
  }
  return { reason: 'error', retryableBusy: false };
}

function summarizeAttempts(attempts: DiscordIpcAttempt[]): DiscordIpcDiagnostics {
  if (attempts.length === 0) {
    return { reason: 'no_pipe', detail: 'no candidate endpoints', attempts };
  }
  let best = attempts[0];
  for (const attempt of attempts) {
    if (FAILURE_PRIORITY[attempt.reason] > FAILURE_PRIORITY[best.reason]) {
      best = attempt;
    }
  }
  const detail = best.detail
    || (best.code !== undefined ? `${best.path} (${best.code})` : best.path);
  return { reason: best.reason, detail, attempts };
}

function encode(op: number, data: unknown): Buffer {
  const json = JSON.stringify(data);
  const length = Buffer.byteLength(json);
  const packet = Buffer.allocUnsafe(8 + length);
  packet.writeInt32LE(op, 0);
  packet.writeInt32LE(length, 4);
  packet.write(json, 8, length);
  return packet;
}

function isDirectory(entry: fs.Dirent, parent: string): boolean {
  if (entry.isDirectory()) return true;
  if (!entry.isSymbolicLink()) return false;
  try {
    return fs.statSync(path.join(parent, entry.name)).isDirectory();
  } catch {
    return false;
  }
}

function pushCandidate(out: string[], seen: Set<string>, value: string): void {
  if (out.length >= MAX_CANDIDATES) return;
  const key = process.platform === 'win32' ? value.toLowerCase() : value;
  if (seen.has(key)) return;
  seen.add(key);
  out.push(value);
}

function scanSocketDir(base: string, out: string[], seen: Set<string>): void {
  for (let index = 0; index <= MAX_SOCKET_INDEX; index += 1) {
    pushCandidate(out, seen, path.join(base, `${SOCKET_PREFIX}${index}`));
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(base, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const fullPath = path.join(base, entry.name);
    if (entry.name.startsWith(SOCKET_PREFIX)) {
      pushCandidate(out, seen, fullPath);
      continue;
    }
    // Flatpak/Snap/custom clients keep the same socket one level deeper.
    if (isDirectory(entry, base) && /(discord|vesktop|webcord|armcord|legcord|equibop|dorion|abaddon|snap\.)/i.test(entry.name)) {
      for (let index = 0; index <= MAX_SOCKET_INDEX; index += 1) {
        pushCandidate(out, seen, path.join(fullPath, `${SOCKET_PREFIX}${index}`));
      }
      try {
        for (const nested of fs.readdirSync(fullPath, { withFileTypes: true })) {
          if (nested.name.startsWith(SOCKET_PREFIX)) {
            pushCandidate(out, seen, path.join(fullPath, nested.name));
          }
        }
      } catch {
        /* unreadable sandbox runtime — skip */
      }
    }
  }
}

function posixBaseDirectories(): string[] {
  const bases: string[] = [];
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  const home = process.env.HOME || os.homedir();

  if (process.env.XDG_RUNTIME_DIR) {
    bases.push(process.env.XDG_RUNTIME_DIR, path.join(process.env.XDG_RUNTIME_DIR, 'app'));
  }
  if (uid !== null) {
    const runtimeDir = `/run/user/${uid}`;
    bases.push(runtimeDir, path.join(runtimeDir, 'app'));
  }
  bases.push(os.tmpdir(), '/tmp', '/var/tmp');
  if (home) bases.push(path.join(home, '.var', 'app'));

  return bases.filter((value, index) => value && bases.indexOf(value) === index);
}

/**
 * Enumerate active Windows Discord named pipes without opening or stat'ing them.
 * Calling fs.existsSync / stat / open on a single-instance named pipe (used by
 * Discord Phoenix) races the accept loop and triggers ERROR_PIPE_BUSY.
 */
function discoverWindowsPipeNames(): string[] {
  try {
    return fs
      .readdirSync('\\\\.\\pipe\\')
      .filter((name) => name.toLowerCase().startsWith(SOCKET_PREFIX))
      .sort(compareDiscordPipeNames);
  } catch {
    return [];
  }
}

/**
 * Every desktop Discord build speaks the same IPC protocol. The socket/pipe
 * location differs per install type: native, portable, Flatpak, Snap and the
 * various custom clients. Scan all known locations instead of trusting a
 * single prefix (which is what discord-rpc does).
 */
export function discoverDiscordIpcPaths(): string[] {
  const out: string[] = [];
  const seen = new Set<string>();

  const explicit = [process.env.SIXTEENCLOUD_DISCORD_IPC, process.env.DISCORD_IPC_PATH];
  for (const value of explicit) {
    if (value && value.trim()) pushCandidate(out, seen, value.trim());
  }

  if (process.platform === 'win32') {
    for (const name of discoverWindowsPipeNames()) {
      pushCandidate(out, seen, `\\\\.\\pipe\\${name}`);
    }
    for (let index = 0; index <= MAX_SOCKET_INDEX; index += 1) {
      pushCandidate(out, seen, `\\\\.\\pipe\\${SOCKET_PREFIX}${index}`);
    }
    return out;
  }

  for (const base of posixBaseDirectories()) {
    scanSocketDir(base, out, seen);
  }
  return out;
}

export class DiscordIpcClient extends EventEmitter {
  private socket: net.Socket | null = null;
  private readBuffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  private pending = new Map<string, PendingRequest>();
  private connected = false;
  private closing = false;
  private currentPath: string | null = null;
  private abortPendingConnect: (() => void) | null = null;
  private diagnostics: DiscordIpcDiagnostics = { reason: 'none', detail: '', attempts: [] };
  private readonly connectTimeoutMs: number;
  private readonly readyTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly pipeBusyRetryDelaysMs: number[];

  constructor(private readonly clientId: string, options: DiscordIpcClientOptions = {}) {
    super();
    this.connectTimeoutMs = options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
    this.readyTimeoutMs = options.readyTimeoutMs ?? READY_TIMEOUT_MS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
    this.pipeBusyRetryDelaysMs = options.pipeBusyRetryDelaysMs ?? PIPE_BUSY_RETRY_DELAYS_MS;
  }

  get endpoint(): string | null {
    return this.socket ? this.currentPath : null;
  }

  get isConnected(): boolean {
    return this.connected;
  }

  get lastDiagnostics(): DiscordIpcDiagnostics {
    return this.diagnostics;
  }

  async connect(preferredPath?: string | null, explicitCandidates?: string[]): Promise<boolean> {
    this.closing = false;
    this.diagnostics = { reason: 'none', detail: '', attempts: [] };
    const candidates = explicitCandidates ? [...explicitCandidates] : discoverDiscordIpcPaths();
    if (preferredPath) {
      candidates.unshift(preferredPath);
    }
    const tried = new Set<string>();
    const attempts: DiscordIpcAttempt[] = [];
    for (const candidate of candidates) {
      const key = process.platform === 'win32' ? candidate.toLowerCase() : candidate;
      if (tried.has(key)) continue;
      tried.add(key);
      const result = await this.tryConnect(candidate);
      if (result.ok) {
        this.currentPath = candidate;
        this.connected = true;
        this.diagnostics = { reason: 'none', detail: '', attempts };
        this.emit('ready');
        return true;
      }
      if (result.attempt) attempts.push(result.attempt);
      if (this.closing) break;
    }
    this.diagnostics = summarizeAttempts(attempts);
    return false;
  }

  private waitForRetry(ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      if (this.closing) {
        resolve(false);
        return;
      }
      const timer = setTimeout(() => {
        this.abortPendingConnect = null;
        resolve(!this.closing);
      }, ms);
      this.abortPendingConnect = () => {
        clearTimeout(timer);
        this.abortPendingConnect = null;
        resolve(false);
      };
    });
  }

  private async tryConnect(socketPath: string): Promise<AttemptResult> {
    const delays = process.platform === 'win32' ? [0, ...this.pipeBusyRetryDelaysMs] : [0];
    let lastResult: AttemptResult = { ok: false };
    for (let i = 0; i < delays.length; i += 1) {
      if (delays[i] > 0) {
        const keepGoing = await this.waitForRetry(delays[i]);
        if (!keepGoing) return lastResult;
      }
      lastResult = await this.tryConnectOnce(socketPath);
      if (lastResult.ok || !lastResult.retryableBusy || this.closing) {
        return lastResult;
      }
    }
    return lastResult;
  }

  private tryConnectOnce(socketPath: string): Promise<AttemptResult> {
    return new Promise((resolve) => {
      if (this.closing) {
        resolve({ ok: false });
        return;
      }
      let settled = false;
      let connectedToPipe = false;
      let buffer = Buffer.alloc(0);
      const socket = net.createConnection(socketPath);
      const finish = (result: AttemptResult): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.abortPendingConnect = null;
        if (!result.ok) {
          socket.removeAllListeners();
          // Keep an error listener on destroyed sockets so late async errors do not throw uncaught.
          socket.on('error', () => { /* ignored after cleanup */ });
          socket.destroy();
        }
        resolve(result);
      };
      this.abortPendingConnect = () => finish({ ok: false });

      let timer = setTimeout(() => {
        finish({
          ok: false,
          attempt: {
            path: socketPath,
            reason: 'pipe_busy',
            code: 'CONNECT_TIMEOUT',
            detail: `${socketPath}: connect timed out after ${this.connectTimeoutMs}ms`,
          },
        });
      }, this.connectTimeoutMs);

      const onData = (chunk: Buffer): void => {
        buffer = Buffer.concat([buffer, chunk]);
        while (buffer.length >= 8) {
          const op = buffer.readInt32LE(0);
          const length = buffer.readInt32LE(4);
          if (length < 0 || length > 1024 * 1024) {
            finish({
              ok: false,
              attempt: { path: socketPath, reason: 'error', detail: `${socketPath}: invalid IPC frame length ${length}` },
            });
            return;
          }
          if (buffer.length < 8 + length) return;
          const raw = buffer.subarray(8, 8 + length).toString('utf8');
          buffer = buffer.subarray(8 + length);
          let message: RpcMessage;
          try {
            message = JSON.parse(raw);
          } catch {
            continue;
          }
          if (op === OPCodes.PING) {
            try {
              socket.write(encode(OPCodes.PONG, message.data ?? {}));
            } catch { /* socket closed */ }
            continue;
          }
          if (op === OPCodes.FRAME && message.evt === 'READY') {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            this.abortPendingConnect = null;
            socket.removeListener('data', onData);
            socket.removeListener('error', onError);
            socket.removeListener('close', onClose);
            this.adopt(socket, buffer);
            resolve({ ok: true });
            return;
          }
          if (op === OPCodes.FRAME && message.evt === 'ERROR') {
            const code = message.data?.code ?? message.code;
            const msg = message.data?.message || message.message || 'Discord RPC error';
            finish({
              ok: false,
              attempt: {
                path: socketPath,
                reason: 'rejected',
                code,
                detail: `${socketPath}: ${code !== undefined ? `${code} ` : ''}${msg}`,
              },
            });
            return;
          }
          if (op === OPCodes.CLOSE) {
            const code = message.code ?? message.data?.code;
            const msg = message.message || message.data?.message || 'closed by Discord';
            finish({
              ok: false,
              attempt: {
                path: socketPath,
                reason: 'rejected',
                code,
                detail: `${socketPath}: CLOSE ${code !== undefined ? `${code} ` : ''}${msg}`,
              },
            });
            return;
          }
        }
      };

      const onError = (err: NodeJS.ErrnoException): void => {
        const { reason, retryableBusy } = classifySocketError(err);
        finish({
          ok: false,
          retryableBusy,
          attempt: {
            path: socketPath,
            reason,
            code: err.code || err.errno,
            detail: `${socketPath}: ${err.code || err.message}`,
          },
        });
      };

      const onClose = (): void => {
        finish({
          ok: false,
          attempt: {
            path: socketPath,
            reason: connectedToPipe ? 'rejected' : 'no_pipe',
            code: 'CLOSE',
            detail: `${socketPath}: closed before READY`,
          },
        });
      };

      socket.once('connect', () => {
        connectedToPipe = true;
        try {
          socket.setNoDelay(true);
        } catch {
          /* named pipes do not support TCP_NODELAY */
        }
        clearTimeout(timer);
        timer = setTimeout(() => {
          finish({
            ok: false,
            attempt: {
              path: socketPath,
              reason: 'handshake_timeout',
              code: 'READY_TIMEOUT',
              detail: `${socketPath}: READY timed out after ${this.readyTimeoutMs}ms`,
            },
          });
        }, this.readyTimeoutMs);
        try {
          socket.write(encode(OPCodes.HANDSHAKE, { v: 1, client_id: this.clientId }));
        } catch (err: any) {
          onError(err);
        }
      });
      socket.on('data', onData);
      socket.once('error', onError);
      socket.once('close', onClose);
    });
  }

  private adopt(socket: net.Socket, leftover: Buffer): void {
    this.socket = socket;
    this.readBuffer = leftover;
    socket.on('data', this.onData);
    socket.once('error', this.onClose);
    socket.once('close', this.onClose);
    if (this.readBuffer.length > 0) {
      this.processBuffer();
    }
  }

  private onData = (chunk: Buffer): void => {
    this.readBuffer = Buffer.concat([this.readBuffer, chunk]);
    this.processBuffer();
  };

  private processBuffer(): void {
    while (this.readBuffer.length >= 8) {
      const op = this.readBuffer.readInt32LE(0);
      const length = this.readBuffer.readInt32LE(4);
      if (length < 0 || length > 1024 * 1024) {
        this.onClose();
        return;
      }
      if (this.readBuffer.length < 8 + length) return;
      const raw = this.readBuffer.subarray(8, 8 + length).toString('utf8');
      this.readBuffer = this.readBuffer.subarray(8 + length);

      let message: RpcMessage;
      try {
        message = JSON.parse(raw);
      } catch {
        continue;
      }
      this.handleMessage(op, message);
    }
  }

  private handleMessage(op: number, message: RpcMessage): void {
    if (op === OPCodes.PING) {
      this.sendRaw(OPCodes.PONG, message.data ?? {});
      return;
    }
    if (op === OPCodes.CLOSE) {
      this.onClose();
      return;
    }
    if (op !== OPCodes.FRAME) return;

    if (message.nonce && this.pending.has(message.nonce)) {
      const pending = this.pending.get(message.nonce)!;
      this.pending.delete(message.nonce);
      clearTimeout(pending.timer);
      if (message.evt === 'ERROR') {
        const error = new Error(message.data?.message || 'Discord RPC error') as DiscordRpcError;
        error.code = message.data?.code;
        error.isProtocolError = true;
        pending.reject(error);
      } else {
        pending.resolve(message.data);
      }
      return;
    }
    this.emit('dispatch', message);
  }

  private sendRaw(op: number, data: unknown): void {
    if (!this.socket || this.socket.destroyed) return;
    try {
      this.socket.write(encode(op, data));
    } catch {
      /* socket closes and reconnects */
    }
  }

  request(cmd: string, args: Record<string, unknown>): Promise<any> {
    if (!this.socket || this.socket.destroyed || !this.connected) {
      return Promise.reject(new Error('Discord RPC is not connected'));
    }
    const nonce = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(nonce);
        reject(new Error(`Discord RPC request timed out: ${cmd}`));
      }, this.requestTimeoutMs);
      this.pending.set(nonce, { resolve, reject, timer });
      this.sendRaw(OPCodes.FRAME, { cmd, args, nonce });
    });
  }

  async setActivity(activity: Record<string, unknown> | null): Promise<void> {
    const args: Record<string, unknown> = { pid: process.pid };
    if (activity) args.activity = activity;
    await this.request('SET_ACTIVITY', args);
  }

  disconnect(sendClose = true): void {
    this.closing = true;
    this.connected = false;
    this.abortPendingConnect?.();
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Discord RPC disconnected'));
    }
    this.pending.clear();
    if (this.socket) {
      const socket = this.socket;
      this.socket = null;
      if (sendClose && !socket.destroyed && socket.writable) {
        try {
          socket.write(encode(OPCodes.CLOSE, { v: 1, client_id: this.clientId }));
        } catch {
          /* already gone */
        }
      }
      socket.destroy();
    }
    this.readBuffer = Buffer.alloc(0);
    this.currentPath = null;
  }

  private onClose = (): void => {
    if (!this.connected && !this.socket) return;
    this.connected = false;
    this.socket = null;
    this.currentPath = null;
    this.readBuffer = Buffer.alloc(0);
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Discord RPC connection closed'));
    }
    this.pending.clear();
    this.emit('close');
  };
}
