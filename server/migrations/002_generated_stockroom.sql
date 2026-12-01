BEGIN;

-- Scalar facts and container order are scoped to a file and effective across
-- an interval of accepted revisions. Product stock is stored separately from
-- catalog fields, purchasing, activity, and the other independent collections.
CREATE TABLE webos_inventory.field_fact (
    subject text, item uuid, path text[] CHECK(cardinality(path)<=32 AND octet_length(path::text)<=1000),
    since bigint, until bigint, slot integer CHECK(slot>0),
    kind text NOT NULL CHECK(kind IN ('object','array','value','money')),
    value jsonb, minor bigint CHECK(abs(minor)<=9007199254740991),
    PRIMARY KEY(subject,item,path,since), FOREIGN KEY(subject,item) REFERENCES webos_files.item,
    FOREIGN KEY(subject,item,since) REFERENCES webos_files.revision(subject,id,ordinal) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY(subject,item,until) REFERENCES webos_files.revision(subject,id,ordinal) DEFERRABLE INITIALLY DEFERRED,
    CHECK(until>since), CHECK((kind='money')=(minor IS NOT NULL)),
    CHECK(CASE WHEN kind='value' THEN value IS NOT NULL AND jsonb_typeof(value) IN ('string','number','boolean','null')
               ELSE value IS NULL END)
);
CREATE UNIQUE INDEX inventory_current_field ON webos_inventory.field_fact(subject,item,path) WHERE until IS NULL;

-- Scope is either the main stockroom or a named explicit restore point.
-- Tracked items have one quantity per location and expiry. The empty date
-- designates either unknown expiry or an ordinary untracked bucket, as
-- determined by that product's trackExpiry fact. Totals are derived.
CREATE TABLE webos_inventory.stock_fact (
    subject text, item uuid, scope text, product text, location text, expires text,
    since bigint, until bigint, quantity bigint NOT NULL CHECK(quantity BETWEEN 1 AND 9007199254740991),
    PRIMARY KEY(subject,item,scope,product,location,expires,since), FOREIGN KEY(subject,item) REFERENCES webos_files.item,
    FOREIGN KEY(subject,item,since) REFERENCES webos_files.revision(subject,id,ordinal) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY(subject,item,until) REFERENCES webos_files.revision(subject,id,ordinal) DEFERRABLE INITIALLY DEFERRED,
    CHECK(until>since)
);
CREATE UNIQUE INDEX inventory_current_stock ON webos_inventory.stock_fact(subject,item,scope,product,location,expires) WHERE until IS NULL;

