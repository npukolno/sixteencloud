// Local HTTP CONNECT proxy that splits the TLS ClientHello before it leaves
// the computer, so DPI that reads the SNI from one packet or one TLS record
// does not recognise the connection. No electron imports: name resolution is
// injected, so the tests can run it under plain node.
import net from 'net';
import { setTimeout as delay } from 'timers/promises';
import { splitClientHello, type DesyncMethod } from '../shared/network';

export interface AntiDpiOptions {
  /** Resolve a host name to addresses, preferred first. */
  resolve: (host: string) => Promise<string[]>;
  method: () => DesyncMethod;
  log?: (message: string) => void;
  /** Tests only: let the tunnel reach loopback addresses. */
  allowLoopback?: boolean;
}

export interface AntiDpiStats { connections: number; split: number; failed: number }

export interface AntiDpiProxy {
  readonly port: number;
  stats(): AntiDpiStats;
  close(): Promise<void>;
}

const MAX_HEAD = 8192;
const HELLO_WAIT_MS = 400;
const MAX_HELLO = 16 * 1024 + 5;
const CONNECT_TIMEOUT_MS = 8000;

export function parseConnect(head: string): { host: string; port: number } | null {
  const match = /^CONNECT (\[[0-9a-f:.]+\]|[a-z0-9.-]+):(\d{1,5}) HTTP\/1\.[01]\r\n/i.exec(head);
  if (!match) return null;
  const port = Number(match[2]);
  const host = match[1].replace(/^\[|\]$/g, '').toLowerCase();
  return port > 0 && port < 65536 && host.length <= 253 ? { host, port } : null;
}

function isLoopback(address: string): boolean {
  return /^127\./.test(address) || address === '::1' || address === '0.0.0.0' || address === '::';
}

function connectTo(address: string, port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: address, port });
    socket.setTimeout(CONNECT_TIMEOUT_MS, () => socket.destroy(new Error('connect timeout')));
    socket.once('connect', () => { socket.setTimeout(0); socket.removeListener('error', reject); resolve(socket); });
    socket.once('error', reject);
  });
}

async function connectFirst(addresses: string[], port: number): Promise<net.Socket> {
  let lastError: unknown = new Error('no addresses');
  for (const address of addresses.slice(0, 4)) {
    try { return await connectTo(address, port); } catch (error) { lastError = error; }
  }
  throw lastError;
}

/** Wait for a complete first TLS record (or whatever arrives in time). */
function readHello(socket: net.Socket, initial: Buffer): Promise<Buffer> {
  return new Promise(resolve => {
    let buf = initial;
    const complete = () => buf.length >= 5 && (buf[0] !== 0x16 || buf.length >= 5 + buf.readUInt16BE(3) || buf.length >= MAX_HELLO);
    const finish = () => { clearTimeout(timer); socket.removeListener('data', onData); socket.removeListener('end', finish); socket.pause(); resolve(buf); };
    const onData = (chunk: Buffer) => { buf = Buffer.concat([buf, chunk]); if (complete()) finish(); };
    const timer = setTimeout(finish, HELLO_WAIT_MS);
    if (complete()) { finish(); return; }
    socket.on('data', onData);
    socket.once('end', finish);
    socket.resume();
  });
}

function write(socket: net.Socket, chunk: Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => socket.write(chunk, error => error ? reject(error) : resolve()));
}

export function startAntiDpiProxy(options: AntiDpiOptions): Promise<AntiDpiProxy> {
  const sockets = new Set<net.Socket>();
  const stats: AntiDpiStats = { connections: 0, split: 0, failed: 0 };
  const track = (socket: net.Socket) => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); };

  async function tunnel(client: net.Socket, host: string, port: number, rest: Buffer): Promise<void> {
    const addresses = net.isIP(host) ? [host] : await options.resolve(host);
    if (!addresses.length || (!options.allowLoopback && addresses.some(isLoopback))) throw new Error(`refused ${host}`);
    const upstream = await connectFirst(addresses, port);
    track(upstream);
    const close = () => { client.destroy(); upstream.destroy(); };
    upstream.on('error', close);
    upstream.on('close', close);
    client.on('close', close);
    if (client.destroyed) { close(); return; }
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    const hello = await readHello(client, rest);
    upstream.setNoDelay(true);
    const chunks = hello[0] === 0x16 ? splitClientHello(hello, options.method()) : [hello];
    if (chunks.length > 1 || chunks[0] !== hello) stats.split++;
    for (let i = 0; i < chunks.length; i++) {
      if (chunks[i].length) await write(upstream, chunks[i]);
      if (i < chunks.length - 1) await delay(2);
    }
    client.pipe(upstream);
    upstream.pipe(client);
  }

  const server = net.createServer(client => {
    track(client);
    stats.connections++;
    client.setNoDelay(true);
    let head = Buffer.alloc(0);
    client.on('error', () => client.destroy());
    const onHead = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf('\r\n\r\n');
      if (end < 0) { if (head.length > MAX_HEAD) client.destroy(); return; }
      client.removeListener('data', onHead);
      client.pause();
      const target = parseConnect(head.subarray(0, end + 4).toString('latin1'));
      if (!target) { client.end('HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\n\r\n'); return; }
      tunnel(client, target.host, target.port, head.subarray(end + 4)).catch(error => {
        stats.failed++;
        options.log?.(`[AntiDPI] ${target.host}:${target.port} failed: ${error instanceof Error ? error.message : String(error)}`);
        if (!client.destroyed) client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
      });
    };
    client.on('data', onHead);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({
        port,
        stats: () => ({ ...stats }),
        close: () => new Promise(done => {
          for (const socket of sockets) socket.destroy();
          server.close(() => done());
        }),
      });
    });
  });
}
