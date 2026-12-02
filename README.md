# CertiScholar

**Document verification and explainable scholarship recommendation.**
Students upload marksheets, income certificates and identity documents; CertiScholar scans, reads and checks them, routes anything uncertain to an officer, and recommends eligibility condition by condition.

**Live:** [www.certischolar.dev](https://www.certischolar.dev) · **Stack:** Next.js 16 · React 19 · Node.js + Express 5 · MongoDB · BullMQ/Redis · Python FastAPI OCR · Docker

![Next.js](https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs) ![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black) ![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white) ![Express](https://img.shields.io/badge/Express-5-000000?logo=express) ![MongoDB](https://img.shields.io/badge/MongoDB-8-47A248?logo=mongodb&logoColor=white) ![Python](https://img.shields.io/badge/FastAPI-OCR-009688?logo=fastapi&logoColor=white) ![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white) ![Tests](https://img.shields.io/badge/tests-356%20passing-15803D)

> **The system extracts values and checks that a document agrees with itself. It never claims a document is genuine unless an authorised issuing authority has confirmed it**, either through a configured adapter or by an officer recording a direct confirmation. See [docs/what-the-system-establishes.md](docs/what-the-system-establishes.md).

## Contents

[Why CertiScholar](#why-certischolar) · [Features](#features) · [Architecture](#architecture) · [Tech stack](#tech-stack) · [File structure](#file-structure) · [Run the stack](#run-the-stack) · [Configuration](#configuration-where-every-value-lives) · [Tests](#tests) · [API](#api-v1) · [Deployment](#deployment) · [Security](#security) · [Team](#team)

## Why CertiScholar

Scholarship offices verify documents by hand: officers retype marks and incomes from scans, recompute totals, compare names with the application form and apply eligibility rules from circulars and spreadsheets. It is slow, two officers can decide the same file differently, and a rejected student rarely learns why. CertiScholar automates the reading and checking, keeps people in charge of every uncertain case and every final decision, and explains each recommendation.

## Features

| Area | What it does |
|---|---|
| **Secure intake** | Type sniffed from the file content (PDF, PNG, JPEG), PDFs with scripts refused, every upload scanned by **ClamAV** before it is stored, files encrypted with **AES-256-GCM**, served only through signed two-minute links with every view logged |
| **OCR** | Python FastAPI service: exact text layer for digital PDFs, otherwise deskew + **Tesseract**, with word positions and confidence; Google Document AI as an optional provider |
| **Classification** | Weighted keyword scoring per document type; a near-tie or low score goes to an officer instead of being guessed |
| **Field extraction** | Versioned layouts per document type, each field with a confidence score and the region it was read from. Marksheet layouts: **CBSE Class X, ICSE Class X, Maharashtra SSC, university transcripts (CGPA)** and a general **any-state-board** layout; subjects read by meaning, marks in words, grade-only subjects |
| **Consistency checks** | Marks within maximum, total and percentage recomputed (including best-of-N totals), marks in words vs figures, CGPA vs percentage, income certificate age, ID checksum, plausible date of birth |
| **Profile matching** | Names and gender on each document compared with the applicant's profile; names must match exactly (decided in code, explained optionally by the Groq API) |
| **Human review** | Paged review queue with whole-queue totals and filters; atomic claim; confirm or correct fields with a reason; reject wrong documents; full correction history |
| **No-code rule engine** | AND/OR rule trees over named facts with **three-valued logic** (pass / fail / unknown), a test harness, and versioned publishing without a deployment |
| **Explainable recommendations** | Every condition with the value used and its source; the scholarship officer makes the final decision |
| **Verification** | Manual confirmation with the issuing authority or a registry adapter; simulated results always labelled and refused in production |
| **Administration** | Users by form or CSV import with dry run, roles, settings, wording/branding, audit log and document access log |
| **Reports** | Throughput against the 500/hour target, failure and consistency rates, stage timings, correction rates, CSV award list (formula-injection safe) |
| **Interface** | Four role-specific workspaces, light and dark themes, paging everywhere, accessible status labels |

## Architecture

![Architecture: nginx, Next.js, Express API, MongoDB, Redis/BullMQ, workers, Python OCR, ClamAV, storage, Groq](docs/images/architecture.png)

- The browser only talks to its own origin. Next.js forwards `/api/*` to the Express API, so the session cookie stays `httpOnly` and `SameSite=Strict` and the API port is never public.
- Uploads are scanned and encrypted in the request; OCR, classification, extraction, checks and evaluation run as **BullMQ** jobs with retries and exponential backoff. OCR has its own queue and worker so it never delays the rest.
- Business rules (`apps/api/src/domain`) are pure functions with no database access, which keeps them fast to test.

More detail: [docs/architecture.md](docs/architecture.md) · [OCR contract v1](docs/ocr-contract-v1.md)

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | Next.js 16 (App Router), React 19, TypeScript, CSS variables (light/dark themes) |
| API | Node.js, Express 5, Zod validation, JWT in an httpOnly cookie, scrypt password hashing, pino logging, helmet |
| Data | MongoDB 8 with Mongoose 9 (versioned rules and extraction layouts, audit log) |
| Jobs | BullMQ on Redis 7.4 (OCR, analysis, verification, evaluation, retention) |
| OCR | Python, FastAPI, Tesseract, OpenCV, pdfplumber, pypdfium2 |
| Security | ClamAV (clamd INSTREAM), AES-256-GCM, HMAC-signed file links, Redis-backed rate limits |
| Optional services | Cloudflare R2 (encrypted file storage), Groq API (profile-match explanations) |
| Testing | Vitest, supertest, mongodb-memory-server, Testing Library, pytest |
| Delivery | Docker Compose, nginx, Let's Encrypt, Microsoft Azure VM |

## File structure

```text
certischolar/
├── .env.example                       # Environment template (secrets, storage, Groq, rate limits)
├── docker-compose.yml                 # Local/staging stack (mongo, redis, clamav, ocr, api, workers, web)
├── README.md
├── apps/
│   ├── api/                           # Express 5 + TypeScript API & BullMQ workers (M1, M3–M10)
│   │   ├── Dockerfile
│   │   ├── package.json
│   │   ├── seed/                      # Seed JSONs (demo users, document types, extraction profiles, scholarships, settings)
│   │   ├── src/
│   │   │   ├── app.ts                 # Express router & middleware setup
│   │   │   ├── config.ts              # Zod-validated environment configuration
│   │   │   ├── server.ts              # HTTP API server entrypoint
│   │   │   ├── worker.ts              # BullMQ worker entrypoint
│   │   │   ├── seed.ts / seedData.ts  # Idempotent seed & profile upgrade loader
│   │   │   ├── createAdmin.ts         # Creates the first administrator on a production install
│   │   │   ├── migrateStorage.ts      # Local volume → Cloudflare R2 migration script
│   │   │   ├── domain/                # Consistency checks, extraction engine, facts catalog, rule evaluator
│   │   │   ├── lib/                   # Access control, crypto, CSV, errors, audit/events, file sniffing, rate limits, ClamAV, storage
│   │   │   ├── models/                # Mongoose schemas (document, scholarship, system, user)
│   │   │   ├── ocr/                   # FastAPI OCR service HTTP client
│   │   │   ├── pipeline/              # BullMQ queues, job handlers & document processing pipeline
│   │   │   ├── routes/                # REST API v1 routes (admin, applications, auth, documents, files, reports, scholarships, students)
│   │   │   ├── services/              # Applicant details, profile match (Basic/Groq), recommendations, verification
│   │   │   └── verification/          # Issuing authority & simulated verification providers
│   │   └── test/                      # 18 Vitest suites (284 tests)
│   └── web/                           # Next.js 16 frontend
│       ├── Dockerfile
│       ├── package.json
│       ├── src/
│       │   ├── app/
│       │   │   ├── login/             # Sign-in page with role selector & demo shortcuts
│       │   │   └── (app)/             # Authenticated routes:
│       │   │       ├── dashboard/     # Student scholarship overview & eligibility fit
│       │   │       ├── documents/     # Upload, list & interactive document review ([id])
│       │   │       ├── applications/  # Student applications & officer recommendation/decision view ([id])
│       │   │       ├── review/        # Verifier review queue (filters, sort, totals, pagination)
│       │   │       ├── students/      # Verifier/Admin student lookup & profile detail corrections
│       │   │       ├── reports/       # Summary metrics & CSV award export
│       │   │       ├── profile/       # Profile details & password management
│       │   │       └── admin/         # scholarships, settings, users, audit log
│       │   ├── components/            # AppShell, DocumentViewer, FieldList, RuleBuilder, Progress, ThemeToggle, UI primitives
│       │   └── lib/                   # API client, branding context, formatters, types, pagination hook
│       └── test/                      # 10 Vitest + Testing Library suites (56 tests)
├── services/
│   └── ocr/                           # FastAPI OCR service (M2): Tesseract, Google Document AI, PDF text layer
│       ├── Dockerfile
│       ├── requirements.txt
│       ├── app/
│       │   ├── main.py                # FastAPI routes
│       │   ├── contract.py            # OCR contract v1 models
│       │   ├── imaging.py             # Image preprocessing & deskew
│       │   └── providers/             # base, tesseract, google_docai
│       └── tests/                     # 16 pytest tests
├── samples/                           # Synthetic sample documents, labels, generator & security test
│   ├── generate.py
│   ├── labels.json
│   ├── documents/                     # marksheet, marksheet_inconsistent, income_certificate, identity (.pdf & .png)
│   └── security/
│       └── eicar-test.pdf             # EICAR test file for ClamAV scan verification
├── scripts/                           # Operational & verification scripts
│   ├── init-env.mjs                   # Generates .env with random secrets and demo password
│   ├── e2e.mjs                        # End-to-end flow test against live stack
│   ├── benchmark.mjs                  # Field-level accuracy benchmark
│   ├── load-test.mjs                  # Concurrent upload & throughput benchmark
│   └── lib.mjs
└── docs/                              # System documentation & generated benchmark reports
    ├── architecture.md
    ├── ocr-contract-v1.md
    ├── what-the-system-establishes.md
    ├── benchmark-report.md
    └── performance-report.md
```

## Run the stack

```bash
node scripts/init-env.mjs
```

```bash
docker compose up -d --build
```

The first command creates `.env` with random secrets and a random demo password, which it prints. The second starts mongo, redis, clamav, ocr (with Tesseract), api, worker, worker-ocr and web. ClamAV needs about 2 minutes to load its signatures on first start.

- App: http://localhost:3000 · API: http://localhost:4000 · MongoDB (host port): `mongodb://localhost:27019/certischolar`
- Demo accounts (created only when `SEED_DEMO=true`, never in production), password = `SEED_DEMO_PASSWORD` in `.env`:
  `student@`, `student2@`, `verifier@`, `officer@`, `admin@certischolar.local`
- Sample documents: `samples/documents/*.pdf|png` (plus `samples/security/eicar-test.pdf` for malware scan checks). Regenerate sample documents with `python samples/generate.py`.

### Walkthrough

1. **Student**: on first sign-in, enter your applicant details (full name, parents' names, gender, state of domicile); once saved, they are locked so only a verification officer or administrator can alter them. The Dashboard shows a card for every currently open scholarship with its award, required documents and live eligibility status against your profile and processed documents. Upload `marksheet.png`, `income_certificate.pdf` and `identity.pdf` (auto-detection is the default; marksheets support `standard`, `icse-class-x`, `cbse-class-x`, `state-board`, `maharashtra-ssc` and `university-transcript` layouts, with automatic CGPA/best-of-N/subject-sum consistency checks and profile matching).
2. **Verifier**: in the Review queue (with queue totals, filters, sort order and pagination), claim a case. Low-confidence or missing fields are flagged; click one to highlight its region on the image. Confirm or correct it (a reason is required), or reject an unusable/wrong document with a reason for the student. Use **Students** to look up applicants and record audited corrections to locked profile details, complete the review, request verification (labelled **SIMULATED** in dev), and record a manual confirmation from the issuing authority.
3. **Student**: apply for *Merit-cum-Means Scholarship 2026* (or *Women in STEM Scholarship 2026*) once all required active document types are uploaded and identified.
4. **Officer**: open the application. You see every condition with its result, the source of each fact, and what has been established about each document. Award or reject it, then export the award list CSV (formula-injection safe) from Reports.
5. **Admin**: under Scholarships & rules, manage scholarships, edit rules with the no-code builder, test them in the harness, and publish new versions without deployment. Settings & profiles covers thresholds, wording/branding, the verification provider, versioned extraction profiles and service health (`ocr` and `storage`). Under Users & access, create accounts, bulk-import from CSV (with dry-run preview) or change roles/access. Audit log shows system actions and every document view.

## Configuration: where every value lives

Nothing environment-specific is written in the code. Each kind of value has one home:

| Kind of value | Where | How to change it |
|---|---|---|
| Secrets: `JWT_SECRET`, `PRESIGN_SECRET`, `STORAGE_KEY`, `STORAGE_KEY_ID`, `REGISTRY_API_KEY` | `.env` (never committed) | `node scripts/init-env.mjs` generates them; edit `.env` and restart. **Never change `STORAGE_KEY` on a system with documents**: they would no longer open (bump `STORAGE_KEY_ID` during rotation while keeping old keys readable) |
| Document file storage: local volume or Cloudflare R2 (`STORAGE_DRIVER`, `R2_*`) | `.env` | See *Moving document storage to Cloudflare R2* below. Files are encrypted by the app before upload either way |
| Runtime & security limits: session TTL, login/upload rate limits (`LOGIN_MAX_FAILURES*`, `UPLOADS_MAX*`), job retries/backoff, worker concurrency, retention schedule, list page size, upload limit, OCR timeout | `.env`, documented in `.env.example` | Edit `.env`, then `docker compose up -d`. The API validates every value at startup and names any bad one |
| Profile matching (OCR'd details vs the applicant profile): `PROFILE_MATCH_PROVIDER` (`groq` or `basic`), `GROQ_API_KEY`, `GROQ_MODEL` (default `openai/gpt-oss-120b`), `GROQ_TIMEOUT_MS` | `.env` | Only the compared values go to Groq, never the document image. If Groq fails, exact rules are used and the result says so |
| Demo accounts and their password | `apps/api/seed/demo-users.json` + `SEED_DEMO`, `SEED_DEMO_PASSWORD` in `.env` | Refused when `NODE_ENV=production` |
| Login-page demo shortcuts | `NEXT_PUBLIC_DEMO_ACCOUNTS` in `.env` (`email:role,…`) | Rebuild the web image. They fill the email and role only; no password is ever in the web app, and the API hides shortcuts in production |
| Reference data: document types, extraction profiles, scholarships and first rule sets | JSON files in `apps/api/seed/` | Loaded on first start; missing items and new seed profile versions are added automatically while preserving in-app admin edits |
| Tuning: confidence and classification thresholds, classification margin, percentage tolerance, unreadable-line confidence, certificate validity, plausible age range, retention period, verification provider | Database (`Settings`) | **Admin → Settings & profiles**, no restart; every change is audited |
| Extraction profile patterns and thresholds | Database (`ExtractionProfile`, versioned) | **Admin → Settings & profiles** → Publish new version |
| Eligibility rules | Database (`ScholarshipRule`, versioned) | **Admin → Scholarships & rules**, tested in the harness before publishing |
| Product name, sign-in page wording, role names, rule-fact labels and descriptions | Database (`Settings`), defaults in `apps/api/seed/settings.json`, served publicly (branding and role names only) at `GET /api/v1/branding` | **Admin → Settings & profiles → Wording**; shows on the next page load, no rebuild |
| Demo people and their emails | `apps/api/seed/demo-users.json` | Edit the file; scripts and tests look emails up there |
| Document types shown in dropdowns and labels | Database (`DocumentType`), served at `GET /api/v1/document-types` | Add to `seed/document-types.json` for new installs; the web app reads the list from the API |

What stays in code on purpose: the role keys, status keys and rule operators (their display names are configurable). These are the system's vocabulary, which the code reasons about; changing them is a code change by design.

## Moving document storage to Cloudflare R2

Uploaded files are encrypted by the app (AES-256-GCM) and then stored either on the private `documents` Docker volume (`STORAGE_DRIVER=file`, the default) or in a private Cloudflare R2 bucket (`STORAGE_DRIVER=r2`). MongoDB only stores each document's record and the random key of its file. R2 receives ciphertext only, and files are always served through the API (2-minute signed link, view logged), never from a public bucket URL.

1. In Cloudflare, create a bucket and an R2 API token with read and write access to that bucket only. Keep the bucket's public access turned off.
2. Put the values in `.env`: `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME` (and optionally `R2_ENDPOINT`), leaving `STORAGE_DRIVER=file`.
3. Copy existing files across. They are copied as stored (still encrypted), each is read back and compared, and the step can be run again safely:

```bash
docker compose run --rm --no-deps api node dist/migrateStorage.js
```

4. Set `STORAGE_DRIVER=r2` in `.env`, then restart:

```bash
docker compose up -d api worker worker-ocr
```

5. Check **Admin → Settings & profiles** or `GET /api/v1/admin/health`: `storage` should report `{"ok":true,"driver":"r2"}`.

The old copies stay on the `documents` volume, so setting `STORAGE_DRIVER=file` again rolls back (files uploaded while on R2 would then need copying back). Keep `STORAGE_KEY` unchanged: it is what decrypts the files, wherever they are stored.

## Tests

| Suite | Command | Covers |
|---|---|---|
| API (Vitest, in-memory MongoDB) | `cd apps/api && npm test` | 18 suites (284 tests): rule engine (operators, AND/OR, three-valued logic, live rule sets), classification, multi-layout extraction (`standard`, `icse-class-x`, `cbse-class-x`, `state-board`, `maharashtra-ssc`, `university-transcript`), seed profile upgrades, consistency and recomputation, profile matching, crypto and local/R2 storage + migration, pre-signed links, rate limiting & session revocation, file validation and malware, production guards, full HTTP flow (intake → OCR failure and retry → review → correction/rejection → verification → recommendation → decision → timeline → reports → retention), admin rules, settings, profiles, CSV user import and student detail corrections |
| OCR service (pytest) | `cd services/ocr && pip install -r requirements-dev.txt && python -m pytest` | 16 tests: contract v1 shape, versioning, error codes and retryability, PDF text layer with aligned boxes, Tesseract and Document AI mapping, deskew |
| Web (Vitest + Testing Library) | `cd apps/web && npm test` | 10 suites (56 tests): student dashboard, apply form validation, upload validation, bounding-box overlay, review queue pagination/filters and correction UI, rule builder, explanation tree, profile completion & password change, login & demo shortcut guards, admin users & student detail corrections |
| End-to-end (live stack) | `node scripts/e2e.mjs` | the full product flow over HTTP against Docker, the 60 s single-document limit and the 500/hour throughput target |
| Accuracy benchmark | `node scripts/benchmark.mjs [labels.json] [dir]` | per-field accuracy and silent-error count; writes `docs/benchmark-report.md` |
| Performance benchmark | `node scripts/load-test.mjs [--docs 40] [--concurrency 8]` | uploads concurrently and measures end-to-end and per-stage latency (p50/p95/max) and throughput against the 60 s and 500/hour targets; writes `docs/performance-report.md`, exits non-zero if a target is missed. Creates real documents for the demo student, so use a test stack |

The API tests download a MongoDB binary on first run. On Windows set `MONGOMS_DOWNLOAD_DIR` to a short path (the test setup defaults to `~/.cache/mongodb-binaries`).

## Local development without Docker

```bash
cd services/ocr && uvicorn app.main:app --port 8000      # Tesseract on PATH for scans; digital PDFs need none
cd apps/api && QUEUE_DRIVER=inline MALWARE_SCANNER=signature npm run seed && npm run dev   # with the .env values exported
cd apps/web && npm run dev
```

`QUEUE_DRIVER=inline` runs jobs in-process after the response is sent, for development only. The config refuses it when `NODE_ENV=production`.

## API (v1)

`/api/v1/branding` (GET public) · `/document-types` (GET) · `/auth/{login,logout,me,me/profile,me/password,me/notifications,me/notifications/read}` · `/students` (GET search/paged, PATCH `/:id` corrects details with a reason; verifier and admin) · `/documents` (POST upload, GET list, GET `/upload-policy`) · `/documents/review-queue` · `/documents/review-queue/summary` · `/documents/:id` · `/documents/:id/status` · `/documents/:id/fields` (PATCH `/:key` corrects, POST `/:key/confirm` confirms) · `/documents/:id/{claim,type,reprocess,review/complete,reject,access-url,verify,verify/manual,timeline,corrections,access-log,profile-match}` · `/files/:token` · `/scholarships` (GET, POST, PATCH `/:id`) · `/scholarships/overview` · `/scholarships/facts` · `/scholarships/rules` · `/scholarships/rules/test` · `/scholarships/:id/rules` · `/applications` · `/applications/:id/{recommendation,decision,timeline}` · `/reports/summary` · `/reports/awards.csv` · `/admin/{settings,users,users/import,document-types,profiles,audit,access-log,health}` · PATCH `/admin/users/:id` · PUT `/admin/profiles/:documentType/:format`

Errors always use the shape `{ "error": { "code", "message", "details?" } }`.

More: [architecture](docs/architecture.md) · [OCR contract v1](docs/ocr-contract-v1.md)

## Deployment

The live site runs the same Docker Compose stack on a Microsoft Azure virtual machine (Ubuntu Server 24.04 LTS, Standard B2as_v2, Central India), with nginx terminating HTTPS (Let's Encrypt) for `certischolar.dev` and DNS on Cloudflare.

For a public deployment:

1. Create `.env` with `node scripts/init-env.mjs`, then set `NODE_ENV=production`, `SEED_DEMO=false` and leave `NEXT_PUBLIC_DEMO_ACCOUNTS` empty. In production the API refuses demo accounts, the inline queue and any scanner other than ClamAV, and disables demo accounts that already exist.
2. `docker compose up -d --build`.
3. Put nginx (or another reverse proxy) in front of the web container on ports 80/443 with a TLS certificate, and expose **only** 80 and 443 in the firewall. The web (3000) and API (4000) ports must not be reachable from the internet.
4. Create the first administrator (the password is read from the environment so it stays out of shell history), then add everyone else from **Admin → Users & access**:

```bash
docker compose run --rm --no-deps -e ADMIN_EMAIL=admin@your-college.edu -e ADMIN_PASSWORD api node dist/createAdmin.js
```

`-e ADMIN_PASSWORD` with no value passes the variable from your shell, so set it first (for example `read -s ADMIN_PASSWORD; export ADMIN_PASSWORD`).

## Security

- Every route validates its input with Zod and checks the role and record scope on the server; students get 404 for records that are not theirs.
- Sessions are JWTs in an `httpOnly`, `SameSite=Strict`, `Secure` cookie; signing out or changing the password ends every earlier session on the server.
- Failed sign-ins are limited per account and per IP address, and uploads per student (`429` with `Retry-After`).
- Uploads are type-sniffed, scanned by ClamAV before storage and encrypted with AES-256-GCM; file views use signed two-minute links and are logged.
- Secrets live only in the git-ignored `.env`. Report security issues privately to the maintainers rather than in a public issue.

## Team

INT252 Web App Development with React JS, Lovely Professional University · Section K3EM002 · Mentors: Dr. Navneet Kaur and Nitish Kumar

| Member | Modules |
|---|---|
| Priyanshu Kumar | M3 classification, M4 field extraction, M6 consistency, profile matching, dashboard and interface, final hardening |
| Shakeel Ahmad ([@learnershakil](https://github.com/learnershakil)) | M1 secure intake and Docker foundation, M2 OCR service, M7 verification, M10 audit and reporting |
| Katyayni Singh | M5 human review, M8 rule engine, M9 recommendations |
