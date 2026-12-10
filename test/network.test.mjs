import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import tls from 'node:tls';
import { once } from 'node:events';
import { runInNewContext } from 'node:vm';
import {
  antiDpiPacScript, dohServers, findSni, normalizeNetworkSettings, splitClientHello, NETWORK_DEFAULTS, DOH_PROVIDERS,
} from '../dist/shared/network.js';
import { parseConnect, startAntiDpiProxy } from '../dist/main/anti-dpi.js';
import { validateStoreValue } from '../dist/main/ipc/validators.js';

/** A real ClientHello as OpenSSL sends it, captured on a plain TCP server. */
async function captureClientHello(servername) {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const received = new Promise(resolve => server.once('connection', socket => {
    let buf = Buffer.alloc(0);
    socket.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length >= 5 && buf.length >= 5 + buf.readUInt16BE(3)) { resolve(buf); socket.destroy(); }
    });
  }));
  const client = tls.connect({ host: '127.0.0.1', port: server.address().port, servername, rejectUnauthorized: false });
  client.on('error', () => {});
  const hello = await received;
  client.destroy();
  server.close();
  return hello;
}

function records(buf) {
  const out = [];
  for (let at = 0; at < buf.length;) {
    const length = buf.readUInt16BE(at + 3);
    out.push({ type: buf[at], body: buf.subarray(at + 5, at + 5 + length) });
    at += 5 + length;
  }
  return out;
}

test('the SNI is found in a real ClientHello', async () => {
  const hello = await captureClientHello('api-v2.soundcloud.com');
  const sni = findSni(hello);
  assert.ok(sni);
  assert.equal(hello.subarray(sni.start, sni.start + sni.length).toString(), 'api-v2.soundcloud.com');
  assert.equal(findSni(Buffer.from('GET / HTTP/1.1\r\n\r\n')), null);
  assert.equal(findSni(hello.subarray(0, 60)), null);
});

test('splitting keeps the handshake intact and cuts inside the host name', async () => {
  const hello = await captureClientHello('soundcloud.com');
  const sni = findSni(hello);
  const handshake = records(hello)[0].body;

  const split = splitClientHello(hello, 'split');
  assert.equal(split.length, 2);
  assert.deepEqual(Buffer.concat(split), hello);
  assert.ok(split[0].length > sni.start && split[0].length < sni.start + sni.length);

  const [joined] = splitClientHello(hello, 'tlsrec');
  const parts = records(Buffer.from(joined));
  assert.equal(parts.length, 2);
  assert.ok(parts.every(r => r.type === 0x16));
  assert.deepEqual(Buffer.concat(parts.map(r => r.body)), handshake);
  assert.ok(!Buffer.from(parts[0].body).includes('soundcloud.com') && !Buffer.from(parts[1].body).includes('soundcloud.com'));

  const both = splitClientHello(hello, 'both');
  assert.equal(both.length, 2);
  assert.deepEqual(Buffer.concat(both), Buffer.from(joined));
  assert.deepEqual(splitClientHello(Buffer.from('not tls'), 'both'), [Buffer.from('not tls')]);
});

test('CONNECT request lines are parsed strictly', () => {
  assert.deepEqual(parseConnect('CONNECT soundcloud.com:443 HTTP/1.1\r\nHost: x\r\n\r\n'), { host: 'soundcloud.com', port: 443 });
  assert.deepEqual(parseConnect('CONNECT [2001:db8::1]:443 HTTP/1.1\r\n\r\n'), { host: '2001:db8::1', port: 443 });
  assert.equal(parseConnect('GET http://soundcloud.com/ HTTP/1.1\r\n\r\n'), null);
  assert.equal(parseConnect('CONNECT soundcloud.com:0 HTTP/1.1\r\n\r\n'), null);
  assert.equal(parseConnect('CONNECT soundcloud.com:99999 HTTP/1.1\r\n\r\n'), null);
});

async function request(port, payload) {
  const socket = net.connect(port, '127.0.0.1');
  await once(socket, 'connect');
  socket.write(payload);
  let text = '';
  socket.on('data', chunk => { text += chunk.toString('latin1'); });
  await once(socket, 'close');
  return text;
}

