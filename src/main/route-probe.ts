// Automatic anti-DPI mode: for each SoundCloud host group, find the cheapest
// way through this network (plain, SNI alias, TLS record split, ...). A route
// counts only if the whole answer arrives, because some providers let the
// handshake through and then stall the connection. No electron imports.
import net from 'net';
import tls from 'tls';
import { Duplex } from 'stream';
import { setTimeout as delay } from 'timers/promises';
import { ROUTE_PROBES, sniAlias, splitClientHello, strategyCandidates, type Strategy } from '../shared/network';

export type Dial = (host: string, port: number) => Promise<net.Socket>;

export interface ProbeOptions {
  dial: Dial;
  timeoutMs?: number;
  /** Tests only. */
  tls?: tls.ConnectionOptions;
  alias?: (host: string) => string | null;
}

/** A duplex over `raw` that sends the first write (the ClientHello) split. */
function splitting(raw: net.Socket, method: 'tlsrec' | 'split' | 'both'): Duplex {
  let first = true;
  const duplex = new Duplex({
    write(chunk: Buffer, _encoding, callback) {
      if (!first) { raw.write(chunk, callback); return; }
      first = false;
      const parts = splitClientHello(chunk, method);
      (async () => {
        for (let i = 0; i < parts.length; i++) {
          await new Promise<void>((resolve, reject) => raw.write(parts[i], error => error ? reject(error) : resolve()));
          if (i < parts.length - 1) await delay(2);
        }
      })().then(() => callback(), callback);
    },
    read() { raw.resume(); },
    final(callback) { raw.end(); callback(); },
    destroy(error, callback) { raw.destroy(); callback(error); },
  });
  raw.on('data', chunk => { if (!duplex.push(chunk)) raw.pause(); });
  raw.on('end', () => duplex.push(null));
  raw.on('error', error => duplex.destroy(error));
  raw.resume();
  return duplex;
}

/** True when `strategy` fetches https://host/path completely within the timeout. */
export async function tryStrategy(host: string, path: string, strategy: Strategy, options: ProbeOptions): Promise<boolean> {
  const timeoutMs = options.timeoutMs ?? 8000;
  const alias = strategy === 'alias' ? (options.alias ?? sniAlias)(host) : null;
  if (strategy === 'alias' && !alias) return false;
  let raw: net.Socket | null = null;
  let socket: tls.TLSSocket | null = null;
  const timer = new Promise<false>(resolve => setTimeout(() => resolve(false), timeoutMs).unref());
  const attempt = (async () => {
    raw = await options.dial(alias ?? host, 443);
    raw.setNoDelay(true);
    const transport = strategy === 'tlsrec' || strategy === 'split' || strategy === 'both' ? splitting(raw, strategy) : raw;
    socket = tls.connect({ ...options.tls, socket: transport as net.Socket, servername: alias ?? host, ALPNProtocols: ['http/1.1'] });
    raw.resume();
    await new Promise<void>((resolve, reject) => { socket!.once('secureConnect', () => resolve()); socket!.once('error', reject); });
    socket.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nUser-Agent: Mozilla/5.0\r\nAccept: */*\r\nConnection: close\r\n\r\n`);
    let received = Buffer.alloc(0);
    return await new Promise<boolean>(resolve => {
      const finish = () => {
        const head = received.indexOf('\r\n\r\n');
        if (head < 0 || !/^HTTP\/1\.[01] \d{3}/.test(received.subarray(0, 12).toString('latin1'))) return resolve(false);
        const length = Number(/\r\ncontent-length:\s*(\d+)/i.exec(received.subarray(0, head).toString('latin1'))?.[1]);
        resolve(!Number.isFinite(length) || received.length - head - 4 >= length);
      };
      socket!.on('data', chunk => { received = Buffer.concat([received, chunk]); });
      socket!.once('end', finish);
      socket!.once('close', finish);
      socket!.once('error', () => resolve(false));
    });
  })().catch(() => false);
  try {
    return await Promise.race([attempt, timer]);
  } finally {
    (socket as tls.TLSSocket | null)?.destroy();
    (raw as net.Socket | null)?.destroy();
  }
}

/** The first working strategy for every probed host, tested in parallel across hosts. */
export async function pickRoutes(options: ProbeOptions, probes = ROUTE_PROBES): Promise<Map<string, Strategy | null>> {
  const results = await Promise.all(probes.map(async ({ host, path }) => {
    for (const strategy of strategyCandidates(host, !!(options.alias ?? sniAlias)(host))) {
      if (await tryStrategy(host, path, strategy, options)) return [host, strategy] as const;
    }
    return [host, null] as const;
  }));
  return new Map(results);
}
