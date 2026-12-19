import { openDb } from './pool.js';
import { config } from '../config.js';
import { seedReference, seedUsers, createAdmin } from './seed.js';

const db = await openDb();
try {
  const args = process.argv.slice(2);
  if (args.includes('--create-admin')) {
    const [email, name, password] = args.slice(args.indexOf('--create-admin') + 1);
    if (!email || !name || !password) {
      console.error('usage: seed --create-admin <email> <name> <password>');
      process.exitCode = 1;
    } else {
      await createAdmin(db, email, name, password);
      console.log(`Admin ${email} created.`);
    }
  } else {
    const ref = await seedReference(db);
    const users = config.isProd ? false : await seedUsers(db);
    console.log(ref ? 'Reference data seeded.' : 'Reference data already present.');
    console.log(users ? 'Development accounts created (see README).' : 'No development accounts created.');
  }
} finally {
  await db.close();
}
