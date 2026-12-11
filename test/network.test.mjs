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
    strategy: () => 'both',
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
  const proxy = await startAntiDpiProxy({ resolve: async () => ['127.0.0.1'], strategy: () => 'both' });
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

test('the generated tunnel certificate is a valid self-signed cert for the aliased hosts', async () => {
  const { X509Certificate } = await import('node:crypto');
  const { createLocalIdentity } = await import('../dist/main/self-signed.js');
  const id = createLocalIdentity(['soundcloud.com', 'i1.sndcdn.com']);
  const cert = new X509Certificate(id.cert);
  assert.equal(cert.subjectAltName, 'DNS:soundcloud.com, DNS:i1.sndcdn.com');
  assert.ok(cert.verify(cert.publicKey));
  assert.ok(cert.checkHost('soundcloud.com'));
  assert.equal(id.fingerprint, 'sha256/' + Buffer.from(cert.fingerprint256.replace(/:/g, ''), 'hex').toString('base64'));
});

test('the alias tunnel names the alias in TLS and keeps the real Host header', async () => {
  const { createLocalIdentity } = await import('../dist/main/self-signed.js');
  const upstreamId = createLocalIdentity(['alias.test']);
  const frontId = createLocalIdentity(['real.test']);
  const upstream = tls.createServer({ key: upstreamId.key, cert: upstreamId.cert, ALPNProtocols: ['http/1.1'] }, socket => {
    socket.once('data', data => {
      const host = /\r\nHost: ([^\r]+)/.exec(data.toString())?.[1];
      socket.end(`HTTP/1.1 200 OK\r\nContent-Length: 0\r\nX-Sni: ${socket.servername}\r\nX-Host: ${host}\r\n\r\n`);
    });
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const proxy = await startAntiDpiProxy({
    resolve: async () => ['127.0.0.1'], strategy: () => 'alias', identity: frontId, allowLoopback: true,
    alias: host => host === 'real.test' ? 'alias.test' : null,
    connect: () => new Promise(resolve => { const s = net.connect(upstream.address().port, '127.0.0.1', () => resolve(s)); }),
    upstreamTls: { ca: upstreamId.cert },
  });
  try {
    const raw = net.connect(proxy.port, '127.0.0.1');
    await once(raw, 'connect');
    raw.write('CONNECT real.test:443 HTTP/1.1\r\nHost: real.test:443\r\n\r\n');
    const [head] = await once(raw, 'data');
    assert.match(head.toString(), /^HTTP\/1\.1 200 /);
    const client = tls.connect({ socket: raw, servername: 'real.test', ca: frontId.cert });
    await once(client, 'secureConnect');
    client.write('GET / HTTP/1.1\r\nHost: real.test\r\n\r\n');
    const [reply] = await once(client, 'data');
    assert.match(reply.toString(), /X-Sni: alias\.test/);
    assert.match(reply.toString(), /X-Host: real\.test/);
    assert.equal(proxy.stats().aliased, 1);
    client.destroy();
  } finally {
    await proxy.close();
    upstream.close();
  }
});

test('the alias tunnel gives up on an upstream that never finishes the TLS handshake', async () => {
  const { createLocalIdentity } = await import('../dist/main/self-signed.js');
  const frontId = createLocalIdentity(['real.test']);
  const held = [];
  const silent = net.createServer(socket => held.push(socket));
  silent.listen(0, '127.0.0.1');
  await once(silent, 'listening');
  const failures = [];
  const proxy = await startAntiDpiProxy({
    resolve: async () => ['127.0.0.1'], strategy: () => 'alias', identity: frontId, allowLoopback: true,
    alias: () => 'alias.test', handshakeTimeoutMs: 150, onFailure: host => failures.push(host),
    connect: () => new Promise(resolve => { const s = net.connect(silent.address().port, '127.0.0.1', () => resolve(s)); }),
  });
  try {
    const raw = net.connect(proxy.port, '127.0.0.1');
    await once(raw, 'connect');
    raw.write('CONNECT real.test:443 HTTP/1.1\r\nHost: real.test:443\r\n\r\n');
    // The stalled tunnel is torn down: the client sees its connection close.
    await once(raw, 'close');
    assert.deepEqual(failures, ['real.test']);
  } finally {
    held.forEach(s => s.destroy());
    await proxy.close();
    silent.close();
  }
});

test('the upstream dialer authenticates to SOCKS5 and HTTP proxies', async () => {
  const { dialThroughProxy, proxyNeedsBridge } = await import('../dist/main/upstream.js');
  assert.equal(proxyNeedsBridge('socks5://u:p@h:1'), true);
  assert.equal(proxyNeedsBridge('socks5://h:1'), false);
  assert.equal(proxyNeedsBridge('https://u:p@h:1'), false);
  const open = new Set();
  const keep = s => { open.add(s); s.on('close', () => open.delete(s)); };
  const echo = net.createServer(s => { keep(s); s.pipe(s); }).listen(0, '127.0.0.1');
  await once(echo, 'listening');
  const seen = [];
  const socks = net.createServer(c => {
    keep(c);
    c.once('data', greet => {
      assert.deepEqual([...greet], [5, 2, 0, 2]);
      c.write(Buffer.from([5, 2]));
      c.once('data', auth => {
        const u = auth.subarray(2, 2 + auth[1]).toString();
        const p = auth.subarray(3 + auth[1], 3 + auth[1] + auth[2 + auth[1]]).toString();
        seen.push(`${u}:${p}`);
        if (u !== 'user' || p !== 'p@ss') { c.end(Buffer.from([1, 1])); return; }
        c.write(Buffer.from([1, 0]));
        c.once('data', req => {
          seen.push(req.subarray(5, 5 + req[4]).toString());
          const up = net.connect(echo.address().port, '127.0.0.1', () => {
            c.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
            c.pipe(up); up.pipe(c);
          });
        });
      });
    });
  }).listen(0, '127.0.0.1');
  await once(socks, 'listening');
  const http = net.createServer(c => keep(c) || c.once('data', head => {
    const text = head.toString();
    seen.push(/^CONNECT ([^ ]+)/.exec(text)[1], /Proxy-Authorization: Basic (\S+)/.exec(text)?.[1]);
    const up = net.connect(echo.address().port, '127.0.0.1', () => { c.write('HTTP/1.1 200 OK\r\n\r\n'); c.pipe(up); up.pipe(c); });
  })).listen(0, '127.0.0.1');
  await once(http, 'listening');
  try {
    for (const url of [`socks5://user:p%40ss@127.0.0.1:${socks.address().port}`, `http://a:b@127.0.0.1:${http.address().port}`]) {
      const s = await dialThroughProxy(url, 'soundcloud.com', 443);
      s.write('ping');
      s.resume();
      const [data] = await once(s, 'data');
      assert.equal(data.toString(), 'ping');
      s.destroy();
    }
    assert.deepEqual(seen, ['user:p@ss', 'soundcloud.com', 'soundcloud.com:443', Buffer.from('a:b').toString('base64')]);
    await assert.rejects(dialThroughProxy(`socks5://user:wrong@127.0.0.1:${socks.address().port}`, 'x.com', 443), /username or password/);
  } finally {
    for (const s of open) s.destroy();
    echo.close(); socks.close(); http.close();
  }
});

test('automatic mode picks the cheapest route that delivers the whole answer', async () => {
  const { createLocalIdentity } = await import('../dist/main/self-signed.js');
  const { pickRoutes, tryStrategy } = await import('../dist/main/route-probe.js');
  const { routeGroup, strategyCandidates } = await import('../dist/shared/network.js');
  const id = createLocalIdentity(['open.test', 'blocked.test', 'alias.test', 'stall.test']);
  const body = 'x'.repeat(50_000);
  const server = tls.createServer({ key: id.key, cert: id.cert, ALPNProtocols: ['http/1.1'],
    SNICallback: (name, cb) => cb(name === 'blocked.test' ? new Error('dropped') : null, tls.createSecureContext({ key: id.key, cert: id.cert })) }, socket => {
    socket.once('data', () => {
      if (socket.servername === 'stall.test') { socket.write(`HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\n\r\n` + body.slice(0, 1000)); return; }
      socket.end(`HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\n\r\n${body}`);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const opened = [];
  const sockets = new Set();
  const options = {
    dial: (host) => new Promise(resolve => { opened.push(host); const s = net.connect(server.address().port, '127.0.0.1', () => resolve(s)); sockets.add(s); }),
    tls: { ca: id.cert }, timeoutMs: 1500,
    alias: host => host === 'blocked.test' ? 'alias.test' : null,
  };
  try {
    assert.equal(await tryStrategy('open.test', '/', 'none', options), true);
    assert.equal(await tryStrategy('stall.test', '/', 'none', options), false);
    const routes = await pickRoutes(options, [{ host: 'open.test', path: '/' }, { host: 'blocked.test', path: '/' }, { host: 'stall.test', path: '/' }]);
    assert.equal(routes.get('open.test'), 'none');
    assert.equal(routes.get('stall.test'), null);
    assert.equal(routes.get('blocked.test'), 'alias');
    assert.ok(opened.includes('alias.test'));
  } finally {
    for (const s of sockets) s.destroy();
    server.close();
  }
  assert.deepEqual(strategyCandidates('soundcloud.com'), ['none', 'alias', 'tlsrec', 'both', 'split']);
  assert.deepEqual(strategyCandidates('a-v2.sndcdn.com'), ['none', 'tlsrec', 'both', 'split']);
  assert.equal(routeGroup('wave.sndcdn.com'), 'a-v2.sndcdn.com');
  assert.equal(routeGroup('secure.soundcloud.com'), 'api-v2.soundcloud.com');
  assert.equal(routeGroup('cf.media-streaming.soundcloud.cloud'), 'playback.media-streaming.soundcloud.cloud');
  assert.equal(routeGroup('www.soundcloud.com'), 'soundcloud.com');
  assert.equal(routeGroup('example.com'), null);
});
