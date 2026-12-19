# MetricsEdu
> *"One Connected Platform. One Smart Classroom"*

**MetricsEdu** is a full-featured MERN (MongoDB, Express, React, Node.js) platform with **Tailwind CSS**, **JWT authentication**, and **Real-Time Face++ (Megvii) Vision AI Attendance** (supporting multi-face group photo detection and 1:N student biometric recognition).

---

## 🌟 New Features & Capabilities

1. **High-Definition Logo Branding**:
   - Crisp rendering of the emblem, rising graduation torch, and book icon with true logo palette (Midnight Deep Navy `#071b34`, Electric Cyan `#00a896`, Flame Green `#00C49F`).
2. **Institution-Isolated Seed Dataset**:
   - Demo engineering, diploma, school, and PU College tenants with 60 students in each of Divisions A, B, and C for every configured cohort.
   - Courses, teachers, timetables, attendance sessions, and assessment records share the same tenant and student references.
   - Student face profiles are blank and unregistered; attendance uses a neutral classroom placeholder, not real face photos.
3. **Admin Timetable Management (Manual & Automated)**:
   - Weekly timetable view scoped by institution and cohort.
   - **⚡ 1-Click Auto-Generate Timetable**: Builds conflict-free lecture schedules for each division.
   - **Manual Slot Entry & Editing**: Custom subject, faculty, time slot, and lecture hall assignment.
   - Subjects keep the same title and code across divisions; teacher assignments and course records are division-specific.
4. **Student Division Allocations (Manual & Automated)**:
   - The demo seed assigns 60 students to each of Divisions A-C for each branch and semester.
   - **⚡ 1-Click Auto-Splitter**: Allocates students while respecting the configured class strength.
   - **Manual Edit Mode**: Re-assign individual students anytime.
5. **Interactive Admin Deep-Linking**:
   - Clicking any dashboard KPI or card immediately opens its dedicated page (Timetable, Divisions, Teachers, Users, Calendar, or Attendance Audit).
6. **Smart Biometric Photo Visibility (Student Dashboard)**:
   - Once a student's photo is enrolled, the large upload card is hidden.
   - **Appears only if AI confidence drops below 40%**: Notifies the student with a high-priority alert to upload an updated clear photo.
7. **Strict Present / Absent Attendance**:
   - Removed 'Late' status completely.
   - Attendance reports exportable in **PDF**, **Excel (.xlsx)**, and **CSV** with attached daily classroom photos!
8. **Academic Calendar and Learning Posts**:
   - Admins schedule holidays, exams, and events visible to relevant students and teachers.
   - Calendar, announcements, and study materials have separate dashboard pages. Admin announcements reach both teachers and students; teachers can publish course-specific announcements, quizzes, and downloadable materials to their assigned classes.

---

## 🔑 Demo Credentials

Quick Demo offers public logins for all four institution types and all three roles. Credentials are intentionally shared and visible in the client; use them only with synthetic demo data, never with real institutional records.

| Institution | Role | Login Identifier | Password |
| :--- | :--- | :--- | :--- |
| Demo Engineering College | Admin | `ADM-DEMO-001` | `f16a0ebd7af064ecc61bd25291c7976617d14f4748482039` |
| Demo Engineering College | Teacher | `TCH-101` | `fa1e764f9ddba8d514dc81548ffd491a0082b0be714a78c0` |
| Demo Engineering College | Student | `1MS22CS001` | `3a759955767ccec4e5693e5cacae4d45775479232c5529c6` |
| Demo Polytechnic | Admin | `ADM-DIP-001` | `f16a0ebd7af064ecc61bd25291c7976617d14f4748482039` |
| Demo Polytechnic | Teacher | `TCH-DIP-DCS-01` | `fa1e764f9ddba8d514dc81548ffd491a0082b0be714a78c0` |
| Demo Polytechnic | Student | `DIP-DCS-001` | `3a759955767ccec4e5693e5cacae4d45775479232c5529c6` |
| Demo PU College | Admin | `ADM-PUC-001` | `f16a0ebd7af064ecc61bd25291c7976617d14f4748482039` |
| Demo PU College | Teacher | `TCH-PUC-SCI-01` | `fa1e764f9ddba8d514dc81548ffd491a0082b0be714a78c0` |
| Demo PU College | Student | `PUC-1PUC-S-001` | `3a759955767ccec4e5693e5cacae4d45775479232c5529c6` |
| Demo School | Admin | `ADM-SCH-001` | `f16a0ebd7af064ecc61bd25291c7976617d14f4748482039` |
| Demo School | Teacher | `TCH-SCH-01` | `fa1e764f9ddba8d514dc81548ffd491a0082b0be714a78c0` |
| Demo School | Student | `SCH-10-001` | `3a759955767ccec4e5693e5cacae4d45775479232c5529c6` |

