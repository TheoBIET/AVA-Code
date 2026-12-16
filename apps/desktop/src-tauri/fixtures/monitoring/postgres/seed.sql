-- The archive's database, as the user's dashboards read it: monthly archive figures, collections and their
-- monitoring, the STAC catalogue (pgstac), the production jobs and what they belong to. Times are relative to now:
-- `pnpm monitoring:stack up` runs this again, so the dashboards' last hours always hold data.
-- Two read-only logins: `ava_reader` for AVA's direct source, `grafana_reader` for Grafana's data source.

SET client_min_messages = warning;
SELECT setseed(0.42) \g /dev/null

DROP SCHEMA IF EXISTS pgstac CASCADE;
DROP TABLE IF EXISTS archive_monthly, archive_monthly_collection, collections, collection_monitoring, collection_lint,
    project, product_type, production_chain, batch, task, product, product_x_ingestion_hook, job CASCADE;

CREATE SCHEMA pgstac;

CREATE TABLE pgstac.collections (id text PRIMARY KEY, content jsonb NOT NULL DEFAULT '{}');
INSERT INTO pgstac.collections (id, content)
SELECT id, jsonb_build_object('id', id, 'title', title, 'license', 'proprietary')
FROM (VALUES ('S1_GRD', 'Sentinel-1 GRD'), ('S1_SLC', 'Sentinel-1 SLC'), ('S2_MSIL1C', 'Sentinel-2 L1C'),
    ('S2_MSIL2A', 'Sentinel-2 L2A'), ('S3_OLCI_L1', 'Sentinel-3 OLCI L1'), ('LANDSAT_C2L2', 'Landsat C2 L2')) c(id, title);

CREATE TABLE pgstac.items (id text PRIMARY KEY, collection text NOT NULL REFERENCES pgstac.collections (id),
    datetime timestamptz NOT NULL, content jsonb NOT NULL DEFAULT '{}');
INSERT INTO pgstac.items (id, collection, datetime, content)
SELECT c.id || '_' || lpad(g::text, 6, '0'), c.id, now() - make_interval(mins => g * 11),
    jsonb_build_object('cloud_cover', round((random() * 100)::numeric, 1))
FROM pgstac.collections c
CROSS JOIN LATERAL generate_series(1, 400 + (abs(hashtext(c.id)) % 900)) g;

CREATE TABLE pgstac.queryables (id serial PRIMARY KEY, name text NOT NULL, collection_ids text[],
    definition jsonb NOT NULL DEFAULT '{}');
INSERT INTO pgstac.queryables (name, collection_ids, definition) VALUES
    ('eo:cloud_cover', '{S2_MSIL1C,S2_MSIL2A,LANDSAT_C2L2}', '{"type": "number", "minimum": 0, "maximum": 100}'),
    ('sat:orbit_state', '{S1_GRD,S1_SLC}', '{"type": "string", "enum": ["ascending", "descending"]}'),
    ('platform', NULL, '{"type": "string"}');

-- Monthly figures, a year back.
CREATE TABLE archive_monthly (month date PRIMARY KEY, ingested_tb numeric(10, 2) NOT NULL,
    archived_tb numeric(10, 2) NOT NULL);
INSERT INTO archive_monthly
SELECT (date_trunc('month', now()) - make_interval(months => g))::date,
    round((180 + 12 * (12 - g) + random() * 25)::numeric, 2), round((170 + 12 * (12 - g) + random() * 20)::numeric, 2)
FROM generate_series(0, 11) g;

CREATE TABLE archive_monthly_collection (month date NOT NULL, platform text NOT NULL, platform_id int NOT NULL,
    products int NOT NULL, ingested_tb numeric(10, 2) NOT NULL, archived_tb numeric(10, 2) NOT NULL);
INSERT INTO archive_monthly_collection
SELECT (date_trunc('month', now()) - make_interval(months => m))::date, p.name, p.id,
    (8000 + random() * 6000)::int, round((40 + random() * 30)::numeric, 2), round((38 + random() * 28)::numeric, 2)
