# Data, identity, and networking changes that affect Functions apps

These entries cover only how each change affects building or connecting an Azure Functions app. Confirm status and limits at the linked source before relying on an entry.

## Azure Storage DNS zone endpoint retirement

- **Status:** Preview `AzureDnsZone` endpoints enter retirement in March 2027. Microsoft asks customers to move by 2027-04-01 (last verified 2026-12)
- **What it is:** Azure Storage is retiring the `AzureDnsZone` endpoint type. Microsoft says existing accounts will not be deleted.
- **Applies when:** A Functions deployment provisions an account with `dnsEndpointType: AzureDnsZone` or uses a DNS zone endpoint in host storage, bindings, or SDK calls.
- **Do instead:** Provision storage accounts with Standard endpoints. When you move an app to a Standard endpoint, update any explicit service URIs or connection strings it uses.
- **Source:** https://learn.microsoft.com/azure/storage/common/azurednszone-endpoints-retirement-faq

## General-purpose v1 and legacy Blob storage account retirement

- **Status:** New account creation blocked on 2026-09-01. Retirement on 2026-10-13. Azure migrates remaining accounts to general-purpose v2 (last verified 2026-12)
- **What it is:** Azure retired general-purpose v1 and legacy Blob storage accounts. The retirement includes Azure Files on general-purpose v1 accounts.
- **Applies when:** A Functions deployment still provisions `Storage` or `BlobStorage` accounts, or an app depends on an existing account of either kind.
- **Do instead:** Do not use `kind: Storage` or `kind: BlobStorage`. Both kinds are retired and cannot be created for new accounts. Use general-purpose v2 (`StorageV2`) for Functions host storage. It must support Blob, Queue, and Table storage. Do not replace host storage with a blob-only account.
- **Source:** https://learn.microsoft.com/azure/storage/common/general-purpose-version-1-account-migration-overview, https://learn.microsoft.com/azure/storage/common/legacy-blob-storage-account-migration-overview, https://learn.microsoft.com/azure/azure-functions/storage-considerations

## Key Vault HSM Platform 1 key retirement

- **Status:** Support ends on 2028-09-15 (last verified 2026-12)
- **What it is:** Key Vault retires support for keys with `hsmPlatform` set to `1`. New HSM-backed keys and key versions use HSM Platform 2.
- **Applies when:** A function uses an affected key for cryptography, or a storage account the app depends on uses it as a customer-managed key.
- **Do instead:** Support for Platform 1 keys ends on 2028-09-15, so migrate before then. Create or rotate to a key version on HSM Platform 2. Update the pinned key version setting. Then verify that new writes use the new key version before you disable the old version. Do not assume that rotation re-encrypts data the app encrypted itself.
- **Source:** https://learn.microsoft.com/azure/key-vault/general/migrate-key-workloads, https://www.microsoft.com/releasecommunications/api/v2/azure/494676

## Azure Cosmos DB MCP Toolkit

- **Status:** GA since 2026-06 (last verified 2026-12)
- **What it is:** A standalone MCP server for Azure Cosmos DB for NoSQL. It exposes document operations, schema discovery, and vector and hybrid search to MCP clients, including Microsoft Foundry agents.
- **Applies when:** An agent used by a Functions app needs Cosmos DB tools, and you are deciding whether to write those tools with the Functions MCP extension.
- **Watch for:** The quickstart deploys the server to Azure Container Apps. The toolkit is not a Functions binding. Fetch the quickstart before writing code.
- **Source:** https://github.com/AzureCosmosDB/MCPToolKit/blob/main/docs/QUICK-START.md, https://www.microsoft.com/releasecommunications/api/v2/azure/563032

## LangChain and LangGraph integration for Azure Cosmos DB

