import { describe, expect, it } from 'vitest';
import { runCli } from '../src/tools/app/cli.js';
import { EXIT } from '../src/tools/app/output.js';
import { APP_ID, SUB, deps, envelope, fakeFetch, on, sequence, type Call } from './helpers/fake-azure.js';

const SITE = { id: APP_ID, name: 'func-demo', location: 'japaneast', properties: { state: 'Running', serverFarmId: `/subscriptions/${SUB}/resourceGroups/rg-demo/providers/Microsoft.Web/serverfarms/plan-demo` } };
const RG_ID = `/subscriptions/${SUB}/resourceGroups/rg-demo`;
const RESOURCES = {
  value: [
    { id: APP_ID, name: 'func-demo', type: 'Microsoft.Web/sites' },
    { id: `${RG_ID}/providers/Microsoft.Storage/storageAccounts/stdemo`, name: 'stdemo', type: 'Microsoft.Storage/storageAccounts' },
  ],
};

function deletes(calls: Call[]): Call[] {
  return calls.filter(call => call.method === 'DELETE');
}

describe('app delete', () => {
  it('returns the plan with exit 5 and sends nothing without approval', async () => {
    const calls: Call[] = [];
    const result = await runCli(['app', 'delete', '--app', APP_ID], deps(fakeFetch([on('GET', `${APP_ID}?`, SITE)], calls)));
    expect(result.exitCode).toBe(EXIT.approval);
    expect(deletes(calls)).toHaveLength(0);
    expect(envelope(result.output).next.join(' ')).toMatch(/already approved.*--approve.*otherwise.*wait/i);
    const plan = envelope(result.output).data as { risk: string; steps: { method: string; url: string }[] };
    expect(plan.risk).toBe('R2');
    expect(plan.steps[0]).toMatchObject({ method: 'DELETE' });
    expect(plan.steps[0].url).toContain('deleteEmptyServerFarm=false');
  });

  it('deletes once after approval, deletes an empty plan on request, and confirms the app is gone', async () => {
    const calls: Call[] = [];
    const routes = [
      sequence('GET', `${APP_ID}?`, [{ status: 200, body: SITE }, { status: 404, body: { error: { code: 'ResourceNotFound', message: 'gone' } } }]),
      on('DELETE', `${APP_ID}?`, '', 200),
    ];
    const result = await runCli(['app', 'delete', '--app', APP_ID, '--delete-empty-plan', '--approve'], deps(fakeFetch(routes, calls)));
    expect(result.exitCode).toBe(EXIT.ok);
    expect(deletes(calls)).toHaveLength(1);
    expect(deletes(calls)[0].url).toContain('deleteEmptyServerFarm=true');
    expect(envelope(result.output).data).toMatchObject({ deleted: true });
  });

  it('refuses a slot and points to the slot delete path', async () => {
    const result = await runCli(['app', 'delete', '--app', APP_ID, '--slot', 'staging', '--approve'], deps(fakeFetch([])));
    expect(result.exitCode).toBe(EXIT.usage);
  });

  it('does not report a deletion it could not confirm', async () => {
    const routes = [
      sequence('GET', `${APP_ID}?`, [{ status: 200, body: SITE }, { status: 403, body: { error: { code: 'AuthorizationFailed', message: 'no' } } }]),
      on('DELETE', `${APP_ID}?`, '', 200),
    ];
    const result = await runCli(['app', 'delete', '--app', APP_ID, '--approve'], deps(fakeFetch(routes)));
    expect(result.exitCode).toBe(EXIT.ok);
    expect(envelope(result.output).data).toMatchObject({ deleted: false, verified: false });
  });
});

