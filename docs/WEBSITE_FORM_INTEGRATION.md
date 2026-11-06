# Website form integration

Send enquiries from a client website to the platform. Create the form under
**Leads → Sources & monitoring → Add source → Website form**; the page shows the endpoint
and an embed example.

## Endpoint

```
POST {API_URL}/api/v1/public/forms/{formKey}/submissions
Content-Type: application/json
```

`formKey` is **publishable**: it identifies the form, not a secret, and it can only create
leads in the form's own organization. Never put API credentials in website code.
`GET {API_URL}/api/v1/public/forms/{formKey}` returns the form's public configuration
(name, custom fields, consent requirement and wording) for rendering.

## Body

| Field | Notes |
|---|---|
| `name` or `fullName`, `firstName`, `lastName` | at least one of name / email / phone / company is required |
| `email`, `phone`, `company`, `jobTitle`, `city`, `country`, `postalCode` | validated; phone in any common format (include the country code to match reliably) |
| `message` | up to 5000 characters |
| `landingPageUrl` (or `pageUrl`), `referrer` | send `location.href` and `document.referrer`; UTMs and click IDs are read from the URL |
| `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content`, `utm_id` (or nested `utm`) | override URL values when given |
| `gclid`, `gbraid`, `wbraid`, `fbclid`, `fbc`, `fbp`, `msclkid` | if stored by the site (e.g. from cookies) |
| `consent` | `true` / `false`, `"on"`, or `{ "marketing": true, "text": "…", "version": "…" }`; omitted = not recorded |
| `customFields` | object of the custom fields configured on the form (keys must match; types are validated) |
| `submissionId` | client-generated ID (8–64 chars, letters/digits/`-`/`_`) so a retried request does not create a second submission |
| `_hp` | honeypot: a hidden input real users leave empty |
| `_elapsedMs` | milliseconds between rendering and submitting |

Other top-level keys are ignored; in particular any organization ID is ignored.

## Responses

| Status | Meaning |
|---|---|
| `202 { "success": true, "data": { "received": true } }` | stored (also returned for submissions treated as spam) |
| `400` with `error.details[]` (`path`, `message`) | validation failed (e.g. `body.email`, `body.customFields.budget`, `body.consent` when consent is required) |
| `403` | the browser origin is not in the form's allowed websites |
| `404` | unknown or disabled form |
| `429` | rate limit (`LEAD_FORM_RATE_LIMIT_PER_MINUTE` per client IP per form, default 10) |

Errors never contain internal details. A stored submission that fails later processing is
retried automatically, so the visitor's enquiry is not lost.

## Browser security

- **CORS per form**: only the form's *allowed websites* (exact origins, e.g. `https://www.example.com`) receive CORS headers; others get 403. With no allowed websites, browser submissions are refused. Requests without an `Origin` header (server-to-server) are accepted.
- No cookies or credentials are used or accepted.
- **Spam hooks**: honeypot (`_hp`) and minimum fill time (1.5 s via `_elapsedMs`); further checks (CAPTCHA, IP reputation) can be added as hooks. Spam is acknowledged like a real submission and recorded without its content.

## Example

```html
<form id="enquiry">
  <input name="name" required>
  <input name="email" type="email" required>
  <input name="phone">
  <textarea name="message"></textarea>
  <label><input type="checkbox" name="consent"> I agree to be contacted about offers</label>
  <input name="_hp" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px" aria-hidden="true">
  <button>Send</button>
</form>
<script>
  const started = Date.now();
  document.getElementById('enquiry').addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.target));
    const res = await fetch('https://api.example.com/api/v1/public/forms/FORM_KEY/submissions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...data,
        consent: data.consent === 'on',
        landingPageUrl: location.href,
        referrer: document.referrer || undefined,
        submissionId: crypto.randomUUID(),
        _elapsedMs: Date.now() - started,
      }),
    });
    if (res.status === 202) { /* show thank-you */ }
    else if (res.status === 400) { const { error } = await res.json(); /* show error.details */ }
  });
</script>
```

Server-side (e.g. a CMS plugin): POST the same JSON from the server, without an `Origin`
header, and pass the visitor's landing page URL and referrer.

## What is stored

The lead (contact details, message, custom answers, consent with its wording and time, UTMs
and click IDs), a touchpoint for attribution, and the encrypted raw submission (removed
after `LEAD_RAW_PAYLOAD_RETENTION_DAYS`). Landing page and referrer are stored **without**
their query strings. See [LEAD_DATA_PRIVACY.md](LEAD_DATA_PRIVACY.md).

**Verification:** website submissions were verified end to end in a browser against a local
server (embed endpoint, CORS, validation, spam, deduplication, attribution).
