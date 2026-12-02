import { intFlag, boolFlag, requireFlag, stringFlag } from '../args.js';
import { ARM_ENDPOINT, ARM_RESOURCE, AzureError } from '../azure.js';
import { EXIT, ToolError } from '../output.js';
import { queryGraph, validateScope, WEB_API_VERSION } from '../target.js';
import { appTarget, armList, isGone, isOutcomeUnknown, outcomeUnknown, requireApproval, tryRead, writeArm } from './common.js';
import type { CommandSpec, ToolContext } from './types.js';

const RESOURCES_API_VERSION = '2021-04-01';

interface GroupTarget {
  subscriptionId: string;
  name: string;
  id: string;
}

async function groupTarget(context: ToolContext, name: string, subscription: string | undefined): Promise<GroupTarget> {
  validateScope({ resourceGroup: name, subscription });
  if (subscription) {
    const id = `/subscriptions/${subscription}/resourceGroups/${name}`;
    try {
      const group = await context.client.arm<{ name: string }>('GET', id, RESOURCES_API_VERSION);
      return { subscriptionId: subscription, name: group.name, id };
    } catch (error) {
      if (error instanceof AzureError && error.httpStatus === 404) throw missingGroup(name);
      throw error;
    }
  }
  const rows = await queryGraph(context.client, `resourcecontainers | where type =~ 'microsoft.resources/subscriptions/resourcegroups' and name =~ '${name}' | project id, name, resourceGroup, subscriptionId`);
  if (!rows.length) throw missingGroup(name);
  if (rows.length > 1) {
    throw new ToolError(EXIT.usage, `Resource group "${name}" exists in ${rows.length} subscriptions. Pass --subscription.`, { data: rows.map(row => row.subscriptionId) });
  }
  return { subscriptionId: rows[0].subscriptionId, name: rows[0].name, id: `/subscriptions/${rows[0].subscriptionId}/resourceGroups/${rows[0].name}` };
}

function missingGroup(name: string): ToolError {
  return new ToolError(EXIT.usage, `No resource group named "${name}" was found in the subscriptions you can access.`, {
    next: ['Check the name, or pass --subscription with the subscription ID.'],
  });
}