FROM generate_series(0, 5) m
CROSS JOIN (VALUES (1, 'Sentinel-1'), (2, 'Sentinel-2'), (3, 'Sentinel-3'), (4, 'Landsat')) p(id, name);

-- Collections and the checks that count their products against what is expected.
CREATE TABLE collections (id serial PRIMARY KEY, collection text NOT NULL, product_types text[] NOT NULL);
INSERT INTO collections (collection, product_types) VALUES
    ('S1_GRD', '{S1_GRD}'), ('S1_SLC', '{S1_SLC}'), ('S2_MSIL1C', '{S2_MSIL1C}'), ('S2_MSIL2A', '{S2_MSIL2A}'),
    ('S3_OLCI_L1', '{S3_OLCI_L1,S3_OLCI_EFR}'), ('LANDSAT_C2L2', '{LANDSAT_C2L2}');

CREATE TABLE collection_monitoring (id serial PRIMARY KEY, collection_id int NOT NULL REFERENCES collections (id),
    created_at timestamptz NOT NULL, obtained_count int NOT NULL, expected_count int NOT NULL);
INSERT INTO collection_monitoring (collection_id, created_at, obtained_count, expected_count)
SELECT c.id, now() - make_interval(mins => 15 * g),
    1000 - CASE WHEN random() < 0.25 THEN (random() * 12)::int ELSE 0 END, 1000
FROM collections c
CROSS JOIN generate_series(0, 4 * 24 * 3) g;

CREATE TABLE collection_lint (id serial PRIMARY KEY, collection_id int NOT NULL REFERENCES collections (id),
    created_at timestamptz NOT NULL, errors int NOT NULL);
INSERT INTO collection_lint (collection_id, created_at, errors)
SELECT c.id, date_trunc('day', now()) - make_interval(days => d) + interval '2 hours', (random() * 3)::int
FROM collections c
CROSS JOIN generate_series(0, 6) d;

-- Production: projects, their chains, batches of tasks, products, and the jobs that make them.
CREATE TABLE project (id serial PRIMARY KEY, name text NOT NULL);
INSERT INTO project (name) VALUES ('Copernicus archive'), ('Landsat mirror');

CREATE TABLE product_type (id serial PRIMARY KEY, acronym text NOT NULL, name text NOT NULL);
INSERT INTO product_type (acronym, name) VALUES
    ('S1_GRD', 'Sentinel-1 Ground Range Detected'), ('S1_SLC', 'Sentinel-1 Single Look Complex'),
    ('S2_MSIL1C', 'Sentinel-2 Level-1C'), ('S2_MSIL2A', 'Sentinel-2 Level-2A'), ('S3_OLCI_L1', 'Sentinel-3 OLCI L1'),
    ('LANDSAT_C2L2', 'Landsat Collection 2 Level-2');

CREATE TABLE production_chain (id serial PRIMARY KEY, name text NOT NULL, project_id int NOT NULL REFERENCES project (id));
INSERT INTO production_chain (name, project_id) VALUES ('INGEST', 1), ('ARCHIVE', 1), ('CATALOG', 1), ('INGEST_LS', 2);

CREATE TABLE batch (id serial PRIMARY KEY, project_id int NOT NULL REFERENCES project (id), created_at timestamptz NOT NULL,
    status text NOT NULL);
INSERT INTO batch (project_id, created_at, status)
SELECT 1 + (g % 2), now() - make_interval(hours => g), CASE WHEN g = 0 THEN 'running' ELSE 'done' END
FROM generate_series(0, 71) g;

CREATE TABLE task (id serial PRIMARY KEY, batch_id int NOT NULL REFERENCES batch (id), parameters jsonb NOT NULL);
INSERT INTO task (batch_id, parameters)
SELECT b.id, jsonb_build_object('productType', pt.acronym, 'productId', pt.acronym || '_' || b.id)
FROM batch b
CROSS JOIN product_type pt;

CREATE TABLE product (id serial PRIMARY KEY, name text NOT NULL, product_type_id int NOT NULL REFERENCES product_type (id),
    created_at timestamptz NOT NULL);

