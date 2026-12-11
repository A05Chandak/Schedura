# Free Deployment Guide

The live setup uses:

- Vercel: existing React frontend
- Render free tier: Node API and FastAPI AI service
- TiDB Cloud Starter: MySQL-compatible database over TLS

Railway, Render private services, and Render persistent disks are not required.

## 1. Create the database

Create a TiDB Cloud Starter instance in **MySQL Compatible** mode with spending limit `0`. In its Connect dialog, create a password and note the host, port, username, and password. Keep the database endpoint protected with TiDB's TLS connection.

TiDB provides a free quota. When that quota is exhausted, new connections can be refused until the monthly reset unless billing is enabled.

## 2. Deploy the Render services

Create a Blueprint from `A05Chandak/Schedura`, branch `feature/schedura-ai`, path `render.yaml`. The Blueprint contains only two free web services:

- `schedura-api-a05chandak`
- `schedura-ai-a05chandak`

Enter the following values when Render prompts:

| Variable | Value |
|---|---|
| `DB_HOST` | TiDB host only, without protocol |
| `DB_PORT` | TiDB port from the Connect dialog |
| `DB_USER` | full TiDB username |
| `DB_PASSWORD` | TiDB password; enter only in Render |
| `GEMINI_API_KEY` | Gemini key; enter only in Render |

The Blueprint supplies `DB_NAME=test`, `DB_SSL=true`, the Vercel origin, and a generated internal service token. TiDB Starter creates the `test` database automatically. The Node start command then applies Schedura's idempotent schema and sample data before starting the API.

The AI service writes its policy index to `/tmp`. Render's free filesystem is ephemeral, so the index is rebuilt from committed policy documents after restarts.

FastAPI calls the public Node HTTPS endpoint with the generated service token. Its tool timeout is 75 seconds so a request can wake a sleeping free Node instance.

## 3. Configure Vercel

In the existing `calendly-clone-client` project, add Production environment variables:

```env
VITE_API_URL=https://schedura-api-a05chandak.onrender.com/api
VITE_AI_API_URL=https://schedura-ai-a05chandak.onrender.com/api
```

If Render assigns different service URLs, use those exact URLs. Merge `feature/schedura-ai` into `main` and redeploy Vercel only after both Render health checks pass.

## 4. Verify

1. Node health returns `{"status":"ok","database":"connected"}`.
2. AI health returns `status: ok`, `backend: connected`, and `policyDocuments: 6`.
3. Vercel loads the upgraded navigation and Copilot.
4. Create and approve a booking proposal.
5. Confirm the meeting and Agent Activity record appear.

## Free-tier limitations

- Render free web services can sleep and cold-start.
- The policy index is rebuilt after service restarts.
- TiDB free usage is quota-limited.
- The application still assumes one implicit workspace owner and is not production-ready for public multi-tenant authentication.

## Official references

- [TiDB Starter quotas](https://docs.pingcap.com/tidbcloud/serverless-limitations/)
- [TiDB connection guide](https://docs.pingcap.com/tidbcloud/connect-to-tidb-cluster-serverless/)
- [Render Blueprint specification](https://render.com/docs/blueprint-spec)
