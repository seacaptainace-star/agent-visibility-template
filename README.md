# Civic Field

Civic Field is a local opinion polling platform for down-ballot campaigns, municipalities, districts, and organizations. A client workspace can represent a PR firm running several campaigns, an individual candidate running their own campaign, or the organization conducting the poll. It is not an official election or a voter eligibility system.

## Run a poll

1. A platform administrator creates a client workspace and invites the organizer as a **Campaign manager**. To handle several clients without mixing their data, grant the manager access to each relevant workspace.
2. From `/dashboard`, choose **Create a poll**, select the client, and enter the question, optional district or community, and response options. Save a draft to preview it or set the poll live when it is ready.
3. In **Participation and sharing**, choose how participants reach the poll:
   - **Invitation only** (the default): generate a batch of one-time links and send a different link to each intended participant through your own channel. Copy links when they appear; the platform stores only their digests and cannot redisplay a batch. A link accepts one response, from whoever submits it first. Revoke unused links if a batch is sent in error.
   - **Public**: distribute the public link. Participants can copy and share it while the poll is live. Switching to public invalidates previous invitations; switching back disables the plain participant link. A public poll records one response per option per browser and does not verify residency or identity.
4. Review results in the client dashboard. A **Viewer** sees results and aggregate CSV reports. An **Analyst** can also export pseudonymous response-level data. A **Campaign manager** has analyst access and can create, edit, and distribute polls in the workspaces they manage. Platform administrators manage accounts and have access across workspaces.

Public and invitation-only participant pages never expose totals or exports. Polls are owned by their client at creation and cannot be transferred to another workspace. The fictional sample at `/vote` demonstrates a water district poll; it is not a scientific survey.

If the dashboard is inside an embedded preview, use **Open dashboard in a new tab** before signing in. Browsers may block sign-in cookies in a frame. The app retries protected requests after renewing a session and shows connection problems separately from a session that has actually ended.

## Development

The React app uses Netlify Identity for sign-in and Netlify Functions for polling, management, and results. Netlify Database stores workspace membership, campaigns, responses, and invitations. Add new SQL migrations in `netlify/database/migrations/` and keep applied migrations unchanged. `prisma/schema.prisma` reflects the relational schema.

Install dependencies with `npm ci` and start local Netlify development with `netlify dev --port 8889`. Verify Identity-dependent sign-in on a deployed preview. `npm test` runs the existing legacy Worker suite; the Worker source remains separate from the Netlify polling API and does not serve poll data.
