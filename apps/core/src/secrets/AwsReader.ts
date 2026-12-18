import type { AwsVaultConfig } from './VaultStore';
import {
  VAULT_TIMEOUT_MS,
  VaultError,
  type SecretRead,
  type VaultCheck,
  type VaultReader,
} from './VaultReader';

// The AWS SDK is large: loaded the first time an AWS vault is used, not when Core starts.
const loadSecretsManager = () => import('@aws-sdk/client-secrets-manager');
const loadSts = () => import('@aws-sdk/client-sts');
const loadProviders = () => import('@aws-sdk/credential-providers');

/**
 * AWS Secrets Manager. Signs in with the SDK's own chain (environment, shared profile, SSO,
 * container or instance role), optionally a named profile, or an access key saved here.
 * `endpoint` points it at something else that speaks the API, such as LocalStack.
 */
export class AwsReader implements VaultReader {
  constructor(private readonly vault: AwsVaultConfig) {}

  private async clientConfig() {
    const auth = this.vault.auth;
    let credentials: any;
    if (auth.method === 'keys') {
      if (!auth.secretAccessKey)
        throw new VaultError(`${this.vault.name} has no secret access key saved`, 'sign_in');
      credentials = { accessKeyId: auth.accessKeyId, secretAccessKey: auth.secretAccessKey };
    } else if (auth.profile) {
      const { fromNodeProviderChain } = await loadProviders();
      credentials = fromNodeProviderChain({ profile: auth.profile });
    }
    return {
      region: this.vault.region,
      ...(this.vault.endpoint ? { endpoint: this.vault.endpoint } : {}),
      ...(credentials ? { credentials } : {}),
      maxAttempts: 2,
    };
  }

  private async send(command: any, path: string, client?: any): Promise<any> {
    const target = client ?? (await this.secretsClient());
    try {
      return await target.send(command, {
        abortSignal: AbortSignal.timeout(VAULT_TIMEOUT_MS) as any,
      });
    } catch (error) {
      throw this.explain(error, path);
    }
  }

  private async secretsClient() {
    const { SecretsManagerClient } = await loadSecretsManager();
    return new SecretsManagerClient(await this.clientConfig());
  }

  async read(path: string): Promise<SecretRead> {
    const secretId = path.trim();
    if (!secretId) throw new VaultError('Give the name or ARN of a secret', 'invalid');
    const { GetSecretValueCommand } = await loadSecretsManager();
    const answer = await this.send(new GetSecretValueCommand({ SecretId: secretId }), secretId);
    let data: unknown;
    if (typeof answer.SecretString === 'string') {
      data = answer.SecretString;
      try {
        const parsed = JSON.parse(answer.SecretString);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed;
      } catch {
        // Plain text: the secret is the text itself.
      }
    } else if (answer.SecretBinary) {
      data = Buffer.from(answer.SecretBinary).toString('base64');
    } else {
      data = null;
    }
    return {
      data,
      version: answer.VersionId ? String(answer.VersionId).slice(0, 8) : undefined,
      updatedAt: answer.CreatedDate ? new Date(answer.CreatedDate).toISOString() : undefined,
    };
  }

  async list(prefix: string): Promise<string[]> {
    const { ListSecretsCommand } = await loadSecretsManager();
    const name = prefix.trim();
    const answer = await this.send(
      new ListSecretsCommand({
        MaxResults: 100,
        ...(name ? { Filters: [{ Key: 'name', Values: [name] }] } : {}),
      }),
      name || '/'
    );
    return (answer.SecretList ?? []).map((secret: any) => String(secret.Name)).sort();
  }

  async check(): Promise<VaultCheck> {
    const { STSClient, GetCallerIdentityCommand } = await loadSts();
    const sts = new STSClient(await this.clientConfig());
    const answer = await this.send(new GetCallerIdentityCommand({}), 'sts:GetCallerIdentity', sts);
    const details = [`region ${this.vault.region}`];
    if (answer.Account) details.push(`account ${answer.Account}`);
    if (this.vault.endpoint) details.push(`endpoint ${this.vault.endpoint}`);
    return { identity: String(answer.Arn ?? 'signed in'), details };
  }

  private explain(error: any, path: string): VaultError {
    const name = this.vault.name;
    const kind = String(error?.name ?? '');
    const said = String(error?.message ?? error);
    if (kind === 'ResourceNotFoundException')
      return new VaultError(`${name} has no secret named ${path}`, 'not_found');
    if (kind === 'AccessDeniedException' || kind === 'AccessDenied') {
      return new VaultError(
        `${name} refused to read ${path}: access denied. The IAM identity needs secretsmanager:GetSecretValue on it (AWS said: ${said})`,
        'denied'
      );
    }
    if (kind === 'CredentialsProviderError' || /Could not load credentials/i.test(said)) {
      return new VaultError(
        `${name} found no AWS credentials. Sign in with the AWS CLI, choose a profile, or save an access key (AWS said: ${said})`,
        'sign_in'
      );
    }
    if (
      [
        'UnrecognizedClientException',
        'InvalidSignatureException',
        'InvalidClientTokenId',
        'ExpiredTokenException',
        'ExpiredToken',
      ].includes(kind)
    ) {
      return new VaultError(
        `${name} didn't accept the AWS credentials (AWS said: ${said})`,
        'sign_in'
      );
    }
    if (kind === 'DecryptionFailure') {
      return new VaultError(
        `${name} can't decrypt ${path}: the IAM identity needs kms:Decrypt on its key`,
        'denied'
      );
    }
    if (
      kind === 'TimeoutError' ||
      kind === 'AbortError' ||
      /ECONNREFUSED|ENOTFOUND|getaddrinfo/i.test(said)
    ) {
      return new VaultError(`Can't reach ${name} (${said})`, 'unreachable');
    }
    return new VaultError(`${name} couldn't answer for ${path} (AWS said: ${said})`, 'other');
  }
}
