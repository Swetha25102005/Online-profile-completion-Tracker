# Online Profile Completion Tracker

A full-stack profile tracker with real authentication, weighted completion scoring, autosave profile editing, and admin analytics.

## Features Implemented

- Real authentication (`register`, `login`, `logout`) with hashed passwords and JWT cookie sessions.
- Role-based authorization (`user` and `admin`).
- Persistent SQLite database for users and profiles.
- Weighted profile completion engine with section completion and prioritized checklist suggestions.
- Inline validation for phone, bio length, and LinkedIn URL.
- Autosave with unsaved-change protection.
- Admin analytics dashboard with:
  - search, sorting, status buckets,
  - weekly average trend,
  - CSV export.
- Security middleware:
  - `helmet`
  - auth rate limiting
  - CSRF protection (double submit cookie)
  - input sanitization (`xss`) + schema validation (`zod`)
- Accessibility improvements (semantic regions, labels, `aria-live`, invalid states).
- CI workflow and automated API tests.
- https://online-profile-completion-tracker.onrender.com



## Default Admin

- Email: `admin@tracker.com`
- Password: `Admin@123`

## Run Locally

1. Install dependencies

```bash
npm install
```

2. Start server

```bash
npm start
```

3. Open

- `http://localhost:3000/index.html`

## Environment Variables

Use `.env.example` values as reference:

- `PORT`
- `JWT_SECRET`
- `DB_PATH`
- `NODE_ENV`

## Test

```bash
npm test
```
