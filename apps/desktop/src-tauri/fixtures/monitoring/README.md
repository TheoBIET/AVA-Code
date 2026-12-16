# Monitoring test stack

A Grafana to try AVA's monitoring pages against, in Docker: Grafana OSS 13 with a PostgreSQL and a Prometheus data
source and the _Archive operations_ dashboard provisioned, the PostgreSQL it reads, and a Prometheus scraping itself,
node-exporter and Grafana.

```sh
pnpm monitoring:stack up     # start it (or keep it), seed the database again, make two service-account tokens
pnpm monitoring:stack seed   # seed the database again: its times are relative to now
pnpm monitoring:stack down   # stop it; containers, network and volumes removed
```

`up` prints what to add in AVA (Settings › the project › Data sources) and writes it to `.stack.env` (not committed):

| Source     | Where                               | Sign in                                                                                            |
| ---------- | ----------------------------------- | -------------------------------------------------------------------------------------------------- |
| Grafana    | http://127.0.0.1:53000              | a service account's token: `ava-admin` (Admin) or `ava-viewer` (Viewer); the UI: admin / ava-admin |
| PostgreSQL | 127.0.0.1:55433, database `archive` | `ava_reader` / `ava-reader`, TLS disable (a read-only role)                                        |
| Prometheus | http://127.0.0.1:59090              | none                                                                                               |

The dashboard is at http://127.0.0.1:53000/d/archive-ops; its JSON, as a user exports it, at
`/api/dashboards/uid/archive-ops` (or Export › Export as JSON in Grafana). Import it in AVA from the Overview's + ›
Import a Grafana dashboard…, mapped through the Grafana source or directly (`P1809F7CD0C75ACF3` to the PostgreSQL
source, `ava-test-prometheus` to the Prometheus one).

## What is in it

- `postgres/seed.sql`: the user's table shapes (`archive_monthly`, `archive_monthly_collection`, `collections`,
  `collection_monitoring`, `collection_lint`, `pgstac.items` / `collections` / `queryables`, `job`, `batch`, `task`,
  `production_chain`, `project`, `product`, `product_type`, `product_x_ingestion_hook`), three days of jobs, and two
  read-only logins: `ava_reader` for AVA, `grafana_reader` for Grafana.
- `grafana/provisioning`: the data sources (the PostgreSQL one has the uid of the user's, `P1809F7CD0C75ACF3`) and the
  dashboards' folder. `grafana/dashboards/archive-operations.json`: the user's panels (stats, long-format and
  `$__timeGroupAlias` series, two queries in a panel, tables with renamed and hidden columns, a collapsed row), their
  variables (`collection` multi with All, `month` custom, `stuck_minutes` text box), a panel on `$__from` and
  `${__to:date:iso}`, and Prometheus panels with a `job` variable.
- `prometheus/prometheus.yml`: what Prometheus scrapes.

## The tests that drive it

With the stack up:

```sh
cargo test -p ava -- --ignored monitoring_stack
```

`monitoring_stack.rs` tests each source (both tokens, the read-only role), imports the dashboard exported from
Grafana's API through the Grafana source (Admin, then Viewer) and directly, loads the variables' choices, and reads
every panel as a page does, with two collections picked and with All; both ways must draw the same series and columns.
