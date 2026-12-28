// Small JSON requests with a deadline and a size limit, for asking programs
// that may turn out not to be model servers at all.
const http = require('node:http');
const https = require('node:https');

const LIMIT = 4 * 1024 * 1024;

function request(address, { body, timeout = 1500 } = {}) {
  const url = new URL(address);
  const client = url.protocol === 'https:' ? https : http;
  return new Promise((resolve) => {
    const end = (result) => {
      clearTimeout(timer);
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
        response.on('error', () => end({ status: 0 }));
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
    const timer = setTimeout(() => end({ status: 0 }), timeout);
    call.on('error', (error) => end({ status: 0, code: error.code }));
    call.end(body ? JSON.stringify(body) : undefined);
  });
}

module.exports = { request };
