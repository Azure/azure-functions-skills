import type { AzureClient } from '../azure.js';
import { queryGraph } from '../target.js';

interface StorageConnection {
  setting: string;
  account: string;
  key: string;
}

export interface StorageKeyResult {
  setting: string;
  account: string;
  status: 'current' | 'stale-key' | 'account-not-found' | 'unreadable';
}

export function connectionStorageAccount(value: string): string | undefined {
  return /(?:^|;)\s*AccountName\s*=\s*([^;]+)/i.exec(value)?.[1].trim();
}

export function validStorageAccount(name: string | undefined): name is string {
  return name !== undefined && /^[a-z0-9]{3,24}$/.test(name);
}

export async function resolveStorageIds(client: AzureClient, names: readonly string[]): Promise<Map<string, string>> {
  const valid = [...new Set(names.filter(validStorageAccount))];
  if (!valid.length) return new Map();
  const rows = await queryGraph(client, `resources | where type =~ 'microsoft.storage/storageaccounts' and name in~ (${valid.map(name => `'${name}'`).join(', ')}) | project id, name`);
  return new Map(rows.map(({ name, id }) => [name.toLowerCase(), id]));
}

export function parseStorageConnections(settings: Record<string, string>): StorageConnection[] {
  return Object.entries(settings).flatMap(([setting, value]) => {
    const account = connectionStorageAccount(value);
    const key = /(?:^|;)\s*AccountKey\s*=\s*([^;]+)/i.exec(value)?.[1].trim();
    return account && key ? [{ setting, account, key }] : [];
  });
}

export async function checkStorageKeys(client: AzureClient, connections: readonly StorageConnection[]): Promise<StorageKeyResult[]> {
  const accounts = [...new Set(connections.map(connection => connection.account.toLowerCase()))];
  if (!accounts.length) return [];
  let ids = new Map<string, string>();
  let graphReadable = true;
  try {
    ids = await resolveStorageIds(client, accounts);
  } catch {
    graphReadable = false;
  }
  const keys = new Map(await Promise.all([...ids].map(async ([name, id]) => {
    try {
      const result = await client.arm<{ keys?: { keyName?: string; value?: string }[] }>(
        'POST', `${id}/listKeys`, '2023-05-01', { omitErrorDetails: true },
      );
      return [name, result.keys?.flatMap(({ keyName, value }) => (keyName === 'key1' || keyName === 'key2') && value ? [value] : [])] as const;
    } catch {
      return [name, undefined] as const;
    }
  })));
  return connections.map(({ setting, account, key }): StorageKeyResult => {
    const name = account.toLowerCase();
    const current = keys.get(name);
    const status = !graphReadable ? 'unreadable'
      : !ids.has(name) ? 'account-not-found'
        : !current?.length ? 'unreadable'
          : current.includes(key) ? 'current' : 'stale-key';
    return { setting, account, status };
  });
}
