import { readFile } from 'node:fs/promises';
import ssh2 from 'ssh2';

const { Client } = ssh2;

function withTimeout(promise, milliseconds, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), milliseconds); })
  ]).finally(() => clearTimeout(timer));
}

// Opens one SFTP session and returns the same list/read access shape used by file impersonation,
// so file-monitoring.mjs can scan SFTP folders exactly like local or shared folders.
// The host key is accepted without pinning, as the SFTP connection test does.
export async function openSftpAccess(server, secret = '', { timeout = 20000 } = {}) {
  const options = { host: server.host, port: server.port, username: server.username, readyTimeout: timeout };
  if (server.authentication === 'Private key file') {
    options.privateKey = await readFile(server.privateKeyFile);
    if (secret) options.passphrase = secret;
  } else {
    options.password = secret;
  }
  const client = new Client();
  let closed = false;
  const sftp = await new Promise((resolveSession, rejectSession) => {
    client.once('error', rejectSession);
    client.once('ready', () => client.sftp((error, session) => error ? rejectSession(error) : resolveSession(session)));
    client.connect(options);
  }).catch(error => { client.end(); throw error; });
  // Later connection errors surface through the pending SFTP calls instead of crashing the process.
  client.on('error', error => console.error(`SFTP connection to ${server.host} failed:`, error.message));
  client.on('close', () => { closed = true; });
  const call = (method, ...args) => {
    if (closed) return Promise.reject(new Error('The SFTP connection was closed.'));
    return withTimeout(new Promise((resolveCall, rejectCall) =>
      sftp[method](...args, (error, value) => error ? rejectCall(error) : resolveCall(value))), timeout * 3, `SFTP ${method} timed out.`);
  };
  return {
    posix: true,
    list: async path => (await call('readdir', path)).map(({ filename, attrs }) => ({
      name: filename, directory: attrs.isDirectory(), file: attrs.isFile(), size: attrs.size,
      // SFTP has no creation time; the modified time is the closest arrival time it reports.
      birthtimeMs: attrs.mtime * 1000, modifiedMs: attrs.mtime * 1000
    })),
    read: async path => (await call('readFile', path)).toString('utf8'),
    close: () => { closed = true; client.end(); }
  };
}
