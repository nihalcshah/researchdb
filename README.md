# ResearchDB

ResearchDB is a CS 4604 project that connects students with research opportunities. Students can compare their qualifications with an opening’s requirements, and professors can see how applicants fit the work. The web interface is titled **ResearchMatch**.

The project includes two ways to run the application.

| | In-memory demo | Signed-in applications workspace |
| --- | --- | --- |
| Access | Choose a fictional identity from the directory | Sign in with a provisioned Supabase Auth account linked to a student or professor |
| Students | Edit a profile, search and filter openings, compare qualifications, submit statements, and track application status | Browse open opportunities, submit a statement, and see saved applications |
| Professors | Create and edit labs, projects, openings, and requirements. Find students, review applications, and update statuses | Read applications, including statements, for projects they lead |
| Storage | A fresh PGlite database is seeded at each startup | Applications persist in Supabase PostgreSQL |

## Install and run

Use Node.js 22 or later. The locked Supabase JavaScript SDK requires Node.js 22. Install the two sets of dependencies from the repository root.

```sh
npm ci --ignore-scripts
npm --prefix web ci --ignore-scripts
```

### In-memory demo

```sh
npm --prefix web start
```

Open [http://localhost:3000/](http://localhost:3000/) and choose a student or professor. To try the full workflow, open the professor workspace, create or select an active project, and post an open position with a current or future deadline. Open a student workspace and apply. Return to the professor’s Applications page to read the statement and update its status. Updates last until the server exits.

### Signed-in workspace with local Supabase

Start Docker and install the Supabase CLI. From the repository root, run `supabase start` and copy the local API URL and publishable key shown in its output. Create a Git-ignored `web/.env`:

```dotenv
SUPABASE_URL=http://127.0.0.1:54321
SUPABASE_PUBLISHABLE_KEY=sb_publishable_replace_me
PORT=3001
```

`SUPABASE_URL` is the project origin. Use an HTTPS origin for a hosted project. A loopback HTTP origin works for local development. The browser receives the publishable key. Keep connection strings, database passwords, secret keys, and `service_role` keys out of this file. `PORT` is optional and defaults to 3000 for either server.

```sh
node --env-file=web/.env web/live-server.js
```

Open [http://localhost:3001/](http://localhost:3001/). Provision Auth users in the local Supabase dashboard and add their UUIDs to `researchdb.application_account` using the local SQL editor or another trusted database session. Each UUID links to one existing `student_pid` or `professor_id`. The local seed includes `demo-casey` and `demo-prof-1` as example identities. To try both views, sign in as the student to submit an application and as the assigned professor to review it. The seed already includes openings under an active project.

For an existing hosted installation, the persistence migration must already be applied, the Data API must expose the `api` schema, and users must already have linked profiles. Email invitations and password recovery require the application origin in the Supabase Auth redirect allowlist. Use the application URL as the invite destination. A user who already accepted an invitation can use **Reset password** to set a password. Repository updates and hosted database deployments are separate operations. The original hosted baseline was verified on PostgreSQL 17.11 with the Data API disabled. For that installation, reconcile its schema and migration history before deploying the persistence migration.

## Architecture

The application uses Node.js, Express, EJS, and browser JavaScript. PostgreSQL runs in memory through PGlite for the demo and through Supabase for persistent applications. Supabase Auth establishes the browser session, and PostgREST exposes the role-scoped Data API.

- `schema.sql` defines the 20-table baseline from the team’s [October 14 conceptual, logical, and UI design](https://docs.google.com/document/d/1ptS_BqpIkknxUFzZzJ0NLN1kRrV9Lx5jMS_y6OQlyro/edit). `seed.sql` populates fictional records.
- `matching.sql` creates session-local PostgreSQL functions for availability and qualification matching. `demo.sql` runs a repeatable example using November 2, 2026 as the reference date.
- `web/server.js`, `web/db.js`, and `web/validation.js` implement the demo routes, database access, and form validation. `web/live-server.js` serves the signed-in workspace. EJS templates live in `web/views/`, and browser scripts, styles, and fonts live in `web/public/`.
- `supabase/migrations/` installs the baseline schema and adds signed-in access. `supabase/tests/` contains the application persistence and authorization checks.
- `verify.mjs` and `web/test/` contain the local database and web checks.

Labs contain projects, projects contain openings, and applications join students to openings. Link tables store lab managers, project leads, research areas, student skills, and completed courses. A unique key allows one application per student and opening. Demo profile edits and requirement edits use transactions so related changes succeed or roll back together.

In the signed-in workspace, row-level security limits application reads to the submitting student and the project leads. The browser calls a database function that gets the submitter from the authenticated account, validates the statement, and locks the opening and project while checking availability and saving the submission. A database constraint prevents duplicates even when submissions arrive concurrently. The live workspace uses the America/New_York calendar date for application deadlines. The demo uses the database session’s current date.

### Qualification matching

The demo awards **2 points** for each met required criterion and **1 point** for each met preferred criterion. It divides earned points by the total possible points and rounds the percentage to one decimal place. A skill qualifies when the student meets its minimum proficiency. A course qualifies when it is recorded in the profile. A student is eligible when every required criterion is met and weekly availability meets the hours for the opening.

The views show the score, eligibility, and missing required and preferred qualifications separately. An opening with zero criteria has no percentage score, but still checks weekly hours. An opening is available through its deadline when the opening is open and its parent project is active. Historical applicants can still be reviewed after an opening closes.

## Run the tests

```sh
npm test
npm --prefix web test
supabase test db --local
```

- The root suite checks schema constraints, qualification scores, and baseline database permissions in PGlite. It writes its results to `verification-results.json`, replacing the recorded report.
- The web suite checks screens and internal links, forms, scope restrictions, and the complete demo workflow from posting an opening to reviewing an application. It checks the live server and uses mocks for the browser’s Auth and Data API adapters.
- The pgTAP suite requires the local Supabase stack. It checks persistence, role scope, unauthorized access, duplicate submissions, and deadlines. Its test writes are rolled back.
- `hosted_checks.sql` contains the original baseline SQL checks, which assume the fictional fixture IDs and baseline permissions. `hosted-verification.json` records their earlier hosted run.

## Known limitations

- The demo role selector is intended for fictional users, and all edits reset on restart. The signed-in workspace supports application submission and read-only review. Profile editing, qualification matching, opening management, and status changes are demo features.
- Signup is disabled in the local Supabase configuration. Live accounts need provisioning and a profile link before they can use the workspace.
- Matching uses course presence regardless of grade and awards no partial skill credit. Experience, interests, and recruiting status do not affect the score. Weekly hours are evaluated separately for each opening.
- Availability is enforced when applying. Eligibility is guidance, and an ineligible student can still submit. Capacity is descriptive, and the application status list has no enforced transition sequence.
- Each student has one retained grade per course. Each opening accepts one application from a student, including when that application is later withdrawn or rejected.
