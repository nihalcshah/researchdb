// In-memory PostgreSQL (PGlite) set up the same way as ../verify.mjs:
// runs ../schema.sql and then ../seed.sql. The matching and applicant queries
// are read from ../demo.sql.
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const read = name => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

export const db = new PGlite();
await db.exec(read('schema.sql'));
await db.exec(read('seed.sql'));

const demo = read('demo.sql');

// demo.sql query 1: qualification matching, run exactly as written.
const matchStart = demo.indexOf('WITH criteria AS');
const matchSql = demo.slice(matchStart, demo.indexOf(';', matchStart));

// demo.sql query 2: professor-side applicant review. The professor id is
// written into the file as 'demo-prof-1'; it is passed in as $1 instead.
const reviewStart = demo.indexOf('SELECT a.application_id');
const reviewSql = demo.slice(reviewStart, demo.indexOf(';', reviewStart)).replace("'demo-prof-1'", '$1');

export async function query(sql, params = []) {
  return (await db.query(sql, params)).rows;
}

export async function demoMatches() {
  return (await query(matchSql)).map(r => ({
    ...r,
    opening_id: Number(r.opening_id),
    match_percent: r.match_percent === null ? null : Number(r.match_percent),
  }));
}

export async function demoApplicantReview(professorId) {
  return query(reviewSql, [professorId]);
}
