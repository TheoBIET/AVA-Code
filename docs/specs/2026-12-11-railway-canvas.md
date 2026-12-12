# The Railway tab as a canvas: nodes, build failures, logs

Asked: "for Railway we want much more info: if possible rebuild our environment as nodes, be able to see build
failures, the logs…". Today the tab is a list of services (status, URL, age) and the month's usage.

## What Railway's API gives (checked by introspection, 2026-12-11)

All through `backboard.railway.com/graphql/v2`, with the token AVA already uses (the Railway integration's key, else
the CLI's login read from `~/.railway/config.json` on each call). Nothing new is stored; no token is logged.

| Need                    | Field                                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------- |
| Nodes of an environment | `environment(id) { serviceInstances { serviceId serviceName source { image repo } latestDeployment } }` |
| Volumes                 | `environment.volumeInstances { id serviceId mountPath currentSizeMB sizeMB state volume { name } }`     |
| Edges (references)      | `environment.variables { name serviceId references }`: names and references only, never values          |
| Domains                 | `serviceInstance.domains { serviceDomains customDomains }`                                              |
| Deployments             | `deployments(first, after, input: { projectId environmentId serviceId })`, `meta` is JSON               |
| Commit of a deployment  | `meta.commitHash`, `commitMessage`, `commitAuthor`, `branch`, `reason`; `creator { name }`              |
| Logs                    | `buildLogs(deploymentId, limit, startDate)`, `deploymentLogs(…)`: `timestamp message severity`          |
| Metrics                 | `metrics(projectId, environmentId, serviceId, measurements, startDate, sampleRateSeconds)`              |
| Actions                 | `deploymentRedeploy(id)`, `deploymentRestart(id)`, `deploymentRollback(id)`; `canRedeploy canRollback`  |

A reference is `"<serviceId>.<VARIABLE>"` when it points at another service (`${{Postgres.DATABASE_URL}}` as typed in
Railway) and a bare `VARIABLE` within the same service. Only the first kind makes an edge.

## Decisions

1. **One call per environment for the canvas** (`railway_environment`): nodes, edges and the layout come back
   together, cached per environment in the view (`lib/cache`, stale while revalidate) and read again every 15 s while
   the window has focus, as the old list was.
2. **Nodes**: a service; a database (its image or name says Postgres, MySQL, Redis, MongoDB…: drawn with the brand's
   mark); a volume (its mount path, size and use), drawn under the service it is mounted on and tied to it.
3. **Edges**: from the service that reads a variable to the service it references, labelled by the variables' names.
4. **Layout** (Rust, tested): layers by the longest path from the services nobody references, databases in the last
   column; inside a layer, rows by the mean row of what points at them (one sweep), then by name; a volume takes the
   row under its service. The UI turns layer and row into points. A node dragged by hand keeps its place: the project
   setting `railway.canvas` (`{ [environmentId]: { [nodeId]: [x, y] } }`), written through `set_project_setting`.
   "Tidy" puts the automatic layout back.
5. **Pan and zoom**: drag the ground to pan, pinch or ⌘ + wheel to zoom (0.4 to 1.6), Fit. No library.
6. **Service panel** (a click on a node): deployments (20 a page, "More"), each with its status in colour, commit
   message and short hash, author, age and duration; failed and crashed ones in coral. A deployment opens its logs:
   Build and Deploy, a virtualised monospaced list (`@tanstack/react-virtual`, already a dependency), a search that
   filters, error and warning lines coloured, followed every 3 s while the deployment builds or deploys. "Copy for an
   agent" copies the service, environment, commit and the last 80 lines of the build (or deploy) log as Markdown.
   Redeploy, Restart and Roll back sit in the deployment's menu, each behind a confirmation, offered only when
   Railway says it can (`canRedeploy`, `canRollback`). Then the variables' names (no values), the domains, the volume,
   and CPU, memory and network over the last 24 hours as sparklines (one `metrics` call).
7. **At a glance**: the tab's header counts the failing and building services of the environment and names the last
   failure, a click opens its build logs. The Overview gets a Railway plate in its side column with the same, for a
   linked project; its link opens the tab on that deployment's logs (`lib/railway.ts › requestRailwayLogs`).
8. **Usage** stays, behind a "Canvas · Usage" switch in the header.

## Commands

`railway_environment(projectId, environmentId)`, `railway_deployments(projectId, environmentId, serviceId, after)`,
`railway_logs(projectId, deploymentId, kind, since)`, `railway_service_metrics(projectId, environmentId, serviceId)`,
`railway_deployment_action(projectId, deploymentId, action)`. `railway_overview` gains each service's latest
deployment id. The browser demo backend answers all of them for Halden Store (web, api, worker, Postgres, Redis, a
volume; the worker's last build failed on a TypeScript error).

## Not now

Railway's own canvas positions and groups (`canvasGroupRefs`), the logs subscription (polling is enough), HTTP logs and
metrics, editing variables, showing variable values.
