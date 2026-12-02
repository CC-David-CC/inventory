BEGIN;

-- Derive retention from committed operations and counted stock. Working
-- baskets, in-progress counts and rolling restore points are editor state.
CREATE FUNCTION webos_inventory.stockroom_evidence(who text,file_id uuid,edition bigint) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog SET jit=off AS $$
    WITH facts AS MATERIALIZED (
        SELECT f.path,f.slot,f.kind,f.value,f.minor
        FROM webos_inventory.field_fact f
        WHERE (f.subject,f.item)=(who,file_id) AND f.since<=edition AND (f.until IS NULL OR edition<f.until)
          AND f.path[1:2]=ARRAY['k:backup','k:data']
    ), balances AS MATERIALIZED (
        SELECT s.product,s.location,s.expires,s.quantity FROM webos_inventory.stock_fact s
        WHERE (s.subject,s.item,s.scope)=(who,file_id,'') AND s.since<=edition AND (s.until IS NULL OR edition<s.until)
    ), orders AS (
        SELECT f.path[1:4] AS path FROM facts f
        WHERE f.path[3]='k:orders' AND cardinality(f.path)=5 AND f.path[5]='k:status'
          AND f.value IN ('"ordered"','"partial"','"received"','"closed"','"cancelled"')
    ), history AS (
        SELECT f.path,f.slot,f.kind,f.value,f.minor
        FROM facts f
        WHERE (f.path[3] IN ('k:activity','k:stocktakes') AND cardinality(f.path)>=4)
           OR (f.path[3]='k:archives' AND cardinality(f.path)>=5)
           OR EXISTS(SELECT FROM orders o WHERE o.path=f.path[1:4])
           OR (f.path[3]='k:products' AND f.path[5] IN ('k:unit','k:trackExpiry')
               AND EXISTS(SELECT FROM balances b WHERE f.path[4]='i:'||b.product))
    ), combined AS (
        SELECT (SELECT jsonb_agg(jsonb_build_array(h.path,h.slot,h.kind,h.value,h.minor) ORDER BY h.path) FROM history h) AS history,
               (SELECT jsonb_agg(jsonb_build_array(b.product,b.location,b.expires,b.quantity)
                  ORDER BY b.product,b.location,b.expires) FROM balances b) AS balances,
               (SELECT value FROM facts f WHERE f.path=ARRAY['k:backup','k:data','k:settings','k:currency']) AS currency
    )
    SELECT encode(sha256(convert_to(jsonb_build_array(history,balances,currency)::text,'UTF8')),'hex')
    FROM combined WHERE history IS NOT NULL OR balances IS NOT NULL
$$;
REVOKE ALL ON FUNCTION webos_inventory.stockroom_evidence(text,uuid,bigint) FROM PUBLIC;

CREATE VIEW webos_inventory.receipt_editions AS
WITH boundaries AS (
    SELECT r.subject,r.id AS item,r.ordinal,webos_inventory.stockroom_evidence(r.subject,r.id,r.ordinal) AS evidence,
           lag(webos_inventory.stockroom_evidence(r.subject,r.id,r.ordinal)) OVER (
               PARTITION BY r.subject,r.id ORDER BY r.ordinal) AS previous
    FROM webos_files.revision r
    WHERE r.codec='inventory/1-json-1'
      AND NOT EXISTS(SELECT FROM webos_teams.working_copy w WHERE (w.worker,w.item)=(r.subject,r.id))
)
SELECT subject,item,ordinal FROM boundaries WHERE evidence IS DISTINCT FROM previous
UNION
SELECT subject,item,ordinal FROM webos_inventory.delivery;
REVOKE ALL ON webos_inventory.receipt_editions FROM PUBLIC;

-- A never-used stockroom link may be removed independently from the till
-- and its Accounting history. A used link remains anchored by its events.
CREATE FUNCTION webos_inventory.release_unused_stockroom_link() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE routes uuid[];
BEGIN
    IF NOT EXISTS(SELECT FROM webos_files.retired_home h WHERE h.subject=OLD.owner_subject) THEN RETURN OLD; END IF;
    SELECT array_agg(r.route) INTO routes FROM webos_inventory.till_route r
    WHERE (r.business,r.destination)=(OLD.business,OLD.project)
      AND NOT EXISTS(SELECT FROM webos_pos.stock_event e WHERE e.route=r.route);
    DELETE FROM webos_inventory.till_product WHERE route=ANY(routes);
    DELETE FROM webos_inventory.till_route WHERE route=ANY(routes);
    RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION webos_inventory.release_unused_stockroom_link() FROM PUBLIC;
CREATE TRIGGER release_unused_stockroom_link BEFORE DELETE ON webos_teams.project
FOR EACH ROW WHEN (OLD.kind='inventory') EXECUTE FUNCTION webos_inventory.release_unused_stockroom_link();

CREATE FUNCTION webos_inventory.purge_unreferenced_editions(who text,file_id uuid,protected bigint[])
RETURNS TABLE(ordinals bigint[],attachments text[],pending boolean)
LANGUAGE plpgsql SET search_path=pg_catalog SET jit=off AS $$
DECLARE previous_digests text[];
BEGIN
    IF NOT EXISTS(SELECT FROM webos_files.retired_home h WHERE h.subject=who) THEN
        RAISE EXCEPTION 'Inventory cleanup requires a retired Files home' USING ERRCODE='42501';
    END IF;
    SELECT array_agg(r.ordinal ORDER BY r.ordinal) INTO ordinals FROM webos_files.revision r
    WHERE (r.subject,r.id)=(who,file_id) AND NOT r.ordinal=ANY(protected);
    pending:=false;
    IF ordinals IS NULL THEN RETURN NEXT; RETURN; END IF;

    SELECT array_agg(DISTINCT a.digest) INTO previous_digests
    FROM webos_inventory.photo_fact a WHERE (a.subject,a.item)=(who,file_id);
    PERFORM webos_files.prune_temporal_periods('webos_inventory.field_fact',who,file_id,protected);
    PERFORM webos_files.prune_temporal_periods('webos_inventory.stock_fact',who,file_id,protected);
    PERFORM webos_files.prune_temporal_periods('webos_inventory.photo_fact',who,file_id,protected);
    SELECT array_agg(candidate) INTO attachments FROM unnest(previous_digests) d(candidate)
    WHERE NOT EXISTS(SELECT FROM webos_inventory.photo_fact a WHERE (a.subject,a.item,a.digest)=(who,file_id,candidate));
    RETURN NEXT;
END;
$$;

CREATE FUNCTION webos_inventory.purge_private_project(who text,file_id uuid) RETURNS text[]
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF EXISTS(SELECT FROM webos_inventory.receipt_editions d WHERE (d.subject,d.item)=(who,file_id)) THEN
        RAISE EXCEPTION 'Accepted Inventory evidence must be retained' USING ERRCODE='23503';
    END IF;
    RETURN (SELECT r.attachments FROM webos_inventory.purge_unreferenced_editions(who,file_id,'{}') r);
END;
$$;
REVOKE ALL ON FUNCTION webos_inventory.purge_unreferenced_editions(text,uuid,bigint[]),
    webos_inventory.purge_private_project(text,uuid) FROM PUBLIC;
INSERT INTO webos_files.private_project_cleanup(app,function_schema,function_name,edition_function,receipt_editions,capture_full_project)
VALUES('inventory','webos_inventory','purge_private_project','purge_unreferenced_editions','webos_inventory.receipt_editions',false);

COMMIT;
