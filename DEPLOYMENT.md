# Render Deployment Guide

Schedura uses the existing Vercel frontend and Render for its backend services. Railway is not required.

The root [render.yaml](render.yaml) Blueprint defines:

- `schedura-api-a05chandak`: Node/Express web service
- `schedura-ai-a05chandak`: FastAPI Docker web service
- `schedura-mysql-a05chandak`: private MySQL 8 service
- a 10 GB MySQL disk mounted at `/var/lib/mysql`
- a 1 GB policy-vector disk mounted at `/var/data`

MySQL is reachable only over Render's private network. The Blueprint generates the MySQL application password, root password, and internal AI service token. None are committed to Git.

## Cost warning

Render persistent disks and private services require paid resources. Review the estimated monthly charge in the Render Blueprint screen before selecting **Deploy Blueprint**. The Blueprint uses the smallest current private-service plan for MySQL and the AI service; increase memory if production load requires it.

## Deploy

1. Open the Render Dashboard and sign in.
2. Choose **New → Blueprint**.
3. Connect `https://github.com/A05Chandak/Schedura`.
4. Select branch `feature/schedura-ai`.
5. Keep the Blueprint path as `render.yaml`.
6. Enter `GEMINI_API_KEY` when Render prompts for it. This value is supplied directly to Render and must never be added to Git or the frontend.
7. Review all three resources, both disks, the selected region, and the estimated cost.
8. Select **Deploy Blueprint** only after accepting that cost.

The Node service's one-time initial deploy hook waits for MySQL, creates the `schedura` database schema, and inserts the idempotent sample data. The Node and AI services share a generated `AI_SERVICE_TOKEN` through a private Render environment group.

## Expected URLs

The existing frontend and expected backend URLs are:

```text
https://calendly-clone-client.vercel.app
https://schedura-api-a05chandak.onrender.com/api/health
https://schedura-ai-a05chandak.onrender.com/health
```

If Render changes any service name or subdomain, update these environment variables and redeploy the affected service:

- Node `CLIENT_URL`
- AI `CLIENT_URL`
- Vercel `VITE_API_URL`
- Vercel `VITE_AI_API_URL`

Set the Vercel production variables after Render assigns the backend URLs, then redeploy the Vercel project. Vite embeds these values during its build.

## Verify

Check the services in this order:

1. MySQL private service reports **Live**.
2. Node health returns `{"status":"ok","database":"connected"}`.
3. AI health returns `status: ok`, `backend: connected`, and `policyDocuments: 6`.
4. The Vercel site loads and its dashboard shows MySQL connected.
5. Create a test booking and confirm it appears under Meetings.
6. Ask the Copilot for the cancellation policy and confirm citations appear.
7. Create a scheduling proposal, approve it, and confirm the mutation and Agent Activity record.

If `GEMINI_API_KEY` is omitted or invalid, the AI health response and Copilot explicitly show deterministic fallback instead of claiming Gemini execution.

## Database operations

The database is private, so administration happens from the Render Shell for a service in the same workspace. Do not expose port 3306 publicly.

For future additive migrations, open the Node service Shell and run:

```bash
npm run db:migrate
```

Use `mysqldump` for backups. Render explicitly warns that disk snapshots are not a substitute for database-aware MySQL backups.

## Limitations

- The MySQL and policy disks constrain their services to one instance and disable zero-downtime deploys for those services.
- Self-hosted MySQL requires monitoring, upgrades, and tested `mysqldump` backups.
- The current application still has one implicit workspace owner and is not production-ready for multi-tenant authentication.
- Deployment is not complete until the Blueprint reports all resources Live and the verification steps pass.

## Official references

- [Render MySQL deployment](https://render.com/docs/deploy-mysql)
- [Render Blueprint specification](https://render.com/docs/blueprint-spec)
- [Render persistent disks](https://render.com/docs/disks)
