// Dial a TCP connection through the user's proxy: SOCKS5 (with optional
// username/password, RFC 1929) or HTTP CONNECT (with optional Basic auth).
// Chromium cannot authenticate to SOCKS5 proxies at all, so the local bridge
// in anti-dpi.ts uses this for proxies that carry credentials.
import net from 'net';

const TIMEOUT_MS = 15_000;

export function proxyNeedsBridge(proxyUrl: string): boolean {
  try {
    const url = new URL(proxyUrl);
    return /^(socks5|http):$/.test(url.protocol) && !!(url.username || url.password);
  } catch {
    return false;
  }
}

function open(host: string, port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    socket.setTimeout(TIMEOUT_MS, () => socket.destroy(new Error('proxy connect timeout')));
    socket.once('connect', () => { socket.removeListener('error', reject); resolve(socket); });
    socket.once('error', reject);
  });
}

/** Read until `enough(buffer)` says the reply is complete. */
function reply(socket: net.Socket, enough: (buf: Buffer) => number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    const cleanup = () => { socket.removeListener('data', onData); socket.removeListener('error', onError); socket.removeListener('close', onClose); };
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      const used = enough(buf);
      if (used > 0) {
        cleanup();
        socket.pause();
        if (used < buf.length) socket.unshift(buf.subarray(used));
        resolve(buf.subarray(0, used));
      } else if (buf.length > 16_384) { cleanup(); reject(new Error('proxy reply too long')); }
    };
    const onError = (error: Error) => { cleanup(); reject(error); };
    const onClose = () => { cleanup(); reject(new Error('proxy closed the connection')); };
    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('close', onClose);
    socket.resume();
  });
}

async function socks5(socket: net.Socket, url: URL, host: string, port: number): Promise<void> {
  const user = Buffer.from(decodeURIComponent(url.username));
  const pass = Buffer.from(decodeURIComponent(url.password));
  const withAuth = user.length > 0 || pass.length > 0;
  socket.write(Buffer.from(withAuth ? [5, 2, 0, 2] : [5, 1, 0]));
  const method = (await reply(socket, b => b.length >= 2 ? 2 : 0))[1];
  if (method === 2) {
    if (user.length > 255 || pass.length > 255) throw new Error('proxy credentials too long');
    socket.write(Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([pass.length]), pass]));
    if ((await reply(socket, b => b.length >= 2 ? 2 : 0))[1] !== 0) throw new Error('proxy rejected the username or password');
  } else if (method !== 0) throw new Error('proxy offers no supported authentication');
  const ipType = net.isIP(host);
  const address = ipType === 4 ? Buffer.from([1, ...host.split('.').map(Number)])
    : ipType === 6 ? Buffer.concat([Buffer.from([4]), ipv6Bytes(host)])
      : Buffer.concat([Buffer.from([3, Buffer.byteLength(host)]), Buffer.from(host)]);
  socket.write(Buffer.concat([Buffer.from([5, 1, 0]), address, Buffer.from([port >> 8, port & 0xff])]));
  const head = await reply(socket, b => {
    if (b.length < 5) return 0;
    const size = b[3] === 1 ? 4 : b[3] === 4 ? 16 : b[3] === 3 ? 1 + b[4] : -1;
    return size < 0 ? b.length : b.length >= 4 + size + 2 ? 4 + size + 2 : 0;
  });
  if (head[1] !== 0) throw new Error(`proxy could not connect (SOCKS code ${head[1]})`);
}

function ipv6Bytes(address: string): Buffer {
  const [head, tail = ''] = address.split('::');
  const parts = (s: string) => s ? s.split(':') : [];
  const groups = [...parts(head), ...Array(8 - parts(head).length - parts(tail).length).fill('0'), ...parts(tail)];
  return Buffer.from(groups.flatMap(g => { const n = parseInt(g, 16) || 0; return [n >> 8, n & 0xff]; }));
}

async function httpConnect(socket: net.Socket, url: URL, host: string, port: number): Promise<void> {
  const target = net.isIP(host) === 6 ? `[${host}]:${port}` : `${host}:${port}`;
  const auth = url.username || url.password
    ? `Proxy-Authorization: Basic ${Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString('base64')}\r\n` : '';
  socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${auth}\r\n`);
  const head = (await reply(socket, b => { const end = b.indexOf('\r\n\r\n'); return end < 0 ? 0 : end + 4; })).toString('latin1');
  const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(head)?.[1]);
  if (status !== 200) throw new Error(status === 407 ? 'proxy rejected the username or password' : `proxy answered ${status || 'garbage'}`);
}

/** The socket comes back paused, so no early bytes are lost; pipe() or resume() starts the flow. */
export async function dialThroughProxy(proxyUrl: string, host: string, port: number): Promise<net.Socket> {
  const url = new URL(proxyUrl);
  const scheme = url.protocol.replace(/:$/, '');
  if (scheme !== 'socks5' && scheme !== 'http') throw new Error(`unsupported proxy scheme ${scheme}`);
  const socket = await open(url.hostname, Number(url.port) || (scheme === 'socks5' ? 1080 : 8080));
  try {
    if (scheme === 'socks5') await socks5(socket, url, host, port); else await httpConnect(socket, url, host, port);
    socket.setTimeout(0);
    return socket;
  } catch (error) {
    socket.destroy();
    throw error;
  }
}
