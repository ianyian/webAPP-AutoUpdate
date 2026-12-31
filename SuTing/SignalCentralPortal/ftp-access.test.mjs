import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import test from 'node:test';
import { openFtpAccess } from './ftp-access.mjs';

async function ftpServer(t, { mlsd }) {
  const sockets = new Set(), dataServers = new Set(), commands = [];
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.write('220 Test FTP ready\r\n');
    let buffer = '', dataSocket;
    socket.on('data', chunk => {
      buffer += chunk.toString();
      let end;
      while ((end = buffer.indexOf('\r\n')) !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        commands.push(line);
        const command = line.split(' ')[0];
        if (command === 'USER') socket.write('331 Password required\r\n');
        else if (command === 'PASS') socket.write('230 Logged in\r\n');
        else if (command === 'FEAT') socket.write(mlsd ? '211-Features\r\n MLST type*;size*;modify*;\r\n211 End\r\n' : '211 No features\r\n');
        else if (command === 'TYPE' || command === 'STRU' || command === 'OPTS') socket.write('200 OK\r\n');
        else if (command === 'EPSV') {
          const dataServer = createServer(connection => { dataSocket = connection; });
          dataServers.add(dataServer);
          dataServer.listen(0, '127.0.0.1', () => socket.write(`229 Entering Extended Passive Mode (|||${dataServer.address().port}|)\r\n`));
        } else if (command === 'MLSD' || command === 'LIST' || command === 'RETR') {
          socket.write('150 Opening data connection\r\n');
          const content = command === 'RETR' ? '{"value":1}' : mlsd
            ? 'type=file;size=11;modify=20260102030405; a.json\r\n'
            : '-rw-r--r-- 1 user group 11 Jan 02 2026 a.json\r\n';
          dataSocket.end(content, () => {
            socket.write('226 Transfer complete\r\n');
            for (const dataServer of dataServers) dataServer.close();
            dataServers.clear();
          });
        } else if (command === 'MDTM') socket.write('213 20260102030405\r\n');
        else if (command === 'QUIT') socket.end('221 Goodbye\r\n');
        else socket.write('502 Unsupported\r\n');
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    for (const dataServer of dataServers) dataServer.close();
    return new Promise(resolve => server.close(resolve));
  });
  return { port:server.address().port, commands };
}

for (const mlsd of [true, false]) {
  test(`FTP access lists and reads files with ${mlsd ? 'MLSD' : 'LIST and MDTM'}`, async t => {
    const server = await ftpServer(t, { mlsd });
    const access = await openFtpAccess({ host:'127.0.0.1', port:server.port, username:'reader' }, 'test-password');
    try {
      const [first, second, content] = await Promise.all([access.list('/wip'), access.list('/archive'), access.read('/wip/a.json')]);
      assert.equal(first[0].name, 'a.json');
      assert.equal(first[0].birthtimeMs, Date.parse('2026-01-02T03:04:05Z'));
      assert.equal(second[0].modifiedMs, first[0].birthtimeMs);
      assert.equal(content, '{"value":1}');
      assert.equal(server.commands.some(command => command.startsWith('MDTM ')), !mlsd);
    } finally {
      access.close();
    }
  });
}
