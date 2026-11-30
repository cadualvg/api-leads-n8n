import { PGlite } from '@electric-sql/pglite';

const dataDir = process.argv[2];
if (!dataDir) throw new Error('Informe o diretório do banco da demo.');
const db = await PGlite.create(dataDir, {
  postgresqlconf: ['shared_buffers = 8MB', 'max_connections = 10'],
});
await db.close();