## Deploy to Vercel

The repository includes Vercel routing for the React client and Express API. Before deployment:

1. Push the repository to GitHub and import it into Vercel using the repository root as the project root.
2. Create a hosted MongoDB database (for example, MongoDB Atlas) and set these Vercel environment variables for every required environment:
   - `MONGO_URI` — hosted MongoDB connection string.
   - `JWT_SECRET` — a newly generated, high-entropy signing secret.
   - `BLOB_READ_WRITE_TOKEN` — the Vercel Blob read/write token.
   - `ADMIN_REGISTRATION_CODE` — optional invitation code for admin registration (`ADMIN_SECRET_KEY` is accepted for legacy local configuration).
   - `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, and `SMTP_PASS` — configure a production email provider for password reset. `SMTP_FROM` is optional and defaults to `metricsedu2@gmail.com`; Gmail must authorize that sender address.
3. Create a Vercel Blob store and attach its token to the project. Set `VITE_USE_VERCEL_BLOB=true` as a Vercel environment variable so the client uploads files directly to Blob instead of sending them through the serverless function. New classroom photos, student profile photos, and study materials are stored as public Blob URLs; local development continues to use `server/uploads`.
4. Deploy. Vercel builds `client` and routes `/api/*` to the Express function in `api/index.js`.

Vercel functions do not have persistent local storage. Do not copy the local `server/data/db` database or uploaded files into a deployment; migrate production data to hosted MongoDB and re-upload any assets that must persist. Never commit `.env` files.

The local `server/.env` was removed from Git tracking to prevent future deployments from bundling it. Because it was previously tracked, rotate its database credentials, JWT signing secret, and admin invitation secret before deploying; deleting a file does not erase it from prior Git history.

## Run Locally

Registration, password-reset, and profile-photo verification emails require SMTP credentials; the app no longer reports success when it cannot deliver email. Registration requires an email OTP before the account can be created, then sends a role-specific welcome email. Password-reset requests require the account role, registered ID, and matching account email; a mismatch does not send an OTP. Students, teachers, and admins must verify a code sent to their registered email before changing a profile photo and receive a confirmation email after a successful change. This app sends from `metricsedu2@gmail.com`. For Gmail, use `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, `SMTP_SECURE=true`, the authenticated Gmail account as `SMTP_USER`, and its Google App Password as `SMTP_PASS` (requires 2-Step Verification). If `SMTP_USER` is not `metricsedu2@gmail.com`, configure and verify `metricsedu2@gmail.com` as a send-as alias in that Gmail account, then set `SMTP_FROM=metricsedu2@gmail.com`. Set these in `server/.env` locally and in the deployment platform's environment variables for the deployed app. Never commit or share the App Password.

When the server runs with `NODE_ENV=development`, a global Testing toggle is available to all users. Turning it on skips registration and profile-photo OTP checks and their related emails, and bypasses the attendance timetable time-window lock; teacher/course authorization remains enforced. Testing mode is unavailable in production, regardless of the stored toggle state. Turn it off when testing is complete.

Start the API from the `server` directory so it loads `server/.env` and the current routes:

```powershell
cd server
npm start
```

In a second terminal, start the client:

```powershell
cd client
npm run dev
```

After pulling backend route changes, restart the API process before refreshing the client.

## Local Development Dataset

The reset mode is deliberately limited to the loopback MongoDB database named `metricsedu`. It refuses production mode, remote hosts, and unexpected collections. It drops and recreates the app collections, so use it only when you intend to replace the local dataset.

```powershell
node server/reset_and_seed_local.js --dry-run
node server/reset_and_seed_local.js --confirm-reset
```

The seed contains synthetic attendance and assessment records for demonstration. It does not contain student face photos, registered face tokens, or real attendance. Students must register their own face before biometric attendance is used.

### Seed a new hosted MongoDB database

The generator can seed an empty hosted `metricsedu` database. It refuses to overwrite a non-empty database. The app and seeder explicitly select `metricsedu`, even if the URI has no database path. The dataset includes 23,760 students (60 per division across all configured engineering, diploma, school, and PU cohorts), 600 teachers, 4 admins, courses, timetables, attendance sessions, and assessment records. No real student photos are included. From PowerShell, run:

```powershell
$secureUri = Read-Host "Paste the rotated Atlas connection URI" -AsSecureString
$uriPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureUri)
try {
  $env:MONGO_URI = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($uriPointer)
  node server/reset_and_seed_local.js --dry-run --confirm-seed-remote
  if ($LASTEXITCODE -ne 0) { throw "Dataset validation failed; no data was written." }
  node server/reset_and_seed_local.js --confirm-seed-remote
  if ($LASTEXITCODE -ne 0) { throw "Dataset seed failed; inspect the reported database error." }
} finally {
  Remove-Item Env:MONGO_URI -ErrorAction SilentlyContinue
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($uriPointer)
}
```

The demo passwords are stable across seed runs so the Quick Demo accounts continue to work. They are public shared credentials and must only be used with synthetic data. The group-photo reference is a neutral placeholder with no faces.

### Append demo Diploma, School, and PU College data

To preserve an existing engineering demo college while adding the other three institution types, use the add-only mode. It verifies the expected current engineering dataset and refuses to run if another sector already has records. This mode does not delete or update existing documents:

```powershell
$secureUri = Read-Host "Paste the hosted MongoDB connection URI" -AsSecureString
$uriPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureUri)
try {
  $env:MONGO_URI = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($uriPointer)
  node server/reset_and_seed_local.js --dry-run --confirm-add-demo-sectors
  if ($LASTEXITCODE -ne 0) { throw "Dataset validation failed; no data was written." }
  node server/reset_and_seed_local.js --confirm-add-demo-sectors
  if ($LASTEXITCODE -ne 0) { throw "Add-only seed failed; inspect the reported database error." }
} finally {
  Remove-Item Env:MONGO_URI -ErrorAction SilentlyContinue
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($uriPointer)
}
```

After deployment, the Developer page lists each demo institution and its tenant-scoped user counts.

### Reset and seed a hosted production database

This operation irreversibly deletes documents from every non-system collection in the configured hosted `metricsedu` database before inserting the demo dataset. Use it only after confirming the target and a restorable backup. The script requires all three explicit confirmation environment variables; first run the dry-run command and inspect the target host and dataset counts:

```powershell
$env:METRICSEDU_BACKUP_VERIFIED = 'true'
$env:METRICSEDU_PRODUCTION_TARGET_CONFIRMED = 'true'
$env:METRICSEDU_PRODUCTION_WIPE_CONFIRM = 'WIPE ALL PRODUCTION DATA'
node server/reset_and_seed_local.js --confirm-reset-remote --dry-run
node server/reset_and_seed_local.js --confirm-reset-remote
```

The remote reset uses `MONGO_URI` or `MONGODB_URI` from `server/.env`, requires the hosted database name `metricsedu`, and refuses loopback hosts. If reset or insertion fails after deletion begins, restore the verified backup before retrying.

## Admin Registration

Admin registration is available from the Register form and requires a server-side invitation code. Set `ADMIN_REGISTRATION_CODE` in `server/.env` before starting the API; do not put this value in client configuration or commit it. An invited admin joins the selected institution's existing tenant, so their access stays within that institution.

The admin Users page searches and paginates results on the server (50 users per page). PUC administrators can filter student records by 1st PUC or 2nd PUC.

Teacher rosters and student rosters can be filtered by department; PUC lists also support Science, Arts, and Commerce. Automatic division allocation distributes students as evenly as possible across the selected divisions. Teachers can switch between their assigned schedule and all timetables for their department.

Schedule Setup keeps each subject's title and code identical across divisions while saving its teacher assignment per division. Enter total teaching hours for the semester; generation converts that total using the configured semester dates and distributes classes across Monday–Saturday. Division letters are stored as course metadata and are not added to course codes or titles. Timetables can be downloaded as CSV or PDF.
# Production database indexes

Production API instances do not build indexes during sign-in. Before deploying, run `npm run db:performance-indexes` from `server` with `MONGODB_URI` or `MONGO_URI` configured for the target database. The script creates declared indexes without dropping existing ones. Resolve any reported index conflicts before deployment. Set `MONGOOSE_AUTO_INDEX=true` to opt into automatic production index creation when needed.
