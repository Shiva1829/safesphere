> **New:** emergency SMS + Exotel conference + live tracking + Android app were added. Start with `docs/SETUP_GUIDE.md`.

# SafeSphere — cleaned project package

This archive keeps the original application source, tests, package manifests/lockfiles, configuration examples and project guide. Generated dependencies, build outputs, caches, diagnostic scratch files and local `.env` secrets were excluded.

## Requirements
- Node.js 20 or newer (Node.js 22 LTS recommended)
- npm
- MongoDB Atlas database or a reachable MongoDB instance

## 1. Configure backend
Open a terminal in `backend` and run:

```powershell
Copy-Item .env.example .env
npm ci
```

Edit `backend/.env` and set at least `MONGODB_URI` and a strong `JWT_SECRET` (32+ characters). Keep live Exotel calls disabled until the Exotel account, consent flow and callback URL have been configured and tested. Email settings are needed for real email alerts.

## 2. Configure frontend
Open a second terminal in `frontend` and run:

```powershell
Copy-Item .env.example .env
npm ci
```

For local development, keep `VITE_API_URL=http://localhost:10000` unless you change the backend port.

## 3. Run the application
Terminal 1 — backend:

```powershell
cd backend
npm run dev
```

Terminal 2 — frontend:

```powershell
cd frontend
npm run dev
```

Open the local URL printed by Vite (normally `http://localhost:5173`).

## 4. Verify/build
Backend tests (from `backend`):

```powershell
npm test
```

Backend production build (from `backend`):

```powershell
npm run build
```

Frontend production build (from `frontend`):

```powershell
npm run build
```

## Important notes
- The backend build and all 43 backend tests passed during cleanup. The frontend build could not be verified in the cleanup environment because the ZIP contained Windows-installed `node_modules` that are not portable to Linux; reinstalling from the retained lockfile with `npm ci` on the target computer is required.
- Do not copy old `node_modules` folders back into this package.
- `.env` files were intentionally omitted to avoid sharing credentials. Create them from `.env.example` and enter your own values.
- Exotel is configured as a mock provider by default. Do not enable real calls until the provider credentials, permissions, consent and callback configuration are confirmed.
- A successful build does not itself verify live MongoDB, SMTP, maps, GPS or Exotel services; those require valid external configuration and runtime testing.