CREATE TABLE product_x_ingestion_hook (product_id int NOT NULL REFERENCES product (id), hook text NOT NULL,
    called_at timestamptz NOT NULL);

CREATE TABLE job (id serial PRIMARY KEY, status text NOT NULL, "createdAt" timestamptz NOT NULL,
    "startedAt" timestamptz, "endedAt" timestamptz, "updatedAt" timestamptz NOT NULL, "lastError" text,
    product_type_id int REFERENCES product_type (id), chain_id int NOT NULL REFERENCES production_chain (id),
    task_id int NOT NULL REFERENCES task (id), product_id int REFERENCES product (id), batch_id int REFERENCES batch (id));

-- A job every couple of minutes over three days: most done, some failed, a few still running (some stuck).
WITH runs AS (
    SELECT g,
        now() - make_interval(secs => g * 150 + (random() * 60)::int) AS started,
        30 + random() * 400 + CASE WHEN random() < 0.05 THEN 1500 ELSE 0 END AS seconds,
        random() AS fate,
        -- The stuck ones are S1_GRD and S2_MSIL1C, the collections the dashboard starts on.
        CASE WHEN g BETWEEN 15 AND 18 THEN 1 + 2 * (g % 2) ELSE 1 + (random() * 5)::int END AS type_id,
        CASE WHEN random() < 0.6 THEN 1 WHEN random() < 0.7 THEN 2 WHEN random() < 0.8 THEN 3 ELSE 4 END AS chain_id
    FROM generate_series(0, 3 * 24 * 24) g
)
INSERT INTO job (status, "createdAt", "startedAt", "endedAt", "updatedAt", "lastError", product_type_id, chain_id,
    task_id, batch_id)
SELECT status, started - interval '20 seconds', started,
    CASE WHEN status = 'running' THEN NULL ELSE started + make_interval(secs => seconds) END,
    CASE WHEN status = 'running' THEN started ELSE started + make_interval(secs => seconds) END,
    CASE WHEN status = 'failed' THEN (ARRAY['timeout reading the archive', 'checksum mismatch on download',
        'S3 bucket answered 503 Slow Down', 'invalid manifest: missing footprint'])[1 + (g % 4)] END,
    type_id, chain_id, (SELECT t.id FROM task t ORDER BY t.id LIMIT 1 OFFSET (g % 400)),
    (SELECT b.id FROM batch b ORDER BY b.id LIMIT 1 OFFSET (g / 24 % 72))
FROM (
    SELECT g, started, seconds, type_id, chain_id,
        CASE WHEN g < 3 OR (g BETWEEN 15 AND 18) THEN 'running' WHEN fate < 0.08 THEN 'failed' ELSE 'done' END AS status
    FROM runs
) r;

INSERT INTO product (name, product_type_id, created_at)
SELECT pt.acronym || '_' || to_char(j."endedAt", 'YYYYMMDD"T"HH24MISS') || '_' || j.id, j.product_type_id, j."endedAt"
FROM job j
JOIN product_type pt ON pt.id = j.product_type_id
WHERE j.status = 'done';

UPDATE job j SET product_id = p.id
FROM product p
WHERE j.status = 'done' AND j.id = substring(p.name FROM '_(\d+)$')::int;

INSERT INTO product_x_ingestion_hook (product_id, hook, called_at)
SELECT p.id, h.hook, p.created_at + interval '5 seconds'
FROM product p
CROSS JOIN (VALUES ('catalog'), ('notify')) h(hook)
WHERE p.id % 3 = 0;

ANALYZE;

-- Read-only logins: SELECT on everything, nothing else, and every transaction read-only by default.
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'ava_reader') THEN
        CREATE ROLE ava_reader LOGIN PASSWORD 'ava-reader';
    END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'grafana_reader') THEN
        CREATE ROLE grafana_reader LOGIN PASSWORD 'grafana-reader';
    END IF;
END
$$;

ALTER ROLE ava_reader SET default_transaction_read_only = on;
ALTER ROLE grafana_reader SET default_transaction_read_only = on;
GRANT USAGE ON SCHEMA public, pgstac TO ava_reader, grafana_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public, pgstac TO ava_reader, grafana_reader;
