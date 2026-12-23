# Cloudflare setup (one time)

Do this before merging `scholarship-essays` into `main`. `functions/functions/` keeps visitors from downloading the files in `functions/`. Never put secrets or applicant data in this repository.

## 1. Create storage (dashboard, Storage & databases)
- D1: two databases, `plp-essays` and `plp-essays-test`.
- KV: two namespaces, `plp-files` and `plp-files-test`.

Tables are created automatically.

## 2. Create the spam check
Turnstile, Add widget, mode "Managed". Hostnames: `porchlightproject.com` and your `<project>.pages.dev`
(this also covers preview addresses). Keep the site key and secret key.

## 3. Configure the Pages project (Settings)
Set these for **Production**, then again for **Preview** using the `-test` storage.

Bindings:
- D1 database, variable name `DB`
- KV namespace, variable name `FILES`

Variables and secrets:
- `SESSION_SECRET` (secret): 40+ random characters, different for each environment. Never change it
  afterwards, or all passwords stop working.
- `ADMIN_EMAILS`: the admin email addresses, comma separated
- `ADMIN_INITIAL_PASSWORD` (secret): the starting password
- `TURNSTILE_SITE_KEY`: from step 2
- `TURNSTILE_SECRET` (secret): from step 2

Redeploy after saving so the settings take effect.

## 4. First login
Each admin opens `/admin/` right away and replaces the starting password. Then enter the deadline,
word limit and judging criteria. The form stays closed until a deadline is set.

## Reviewers
Admins add reviewers on `/admin/`; no Cloudflare change is needed. A reviewer who forgets their password
is added again to get a new temporary one.

## Forgotten password (admins)
In the D1 console run `DELETE FROM admins WHERE email = 'the@address';`
and log in with the starting password again.

## Things to know
- D1 keeps a short history (Time Travel), so deleted rows can be recovered for a few days.
- Uploaded documents can carry the author's name in their file properties. Graders should not open properties.
