# Google Drive file storage

Pulse Grow can keep copies of finished content in each organization's own Google Drive.

> **Validation status.** The integration is tested against a synthetic Google Drive only. It has **not** been run
> against the real Google Drive or Google OAuth services, and no credentials are configured in the repository.

## What it is, and is not

- MongoDB stays the source of truth for content, approval state, objective associations, revisions and storage
  references. Files stay in Pulse Grow's own storage (`STORAGE_PROVIDER=local` or `s3`). Drive receives **copies**.
- Uploading never approves content or an objective, completes a review, authorizes a campaign, publishes, launches
  or spends. The upload code only reads approvals.
- A Drive failure never fails content generation or an approval. The file stays available in Pulse Grow.
- Pulse Grow never deletes local files because of Drive, and removes a Drive file only on an explicit, confirmed
  request (it moves to the Drive trash).
- It is separate from Google Ads: its own variables, consent screen, permission and tokens. Connecting one does not
  connect the other.

## Setup (server administrator)

1. In [Google Cloud Console](https://console.cloud.google.com/), create or choose a project.
2. **APIs & Services → Library**: enable the **Google Drive API**.
3. **APIs & Services → OAuth consent screen** (Google Auth Platform): set the app name and support address, and add the
   scope `https://www.googleapis.com/auth/drive.file`. While the app is in *Testing*, add each person who will connect
   as a test user. Google expires refresh tokens of testing apps after 7 days, so publish the app for lasting access.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID**, type **Web application**. Add the
   authorized redirect URI. It goes through the **web** origin, which proxies `/api`:
   - local: `http://localhost:3000/api/v1/drive/callback`
   - deployed: `https://<your web domain>/api/v1/drive/callback`

   `/api/v1/integrations/google-drive/callback` also works: the API answers there when `GOOGLE_DRIVE_REDIRECT_URI` names it.
5. Put the values in the server's `.env` (never in a `NEXT_PUBLIC_` variable or in the repository):

   ```dotenv
   GOOGLE_DRIVE_ENABLED=true
   GOOGLE_DRIVE_CLIENT_ID=
   GOOGLE_DRIVE_CLIENT_SECRET=
   GOOGLE_DRIVE_REDIRECT_URI=
   TOKEN_ENCRYPTION_KEY=
   ```

   With `GOOGLE_DRIVE_ENABLED=true` all four other values are required and the server refuses to start without them.
   `TOKEN_ENCRYPTION_KEY` is the same key that protects advertising tokens (see [OAUTH_SECURITY.md](OAUTH_SECURITY.md)).
6. Create the new database indexes (production runs with automatic indexing off): `npm run db:sync-indexes -w @mp/api`.
7. Restart the API **and the worker**. Uploads need Redis (`REDIS_URL`) and a running worker.

### Can the Google Ads OAuth client be reused?

Nothing is shared automatically. You may paste the same client ID and secret into the `GOOGLE_DRIVE_*` variables
(add the Drive redirect URI and API to that client), and consent and tokens stay separate. A **separate client is
recommended**: revoking a token at Google ends every grant of that Google account to the client. When the two share a
client and a Google Ads connection exists, disconnecting Drive deletes the stored Drive tokens but deliberately does
not revoke them at Google.

## Permission

Only `https://www.googleapis.com/auth/drive.file` is requested: see and manage the files and folders this app creates
(or is explicitly given). No access to other Drive files, Gmail, Calendar or Contacts. The connected account's name and
email come from Drive's `about` endpoint, so no profile scopes are needed.

**Limitation.** With `drive.file`, Pulse Grow cannot browse a person's existing folders. The folder list shows folders
it created or can access. To keep files somewhere else, create the folder from Pulse Grow and then move it anywhere in
Drive: access follows the folder. Picking an arbitrary existing folder would need either the Google Picker (a browser
access token) or the much broader `drive` scope; neither is used.

## Using it

**Integrations → Google Drive** (`/workspace/integrations/google-drive`):

1. **Connect Google Drive** (needs `integrations:manage`).
2. **Create "Pulse Grow" folder**, or choose a listed folder. Nothing is uploaded until a folder is selected.
3. Set preferences. Defaults are all on.

| Preference | Effect |
| --- | --- |
| Upload finished content automatically | Queue files when work is approved. Off: use **Send to Drive** on the record. |
| Include working files | Article Markdown and video scripts. |
| Include generated images | Article and post images. Ad creative media is always included. |
| Group blog folders by year | `Blogs/<year>/<title>`. |

Status appears on content items, video projects and objectives, and in the activity list. Connecting does not upload
earlier work; use **Send to Drive** for it.

## Which files are uploaded

Work is eligible only while it is approved **now**: for content and video objectives, the objective's approval of the
artifact; for campaigns, both the campaign and the budget approval of the current plan; for work made directly in
Content Studio or Video Production, its studio approval. Objectives on workflows older than the approval requirements
are skipped.

| Work | Folder below the root | Files |
| --- | --- | --- |
| Blog | `Blogs/<year>/<title>/` | `article.html`, `article.docx`, `article.pdf`, `article.md`, `images/` |
| Remotion video | `Videos/Remotion/<title>/` | `final-video.mp4`, `thumbnail.<ext>`, `script.txt` |
| UGC video | `Videos/UGC/<title>/` | `final-video.mp4`, `thumbnail.<ext>` |
| LinkedIn post | `Social Media/LinkedIn/<title>/` | `post-copy.txt`, `carousel.pdf`, `images/` |
| Other social content | `Social Media/<platform>/<title>/` | `post-copy.txt`, `images/` |
| Meta campaign | `Advertising/Meta/<campaign>/` | approved linked images and videos, `ad-copy.csv` |
| Google Ads campaign | `Advertising/Google Ads/<campaign>/` | approved linked content media, `ads.csv` |

Notes:

- Folders are created only when a file needs them. Two records with the same title get separate folders.
- Names are cleaned of path separators, reserved and control characters and shortened.
- The Word and PDF articles carry text, headings and lists; links and inline formatting are in the HTML. No PDF is made
  for text outside the Windows-1252 character set (for example Hindi or Chinese), rather than one with missing words.
- A thumbnail is uploaded only when one was chosen in the publishing step.
- The carousel PDF needs page rendering (`VIDEO_RENDER_ENABLED=true` and `apps/video`) on the machine that runs the
  worker.
- There is no brand asset library in Pulse Grow, so nothing is placed in a `Brand Assets` folder.
- Raw footage, frames, intermediate renders, failed renders and unapproved drafts are never uploaded.

## Upload lifecycle

```
approval ──► plan (read only) ──► DriveUpload record (PENDING) ──► queue "drive-uploads"
worker: claim ─► plan again ─► checksum ─► folders ─► look up by key ─► resumable upload ─► UPLOADED
```

| Status | Meaning |
| --- | --- |
| Pending | Waiting to run, or waiting to try again. |
| Uploading | A worker holds it; progress is recorded between 8 MB pieces. |
| Uploaded | In Drive, with checksum, size, file ID and open link. |
| Failed | Automatic attempts are used up. **Retry** starts over. |
| Retry required | A person has to act first (reconnect, free space, restore a folder…), then **Retry**. |
| Cancelled | Cancelled, replaced by a newer version, disconnected or removed from Drive. |

- **Idempotency.** A record's key is organization + Google account + record + file + revision, unique in the database
  and stored on the Drive file. A repeated job finds the file instead of uploading it again.
- **Revisions.** Changed content that is approved again is uploaded as a new file (`article (v2).html`); earlier files
  stay. Unfinished uploads of an older revision are cancelled. The worker re-checks eligibility before sending.
- **Retries.** Up to 6 attempts with exponential backoff for network and server errors. Rate limits wait (honouring
  `Retry-After`) without using attempts.
- **Large files** are read in 8 MB ranges from storage and sent with Drive's resumable protocol; an interrupted upload
  resumes its session, which is stored encrypted.
- **Recovery.** Every 5 minutes the worker re-queues interrupted uploads and pending records without a job, and plans
  work approved in the last 24 hours (and after the connection) that was missed. A claim expires after 6 minutes.
- **Cancel** stops a waiting upload at once, and a running one between two pieces.

## Architecture

```
Content Library / Video projects / Campaign plans   (records and approvals, unchanged)
        │ read only
   DrivePlanner ──► DriveUploadService ──► AssetDestination (contract)
        │                  │                      └─ GoogleDriveClient (Drive API v3)
   ObjectStorage      DriveConnection, DriveFolder, DriveUpload (MongoDB)
 (local or S3 source) integration credential vault (encrypted tokens)
```

Code: `apps/api/src/modules/drive/`. `AssetDestination` (`destination.ts`) is the provider-independent contract:
account, create folder, file metadata, list, upload, replace, delete, open URL. Connect, status and disconnect are in
`connection.service.ts`.

API (`/api/v1/drive`): `status`, `connect`, `callback`, `connection`, `folders`, `root`, `preferences`, `uploads`,
`uploads/:id/{retry,cancel,check}`, `uploads/:id/file`, `sync`.

## Security

- Each organization has its own connection; every query, token read and upload is scoped by organization.
- Tokens are encrypted with AES-256-GCM, bound to organization and connection, and never returned or logged. The client
  secret stays on the server.
- OAuth uses single-use state (stored hashed), a browser-binding cookie and PKCE; at the callback the session and
  `integrations:manage` are checked again.
- Reading needs `integrations:read` and the read permission of the record; changes need `integrations:manage`.
- Folders created for one organization cannot be selected by another, even with the same Google account.
- Job payloads hold identifiers only.

## Local development

1. Configure `.env` as above with a test OAuth client and the local redirect URI.
2. Run Redis, then `npm run dev` and, in another terminal, `npm run dev:worker`.
3. Without Redis the settings screen works, but uploads stay pending with an explanation.

Tests need no credentials: `apps/api/test/drive.test.ts` and the workflow suites use `test/fakes/fake-drive.ts`.
`drive-queue-redis.test.ts` runs only when `TEST_REDIS_URL` is set.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| "Google Drive is not configured" | `GOOGLE_DRIVE_ENABLED=true` and all values set; API restarted. |
| `redirect_uri_mismatch` at Google | The URI in Google Cloud must equal `GOOGLE_DRIVE_REDIRECT_URI` exactly. |
| "Reconnect Google Drive" after a week | The OAuth app is still in Testing; publish it, then reconnect. |
| Uploads stay Pending | Redis reachable and worker running; both use the same `.env`. |
| "Out of storage space" | Free space in the Google account, then Retry. |
| "Destination folder was deleted" | Create or choose a folder; waiting uploads continue. |
| "Original file is no longer in storage" | With local storage, API and worker must share `STORAGE_LOCAL_DIR`. |
| Nothing is uploaded after approval | A folder is selected, automatic upload is on, and every required approval holds. Use **Send to Drive** to see the reason. |
| Carousel PDF missing | Page rendering enabled on the worker. |
