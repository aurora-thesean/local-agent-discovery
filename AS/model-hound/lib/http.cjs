// Small JSON requests with a deadline and a size limit, for asking programs
// that may turn out not to be model servers at all.
const http = require('node:http');
const https = require('node:https');

const LIMIT = 4 * 1024 * 1024;

// How long to wait for a machine to take the call at all. One that isn't there
// says nothing, so waiting longer tells no more.
const CONNECT = 5000;

function request(address, { body, timeout = 1500, signal } = {}) {
  const url = new URL(address);
  const client = url.protocol === 'https:' ? https : http;
  return new Promise((resolve) => {
    const end = (result) => {
      clearTimeout(timer);
      clearTimeout(knocking);
      call.destroy();
      resolve(result);
    };
    const call = client.request(
      url,
      {
        method: body ? 'POST' : 'GET',
        headers: body ? { 'content-type': 'application/json' } : {},
        agent: false,
      },
      (response) => {
        const parts = [];
        let size = 0;
        response.on('error', () => end({ status: 0, taken: true }));
        response.on('data', (part) => {
          parts.push(part);
          size += part.length;
          if (size > LIMIT) end({ status: 0 });
        });
        response.on('end', () => {
          let json;
          try {
            json = JSON.parse(Buffer.concat(parts).toString('utf8'));
          } catch {
            // Not JSON, so not an answer from a model server.
          }
          end({ status: response.statusCode, json });
        });
      },
    );
    // Late isn't the same as absent. A busy computer takes the call and then
    // takes its time.
    let taken = false;
    const timer = setTimeout(() => end({ status: 0, late: taken }), timeout);
    const knocking = setTimeout(
      () => taken || end({ status: 0 }),
      Math.min(CONNECT, timeout),
    );
    call.on('socket', (socket) =>
      socket.on('connect', () => {
        taken = true;
      }),
    );
    call.on('error', (error) => end({ status: 0, code: error.code, taken }));
    signal?.addEventListener('abort', () => end({ status: 0 }), { once: true });
    call.end(body ? JSON.stringify(body) : undefined);
  });
}

module.exports = { request };
