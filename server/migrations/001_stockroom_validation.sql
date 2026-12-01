BEGIN;

CREATE SCHEMA webos_inventory;

-- Stock arithmetic is exact in thousandths. Counted items may only use
-- whole units. The bound also keeps the integer representable in the editor.
CREATE FUNCTION webos_inventory.units(value jsonb, counted boolean) RETURNS bigint
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE amount numeric;
BEGIN
    IF jsonb_typeof(value) IS DISTINCT FROM 'number' THEN
        RAISE EXCEPTION 'Inventory quantity must be numeric' USING ERRCODE='22023';
    END IF;
    amount:=(value#>>'{}')::numeric*1000;
    IF amount<>trunc(amount) OR abs(amount)>9007199254740991 OR (counted AND mod(amount,1000)<>0) THEN
        RAISE EXCEPTION 'Invalid counted or measured inventory quantity' USING ERRCODE='22023';
    END IF;
    RETURN amount::bigint;
END
$$;

CREATE FUNCTION webos_inventory.stock_values(product jsonb)
RETURNS TABLE(location text, expires text, quantity bigint)
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
    SELECT s.key,''::text,webos_inventory.units(s.value,product->>'unit'='each')
       FROM jsonb_each(product->'stock') s WHERE NOT (product->>'trackExpiry')::boolean
    UNION ALL
    SELECT l.key,lot->>'date',webos_inventory.units(lot->'qty',product->>'unit'='each')
       FROM jsonb_each(product->'lots') l CROSS JOIN LATERAL jsonb_array_elements(l.value) lot
       WHERE (product->>'trackExpiry')::boolean
$$;

CREATE FUNCTION webos_inventory.stock_buckets(product jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
    SELECT coalesce(jsonb_object_agg(location,trim_scale(amount/1000)),'{}')
    FROM (SELECT location,sum(quantity) AS amount FROM webos_inventory.stock_values(product) GROUP BY location) s
$$;

CREATE FUNCTION webos_inventory.validate_transfers(data jsonb) RETURNS void
LANGUAGE plpgsql STABLE SET search_path=pg_catalog SET jit=off AS $$
BEGIN
    IF EXISTS(WITH moves AS MATERIALIZED (
           SELECT a FROM jsonb_array_elements(data->'activity') a
           UNION ALL SELECT a FROM jsonb_each(data->'archives') m CROSS JOIN LATERAL jsonb_array_elements(m.value) a
        ), transfers AS MATERIALIZED (
           SELECT a FROM moves WHERE a->'transfer'='true' OR nullif(a->>'correctsTransferId','') IS NOT NULL
        ) SELECT FROM transfers t LEFT JOIN moves original ON original.a->>'id'=t.a->>'correctsTransferId'
          WHERE t.a->>'kind' IS DISTINCT FROM 'move' OR webos_inventory.units(t.a->'moved',t.a->>'unit'='each')<=0
             OR t.a->'locationId' IS NOT DISTINCT FROM t.a->'toLocationId'
             OR (t.a?'movedLots' AND (jsonb_typeof(t.a->'movedLots') IS DISTINCT FROM 'array'
                  OR webos_inventory.units(t.a->'moved',t.a->>'unit'='each') IS DISTINCT FROM
                    (SELECT sum(webos_inventory.units(l->'qty',t.a->>'unit'='each')) FROM jsonb_array_elements(t.a->'movedLots') l)
                  OR EXISTS(SELECT FROM jsonb_array_elements(t.a->'movedLots') l
                      WHERE jsonb_typeof(l->'date') IS DISTINCT FROM 'string' OR webos_inventory.units(l->'qty',t.a->>'unit'='each')<=0)))
             OR (t.a?'correctsTransferId' AND (original.a->'transfer' IS DISTINCT FROM 'true'
                  OR original.a->'unit' IS DISTINCT FROM t.a->'unit' OR original.a->'productId' IS DISTINCT FROM t.a->'productId'
                  OR original.a->'toLocationId' IS DISTINCT FROM t.a->'locationId'
                  OR original.a->'locationId' IS DISTINCT FROM t.a->'toLocationId'
                  OR (original.a?'movedLots')<>(t.a?'movedLots')))) THEN
        RAISE EXCEPTION 'Invalid Inventory transfer or correction link' USING ERRCODE='22023';
    END IF;
    IF EXISTS(WITH moves AS MATERIALIZED (
           SELECT a FROM jsonb_array_elements(data->'activity') a
           UNION ALL SELECT a FROM jsonb_each(data->'archives') m CROSS JOIN LATERAL jsonb_array_elements(m.value) a
        ), amounts AS MATERIALIZED (
           SELECT a->>'id' AS id,a->>'correctsTransferId' AS original,l->>'date' AS expiry,
                  webos_inventory.units(l->'qty',a->>'unit'='each') AS quantity
           FROM moves CROSS JOIN LATERAL jsonb_array_elements(coalesce(a->'movedLots',
              jsonb_build_array(jsonb_build_object('date','','qty',a->'moved')))) l
           WHERE a->'transfer'='true' OR a?'correctsTransferId'
        ), remaining AS (
           SELECT coalesce(original,id) AS source,expiry,sum(quantity) FILTER(WHERE original IS NULL) AS moved,
                  sum(quantity) FILTER(WHERE original IS NOT NULL) AS returned FROM amounts GROUP BY 1,2
        ) SELECT FROM remaining WHERE returned>coalesce(moved,0)) THEN
        RAISE EXCEPTION 'Inventory correction exceeds original transferred stock' USING ERRCODE='22023';
    END IF;
END
$$;

CREATE FUNCTION webos_inventory.validate_backup(backup jsonb) RETURNS void
LANGUAGE plpgsql STABLE SET search_path=pg_catalog SET jit=off AS $$
DECLARE data jsonb:=backup->'data'; collection text; product jsonb; bucket record; activity jsonb;
    total numeric; counted boolean; tracked boolean; locations text[];
BEGIN
    IF jsonb_typeof(backup) IS DISTINCT FROM 'object' OR backup->'app' IS DISTINCT FROM '"webos-inventory"'
       OR backup->'version' IS DISTINCT FROM '1' OR jsonb_typeof(data) IS DISTINCT FROM 'object'
       OR jsonb_typeof(backup->'exportedAt') IS DISTINCT FROM 'number'
       OR (backup->>'exportedAt') !~ '^[0-9]{1,15}$' OR jsonb_typeof(data->'settings') IS DISTINCT FROM 'object'
       OR coalesce(data#>>'{settings,currency}','') !~ '^[A-Z]{3}$' THEN
        RAISE EXCEPTION 'Invalid Inventory backup header or currency' USING ERRCODE='22023';
    END IF;
    FOREACH collection IN ARRAY ARRAY['products','locations','suppliers','orders','families','stocktakes','activity'] LOOP
        IF jsonb_typeof(data->collection) IS DISTINCT FROM 'array'
           OR EXISTS(SELECT FROM jsonb_array_elements(data->collection) t(row)
                     WHERE jsonb_typeof(row) IS DISTINCT FROM 'object'
                       OR coalesce(row->>'id','') !~ '^[A-Za-z0-9_-]{1,128}$')
           OR EXISTS(SELECT FROM jsonb_array_elements(data->collection) t(row) GROUP BY row->>'id' HAVING count(*)>1) THEN
            RAISE EXCEPTION 'Invalid or duplicate Inventory % records',collection USING ERRCODE='22023';
        END IF;
    END LOOP;
    IF jsonb_typeof(data->'snapshots') IS DISTINCT FROM 'array'
       OR (data?'archives' AND jsonb_typeof(data->'archives') IS DISTINCT FROM 'object')
       OR EXISTS(SELECT FROM jsonb_each(data->'archives') WHERE key !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
                 OR jsonb_typeof(value)<>'array') THEN
        RAISE EXCEPTION 'Invalid Inventory history archive' USING ERRCODE='22023';
    END IF;
    SELECT ARRAY['']||coalesce(array_agg(l->>'id'),'{}') INTO locations
        FROM jsonb_array_elements(data->'locations') l;
    IF EXISTS(SELECT FROM jsonb_array_elements(data->'locations') l
        WHERE nullif(l->>'name','') IS NULL OR (l?'timeZone' AND nullif(l->>'timeZone','') IS NOT NULL
              AND NOT EXISTS(SELECT FROM pg_timezone_names tz WHERE tz.name=l->>'timeZone')))
       OR EXISTS(SELECT FROM jsonb_array_elements(data->'products') p WHERE nullif(btrim(p->>'sku'),'') IS NOT NULL
                 GROUP BY lower(btrim(p->>'sku')) HAVING count(*)>1) THEN
        RAISE EXCEPTION 'Invalid Inventory location or duplicate SKU' USING ERRCODE='22023';
    END IF;
    FOR product IN SELECT value FROM jsonb_array_elements(data->'products') LOOP
        IF nullif(btrim(product->>'name'),'') IS NULL OR coalesce(length(product->>'unit'),0) NOT BETWEEN 1 AND 12
           OR jsonb_typeof(product->'trackExpiry') IS DISTINCT FROM 'boolean'
           OR jsonb_typeof(product->'stock') IS DISTINCT FROM 'object'
           OR coalesce(product->>'locationId','')<>ALL(locations)
           OR (nullif(product->>'imagePath','') IS NOT NULL
               AND product->>'imagePath'<>'inventory/images/'||(product->>'id')||'.webp') THEN
            RAISE EXCEPTION 'Invalid Inventory product or default location' USING ERRCODE='22023';
        END IF;
        counted:=product->>'unit'='each';
        tracked:=(product->>'trackExpiry')::boolean;
        IF (tracked AND jsonb_typeof(product->'lots') IS DISTINCT FROM 'object')
           OR (NOT tracked AND product?'lots') THEN
            RAISE EXCEPTION 'Inventory expiry settings do not match the lot collection' USING ERRCODE='22023';
        END IF;
        SELECT coalesce(sum(webos_inventory.units(s.value,counted)),0) INTO total FROM jsonb_each(product->'stock') s;
        IF webos_inventory.units(product->'quantity',counted)<>total
           OR EXISTS(SELECT FROM jsonb_each(product->'stock') s WHERE s.key<>ALL(locations)
                     OR webos_inventory.units(s.value,counted)<=0) THEN
            RAISE EXCEPTION 'Inventory total or stock location does not match its balances' USING ERRCODE='22023';
        END IF;
        IF tracked THEN
            FOR bucket IN SELECT * FROM jsonb_each(product->'lots') LOOP
                IF jsonb_typeof(bucket.value) IS DISTINCT FROM 'array' OR bucket.key<>ALL(locations)
                   OR jsonb_array_length(bucket.value)=0
                   OR EXISTS(SELECT FROM jsonb_array_elements(bucket.value) lot
                       WHERE jsonb_typeof(lot) IS DISTINCT FROM 'object' OR lot-ARRAY['date','qty']<>'{}'
                          OR jsonb_typeof(lot->'date') IS DISTINCT FROM 'string'
                          OR (lot->>'date'<>'' AND lot->>'date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
                          OR webos_inventory.units(lot->'qty',counted)<=0)
                   OR bucket.value IS DISTINCT FROM (SELECT jsonb_agg(lot ORDER BY nullif(lot->>'date','') COLLATE "C")
                                                     FROM jsonb_array_elements(bucket.value) lot)
                   OR EXISTS(SELECT FROM jsonb_array_elements(bucket.value) lot GROUP BY lot->>'date' HAVING count(*)>1) THEN
                    RAISE EXCEPTION 'Invalid, duplicate or unordered Inventory lots' USING ERRCODE='22023';
                END IF;
                PERFORM nullif(lot->>'date','')::date FROM jsonb_array_elements(bucket.value) lot;
            END LOOP;
            IF webos_inventory.stock_buckets(product) IS DISTINCT FROM product->'stock' THEN
                RAISE EXCEPTION 'Inventory lots do not match the accepted storage quantities' USING ERRCODE='22023';
            END IF;
        END IF;
    END LOOP;
    FOR activity IN SELECT a FROM jsonb_array_elements(data->'activity') a
                    UNION ALL SELECT a FROM jsonb_each(data->'archives') m CROSS JOIN LATERAL jsonb_array_elements(m.value) a LOOP
        IF coalesce(activity->>'id','') !~ '^[A-Za-z0-9_-]{1,128}$' OR nullif(activity->>'kind','') IS NULL
           OR coalesce(activity->>'at','') !~ '^[0-9]{1,15}$'
           OR EXISTS(SELECT FROM (VALUES ('timeZone','localDate'),('toTimeZone','toLocalDate')) p(zone,day)
                WHERE (activity?p.zone OR activity?p.day)
                  AND (activity->>p.zone IS NULL OR activity->>p.day IS NULL
                       OR NOT EXISTS(SELECT FROM pg_timezone_names tz WHERE tz.name=activity->>p.zone)
                       OR (to_timestamp((activity->>'at')::numeric/1000) AT TIME ZONE (activity->>p.zone))::date::text
                          IS DISTINCT FROM activity->>p.day)) THEN
            RAISE EXCEPTION 'Inventory activity requires an exact local date' USING ERRCODE='22023';
        END IF;
    END LOOP;
    IF EXISTS(WITH events AS (SELECT a->>'id' AS id FROM jsonb_array_elements(data->'activity') a
                    UNION ALL SELECT a->>'id' FROM jsonb_each(data->'archives') m CROSS JOIN LATERAL jsonb_array_elements(m.value) a)
              SELECT FROM events GROUP BY id HAVING count(*)>1) THEN
        RAISE EXCEPTION 'Inventory activity was repeated across history buckets' USING ERRCODE='22023';
    END IF;
    PERFORM webos_inventory.validate_transfers(data);
END
$$;

CREATE FUNCTION webos_inventory.legacy_workspace(journal jsonb, data jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog SET jit=off AS $$
DECLARE entries jsonb; collection record; k text; v jsonb; point jsonb; saved jsonb;
    restore_points jsonb:='[]'; archives jsonb;
BEGIN
    IF jsonb_typeof(journal) IS DISTINCT FROM 'array'
       OR EXISTS(SELECT FROM jsonb_array_elements(journal) j WHERE jsonb_typeof(j) IS DISTINCT FROM 'array'
                 OR jsonb_array_length(j)<>2 OR jsonb_typeof(j->0) IS DISTINCT FROM 'string')
       OR EXISTS(SELECT FROM jsonb_array_elements(journal) j GROUP BY j->>0 HAVING count(*)>1) THEN
        RAISE EXCEPTION 'Invalid or duplicate Inventory journal records' USING ERRCODE='22023';
    END IF;
    SELECT coalesce(jsonb_object_agg(j->>0,j->1),'{}') INTO entries FROM jsonb_array_elements(journal) j;
    FOR collection IN SELECT * FROM (VALUES ('settings','inv:settings:v1'),('products','inv:products:v2'),
        ('locations','inv:locations:v1'),('suppliers','inv:suppliers:v1'),('activity','inv:activity:v1'),
        ('orders','inv:orders:v1'),('families','inv:families:v1'),('stocktakes','inv:stocktakes:v1'),
        ('snapshots','inv:snapshots:v1')) c(member,key) LOOP
        IF entries?collection.key AND entries->collection.key IS DISTINCT FROM data->collection.member THEN
            RAISE EXCEPTION 'Inventory journal projection differs from its backup for %',collection.member USING ERRCODE='22023';
        END IF;
        entries:=entries-collection.key;
    END LOOP;
    SELECT coalesce(jsonb_agg(jsonb_build_object('month',a.key,'count',jsonb_array_length(a.value)) ORDER BY a.key DESC),'[]')
       INTO archives FROM jsonb_each(data->'archives') a;
    IF entries?'inv:archives:v1' AND entries->'inv:archives:v1' IS DISTINCT FROM archives THEN
        RAISE EXCEPTION 'Inventory archive index differs from its backup' USING ERRCODE='22023';
    END IF;
    FOR point IN SELECT p FROM jsonb_array_elements(coalesce(entries->'inv:backups:v1','[]')) p LOOP
        saved:=entries->('inv:backup:'||(point->>'id'));
        IF saved IS NULL OR saved->'exportedAt' IS DISTINCT FROM point->'at' THEN
            RAISE EXCEPTION 'Missing or mismatched Inventory restore point' USING ERRCODE='22023';
        END IF;
        restore_points:=restore_points||jsonb_build_array(jsonb_build_object('id',point->'id','reason',point->'reason','backup',saved));
        entries:=entries-('inv:backup:'||(point->>'id'));
    END LOOP;
    FOR k,v IN SELECT key,value FROM jsonb_each(entries-ARRAY['inv:archives:v1','inv:backups:v1','inv:counts:v1','inv:takeout:v1']) LOOP
        IF k ~ '^inv:activity:v1:[0-9]{4}-(0[1-9]|1[0-2])$' AND v IS NOT DISTINCT FROM data->'archives'->substring(k FROM 17) THEN
            CONTINUE;
        END IF;
        -- The last saved projection carries the business facts. Recognize
        -- the discarded browser-operation envelope and its logical clock.
        IF k ~ '^inv:op:v1:[a-f0-9-]{36}$' AND v->>'id'=substring(k FROM 11)
           AND coalesce(v->>'clock','') ~ '^[1-9][0-9]{0,14}$' AND jsonb_typeof(v->'changes')='array' THEN
            CONTINUE;
        END IF;
        RAISE EXCEPTION 'Unsupported or conflicting Inventory journal record' USING ERRCODE='22023';
    END LOOP;
    RETURN jsonb_build_object('stocktake',entries->'inv:counts:v1','takeout',entries->'inv:takeout:v1','restorePoints',restore_points);
END
$$;

CREATE FUNCTION webos_inventory.backup_editions(doc jsonb) RETURNS TABLE(scope text,backup jsonb)
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
    SELECT ''::text,doc->'backup'
    UNION ALL
    SELECT p->>'id',p->'backup' FROM jsonb_array_elements(doc#>'{workspace,restorePoints}') p
$$;

CREATE FUNCTION webos_inventory.canonical_stockroom(doc jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog SET jit=off AS $$
DECLARE workspace jsonb; photo jsonb; path text; body bytea; referenced text[]; paths text[]:='{}';
    pictures jsonb:='[]'; files jsonb:='{}'; entry record;
BEGIN
    IF jsonb_typeof(doc) IS DISTINCT FROM 'object' OR doc->'app' IS DISTINCT FROM '"inventory"'
       OR doc->'version' IS DISTINCT FROM '1' OR jsonb_typeof(doc->'projectId') IS DISTINCT FROM 'string'
       OR (doc->>'projectId') !~ '^[A-Za-z0-9_-]{1,128}$'
       OR doc-ARRAY['app','version','projectId','backup','workspace','journal','photos','files']<>'{}'
       OR (doc?'journal')=(doc?'workspace') OR jsonb_typeof(doc->'photos') IS DISTINCT FROM 'array'
       OR jsonb_typeof(doc->'files') IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'Invalid Inventory project or working format' USING ERRCODE='22023';
    END IF;
    PERFORM webos_inventory.validate_backup(doc->'backup');
    workspace:=CASE WHEN doc?'workspace' THEN doc->'workspace'
                ELSE webos_inventory.legacy_workspace(doc->'journal',doc#>'{backup,data}') END;
    IF jsonb_typeof(workspace) IS DISTINCT FROM 'object' OR NOT workspace?&ARRAY['stocktake','takeout','restorePoints']
       OR workspace-ARRAY['stocktake','takeout','restorePoints']<>'{}'
       OR (workspace->'stocktake'<>'null' AND jsonb_typeof(workspace#>'{stocktake,rows}') IS DISTINCT FROM 'array')
       OR (workspace->'takeout'<>'null' AND jsonb_typeof(workspace#>'{takeout,lines}') IS DISTINCT FROM 'array')
       OR jsonb_typeof(workspace->'restorePoints') IS DISTINCT FROM 'array' OR jsonb_array_length(workspace->'restorePoints')>3
       OR EXISTS(SELECT FROM jsonb_array_elements(workspace->'restorePoints') p
                 WHERE coalesce(p->>'id','') !~ '^[A-Za-z0-9_-]{1,128}$' OR jsonb_typeof(p->'reason') IS DISTINCT FROM 'string'
                 OR p-ARRAY['id','reason','backup']<>'{}')
       OR EXISTS(SELECT FROM jsonb_array_elements(workspace->'restorePoints') p GROUP BY p->>'id' HAVING count(*)>1) THEN
        RAISE EXCEPTION 'Invalid Inventory draft or restore points' USING ERRCODE='22023';
    END IF;
    doc:=(doc-'journal')||jsonb_build_object('workspace',workspace);
    FOR entry IN SELECT backup FROM webos_inventory.backup_editions(doc) WHERE scope<>'' LOOP
        PERFORM webos_inventory.validate_backup(entry.backup);
    END LOOP;
    SELECT coalesce(array_agg(DISTINCT p->>'imagePath'),'{}') INTO referenced
       FROM webos_inventory.backup_editions(doc) d CROSS JOIN LATERAL jsonb_array_elements(d.backup#>'{data,products}') p
       WHERE nullif(p->>'imagePath','') IS NOT NULL;
    FOR photo IN SELECT r FROM jsonb_array_elements(doc->'photos') r ORDER BY r->>'path' COLLATE "C" LOOP
        path:=photo->>'path';
        IF path IS NULL OR path=ANY(paths) OR path<>ALL(referenced)
           OR coalesce(photo->>'type','') NOT IN ('image/webp','image/png','image/jpeg','image/gif','image/avif')
           OR photo-ARRAY['path','type','size']<>'{}' OR jsonb_typeof(doc->'files'->path) IS DISTINCT FROM 'string'
           OR jsonb_typeof(photo->'size') IS DISTINCT FROM 'number' THEN
            RAISE EXCEPTION 'Invalid Inventory photo reference' USING ERRCODE='22023';
        END IF;
        body:=decode(doc->'files'->>path,'base64');
        IF octet_length(body)<1 OR to_jsonb(octet_length(body))<>photo->'size' THEN
            RAISE EXCEPTION 'Inventory photo size does not match its bytes' USING ERRCODE='22023';
        END IF;
        paths:=array_append(paths,path);
        pictures:=pictures||jsonb_build_array(photo);
        files:=files||jsonb_build_object(path,replace(encode(body,'base64'),chr(10),''));
    END LOOP;
    IF cardinality(paths)<>cardinality(referenced) OR files IS DISTINCT FROM doc->'files' THEN
        RAISE EXCEPTION 'Inventory project photo files differ from the references' USING ERRCODE='22023';
    END IF;
    RETURN (doc-ARRAY['photos','files'])||jsonb_build_object('photos',pictures,'files',files);
END
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA webos_inventory FROM PUBLIC;
COMMIT;
