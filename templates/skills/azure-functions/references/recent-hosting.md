# App Service and Container Apps changes that affect Functions apps

These entries cover only how each change affects building or connecting an Azure Functions app. Confirm status and limits at the linked source before relying on an entry.

## Functions on Azure Container Apps V1 retirement

- **Status:** Retires on 2027-09-29 (last verified 2026-12)
- **What it is:** V1 uses a `Microsoft.Web` function app that proxies to a container app. After retirement, V1 apps stop serving requests and processing events.
- **Applies when:** An existing Functions app on Container Apps uses the V1 hosting model.
- **Do instead:** Migrate to V2, a native `Microsoft.App/containerApps` resource with `kind=functionapp`. Reuse the existing image. The standard migration does not require changes to function code. Test triggers on V2 before switching traffic.
- **Source:** https://learn.microsoft.com/azure/container-apps/migrate-functions, https://www.microsoft.com/releasecommunications/api/v2/azure/570800

## Azure Container Apps Express

- **Status:** GA since 2026-09 (last verified 2026-12)
- **What it is:** An HTTP-first container host that creates the app without a separate environment provisioning step. It scales to zero when idle.
- **Applies when:** Choosing a host for a containerized HTTP API or agent that does not need the Functions host or its event triggers.
- **Watch for:** Express does not support custom KEDA scalers, TCP ingress, or jobs. Use native Functions on Container Apps for Functions trigger-driven scaling. Fetch the Express CLI quickstart before writing deployment code.
- **Source:** https://learn.microsoft.com/azure/container-apps/express-overview, https://learn.microsoft.com/azure/container-apps/deploy-express-cli

## Scale rule overrides for Functions on Azure Container Apps

- **Status:** GA since 2026-06. Requires API version `2026-03-02-preview` or later (last verified 2026-12)
- **What it is:** Set `properties.template.scale.allowScalingRuleOverride` on a native container app with `kind=functionapp` to replace the Functions-generated KEDA rules with rules in `template.scale.rules`.
- **Applies when:** The generated rules do not support a trigger or do not scale the app as needed.
- **Watch for:** Custom rules replace all generated rules. To return to platform-managed scaling, set `allowScalingRuleOverride` to `false` and send `rules: []` in the same PATCH. Fetch the queue and HTTP rule sample before writing deployment code.
- **Source:** https://learn.microsoft.com/azure/container-apps/functions-scale-rule-override#enable-override-and-provide-custom-scale-rules

## TLS 1.0 and TLS 1.1 retirement on App Service

- **Status:** Retires on 2027-05-31 (last verified 2026-12)
- **What it is:** The App Service front end stops accepting TLS 1.0 and 1.1 on app and SCM (Kudu) endpoints. Existing minimum TLS settings do not prevent rejection.
- **Applies when:** An HTTP client or deployment tool connects to an App Service-hosted Functions app over TLS 1.0 or 1.1.
- **Do instead:** Move clients and deployment tools to TLS 1.2 or later. Set `minTlsVersion` and `scmMinTlsVersion` to `1.2` or later wherever they still allow an older version, including deployment slots.
- **Source:** https://learn.microsoft.com/azure/app-service/tls-minimum-version

## Python on Windows retirement

- **Status:** Retires on 2027-03-31 (last verified 2026-12)
- **What it is:** Python apps on Azure Functions or App Service on Windows stop running. Azure keeps the app configuration and content.
- **Applies when:** Moving an existing Python app that still runs on Windows.
- **Do instead:** Create a Linux function app on a supported plan such as Flex Consumption. Redeploy the code, migrate the settings, and test the triggers before switching over. For a Python web app, use App Service on Linux.
- **Source:** https://www.microsoft.com/releasecommunications/api/v2/azure/558027, https://learn.microsoft.com/azure/azure-functions/supported-languages

## Flexible workload profile in Azure Container Apps

- **Status:** Preview since 2025-11 (last verified 2026-12)
- **What it is:** A Container Apps workload profile with consumption metering, a single-tenant compute pool, dedicated networking, and planned maintenance windows.
- **Applies when:** Choosing a workload profile for a containerized app that needs compute isolation or a planned maintenance window.
- **Watch for:** Flexible apps do not scale to zero. The profile requires a subnet of at least `/25` and is available only in listed regions. Fetch the workload profile CLI sample before writing deployment code. Check the profile details before adapting the sample to Flexible.
- **Source:** https://learn.microsoft.com/azure/container-apps/workload-profiles-overview#flexible-profile-details-preview, https://learn.microsoft.com/azure/container-apps/workload-profiles-manage-cli

## Confidential compute in Azure Container Apps

- **Status:** GA, including Functions on Azure Container Apps (last verified 2026-12)
- **What it is:** DC-series dedicated workload profiles run containers on confidential virtual machines to protect data in use. The app must be assigned to the profile.
- **Applies when:** Hosting a containerized Functions app that requires hardware-backed protection for data in memory.
- **Watch for:** Confidential compute is a workload profile setting, not an app or revision toggle. Check DC-series availability in the target region. Fetch the DC4 deployment sample before writing deployment code.
- **Source:** https://learn.microsoft.com/azure/confidential-computing/overview-azure-products#serverless-containers, https://learn.microsoft.com/azure/container-apps/confidential-compute, https://github.com/Azure-Samples/confidential-computing/tree/main/azure-container-apps-sample/container-apps-acc

## App Service on Azure Stack Hub retirement

- **Status:** Retires on 2029-09-30. New installations are unsupported since 2026-09-30 (last verified 2026-12)
- **What it is:** App Service on Azure Stack Hub, which also hosts function apps, stops receiving support at retirement.
- **Applies when:** Choosing a target for an app still hosted on Azure Stack Hub.
- **Do instead:** Move function apps to a supported Azure Functions plan in public Azure. Move web apps to Azure App Service in public Azure. Check dependencies and validate the workloads before switching over.
- **Source:** https://learn.microsoft.com/azure-stack/operator/azure-stack-app-service-overview?view=azs-2604

## Recent enhancements

The model knows these features. Each line names what changed; fetch the link before ruling an option out.

- 2026-12 App Service-hosted Functions apps negotiate `X25519MLKEM768` with compatible inbound TLS 1.3 clients without configuration changes. Functions on Container Apps are excluded (GA, rolling out). https://learn.microsoft.com/azure/app-service/overview-tls#post-quantum-hybrid-key-exchange
- 2026-10 Container Apps environments should route logs through Azure Monitor diagnostic settings instead of the direct Log Analytics destination. Update queries to use tables without the `_CL` suffix (direct destination is legacy). https://learn.microsoft.com/azure/container-apps/migrate-logs-azure-monitor?tabs=azure-cli
- 2025-09 App Service Premium v4 adds faster CPUs and memory-optimized sizes but does not provide stable outbound IPs. App Service Premium is not Functions Elastic Premium (GA). https://learn.microsoft.com/azure/app-service/app-service-configure-premium-v4-tier
- 2025-08 Public multitenant App Service, Functions Consumption, and Functions Elastic Premium support inbound IPv6. Set `IPMode` to advertise an AAAA record for the default hostname (GA). https://learn.microsoft.com/azure/app-service/overview-inbound-outbound-ips#inbound-ipv6-support
- 2025-06 Container Apps can mount NFS Azure Files shares as `NfsAzureFile` volumes. Use a custom virtual network (GA). https://learn.microsoft.com/azure/container-apps/storage-mounts
