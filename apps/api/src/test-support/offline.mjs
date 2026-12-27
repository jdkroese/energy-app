// Preload for tests that boot the real server: refuses every connection that does not
// stay on this machine, so a test can never reach a household device or a cloud service.
// Usage: node --import ./src/test-support/offline.mjs <server bundle> (see server.ts)

import dgram from 'node:dgram';
import dns from 'node:dns';
import net from 'node:net';

const LOCAL = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', '::', '']);

function blocked(host) {
  const e = new Error(`offline test: refused connection to ${host}`);
  e.code = 'ECONNREFUSED';
  return e;
}

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host =
    first && typeof first === 'object' ? String(first.host ?? '') : typeof args[1] === 'string' ? args[1] : '';
  const isPipe = first && typeof first === 'object' && first.path;
  if (!isPipe && !LOCAL.has(host)) {
    process.nextTick(() => this.destroy(blocked(host)));
    return this;
  }
  return connect.apply(this, args);
};

const lookup = dns.lookup;
dns.lookup = function (host, options, cb) {
  const done = typeof options === 'function' ? options : cb;
  if (!LOCAL.has(host)) return process.nextTick(() => done(blocked(host)));
  return lookup.call(dns, host, options, cb);
};
dns.promises.lookup = async (host, options) => {
  if (!LOCAL.has(host)) throw blocked(host);
  return new Promise((ok, no) =>
    lookup.call(dns, host, options ?? {}, (e, address, family) =>
      e ? no(e) : ok(options?.all ? address : { address, family }),
    ),
  );
};

// UDP discovery (SSDP, Tuya broadcasts): packets are dropped, nothing leaves the host.
dgram.Socket.prototype.send = function (...args) {
  const cb = args.at(-1);
  if (typeof cb === 'function') process.nextTick(() => cb(null, 0));
};
dgram.Socket.prototype.addMembership = () => {};
