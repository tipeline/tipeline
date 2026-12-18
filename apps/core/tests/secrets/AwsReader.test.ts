import { beforeEach, describe, expect, it, vi } from 'vitest';

const sent: any[] = [];
const clientConfigs: any[] = [];
let respond: (command: any) => any;

vi.mock('@aws-sdk/client-secrets-manager', () => {
  class SecretsManagerClient {
    constructor(config: any) {
      clientConfigs.push(config);
    }
    async send(command: any) {
      sent.push(command);
      return respond(command);
    }
  }
  class GetSecretValueCommand {
    kind = 'get';
    constructor(public input: any) {}
  }
  class ListSecretsCommand {
    kind = 'list';
    constructor(public input: any) {}
  }
  return { SecretsManagerClient, GetSecretValueCommand, ListSecretsCommand };
});

vi.mock('@aws-sdk/client-sts', () => {
  class STSClient {
    constructor(config: any) {
      clientConfigs.push(config);
    }
    async send(command: any) {
      sent.push(command);
      return respond(command);
    }
  }
  class GetCallerIdentityCommand {
    kind = 'whoami';
    constructor(public input: any) {}
  }
  return { STSClient, GetCallerIdentityCommand };
});

vi.mock('@aws-sdk/credential-providers', () => ({
  fromNodeProviderChain: (options: any) => ({ chain: options }),
}));

import { AwsReader } from '@/secrets/AwsReader';
import type { AwsVaultConfig } from '@/secrets/VaultStore';

const base: AwsVaultConfig = {
  id: 'a1',
  updatedAt: '2026-12-17T00:00:00Z',
  name: 'aws-prod',
  kind: 'aws',
  region: 'us-east-1',
  auth: { method: 'default' },
};

const awsError = (name: string, message = name) => Object.assign(new Error(message), { name });

beforeEach(() => {
  sent.length = 0;
  clientConfigs.length = 0;
});

describe('AwsReader', () => {
  it('reads a JSON secret as its keys, with a short version', async () => {
    respond = () => ({
      SecretString: '{"secret_key":"sk_live"}',
      VersionId: 'abcdef12-3456-7890',
      CreatedDate: new Date('2026-12-01T00:00:00Z'),
    });
    const read = await new AwsReader(base).read('prod/stripe');
    expect(sent[0].input).toEqual({ SecretId: 'prod/stripe' });
    expect(read).toEqual({
      data: { secret_key: 'sk_live' },
      version: 'abcdef12',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });
  });

  it('reads a plain-text secret as text', async () => {
    respond = () => ({ SecretString: 'just-a-token' });
    expect((await new AwsReader(base).read('token')).data).toBe('just-a-token');
  });

  it('uses the default chain, a named profile, or a saved key, and a custom endpoint', async () => {
    respond = () => ({ SecretString: 'x' });
    await new AwsReader(base).read('a');
    await new AwsReader({ ...base, auth: { method: 'default', profile: 'tipeline' } }).read('a');
    await new AwsReader({
      ...base,
      endpoint: 'http://localhost:4566',
      auth: { method: 'keys', accessKeyId: 'AKIA', secretAccessKey: 'shh' },
    }).read('a');

    expect(clientConfigs[0]).not.toHaveProperty('credentials');
    expect(clientConfigs[1].credentials).toEqual({ chain: { profile: 'tipeline' } });
    expect(clientConfigs[2]).toMatchObject({
      endpoint: 'http://localhost:4566',
      credentials: { accessKeyId: 'AKIA', secretAccessKey: 'shh' },
    });
  });

  it('refuses a saved-key vault with no secret key saved', async () => {
    await expect(
      new AwsReader({
        ...base,
        auth: { method: 'keys', accessKeyId: 'AKIA', secretAccessKey: null },
      }).read('a')
    ).rejects.toThrow('has no secret access key saved');
  });

  it.each([
    ['ResourceNotFoundException', 'aws-prod has no secret named prod/x'],
    ['AccessDeniedException', 'aws-prod refused to read prod/x: access denied'],
    ['CredentialsProviderError', 'aws-prod found no AWS credentials'],
    ['UnrecognizedClientException', "aws-prod didn't accept the AWS credentials"],
  ])('explains %s', async (name, message) => {
    respond = () => {
      throw awsError(name);
    };
    await expect(new AwsReader(base).read('prod/x')).rejects.toThrow(message);
  });

  it('lists secret names under a prefix', async () => {
    respond = () => ({ SecretList: [{ Name: 'prod/stripe' }, { Name: 'prod/db' }] });
    expect(await new AwsReader(base).list('prod/')).toEqual(['prod/db', 'prod/stripe']);
    expect(sent[0].input).toEqual({
      MaxResults: 100,
      Filters: [{ Key: 'name', Values: ['prod/'] }],
    });
  });

  it('tests the connection with who it signed in as', async () => {
    respond = () => ({
      Arn: 'arn:aws:sts::123456789012:assumed-role/tipeline-core',
      Account: '123456789012',
    });
    expect(await new AwsReader(base).check()).toEqual({
      identity: 'arn:aws:sts::123456789012:assumed-role/tipeline-core',
      details: ['region us-east-1', 'account 123456789012'],
    });
    expect(sent[0].kind).toBe('whoami');
  });
});
