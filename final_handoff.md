# LedgerLens AI: Final Handoff

## Readiness

LedgerLens AI is a **demo prototype**. The Render FastAPI service is deployed
and its `/health` endpoint returned an `ok` status. The Vercel frontend still
needs to be deployed and verified end to end through its API rewrite.

The latest recorded checks passed: the frontend build and 18 frontend tests,
and 27 backend tests. The sticky header change passed the build, but was not
visually verified because the browser connection timed out.

Use synthetic invoices only. This prototype does not provide authentication,
tenant isolation, durable invoice storage, bank reconciliation, or payment
approval. AI results must be checked by a person.

## 1. Prepare the project and GitHub

1. Rotate any Gemini key that may have been exposed, then keep the replacement
   private. Do not paste it into source files, commits, tickets, or `VITE_`
   variables.
2. Create a GitHub repository and push this project folder's contents. The
   deployment root is the folder containing `package.json`, `backend/`, and
   `frontend/`. If that folder is nested inside a larger repository, select the
   nested folder as the Render and Vercel root directory.
3. Before pushing, review the exact files being committed. `.env.local`,
   `.venv`, and `node_modules` are ignored, but verify that no credentials or
   generated/private invoice data are included.

## 2. Deploy the FastAPI backend on Render

1. In Render, create a **New > Web Service** and connect the GitHub repository.
2. Configure the service. Set the root directory to the project root described
   above (leave it blank only when the project files are at the repository
   root):

| Setting | Value |
| --- | --- |
| Runtime | Python |
| Root directory | Project root containing `backend/requirements.txt` |
| Build command | `pip install -r backend/requirements.txt` |
| Start command | `uvicorn backend.app.main:app --host 0.0.0.0 --port $PORT` |

3. Choose an instance plan after checking Render's current pricing and limits.
   The free instance may sleep and the full RAG dependency set may exceed its
   available resources; a successful build is not guaranteed on every plan.
4. Add backend environment variables in Render's **Environment** settings:

   - `PYTHON_VERSION=3.12.8` (or a currently supported Python 3.12 patch release).
   - `AI_PROVIDER=gemini` to enable Gemini invoice extraction. Leave it as
     `local` if you want the browser's limited deterministic fallback instead.
   - `GEMINI_API_KEY` set to the new private key (only if using Gemini).

   For hosted Gemini document Q&A, also set `GEMINI_RAG_ENABLED=true`.
   Check that the selected Gemini models, region, account, and quota are
   available before enabling it. The local Ollama option is not available on
   Render unless you separately provision and configure a reachable Ollama
   service.

5. Create the service and wait for the first build/deploy to finish. The current
   service URL is `https://ledgerlens-ai-karthik.onrender.com`; its health
   endpoint returned `{"status":"ok","service":"ledgerlens-ai"}`.

## 3. Connect Vercel to Render

1. [vercel.json](./vercel.json) now rewrites `/api/:path*` to the Render URL
   from step 2. If the backend hostname changes, update the destination and
   push that change:

```json
{
  "buildCommand": "npm run build",
  "outputDirectory": "frontend/dist",
  "rewrites": [
    {
      "source": "/api/:path*",
      "destination": "https://ledgerlens-ai-karthik.onrender.com/api/:path*"
    }
  ]
}
```

2. Push the routing configuration if it has not already been pushed. In Vercel, import the same GitHub
   repository and set **Root Directory** to the same project folder used by
   Render (the directory containing `package.json`; not `frontend`). Set the
   build command to `npm run build` and output directory to `frontend/dist`.
   Use Node.js 22.
3. Deploy and wait for the build to complete. The Vercel rewrite makes browser
   `/api/...` requests proxy to Render; the frontend and API therefore use the
   same browser origin.

The rewrite connects browser `/api/...` requests to FastAPI. The Render API
key belongs only in Render's environment, never in Vercel.

## 4. Test the hosted demo

1. Open the Vercel URL in a private/incognito browser window to ensure it is
   publicly accessible without your account login.
2. Load sample data, edit a field, confirm review resets after an edit, and
   download the JSON review record. Confirm `paymentApproved` remains `false`.
3. Upload only a synthetic PDF or image. Check browser extraction/OCR, backend
   logs, visible review flags, and the original-document preview.
4. Ask a rule-based Assistant question. If hosted Gemini RAG is enabled, verify
   the consent notice, retrieved excerpts, and workflow trace; do not assume
   that a successful API response means the answer is correct.
5. Inspect browser and Render logs for errors, then test the layout while
   scrolling on desktop and mobile in both themes.

## Limits and safety

- Render health has been checked; a complete Vercel-to-Render workflow and
  hosted invoice test are still pending.
- Render Free can sleep after inactivity, making the first request slow or
  causing a timeout. The RAG dependencies may require substantial resources;
  verify the actual deployment.
- Ollama running on a developer's laptop is not automatically available to a
  hosted backend.
- Before exposing the API publicly, add access controls and an external rate
  limiter. Process-local request limits reset and do not guarantee free usage
  or prevent abuse.
- Check current [Render free limits](https://render.com/docs/free), Vercel
  terms, and Gemini quotas. Free-tier eligibility and charges can change.
- See [README.md](./README.md) for local setup, feature details, MCP tools,
  evaluation, and additional limitations.
