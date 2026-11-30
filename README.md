# ResearchDB

CS 4604 ResearchDB project connecting students with research opportunities through qualification matching. The original web demo uses fictional data in memory. The live application workspace uses the Supabase Data API for opening discovery, submissions, and applicant review.

The 20-table model follows the team's [October 14 conceptual, logical and UI design](https://docs.google.com/document/d/1ptS_BqpIkknxUFzZzJ0NLN1kRrV9Lx5jMS_y6OQlyro/edit).

## Run the local checks

Use Node.js 20 or later:

```sh
npm ci --ignore-scripts
npm test
```

The lockfile pins PGlite 0.2.15, an in-memory PostgreSQL/WASM runtime. Tests never connect to Supabase. `verification-results.json` records the local run; `hosted-verification.json` preserves sanitized observations from the earlier hosted PostgreSQL 17.11 verification. Hosted checks were not rerun for this comment/documentation change.

## Files

| File | Purpose |
| --- | --- |
| `schema.sql` | 20 tables, PKs/FKs, checks, indexes and default-deny RLS |
| `seed.sql` | Fictional students, professor, lab, project, openings, requirements and application |
| `matching.sql` | Session-local qualification matching and opening availability functions with a reference date parameter |
| `demo.sql` | Fixed-date matching example, applicant review and RLS summary using the fictional fixtures |
| `verify.mjs` | Local integrity, demo-result and permission checks |
| `hosted_checks.sql` | Assertions designed for the existing fictional hosted demo dataset |
| `*-verification.json`, `verification-results.json` | Recorded verification evidence, not deployment configuration |

## Local Supabase application workspace

Start Supabase locally with Docker running, then run the authorization and persistence tests against the local database.

```sh
supabase start
supabase test db --local
```

Use `supabase db reset --local` to rebuild that local database from the migrations and fictional seed. The `api` schema exposes just the application workspace. The default `npm --prefix web start` launches the original in-memory demo.

### Run and test the live workspace

Create a Git-ignored `web/.env`. For hosted testing, open the Supabase dashboard for the test project and click **Connect** to copy the **Project URL** and **Publishable key**. The key is also under **Settings → API Keys**. For local testing, use the API URL and publishable key shown by `supabase start`.

```dotenv
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_PUBLISHABLE_KEY=sb_publishable_replace_me
PORT=3001
```

Use the publishable key because the browser sends it with requests. Keep database passwords, connection strings, and secret or `service_role` keys out of this setup.

From the repository root, install the dependencies and start the workspace with the `.env` file loaded.

```sh
npm --prefix web ci --ignore-scripts
node --env-file=web/.env web/live-server.js
```

Open [http://localhost:3001/](http://localhost:3001/) and sign in with a provisioned Supabase Auth test account. The browser SDK keeps the session across reloads, and **Sign out** ends the session in this browser. For hosted end-to-end testing, the project needs the application persistence migration, the Data API enabled with `api` in **Exposed schemas**, and an Auth account linked to a student or professor profile.

For email invitations and password resets, add the live app URL (for example, `http://localhost:3001/`) to the Supabase Auth redirect allowlist. Send new invitations with that destination, or use the live app URL as the Site URL when it is the default for the project. A user who already accepted an invitation can use **Reset password** on the login form to set their first password.

Provision demo users via Supabase Auth, then link their UUIDs in `researchdb.application_account` through trusted SQL. Each link assigns exactly one student or professor record. `project_lead` determines which applicants a professor can see. The playthrough uses two separate accounts, a student submitting a new statement and the assigned professor opening the read-only applicant list.

## Hosted baseline and SQL demo

The existing hosted demo already received the original schema and seed. Compare its schema with the checked-in baseline migration and separately reconcile migration history before applying the application migration or exposing `api`. For a separate administrator-owned SQL demo, apply `schema.sql` and `seed.sql`, then run `matching.sql` and `demo.sql` in the same SQL session. The matching functions are temporary and disappear when the session ends.

`hosted_checks.sql` assumes the unchanged fictional seed dataset and its generated IDs. It is not a general-purpose production test suite. Its invalid writes are caught in subtransactions without retaining valid row changes.

Repository pushes and hosted database deployments are separate operations. All seeded identities and data are fictional.

## Baseline placeholders pending team discussion

These are implemented starting points, **not decisions approved by the team**. Inline SQL comments identify the same choices. No product semantics were changed when these comments were added.

| Topic | Current baseline and open decision |
| --- | --- |
| Matching weights | Required criterion = 2 points; preferred = 1. Percentage is weighted qualification coverage, not acceptance probability. Team should agree on weights. |
| Eligibility | Every required skill/course plus sufficient weekly hours. Skill proficiency must meet the threshold; no partial credit. Score and eligibility are separate; ineligible pairs remain visible. |
| Course grades | Presence in `courses_completed` counts regardless of grade, so even an F would satisfy a course. Define successful completion/grade handling before real matching. |
| Availability | Compared separately for each opening, without deducting other commitments. Decide whether it should be a hard gate or preference. |
| No criteria | Score is NULL; eligibility still follows hours. Preferred-only openings have no qualification eligibility gate. |
| Other ranking signals | Interests, experience years, grade weighting and recruiting status are not used. This is a SQL demo, not the complete matching product. |
| Date and active records | Matching includes open openings under active projects through the deadline date. The live app passes PostgreSQL's `CURRENT_DATE`, and the demo passes November 2, 2026 for repeatable results. |
| Applications | One row per student/opening forever, including withdrawal/rejection. Reapplication and history await discussion. |
| Course retakes | Submitted `(student_pid, course_code)` key means one retained result per course. Latest/best result policy and multiple attempts are unresolved. |
| Status vocabularies | Provisional CHECK constraints, not transition rules. No enforcement of application deadlines, capacity, actor permissions or acceptance concurrency. |
| IDs and naming | `snake_case`; numeric IDs use generated bigint identities; other keys remain text. `applied_at` is a timestamp with timezone. |
| Deletes and catalog values | Referenced deletes use default NO ACTION, no cascades. Natural text keys are case-sensitive. Email must already be lowercase; schema rejects rather than normalizes uppercase. Grade/year remain text. |
| Auth and API | The application migration adds a private account link, role-scoped reads, and a submission endpoint. The local Data API exposes the dedicated `api` schema. The hosted starter was last verified with the Data API disabled. |

Obvious corrections retained from initial implementation: the design's student FK typo points to the actual `student_pid` key, duplicate applications are constrained as promised by the design, and referencing columns have supporting indexes.

The baseline checks cover the demo rules. The local Supabase checks cover submission and read-only review, including who can see each application. Self-service signup and broader workflows remain future work.
