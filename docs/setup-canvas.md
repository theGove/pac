# Setting up the connector with Canvas

## 1. Run the connector

See [deploy/container](https://github.com/theGove/pac/tree/main/deploy/container): copy `connector.example.json` to `connector.json` and `.env.example` to
`.env`, fill them in, then:

```
docker build -f deploy/container/Dockerfile -t pacport .
cd deploy/container && docker compose up -d connector
```

The connector creates its LTI signing key (RS256, 2048 bits) in its data volume on first start and publishes the
tool configuration at `https://<connector>/lti/config.json`.

## 2. Register a developer key

In Canvas: **Admin → Developer Keys → + Developer Key → LTI Key**, method **Enter URL**, and paste
`https://<connector>/lti/config.json`. Turn the key **On**. The configuration asks for privacy level *anonymous*
(Canvas sends no names or emails) and only the AGS line item and score scopes.

Then **Settings → Apps → + App → By Client ID** in the account or course, with the key's client ID. Note the
deployment ID (the app's gear menu → Deployment Id).

For a development Canvas you can do both steps with [register-canvas-tool.rb](https://github.com/theGove/pac/blob/main/deploy/canvas-e2e/register-canvas-tool.rb).

Canvas checks tool signatures with its own LTI keys. A development Canvas ships 512-bit example keys in
`config/dynamic_settings.yml`, which current JWT libraries (including `jose`) refuse; replace them with a 2048-bit key.

## 3. Finish the connector configuration

In `connector.json`, set the platform's `client_id` and `deployment_ids`, with Canvas's endpoints:

| Setting | Value |
| --- | --- |
| `issuer` | `https://canvas.instructure.com` (or your Canvas's `lti_iss`) |
| `auth_endpoint` | `https://<canvas>/api/lti/authorize_redirect` |
| `token_endpoint` | `https://<canvas>/login/oauth2/token` |
| `jwks_url` | `https://<canvas>/api/lti/security/jwks` |

Restart the connector.

## 4. Place a reading

In a course, **Modules → + (Add Item) → External Tool → PAC Course Readings**. The picker lists the operator's
catalog; choose a chapter and keep **Graded** ticked to get a gradebook column. Publish the module.

Students open the item, see their three code words, and continue to course mode in a new tab.

When an instructor first opens a reading in a new or copied course and the operator offers a newer edition of the
book, the connector asks once whether to move the course's readings of that book to it, and shows which would change. Scores reach the
gradebook after the next feed sync (`feed_interval_minutes`, or **Sync results now** on the instructor view).

## 5. Vendor assessments

Vendor results are checked against the steward's registry, so the connector needs the registry's address and the
steward's public key. Add to `connector.json`:

```json
"registry": { "url": "https://<operator>/registry/vendors", "steward_key": "<base64url Ed25519 public key>" }
```

Any mirror works as the `url`, because the list is checked against `steward_key`. The test deployment's build job
makes a test steward key and list in `out/registry/`; a real deployment pins the steward's published key instead.

Place an assessment the same way as a reading: the picker lists the operator's vendor assessments under
**Assessments**. Students take it in course mode, where the vendor's page runs in a sandboxed frame; the vendor never
learns who they are. The vendor-signed score reaches the gradebook after the next feed sync.

## 6. Retention

The connector holds education records: the code-to-student mapping, decrypted results and an audit log. Set
`"retention"` in `connector.json` to your records schedule, in days (`results_days`, `rotated_codes_days`,
`audit_days`). The connector deletes older entries after each sync. Without it, nothing is deleted. Pull final data
before the operator's `profile_expiry_days` (in its `operator.json`) runs out.