- **Status:** GA since 2026-05 (last verified 2026-12)
- **What it is:** The Python package `langchain-azure-cosmosdb` adds Azure Cosmos DB for NoSQL integrations for search, semantic caching, checkpoints, and long-term memory.
- **Applies when:** A Python Functions app uses LangChain or LangGraph and needs Cosmos DB for retrieval or agent state.
- **Watch for:** A LangGraph checkpoint stores graph state. It does not checkpoint a Functions invocation. Fetch the package's async checkpointer sample before writing code.
- **Source:** https://github.com/langchain-ai/langchain-azure/blob/main/samples/cosmosdb-nosql/langgraph_checkpointer_async.py, https://pypi.org/project/langchain-azure-cosmosdb/

## Blob Storage session-based authentication

- **Status:** Public preview since 2026-11 (last verified 2026-12)
- **What it is:** A client uses Microsoft Entra ID to create a session for a container and signs subsequent `Get Blob` requests with the session credentials.
- **Applies when:** Function code makes repeated reads from the same Blob or Data Lake Storage container through the SDK or REST API.
- **Watch for:** A session expires after five minutes and cannot be refreshed. Other operations still use an Entra access token. Do not assume the Blob trigger or binding opts in. Fetch the Learn guide and the `Create Session` sample request before writing code.
- **Source:** https://learn.microsoft.com/azure/storage/blobs/session-based-authentication, https://learn.microsoft.com/rest/api/storageservices/create-session#sample-request

## Recent enhancements

The model knows these features. Each line names what changed; fetch the link before ruling an option out.

- 2026-11 Azure Storage publishes separate IPv6 public endpoints for Blob, Files, Queue, and Table when `publishIpv6Endpoint` is enabled. Use the IPv6 endpoint for clients that connect directly to storage. Existing IPv4 endpoints do not change (preview). https://learn.microsoft.com/azure/storage/common/storage-ipv6-endpoints
- 2026-11 Key Vault Premium supports symmetric `oct-HSM` keys for AES operations without a separate Managed HSM (GA). https://learn.microsoft.com/azure/key-vault/keys/about-keys-details#symmetric-key-algorithms
- 2026-10 You can request up to 1,000 storage accounts with Standard endpoints per subscription per region, up from the default of 250 (GA). https://learn.microsoft.com/azure/quotas/storage-account-quota-requests
- 2026-10 A subnet route table can suppress system peering routes without removing the peering. Set replacement routes first. The appliance next hop must be in the source virtual network (preview). https://learn.microsoft.com/azure/virtual-network/virtual-network-peering-overview#disable-peering-route-propagation-preview
- 2026-10 Azure Storage customer-managed encryption can use a key held in an external HSM through Key Vault Managed HSM. The proxy and external HSM become dependencies for key operations (GA). https://learn.microsoft.com/azure/key-vault/managed-hsm/external-key-management-overview
- 2026-08 A perimeter link allows managed-identity traffic between supported services in two network security perimeters, such as a storage account and its key vault (preview). https://learn.microsoft.com/azure/private-link/perimeter-links-overview
- 2026-06 Azure Managed Redis can restrict data commands through Redis ACL-based access roles for Microsoft Entra identities (preview). https://www.microsoft.com/releasecommunications/api/v2/azure/564873
- 2026-04 A Blob Storage user delegation SAS can cover a prefix in a container instead of the whole container or one blob (GA). https://techcommunity.microsoft.com/blog/AzureStorageBlog/prefix-scoped-access-for-user-delegation-sas-is-now-generally-available-for-azur/4516010
- 2026-04 Blob and Data Lake Storage can use Smart tier as the account default to move objects among hot, cool, and cold without app code or lifecycle tiering rules (GA). https://learn.microsoft.com/azure/storage/blobs/access-tiers-smart
- 2025-08 Network security perimeter controls public network access to supported PaaS resources such as Storage and Key Vault. Private endpoint traffic does not need a perimeter access rule (GA). https://learn.microsoft.com/azure/private-link/network-security-perimeter-concepts
