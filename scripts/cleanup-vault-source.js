const {Pool} = require('pg'); 
const p = new Pool({connectionString: process.env.DATABASE_URL_UNPOOLED}); 

async function run() {
  try {
    await p.query('BEGIN');
    
    // 1. Find the vault source ID
    const res = await p.query("SELECT id FROM sources WHERE kind = 'vault_snapshot'");
    if (res.rows.length === 0) {
      console.log('No vault source found.');
      return;
    }
    
    const sourceIds = res.rows.map(r => r.id);
    console.log('Found vault source IDs:', sourceIds);
    
    // 2. Delete crossword_entries and crossword_boards
    await p.query("DELETE FROM crossword_entries WHERE board_id IN (SELECT id FROM crossword_boards WHERE source_id = ANY($1))", [sourceIds]);
    await p.query("DELETE FROM crossword_boards WHERE source_id = ANY($1)", [sourceIds]);
    console.log('Deleted crossword data');
    
    // 3. Find connection group IDs
    const cgRes = await p.query("SELECT distinct group_id FROM connection_group_members WHERE content_item_id IN (SELECT id FROM content_items WHERE source_id = ANY($1))", [sourceIds]);
    const groupIds = cgRes.rows.map(r => r.group_id);
    console.log('Found connection group IDs:', groupIds.length);
    
    if (groupIds.length > 0) {
      // 4. Delete connection_board_groups, connection_group_members, connection_groups
      await p.query("DELETE FROM connection_board_groups WHERE group_id = ANY($1)", [groupIds]);
      await p.query("DELETE FROM connection_group_members WHERE group_id = ANY($1)", [groupIds]);
      await p.query("DELETE FROM connection_groups WHERE id = ANY($1)", [groupIds]);
      console.log('Deleted connection groups data');
    }
    
    // 5. Delete content_items
    await p.query("DELETE FROM content_items WHERE source_id = ANY($1)", [sourceIds]);
    console.log('Deleted content_items');
    
    // 6. Delete sources
    await p.query("DELETE FROM sources WHERE id = ANY($1)", [sourceIds]);
    console.log('Deleted sources');
    
    await p.query('COMMIT');
    console.log('Cleanup complete!');
    
  } catch(e) {
    await p.query('ROLLBACK');
    console.error('Error during cleanup:', e);
  } finally {
    p.end();
  }
}

run();
