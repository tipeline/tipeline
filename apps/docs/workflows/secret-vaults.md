# Secret Vaults

A workflow variable can take its value from **HashiCorp Vault** (or OpenBao) or **AWS Secrets
Manager** instead of from Tipeline. The workflow keeps only a reference, such as
`vault-prod · secret/billing/db#password`. Core reads the value when a run starts, uses it for
that run, and never saves it.

Use a vault when:

- **A team shares credentials.** Nobody copies passwords into their own Tipeline. Access is
  given and taken away in the vault.
- **Secrets are rotated.** AWS can rotate a database password on a schedule; the next run reads
  the new one, with nothing to edit in Tipeline.
- **You need an audit trail.** The vault's audit log (or AWS CloudTrail) records each read,
  under the identity Core signed in with.
- **Workflows move between machines.** Exports, backups and hub items hold the reference, not
  the value, so the same workflow runs on any Tipeline that has a vault with the same name.
- **Core runs on a server.** On EC2, ECS or Kubernetes, Core can sign in with the machine's own
  role, so no credential is stored anywhere.

## Add a vault

In the Desktop, open **Settings → Secret vaults → Add vault**.

| Field | HashiCorp Vault | AWS Secrets Manager |
|-------|-----------------|---------------------|
| **Name** | What workflows write, e.g. `vault-prod`. Use the same name on every machine. | Same, e.g. `aws-prod` |
| **Where** | **Address** (`https://vault.example.com:8200`), optional **Namespace**, the **KV mount** (`secret` on a dev server) and its **version** (1 or 2) | **Region**, and an **Endpoint** only for testing (LocalStack) |
| **Sign in with** | **AppRole** (role ID + secret ID; recommended for servers) or a **Token** | **Default AWS credentials** (environment, a profile, SSO, container or instance role) or an **Access key** |

**Test connection** signs in and shows who Core is, for example `role tipeline-core` with its
policies, or the AWS role's ARN. When you edit a vault, a credential field left empty keeps the
saved one.

The vault's sign-in details are stored encrypted, like [other credentials](/workflows/variables#where-secret-values-are-kept),
and never sent back to the Desktop. With AWS default credentials nothing is stored at all.

On a [Tipeline Server](/server), only admins can add, change, remove or test vaults. Editors can
pick a vault in the variable form and use **Test read**.

## Use it in a workflow

In the workflow builder, open a variable and set **Value comes from** to **Vault**:

- **Vault**: one of the vaults in Settings.
- **Path**: the secret. For Vault, as the CLI shows it (`secret/billing/db`); the mount at the
  start is optional, so `billing/db` works too. For AWS, the secret's name or ARN
  (`prod/billing/db`). **Browse** lists what's there.
- **Key** (optional): one key of the secret, such as `password`. Leave it empty to get the whole
  secret as an object (`{{ db.user }}`, `{{ db.password }}`). An AWS secret that is plain
  text, not JSON, has no keys: leave Key empty.
- **Test read** reads the secret now and says what it found, such as "Read 24 characters ·
  version 7", and the names of its keys. It never shows the value.

In YAML:

```yaml
pipeline:
  variables:
    - name: dbPassword
      type: string
      valueFromSecret:
        vault: vault-prod
        path: secret/billing/db
        key: password
    - name: stripe
      type: object
      valueFromSecret:
        vault: aws-prod
        path: prod/stripe       # the whole JSON secret
```

A variable read from a vault is always secret, whether or not it says `secret: true`, and it
isn't a run input: run forms, apps and the Assistant don't ask for it.

## What happens in a run

- **Each secret is read once per run.** Two variables that use two keys of the same secret
  make one call. Nothing is kept between runs, so a rotated secret is picked up by the next run.
- **The value is hidden everywhere** a secret variable is: run history, the debugger, logs,
  errors, the Assistant and MCP all see `[REDACTED]`.
- **It is never saved**, not even encrypted. A run that waits for an
  [approval](/workflows/approvals) and resumes reads the vault again.
- **If the vault says no, the run stops before its first step**, with the variable and the
  reason, for example:
  `Variable "dbPassword": vault-prod refused to read secret/billing/db: permission denied`.
  Other messages say the vault can't be reached, the secret or key doesn't exist (listing the
  keys it has), or the sign-in was refused.
- A workflow with [caching](/workflows/caching) counts a vault variable by its reference, not its
  value: rotating the secret doesn't empty the cache before its time.

### What it can't protect

A vault keeps secrets out of Tipeline's files and database. It doesn't stop a workflow that
**sends a value somewhere**: a script, an email or an HTTP request that includes it. Run history
hides the value, but the step still gets the real one. Someone with full control of the machine
Core runs on can also read a value while a run is using it. Limit what each vault identity can
read with the vault's own policies: that is the real boundary.

## Try it for free

You don't need a paid account to try either kind.

### HashiCorp Vault on your computer

Vault is free to run yourself. With Docker:

```bash
docker run -d --name vault-dev -p 8200:8200 \
  -e VAULT_DEV_ROOT_TOKEN_ID=dev-root hashicorp/vault:1.18

alias v='docker exec -e VAULT_ADDR=http://127.0.0.1:8200 -e VAULT_TOKEN=dev-root vault-dev vault'
v kv put secret/billing/db user=billing_ro password=example-password
```

(Or `brew install vault` and `vault server -dev -dev-root-token-id=dev-root`.)

In Tipeline, add a vault named `vault-dev`: address `http://127.0.0.1:8200`, mount `secret`,
version 2, sign in with **Token** `dev-root`. Then a variable with path `secret/billing/db` and key
`password` reads `example-password`.

To try AppRole and a refused read, give Core a role that can read only `billing`:

```bash
echo 'path "secret/data/billing/*" { capabilities = ["read"] }
path "secret/metadata/billing/*" { capabilities = ["list", "read"] }' \
  | docker exec -i -e VAULT_ADDR=http://127.0.0.1:8200 -e VAULT_TOKEN=dev-root vault-dev \
    vault policy write billing-read -
v auth enable approle
v write auth/approle/role/tipeline-core token_policies=billing-read token_ttl=1h
v read -field=role_id auth/approle/role/tipeline-core/role-id
v write -f -field=secret_id auth/approle/role/tipeline-core/secret-id
v kv put secret/ops/token value=not-for-billing
```

Edit the vault to sign in with **AppRole** using the two IDs. `secret/billing/db` still reads;
`secret/ops/token` fails with "permission denied".

A dev server keeps everything in memory: stopping the container erases it.

### AWS Secrets Manager

- **In AWS:** there's no always-free tier, but it costs very little to try: about $0.40 per
  secret per month (prorated) plus $0.05 per 10,000 reads, and new secrets get a 30-day free
  trial. Create a secret in the console, sign in on your computer with the AWS CLI
  (`aws configure` or `aws sso login`), then add a vault with **Default AWS credentials** and the
  profile you used. The identity needs `secretsmanager:GetSecretValue` on the secret, and
  `secretsmanager:ListSecrets` for **Browse**.
- **On your computer, with LocalStack:** LocalStack emulates the AWS API locally. Start it, add a
  secret with `aws --endpoint-url http://localhost:4566 secretsmanager create-secret --name
  prod/stripe --secret-string '{"secret_key":"sk_test_123"}'`, then add a vault with region
  `us-east-1`, **Endpoint** `http://localhost:4566` and **Access key** `test` / `test`.
  `localstack/localstack:4.4` runs without an account; later versions may ask you to sign up
  for a free one first.