export const deleteCommands: CommandSpec[] = [
  {
    name: 'app delete',
    usage: 'app delete --app <name|id> [--delete-empty-plan] [--approve]',
    description: 'Delete a Function App (R2). The App Service plan stays unless --delete-empty-plan is passed and no other app uses it.',
    details: [
      'Storage accounts, Application Insights, and other resources stay; delete them with `group delete` or `rest DELETE`.',
      'There is no undo: redeploy from the template and code to restore. For a deployment slot use `rest DELETE <slot id>`.',
    ],
    handler: async (args, context) => {
      const app = await appTarget(context.client, args);
      if (app.slot) {
        throw new ToolError(EXIT.usage, 'app delete removes a whole app, not a slot.', { next: [`To delete slot ${app.slot}, plan \`rest DELETE ${app.id}\` (R2) with the user.`] });
      }
      const deletePlan = boolFlag(args, 'delete-empty-plan');
      const step = { action: `delete ${app.name}`, method: 'DELETE', url: `${app.id}?deleteEmptyServerFarm=${deletePlan ? 'true' : 'false'}&api-version=${WEB_API_VERSION}` };
      const site = await context.client.arm<{ properties?: { serverFarmId?: string } }>('GET', app.id, WEB_API_VERSION);
      requireApproval(args, `app delete ${app.ref}${deletePlan ? ' --delete-empty-plan' : ''}`, {
        risk: 'R2',
        impact: `Delete Function App ${app.name} in ${app.resourceGroup}${deletePlan ? ', and its App Service plan if no other app uses it' : ''}. Its functions, settings, keys, and slots are lost; storage and Application Insights stay.`,
        steps: [step],
        rollback: 'None. Recreate the app from its template (`infra provision`) and redeploy (`deploy code`).',
        changes: [{ app: app.id, plan: site.properties?.serverFarmId, deletePlanIfEmpty: deletePlan }],
      });
      await writeArm(context, step, `app inspect ${app.ref}`);
      let gone: boolean | undefined;
      try {
        gone = await isGone(() => context.client.arm('GET', app.id, WEB_API_VERSION));
      } catch {
        gone = undefined;
      }
      if (gone) {
        return { summary: `${app.name} was deleted.`, data: { deleted: true, app: app.id }, next: ['Delete the rest of the resource group with `group delete` if nothing else in it is needed.'] };
      }
      return {
        summary: `${app.name}: the delete request succeeded, but ${gone === false ? 'the app still reads back' : 'the result could not be read back'}.`,
        data: { deleted: false, verified: false, app: app.id },
        next: ['Wait a minute and run `app inspect` (not found means deleted); do not resend the delete.'],
      };
    },
  },
  {
    name: 'group delete',
    usage: 'group delete --resource-group <name> [--subscription <id>] [--approve] [--wait 1200]',
    description: 'Delete a resource group and every resource in it (R2). The plan lists each resource first.',
    details: ['Waits up to --wait seconds (default 1200) for Azure to finish; a group deletion keeps running in Azure after the wait ends.'],
    handler: async (args, context) => {
      const name = requireFlag(args, 'resource-group', 'Pass the resource group name, for example --resource-group rg-demo.');
      const waitSeconds = intFlag(args, 'wait', 1200, 3600);
      const group = await groupTarget(context, name, stringFlag(args, 'subscription'));
      const resources = await armList<{ id: string; name: string; type: string }>(context.client, `${group.id}/resources`, RESOURCES_API_VERSION);
      const step = { action: `delete resource group ${group.name}`, method: 'DELETE', url: `${group.id}?api-version=${RESOURCES_API_VERSION}` };
      requireApproval(args, `group delete --resource-group ${group.name} --subscription ${group.subscriptionId}`, {
        risk: 'R2',
        impact: `Delete resource group ${group.name} and its ${resources.length} resource(s). Data in storage accounts, databases, and Key Vaults is lost (Key Vaults may stay soft-deleted).`,
        steps: [step],
        rollback: 'None. Recreate the resources from their templates; lost data cannot be restored.',
        changes: resources.map(resource => ({ name: resource.name, type: resource.type })),
      });
      let accepted;
      try {
        accepted = await context.client.send('DELETE', `${ARM_ENDPOINT}${step.url}`, ARM_RESOURCE);
      } catch (error) {
        if (isOutcomeUnknown(error)) throw outcomeUnknown(error as AzureError, step.action, `group delete --resource-group ${group.name} --subscription ${group.subscriptionId}`);
        throw error;
      }
      const result = await context.client.poll(accepted, ARM_RESOURCE, waitSeconds * 1000);
      const data = { deleted: result.done && result.status === 'Succeeded', resourceGroup: group.name, subscriptionId: group.subscriptionId, resources: resources.length };
      if (data.deleted) {
        const verifiedAbsent = (await tryRead(() => isGone(() => context.client.arm('GET', group.id, RESOURCES_API_VERSION)))) === true;
        if (verifiedAbsent) {
          return { summary: `Resource group ${group.name} and its ${resources.length} resource(s) were deleted; a GET on the group returns 404 (verified).`, data: { ...data, verifiedAbsent } };
        }
        return {
          summary: `Azure reported deletion of ${group.name} succeeded, but its absence was not verified.`,
          data: { ...data, verifiedAbsent },
          findings: [{ severity: 'warning', code: 'GroupAbsenceUnverified', message: 'The verification GET did not return 404.', fix: 'Do not resend. Check again shortly with `rest GET` on the group.' }],
        };
      }
      if (!result.done) {
        return {
          summary: `Deletion of ${group.name} was accepted and is still running after ${waitSeconds}s.`,
          data: { ...data, verifiedAbsent: false },
          findings: [{ severity: 'info', code: 'DeleteInProgress', message: 'Azure keeps deleting the group in the background.', fix: 'Do not resend. Check later with `rest GET` on the group; 404 means it is gone.' }],
        };
      }
      throw new ToolError(EXIT.azure, `Deletion of ${group.name} finished with status ${result.status}.`, { data: result.body, next: ['Read the error; a lock or a dependent resource in another group can block deletion.'] });
    },
  },
];
