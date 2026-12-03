# PulseGuard AI — 3-Minute Production Deployment Guide

## 1. Supabase Setup (Auth + PostgreSQL + RLS + Realtime)

1. Create a new project in [Supabase](https://supabase.com/dashboard).
2. Open **SQL Editor → New Query**, paste the complete contents of [`supabase/schema.sql`](./supabase/schema.sql), and click **Run**.
   - Creates `profiles`, `hardware_nodes`, `incidents`, and `dpdp_consent_logs` with strict foreign keys, check constraints, and Row-Level Security (RLS) policies.
   - Enables Supabase Realtime on `public.incidents` and `public.profiles`.
   - Provisions an auth trigger (`on_auth_user_created`) that automatically initializes user profiles on sign-up.
   - For an existing installation, also run [`supabase/migrations/20261203000000_rename_sms_frame_column.sql`](./supabase/migrations/20261203000000_rename_sms_frame_column.sql) to update the incident frame column while preserving stored records.
   - Then run [`supabase/migrations/20261203010000_task1_2km_dispatch.sql`](./supabase/migrations/20261203010000_task1_2km_dispatch.sql) to add Responder Mesh alerts, dispatches, RLS, Realtime, and responder-role profile provisioning.
3. In **Authentication → Providers → Email**, ensure Email Signups are enabled (you may disable "Confirm email" during rapid field testing or configure SMTP for production verification).
4. Create an initial account, then run [`supabase/seed_aeds.sql`](./supabase/seed_aeds.sql) in the SQL Editor to add four online PulseBox AED nodes near the sample coordinates.
5. Copy your keys from **Project Settings → API**:
   - `Project URL` → `NEXT_PUBLIC_SUPABASE_URL`
   - `anon public` key → `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - `service_role` secret key → `SUPABASE_SERVICE_ROLE_KEY` (server-only; required for Demo Mode alert dispatch and test-unit seeding)
6. Citizen and Responder registrations create the selected profile role. Responder credential fields are self-reported and are not independently verified; use only trusted responder accounts in production. Dispatcher and Hardware/DPDP administrator access remain administrator-provisioned. For example, assign a role through the Supabase SQL Editor using the account's verified email:
   ```sql
   update public.profiles
   set role = 'dispatcher'
   where email = '<ACCOUNT_EMAIL>';
   ```
   For a verified responder, set `role = 'responder'`, the reviewed `responder_tier`, and its corresponding verified credential ID in the same trusted operation. Use `admin` for the Hardware/DPDP Console. Never expose the Supabase service-role key to the browser. Responder credential IDs submitted at sign-up are unverified user metadata; verify them independently before assigning responder access. Existing responder profiles are preserved when the schema is reapplied, so audit them before deployment:
   ```sql
   select id, email, responder_tier, nmc_registration_id, bls_certification_id
   from public.profiles
   where role = 'responder';
   ```
7. For two-device testing, open Portal A and Portal B on different devices using the same LAN URL or Vercel URL. Enable **Demo Evaluator Mode** on both. In Portal A, click **Seed Test Units Within 2 km Here**, then send **ONE-TAP CODE BLUE SOS**. Portal B should receive the Supabase Realtime alert; accept it and change its status to **En Route** or **Resolved**. Keep the Supabase service-role key only in server environment settings.
8. HTTP security headers are configured in `next.config.ts`. API request limits and rate limits are in-memory per server instance; use a shared rate-limit store if globally consistent limits across multiple Vercel instances are required.

---

## 2. Optional Third-Party & Hardware Keys

- **Resend (`RESEND_API_KEY`, `RESEND_FROM_EMAIL`)**: Create an API key at [resend.com](https://resend.com) and set `RESEND_FROM_EMAIL` to a verified sender so Code Blue SOS dispatches can send real emergency email alerts.
- **Google Gemini (`GEMINI_API_KEY`)**: Create a key in [Google AI Studio](https://aistudio.google.com) to enable the live AHA CPR / shock / hemorrhage triage guidance assistant in Portal B (gracefully disabled when unset).
- **IoT Hardware Webhook (`IOT_WEBHOOK_SECRET`)**: Generate a 64-character random hex string (`openssl rand -hex 32`) so physical ESP32-S3 OBD-II Pro dongles and PulseBox hubs can authenticate `POST /api/iot/telemetry` requests via the `x-iot-secret` header.

---

## 3. Deploy to GitHub & Vercel

1. Push this repository to GitHub:
   ```bash
   git remote add origin https://github.com/<your-org>/pulseguard-ai.git
   git branch -M main
   git push -u origin main
   ```
2. Import the repository into [Vercel](https://vercel.com/new) (Framework Preset: **Next.js**).
3. Add the environment variables from `.env.example` under **Project Settings → Environment Variables**.
4. Click **Deploy**. Next.js App Router, Service Worker PWA (`/sw.js`, `/manifest.json`), `Permissions-Policy` hardware headers, and API Routes deploy automatically with zero custom server configuration.

---

## 4. Physical Hardware Webhook (ESP32-S3 / OBD-II Pro)

Register the physical device UID and its deployment coordinates in **Portal D (`/portal/governance`)**. Configure the hardware to `POST` its actual measured location and telemetry to `/api/iot/telemetry`, authenticating with the `x-iot-secret` header. Nodes stay offline until their first authenticated heartbeat; do not send fabricated sensor values as telemetry.
