import { hashPassword } from '../lib/auth/password.ts';
import { getSql } from '../lib/db/client.ts';

(async () => {
  const sql = getSql();
  if (!sql) throw new Error('DB not configured');
  const newHash = await hashPassword('123456789');
  await sql`UPDATE instructors SET password_hash = ${newHash} WHERE email = 'sumeet.ndri@gmail.com'`;
  console.log('Password reset successfully to 123456789');
  process.exit(0);
})();