CREATE TABLE webos_inventory.photo_fact (
    subject text, item uuid, path text, since bigint, until bigint, mime text NOT NULL,
    digest text NOT NULL REFERENCES webos_files.content,
    PRIMARY KEY(subject,item,path,since), FOREIGN KEY(subject,item) REFERENCES webos_files.item,
    FOREIGN KEY(subject,item,since) REFERENCES webos_files.revision(subject,id,ordinal) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY(subject,item,until) REFERENCES webos_files.revision(subject,id,ordinal) DEFERRABLE INITIALLY DEFERRED,
    CHECK(until>since)
);
CREATE UNIQUE INDEX inventory_current_photo ON webos_inventory.photo_fact(subject,item,path) WHERE until IS NULL;
ALTER TABLE webos_inventory.field_fact ENABLE ROW LEVEL SECURITY;
ALTER TABLE webos_inventory.stock_fact ENABLE ROW LEVEL SECURITY;
ALTER TABLE webos_inventory.photo_fact ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION webos_inventory.minor_units(raw jsonb) RETURNS bigint
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE scaled numeric:=(raw#>>'{}')::numeric*100;
BEGIN
    IF scaled<>trunc(scaled) OR abs(scaled)>9007199254740991 THEN
        RAISE EXCEPTION 'Inventory monetary values require exact supported hundredths' USING ERRCODE='22023';
    END IF;
    RETURN scaled::bigint;
END
$$;

CREATE FUNCTION webos_inventory.field_rows(doc jsonb)
RETURNS TABLE(path text[],slot integer,kind text,value jsonb,minor bigint)
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog SET jit=off AS $$
    WITH RECURSIVE nodes(path,slot,body) AS (
        SELECT ARRAY[]::text[],NULL::integer,doc
        UNION ALL
        SELECT n.path||c.key,c.slot,c.body FROM nodes n CROSS JOIN LATERAL (
            SELECT 'k:'||j.key,NULL::integer,j.value
              FROM jsonb_each(CASE WHEN jsonb_typeof(n.body)='object' THEN n.body ELSE '{}' END) j
            UNION ALL
            SELECT CASE WHEN a.id ~ '^[A-Za-z0-9_-]{1,128}$' AND a.peers=1 THEN 'i:'||a.id ELSE 'n:'||a.n::text END,
                a.n::integer,a.value
            FROM (SELECT v.value,v.n,v.value->>'id' AS id,count(*) OVER(PARTITION BY v.value->>'id') peers
                FROM jsonb_array_elements(CASE WHEN jsonb_typeof(n.body)='array' THEN n.body ELSE '[]' END)
                WITH ORDINALITY v(value,n)) a
        ) c(key,slot,body) WHERE cardinality(n.path)<33
    ), typed AS (
        SELECT n.*,CASE WHEN jsonb_typeof(n.body) IN ('object','array') THEN jsonb_typeof(n.body)
            WHEN jsonb_typeof(n.body)='number' AND n.path[cardinality(n.path)]=ANY(ARRAY['k:cost','k:price','k:value']) THEN 'money'
            ELSE 'value' END AS kind FROM nodes n
    )
    SELECT t.path,t.slot,t.kind,CASE WHEN t.kind='value' THEN t.body END,
        CASE WHEN t.kind='money' THEN webos_inventory.minor_units(t.body) END FROM typed t
$$;

CREATE FUNCTION webos_inventory.catalog_backup(backup jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
    SELECT jsonb_set(backup,'{data,products}',coalesce(jsonb_agg(p.value-ARRAY['quantity','stock','lots'] ORDER BY p.n),'[]'))
    FROM jsonb_array_elements(backup#>'{data,products}') WITH ORDINALITY p(value,n)
$$;

CREATE FUNCTION webos_inventory.catalog_document(doc jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
    SELECT jsonb_set(jsonb_set(doc-ARRAY['photos','files'],'{backup}',webos_inventory.catalog_backup(doc->'backup')),
        '{workspace,restorePoints}',coalesce(jsonb_agg(jsonb_set(p.value,'{backup}',
            webos_inventory.catalog_backup(p.value->'backup')) ORDER BY p.n),'[]'))
    FROM jsonb_array_elements(doc#>'{workspace,restorePoints}') WITH ORDINALITY p(value,n)
$$;

CREATE FUNCTION webos_inventory.store_stock(who text,file_id uuid,edition bigint,doc jsonb) RETURNS void
LANGUAGE sql SET search_path=pg_catalog SET jit=off AS $$
    WITH incoming AS MATERIALIZED (
        SELECT d.scope,p->>'id' AS product,v.location,v.expires,v.quantity
        FROM webos_inventory.backup_editions(doc) d CROSS JOIN LATERAL jsonb_array_elements(d.backup#>'{data,products}') p
        CROSS JOIN LATERAL webos_inventory.stock_values(p) v
    ), ended AS (
        UPDATE webos_inventory.stock_fact a SET until=edition
        WHERE (a.subject,a.item)=(who,file_id) AND a.until IS NULL AND NOT EXISTS(
            SELECT FROM incoming n WHERE (n.scope,n.product,n.location,n.expires,n.quantity)=
                (a.scope,a.product,a.location,a.expires,a.quantity))
        RETURNING a.scope,a.product,a.location,a.expires
    )
    INSERT INTO webos_inventory.stock_fact(subject,item,scope,product,location,expires,since,quantity)
    SELECT who,file_id,n.scope,n.product,n.location,n.expires,edition,n.quantity
    FROM incoming n LEFT JOIN ended e USING(scope,product,location,expires) WHERE e.product IS NOT NULL OR NOT EXISTS(
        SELECT FROM webos_inventory.stock_fact a WHERE (a.subject,a.item,a.scope,a.product,a.location,a.expires)=
            (who,file_id,n.scope,n.product,n.location,n.expires) AND a.until IS NULL)
$$;

CREATE FUNCTION webos_inventory.store_photos(who text,file_id uuid,edition bigint,doc jsonb) RETURNS void
LANGUAGE sql SET search_path=pg_catalog SET jit=off AS $$
    WITH submitted AS MATERIALIZED (
        SELECT p->>'path' AS path,p->>'type' AS mime,decode(doc->'files'->>(p->>'path'),'base64') AS bytes
        FROM jsonb_array_elements(doc->'photos') p
    ), incoming AS MATERIALIZED (
        SELECT s.*,encode(sha256(s.bytes),'hex') AS digest FROM submitted s
    ), originals AS (
        INSERT INTO webos_files.content(bytes) SELECT DISTINCT bytes FROM incoming ON CONFLICT(digest) DO NOTHING RETURNING digest
    ), ended AS (
        UPDATE webos_inventory.photo_fact a SET until=edition
        WHERE (a.subject,a.item)=(who,file_id) AND a.until IS NULL AND NOT EXISTS(
            SELECT FROM incoming n WHERE (n.path,n.mime,n.digest)=(a.path,a.mime,a.digest))
        RETURNING a.path
    )
    INSERT INTO webos_inventory.photo_fact(subject,item,path,since,mime,digest)
    SELECT who,file_id,n.path,edition,n.mime,n.digest
    FROM incoming n LEFT JOIN ended e USING(path) WHERE e.path IS NOT NULL OR NOT EXISTS(
        SELECT FROM webos_inventory.photo_fact a WHERE (a.subject,a.item,a.path)=(who,file_id,n.path) AND a.until IS NULL)
$$;

CREATE FUNCTION webos_inventory.render_photos(who text,file_id uuid,edition bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog SET jit=off AS $$
    SELECT jsonb_build_object('photos',coalesce(jsonb_agg(jsonb_build_object('path',a.path,'type',a.mime,
        'size',octet_length(c.bytes)) ORDER BY a.path COLLATE "C"),'[]'),
        'files',coalesce(jsonb_object_agg(a.path,replace(encode(c.bytes,'base64'),chr(10),'')),'{}'))
    FROM webos_inventory.photo_fact a JOIN webos_files.content c USING(digest)
    WHERE (a.subject,a.item)=(who,file_id) AND a.since<=edition AND (a.until IS NULL OR a.until>edition)
$$;

CREATE FUNCTION webos_inventory.render_backup(who text,file_id uuid,edition bigint,scope text,backup jsonb) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog SET jit=off AS $$
    WITH buckets AS (
        SELECT f.product,f.location,sum(f.quantity) AS quantity,
               jsonb_agg(jsonb_build_object('date',f.expires,'qty',trim_scale(f.quantity::numeric/1000))
                         ORDER BY nullif(f.expires,'') COLLATE "C") AS lots
        FROM webos_inventory.stock_fact f WHERE (f.subject,f.item,f.scope)=(who,file_id,render_backup.scope)
             AND f.since<=edition AND (f.until IS NULL OR f.until>edition) GROUP BY f.product,f.location
    ), stock AS (
        SELECT product,trim_scale(sum(quantity)/1000) AS total,
               jsonb_object_agg(location,trim_scale(quantity/1000)) AS balances,jsonb_object_agg(location,lots) AS lots
        FROM buckets GROUP BY product
    )
    SELECT jsonb_set(backup,'{data,products}',coalesce(jsonb_agg(p.value||jsonb_build_object(
        'quantity',coalesce(s.total,0),'stock',coalesce(s.balances,'{}'))||CASE WHEN p.value->'trackExpiry'='true'
        THEN jsonb_build_object('lots',coalesce(s.lots,'{}')) ELSE '{}' END ORDER BY p.n),'[]'))
    FROM jsonb_array_elements(backup#>'{data,products}') WITH ORDINALITY p(value,n) LEFT JOIN stock s ON s.product=p.value->>'id'
$$;

CREATE FUNCTION webos_inventory.read_native(who text,file_id uuid,edition bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog SET jit=off AS $$
DECLARE rows jsonb; layer jsonb:='{}'; depth integer; height integer; doc jsonb;
BEGIN
    SELECT max(cardinality(n.path)),jsonb_agg(jsonb_build_object('path',n.path,'slot',n.slot,'kind',n.kind,
        'value',CASE n.kind WHEN 'money' THEN to_jsonb(trim_scale(n.minor::numeric/100)) ELSE n.value END))
    INTO height,rows FROM webos_inventory.field_fact n
    WHERE (n.subject,n.item)=(who,file_id) AND n.since<=edition AND (n.until IS NULL OR n.until>edition);
    IF height IS NULL THEN RAISE EXCEPTION 'Missing accepted Inventory edition' USING ERRCODE='WF404'; END IF;
    FOR depth IN REVERSE height..0 LOOP
        WITH nodes AS MATERIALIZED (SELECT * FROM jsonb_to_recordset(rows) AS n(path text[],slot integer,kind text,value jsonb)),
        children AS (
            SELECT n.path[1:depth] AS parent,
                jsonb_object_agg(substr(n.path[depth+1],3),layer->n.path::text) FILTER(WHERE n.slot IS NULL) AS object_members,
                jsonb_agg(layer->n.path::text ORDER BY n.slot) FILTER(WHERE n.slot IS NOT NULL) AS array_members
            FROM nodes n WHERE cardinality(n.path)=depth+1 GROUP BY 1
        )
        SELECT coalesce(jsonb_object_agg(n.path::text,CASE n.kind WHEN 'object' THEN coalesce(c.object_members,'{}')
                 WHEN 'array' THEN coalesce(c.array_members,'[]') ELSE coalesce(n.value,'null') END),'{}')
        INTO layer FROM nodes n LEFT JOIN children c ON c.parent=n.path WHERE cardinality(n.path)=depth;
    END LOOP;
    doc:=(layer->'{}')||webos_inventory.render_photos(who,file_id,edition);
    doc:=jsonb_set(doc,'{backup}',webos_inventory.render_backup(who,file_id,edition,'',doc->'backup'));
    RETURN jsonb_set(doc,'{workspace,restorePoints}',(SELECT coalesce(jsonb_agg(jsonb_set(p.value,'{backup}',
        webos_inventory.render_backup(who,file_id,edition,p.value->>'id',p.value->'backup')) ORDER BY p.n),'[]')
        FROM jsonb_array_elements(doc#>'{workspace,restorePoints}') WITH ORDINALITY p(value,n)));
END
$$;

CREATE FUNCTION webos_inventory.write_native(who text,file_id uuid,edition bigint,doc jsonb) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog SET jit=off AS $$
BEGIN
    IF EXISTS(SELECT FROM webos_inventory.field_fact n WHERE (n.subject,n.item,n.path)=(who,file_id,ARRAY['k:projectId'])
              AND n.until IS NULL AND n.value IS DISTINCT FROM doc->'projectId') THEN
        RAISE EXCEPTION 'Inventory project identity cannot change' USING ERRCODE='WF409';
    END IF;
    WITH incoming AS MATERIALIZED (SELECT * FROM webos_inventory.field_rows(webos_inventory.catalog_document(doc))), ended AS (
        UPDATE webos_inventory.field_fact n SET until=edition
        WHERE (n.subject,n.item)=(who,file_id) AND n.until IS NULL AND NOT EXISTS(
            SELECT FROM incoming p WHERE p.path=n.path AND (n.slot,n.kind,n.value,n.minor)
                IS NOT DISTINCT FROM (p.slot,p.kind,p.value,p.minor))
        RETURNING n.path
    )
    INSERT INTO webos_inventory.field_fact(subject,item,path,since,slot,kind,value,minor)
    SELECT who,file_id,p.path,edition,p.slot,p.kind,p.value,p.minor
    FROM incoming p LEFT JOIN ended e USING(path) WHERE e.path IS NOT NULL OR NOT EXISTS(
        SELECT FROM webos_inventory.field_fact n WHERE (n.subject,n.item,n.path)=(who,file_id,p.path) AND n.until IS NULL);
    PERFORM webos_inventory.store_stock(who,file_id,edition,doc);
    PERFORM webos_inventory.store_photos(who,file_id,edition,doc);
END
$$;

INSERT INTO webos_files.project_codec VALUES('inventory/1-json-1','inventory','webos_inventory',
    'write_native','read_native','canonical_stockroom');
INSERT INTO webos_files.project_extension VALUES('.stockroom','inventory/1-json-1');
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA webos_inventory FROM PUBLIC;
COMMIT;
