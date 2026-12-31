import { Writable } from 'node:stream';
import { posix } from 'node:path';
import ftp from 'basic-ftp';

// FTP allows only one command at a time on a session, while path scans run concurrently.
export async function openFtpAccess(server, secret, { timeout = 20000 } = {}) {
  const client = new ftp.Client(timeout);
  try {
    await client.access({ host: server.host, port: server.port, user: server.username, password: secret, secure: false });
  } catch (error) {
    client.close();
    throw error;
  }
  let pending = Promise.resolve();
  const run = task => {
    const result = pending.then(task);
    pending = result.then(() => undefined, () => undefined);
    return result;
  };
  return {
    posix: true,
    list: path => run(async () => {
      const entries = await client.list(path);
      const result = [];
      for (const entry of entries) {
        const modified = entry.isFile ? (entry.modifiedAt || await client.lastMod(posix.join(path, entry.name))) : null;
        result.push({ name: entry.name, directory: entry.isDirectory, file: entry.isFile, size: entry.size,
          birthtimeMs: modified?.getTime(), modifiedMs: modified?.getTime() });
      }
      return result;
    }),
    read: path => run(async () => {
      const chunks = [];
      const output = new Writable({ write(chunk, _encoding, done) { chunks.push(chunk); done(); } });
      await client.downloadTo(output, path);
      return Buffer.concat(chunks).toString('utf8');
    }),
    close: () => client.close()
  };
}
