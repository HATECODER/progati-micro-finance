// Create (migrate and, in demo mode, seed) the database named by DATABASE_URL, then exit.
// Used by the CI backup drill; the app itself does the same on startup.
import { closeDb, initDb } from '../src/server/db/client.ts';

await initDb();
await closeDb();
