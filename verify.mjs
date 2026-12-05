// Verifies the baseline schema, matching, and permissions in disposable PGlite.
// PGLITE_MODULE may point to an existing installed @electric-sql/pglite module.
import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const { PGlite } = await import(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const db = new PGlite();
const checks = [];
const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');
const run = sql => db.exec(sql);
const query = async sql => (await db.query(sql)).rows;
async function rejected(name, sql, code) {
  let error;
  try { await run(sql); } catch (e) { error = e; }
  assert.ok(error, `${name}: expected failure`);
  assert.equal(error.code, code, name);
  checks.push({name, result:'passed', expected_sqlstate:code});
}
try {
  await run('CREATE ROLE anon; CREATE ROLE authenticated;');
  await run(read('schema.sql'));
  await run(read('seed.sql'));
  await run(read('matching.sql'));
  const demoSql = read('demo.sql');
  // Run the fixed-date demo first to compare scores against known outcomes.
  const demos = await run(demoSql);
  const matches=demos[0].rows;
  assert.equal(matches.length,6);
  assert.equal(matches.find(r=>r.student_pid==='demo-alex' && r.opening_id===1).match_percent,'100.0');
  assert.equal(matches.find(r=>r.student_pid==='demo-blair' && r.opening_id===1).eligible,false);
  assert.equal(matches.find(r=>r.student_pid==='demo-blair' && r.opening_id===1).missing_required,1);
  assert.equal(matches.find(r=>r.student_pid==='demo-blair' && r.opening_id===1).hours_fit,false);
  assert.equal(matches.find(r=>r.student_pid==='demo-casey' && r.opening_id===2).eligible,true);
  assert.equal(matches.find(r=>r.student_pid==='demo-alex' && r.opening_id===2).eligible,false);
  assert.equal(demos[1].rows[0].name,'Alex Demo');
  assert.equal(demos[2].rows[0].table_count,20);
  assert.equal(demos[2].rows[0].all_rls_enabled,true);
  checks.push({name:'20 tables, seeded joins, eligibility and weighted matches',result:'passed'});
  await rejected('unique email',"INSERT INTO researchdb.student VALUES ('other','Other','alex@example.invalid','Junior',5,NULL)",'23505');
  await rejected('required name',"UPDATE researchdb.student SET name=NULL WHERE student_pid='demo-alex'",'23502');
  await rejected('hours limit',"UPDATE researchdb.student SET weekly_available_hours=169 WHERE student_pid='demo-alex'",'23514');
  await rejected('skill proficiency range',"UPDATE researchdb.student_skill SET proficiency_level=6 WHERE student_pid='demo-alex'",'23514');
  await rejected('negative experience',"UPDATE researchdb.student_skill SET years_of_experience=-1 WHERE student_pid='demo-alex'",'23514');
  await rejected('positive course credits',"UPDATE researchdb.course SET credit=0 WHERE course_code='CS 3114'",'23514');
  await rejected('work mode enum',"UPDATE researchdb.research_opening SET work_mode='Moon' WHERE opening_id=1",'23514');
  await rejected('date ordering',"UPDATE researchdb.research_project SET end_date=start_date-1 WHERE project_id=1",'23514');
  await rejected('application status enum',"UPDATE researchdb.application SET status='unknown' WHERE application_id=1",'23514');
  await rejected('required/preferred enum',"UPDATE researchdb.required_skill SET requirement_type='Maybe' WHERE opening_id=1",'23514');
  await rejected('correct student FK',"INSERT INTO researchdb.application(statement_of_interest,student_pid,opening_id) VALUES ('demo','absent',1)",'23503');
  await rejected('duplicate application pair',"INSERT INTO researchdb.application(statement_of_interest,student_pid,opening_id) VALUES ('demo','demo-alex',1)",'23505');
  await rejected('referenced student deletion restricted',"DELETE FROM researchdb.student WHERE student_pid='demo-alex'",'23503');
  await rejected('composite key',"INSERT INTO researchdb.student_major VALUES ('demo-alex','Computer Science')",'23505');
  assert.equal((await query("SELECT count(*)::int n FROM pg_policies WHERE schemaname='researchdb'"))[0].n,0);
  for (const role of ['anon','authenticated']) {
    const rights=await query(`SELECT has_schema_privilege('${role}','researchdb','USAGE') AS schema_usage,
        has_table_privilege('${role}','researchdb.student','SELECT') AS table_select`);
    assert.equal(rights[0].schema_usage,false); assert.equal(rights[0].table_select,false);
    await run(`SET ROLE ${role}`);
    await rejected(`${role} cannot access schema`, 'SELECT * FROM researchdb.student','42501');
    await run('RESET ROLE');
    // Temporary grants ONLY in this disposable database to verify RLS independently.
    await run(`BEGIN; GRANT USAGE ON SCHEMA researchdb TO ${role}; GRANT SELECT ON researchdb.student TO ${role}; SET LOCAL ROLE ${role};`);
    assert.equal((await query('SELECT * FROM researchdb.student')).length,0);
    await run('ROLLBACK');
    checks.push({name:`${role}: RLS hides all rows even with temporary SELECT grant`,result:'passed'});
  }
  // edge case: no criteria yields NULL score, not a misleading 100%.
  await run("INSERT INTO researchdb.research_opening(opening_title,description,opening_status,work_mode,no_of_positions,hours_per_week,application_deadline,project_id) VALUES ('No criteria demo','Temporary test','open','Remote',1,1,'2027-12-01',1)");
  const edge=(await run(demoSql))[0].rows.filter(r=>r.opening_title==='No criteria demo');
  assert.equal(edge.length,3); assert.ok(edge.every(r=>r.match_percent===null && r.total_criteria===0));
  checks.push({name:'no criteria returns NULL score',result:'passed'});
  const output={verified_at:new Date().toISOString(),engine:await query('SELECT version()'),
    environment:'isolated in-memory PGlite 0.2.15, not hosted Supabase',checks,
    demo_matches:matches,applicant_review:demos[1].rows,
    security_summary:demos[2].rows};
  writeFileSync(new URL('./verification-results.json',import.meta.url),JSON.stringify(output,null,2)+'\n');
  console.log(JSON.stringify({passed_checks:checks.length,table_count:20,remote_changes:false,results:'verification-results.json'}));
} finally {
  await db.close();
}
