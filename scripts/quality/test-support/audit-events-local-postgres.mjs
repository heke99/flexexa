import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export async function localPostgres(checkout, run) {
  const requireBackend = createRequire(join(resolve(checkout), 'package.json'));
  const { Client } = requireBackend('pg');
  const { default: EmbeddedPostgres } = await import(requireBackend.resolve('embedded-postgres'));
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(done => socket.close(done));
  const scratch = await mkdtemp(join(tmpdir(), 'audit-events-f06-'));
  const password = randomUUID();
  const cluster = new EmbeddedPostgres({ databaseDir: join(scratch, 'db'), user: 'postgres', password, port,
    postgresFlags: ['-h', '127.0.0.1'], onLog: () => {}, onError: () => {} });
  const db = new Client({ host: '127.0.0.1', port, database: 'postgres', user: 'postgres', password });
  let started = false;
  try {
    await cluster.initialise();
    await cluster.start();
    started = true;
    await db.connect();
    await run(db, { password, port });
  } finally {
    try { await db.end(); }
    finally {
      if (started) await cluster.stop();
      await rm(scratch, { recursive: true, force: true });
    }
  }
}