describe('group delete', () => {
  it('lists the resources that go with the group in the plan and sends nothing without approval', async () => {
    const calls: Call[] = [];
    const routes = [
      on('GET', `${RG_ID}?`, { id: RG_ID, name: 'rg-demo', location: 'japaneast' }),
      on('GET', `${RG_ID}/resources?`, RESOURCES),
    ];
    const result = await runCli(['group', 'delete', '--resource-group', 'rg-demo', '--subscription', SUB], deps(fakeFetch(routes, calls)));
    expect(result.exitCode).toBe(EXIT.approval);
    expect(deletes(calls)).toHaveLength(0);
    const plan = envelope(result.output).data as { risk: string; impact: string; changes: { name: string; type: string }[] };
    expect(plan.risk).toBe('R2');
    expect(plan.impact).toContain('2 resource(s)');
    expect(plan.changes.map(change => change.name)).toEqual(['func-demo', 'stdemo']);
  });

  it('lists resources from every page in the plan', async () => {
    const routes = [
      on('GET', `${RG_ID}?`, { id: RG_ID, name: 'rg-demo', location: 'japaneast' }),
      sequence('GET', `${RG_ID}/resources?`, [
        { status: 200, body: { value: RESOURCES.value, nextLink: `https://management.azure.com${RG_ID}/resources?api-version=2021-04-01&$skiptoken=2` } },
        { status: 200, body: { value: [{ id: `${RG_ID}/providers/Microsoft.Sql/servers/sqldemo`, name: 'sqldemo', type: 'Microsoft.Sql/servers' }] } },
      ]),
    ];
    const result = await runCli(['group', 'delete', '--resource-group', 'rg-demo', '--subscription', SUB], deps(fakeFetch(routes)));
    const plan = envelope(result.output).data as { impact: string; changes: { name: string }[] };
    expect(plan.impact).toContain('3 resource(s)');
    expect(plan.changes.map(change => change.name)).toEqual(['func-demo', 'stdemo', 'sqldemo']);
  });

  it('finds the subscription through Resource Graph, deletes once, and waits for the operation', async () => {
    const calls: Call[] = [];
    const routes = [
      on('POST', '/providers/Microsoft.ResourceGraph/resources', { data: [{ id: RG_ID, name: 'rg-demo', resourceGroup: 'rg-demo', subscriptionId: SUB }] }),
      on('GET', `${RG_ID}/resources?`, RESOURCES),
      on('DELETE', `${RG_ID}?`, '', 202, { location: 'https://management.azure.com/operationresults/1' }),
      sequence('GET', '/operationresults/1', [{ status: 202 }, { status: 200 }]),
      on('GET', `${RG_ID}?`, {}, 404),
    ];
    const result = await runCli(['group', 'delete', '--resource-group', 'rg-demo', '--approve'], deps(fakeFetch(routes, calls)));
    expect(result.exitCode).toBe(EXIT.ok);
    expect(deletes(calls)).toHaveLength(1);
    expect(envelope(result.output).data).toMatchObject({ deleted: true, resourceGroup: 'rg-demo', subscriptionId: SUB, verifiedAbsent: true });
    expect(envelope(result.output).summary).toContain('GET on the group returns 404 (verified)');
    expect(calls.at(-1)?.url).toContain(`${RG_ID}?`);
  });

  it('warns without retrying when a succeeded operation has not made the group absent', async () => {
    const calls: Call[] = [];
    const routes = [
      on('GET', `${RG_ID}?`, { id: RG_ID, name: 'rg-demo' }),
      on('GET', `${RG_ID}/resources?`, RESOURCES),
      on('DELETE', `${RG_ID}?`, '', 200),
    ];
    const result = await runCli(['group', 'delete', '--resource-group', 'rg-demo', '--subscription', SUB, '--approve'], deps(fakeFetch(routes, calls)));
    const out = envelope(result.output);
    expect(result.exitCode).toBe(EXIT.ok);
    expect(out.data).toMatchObject({ verifiedAbsent: false });
    expect(out.findings).toContainEqual(expect.objectContaining({ severity: 'warning', fix: expect.stringMatching(/do not resend.*check again shortly/i) }));
    expect(deletes(calls)).toHaveLength(1);
  });

  it('reports a group that does not exist as a usage error', async () => {
    const routes = [on('POST', '/providers/Microsoft.ResourceGraph/resources', { data: [] })];
    const result = await runCli(['group', 'delete', '--resource-group', 'rg-missing', '--approve'], deps(fakeFetch(routes)));
    expect(result.exitCode).toBe(EXIT.usage);
  });
});
