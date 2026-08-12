import { Pool } from 'pg';
const pool = new Pool({connectionString: process.env.DATABASE_URL});
pool.query("ALTER TABLE content_items ADD COLUMN IF NOT EXISTS reviewed_at timestamptz")
  .then(() => console.log('Migration applied'))
  .catch(console.error)
  .finally(() => pool.end());