test('the proxy tunnels with a split ClientHello and relays both ways', async () => {
  const hello = await captureClientHello('soundcloud.com');
  const upstream = net.createServer();
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const chunks = [];
  upstream.on('connection', socket => {
    socket.on('data', chunk => {
      chunks.push(chunk);
      if (Buffer.concat(chunks).length >= splitClientHello(hello, 'tlsrec')[0].length) socket.write('pong');
    });
  });
  const resolved = [];
  const proxy = await startAntiDpiProxy({
    resolve: async host => { resolved.push(host); return ['127.0.0.1']; },
    method: () => 'both',
    allowLoopback: true,
  });
  try {
    const client = net.connect(proxy.port, '127.0.0.1');
    await once(client, 'connect');
    client.write(`CONNECT soundcloud.com:${upstream.address().port} HTTP/1.1\r\nHost: soundcloud.com\r\n\r\n`);
    const [head] = await once(client, 'data');
    assert.match(head.toString(), /^HTTP\/1\.1 200 /);
    client.write(hello);
    const [reply] = await once(client, 'data');
    assert.equal(reply.toString(), 'pong');
    assert.deepEqual(resolved, ['soundcloud.com']);
    assert.deepEqual(Buffer.concat(chunks), Buffer.from(splitClientHello(hello, 'tlsrec')[0]));
    assert.equal(proxy.stats().split, 1);
    client.destroy();

    assert.match(await request(proxy.port, 'GET http://soundcloud.com/ HTTP/1.1\r\n\r\n'), /^HTTP\/1\.1 405 /);
  } finally {
    await proxy.close();
    upstream.close();
  }
});

test('the proxy refuses to tunnel into loopback', async () => {
  const proxy = await startAntiDpiProxy({ resolve: async () => ['127.0.0.1'], method: () => 'both' });
  try {
    assert.match(await request(proxy.port, 'CONNECT evil.example:443 HTTP/1.1\r\n\r\n'), /^HTTP\/1\.1 502 /);
    assert.match(await request(proxy.port, 'CONNECT 127.0.0.1:22 HTTP/1.1\r\n\r\n'), /^HTTP\/1\.1 502 /);
    assert.equal(proxy.stats().failed, 2);
  } finally {
    await proxy.close();
  }
});

test('the PAC script routes only SoundCloud HTTPS and WSS to the proxy', () => {
  const pac = antiDpiPacScript(4321);
  const route = (url, host) => runInNewContext(`${pac}; FindProxyForURL(${JSON.stringify(url)}, ${JSON.stringify(host)})`, {
    dnsDomainIs: (h, domain) => h.endsWith(domain),
  });
  assert.equal(route('https://soundcloud.com/', 'soundcloud.com'), 'PROXY 127.0.0.1:4321');
  assert.equal(route('https://a-v2.sndcdn.com/', 'a-v2.sndcdn.com'), 'PROXY 127.0.0.1:4321');
  assert.equal(route('wss://x.soundcloud.cloud/', 'x.soundcloud.cloud'), 'PROXY 127.0.0.1:4321');
  assert.equal(route('http://soundcloud.com/', 'soundcloud.com'), 'DIRECT');
  assert.equal(route('https://notsoundcloud.com/', 'notsoundcloud.com'), 'DIRECT');
  assert.equal(route('https://accounts.google.com/', 'accounts.google.com'), 'DIRECT');
});

test('DoH servers: chosen provider first, others as fallback, custom alone', () => {
  const servers = dohServers({ ...NETWORK_DEFAULTS, dohMode: 'secure', dohProvider: 'quad9' });
  assert.deepEqual(servers.slice(0, DOH_PROVIDERS.quad9.length), [...DOH_PROVIDERS.quad9]);
  assert.ok(servers.includes(DOH_PROVIDERS.cloudflare[0]));
  assert.equal(new Set(servers).size, servers.length);
  assert.deepEqual(dohServers({ ...NETWORK_DEFAULTS, dohProvider: 'custom', dohCustom: 'https://doh.example/dns-query' }), ['https://doh.example/dns-query']);
  assert.deepEqual(dohServers({ ...NETWORK_DEFAULTS, dohMode: 'off' }), []);
});

test('network settings are normalised and validated', () => {
  assert.deepEqual(normalizeNetworkSettings(undefined), NETWORK_DEFAULTS);
  assert.deepEqual(normalizeNetworkSettings({ dohMode: 'bogus', antiDpi: 'yes', dohCustom: 'http://plain/dns' }), NETWORK_DEFAULTS);
  const ok = (key, value) => assert.doesNotThrow(() => validateStoreValue(key, value), key);
  const bad = (key, value) => assert.throws(() => validateStoreValue(key, value), undefined, key);
  ok('network.dohMode', 'secure'); bad('network.dohMode', 'strict');
  ok('network.dohProvider', 'adguard'); bad('network.dohProvider', 'toString');
  ok('network.dohCustom', ''); ok('network.dohCustom', 'https://doh.example/dns-query');
  bad('network.dohCustom', 'http://doh.example/dns-query'); bad('network.dohCustom', 'https://u:p@doh.example/');
  ok('network.antiDpi', true); bad('network.antiDpi', 1);
  ok('network.antiDpiMethod', 'tlsrec'); bad('network.antiDpiMethod', 'fake');
  ok('network.antiDpiScope', 'all'); bad('network.antiDpiScope', 'none');
  ok('network', { ...NETWORK_DEFAULTS }); bad('network', { ...NETWORK_DEFAULTS, extra: 1 }); bad('network', null);
});
