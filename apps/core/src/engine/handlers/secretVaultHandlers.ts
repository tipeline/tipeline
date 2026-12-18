import IPCMessage from '@engine/IPCMessage';
import type { ITransport } from '@engine/ITransport';
import { SecretRefSchema } from '@tipeline/schemas';
import { VaultStore } from '@/secrets/VaultStore';
import { browse, readerFor, testRead } from '@/secrets/SecretResolver';

/**
 * Settings → Secret vaults, and the vault fields of the variable form. Nothing here sends a
 * secret's value or a saved credential back: lists leave credentials out, Test read says only
 * what the value is like.
 */
export const registerSecretVaultHandlers = (transport: ITransport) => {
  const handle = (channel: string, run: (payload: any) => Promise<unknown>) => {
    const answer = `on${channel[0].toUpperCase()}${channel.slice(1)}`;
    transport.on(channel, async (message: any, client: any) => {
      if (!client) return;
      try {
        const result = await run(message.payload ?? {});
        transport.emit(client, answer, IPCMessage.success(result, message.correlationId));
      } catch (error: any) {
        transport.emit(client, answer, IPCMessage.failure(readable(error), message.correlationId));
      }
    });
  };

  handle('secretVaultList', () => VaultStore.list());

  handle('secretVaultSave', (payload) => VaultStore.save(payload));

  handle('secretVaultRemove', async (payload) => {
    await VaultStore.remove(String(payload.id ?? ''));
    return null;
  });

  // A saved vault ({ id }), or the dialog's fields before saving (empty credentials keep the saved ones).
  handle('secretVaultTest', async (payload) => {
    const vault =
      payload.kind === undefined && payload.id
        ? await VaultStore.getById(String(payload.id))
        : await VaultStore.prepare(payload);
    if (!vault) throw new Error('That secret vault no longer exists');
    return await readerFor(vault).check();
  });

  handle('secretVaultTestRead', (payload) => testRead(SecretRefSchema.parse(payload)));

  handle('secretVaultBrowse', async (payload) => ({
    entries: await browse(String(payload.vault ?? ''), String(payload.path ?? '')),
  }));
};

// A form mistake reads as its first problem, not as a JSON dump of every issue.
function readable(error: any): string {
  const issues = error?.issues ?? error?.errors;
  if (Array.isArray(issues) && issues.length && issues[0]?.message)
    return String(issues[0].message);
  return error?.message ?? String(error);
}
