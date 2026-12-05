BEGIN;

CREATE FUNCTION webos_inventory.estate_history(data jsonb) RETURNS SETOF jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
    SELECT a FROM jsonb_array_elements(data->'activity') a
      WHERE a->>'kind'='estate-work' OR a ?| ARRAY['estateWorkId','estateMovement']
    UNION ALL
    SELECT a FROM jsonb_each(data->'archives') m CROSS JOIN LATERAL jsonb_array_elements(m.value) a
      WHERE a->>'kind'='estate-work' OR a ?| ARRAY['estateWorkId','estateMovement']
$$;

ALTER FUNCTION webos_inventory.validate_backup(jsonb) RENAME TO validate_backup_before_estate_work;

CREATE FUNCTION webos_inventory.validate_backup(backup jsonb) RETURNS void
LANGUAGE plpgsql STABLE SET search_path=pg_catalog SET jit=off AS $$
DECLARE entry jsonb; work jsonb; movement text; delta bigint;
    ref_pattern constant text:='^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}\.[1-9][0-9]{0,17}$';
    history jsonb;
BEGIN
    PERFORM webos_inventory.validate_backup_before_estate_work(backup);
    SELECT coalesce(jsonb_agg(a),'[]') INTO history FROM webos_inventory.estate_history(backup->'data') a;
    IF EXISTS(SELECT FROM jsonb_array_elements(history) a WHERE a->>'kind'='estate-work'
              GROUP BY a#>>'{work,visitRevision}' HAVING count(*)>1) THEN
        RAISE EXCEPTION 'Estate work is already recorded for this visit' USING ERRCODE='22023';
    END IF;
    FOR entry IN SELECT a FROM jsonb_array_elements(history) a LOOP
        IF entry->>'kind'='estate-work' THEN
            work:=entry->'work';
            IF entry ?| ARRAY['estateWorkId','estateMovement']
                OR jsonb_typeof(work) IS DISTINCT FROM 'object'
                OR coalesce(work->>'targetKind','') NOT IN ('plot','enclosure','asset')
                OR jsonb_typeof(entry->'name') IS DISTINCT FROM 'string'
                OR length(btrim(entry->>'name')) NOT BETWEEN 1 AND 120
                OR coalesce(entry->>'locationId','') !~ '^[A-Za-z0-9_-]{1,128}$'
                OR jsonb_typeof(entry->'locationName') IS DISTINCT FROM 'string'
                OR length(btrim(entry->>'locationName'))=0
                OR jsonb_typeof(work->'parcel') IS DISTINCT FROM 'string'
                OR length(btrim(work->>'parcel')) NOT BETWEEN 1 AND 160
                OR jsonb_typeof(work->'target') IS DISTINCT FROM 'string'
                OR length(btrim(work->>'target')) NOT BETWEEN 1 AND 160
                OR coalesce(work->>'day','') !~ '^[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}$'
                OR NOT pg_input_is_valid(work->>'day','date')
                OR jsonb_typeof(work->'minutes') IS DISTINCT FROM 'number'
                OR coalesce(work->>'minutes','') !~ '^[0-9]{1,16}$'
                OR coalesce(work->>'propertyRevision','') !~ ref_pattern
                OR coalesce(work->>'visitRevision','') !~ ref_pattern
                OR (work->>'targetKind'='asset' AND coalesce(work->>'assetRevision','') !~ ref_pattern)
                OR (work->>'targetKind'<>'asset' AND work ? 'assetRevision') THEN
                RAISE EXCEPTION 'Invalid estate work record' USING ERRCODE='22023';
            END IF;
            IF (work->>'minutes')::numeric>9007199254740991 THEN
                RAISE EXCEPTION 'Invalid estate labor minutes' USING ERRCODE='22023';
            END IF;
        ELSE
            movement:=entry->>'estateMovement';
            delta:=webos_inventory.units(entry->'delta',entry->>'unit'='each');
            IF coalesce(entry->>'productId','') !~ '^[A-Za-z0-9_-]{1,128}$'
                OR coalesce(movement,'') NOT IN ('feed','supplies','harvest','loss')
                OR NOT EXISTS(SELECT FROM jsonb_array_elements(history) a
                    WHERE a->>'kind'='estate-work' AND (a->>'id',a->>'locationId')=(entry->>'estateWorkId',entry->>'locationId'))
                OR (movement='harvest' AND (delta<=0 OR entry->>'kind' IS DISTINCT FROM 'add'))
                OR (movement<>'harvest' AND (delta>=0 OR entry->>'kind' IS DISTINCT FROM 'remove'
                    OR entry->>'reason' IS DISTINCT FROM CASE movement WHEN 'loss' THEN 'lost' ELSE 'internal' END)) THEN
                RAISE EXCEPTION 'Invalid estate stock movement' USING ERRCODE='22023';
            END IF;
        END IF;
    END LOOP;
END
$$;

CREATE FUNCTION webos_inventory.estate_source(owner_id text,ref text,app text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT convert_from(webos_files.revision_bytes(r.subject,r.id,r.ordinal),'UTF8')::jsonb
    FROM webos_files.revision r JOIN webos_files.project_codec c USING(codec)
    WHERE (r.subject,r.id,r.ordinal,c.app)=(owner_id,split_part(ref,'.',1)::uuid,split_part(ref,'.',2)::bigint,app)
$$;

CREATE FUNCTION webos_inventory.require_estate_references(owner_id text,work jsonb) RETURNS void
LANGUAGE plpgsql STABLE SET search_path=pg_catalog SET jit=off AS $$
DECLARE property jsonb; equipment jsonb; visit text:=work->>'visitRevision';
BEGIN
    property:=webos_inventory.estate_source(owner_id,work->>'propertyRevision','property-management');
    IF NOT EXISTS(WITH books AS (
            SELECT property->'collections' AS data WHERE property->>'format' IS DISTINCT FROM 'property-management-portfolio'
            UNION ALL SELECT book#>'{backup,collections}' FROM jsonb_array_elements(property->'books') book
        ) SELECT FROM books CROSS JOIN LATERAL jsonb_array_elements(data->'properties') p
          WHERE p->>'parcelReference'=work->>'parcel' AND (work->>'targetKind'='asset' OR EXISTS(
              SELECT FROM jsonb_array_elements(data->'units') u
                  WHERE (u->>'propertyId',u->>'id')=(p->>'id',work->>'target')))) THEN
        RAISE EXCEPTION 'The Property Management revision must contain the parcel and its space' USING ERRCODE='22023';
    END IF;
    IF work->>'targetKind'='asset' THEN
        equipment:=webos_inventory.estate_source(owner_id,work->>'assetRevision','asset-register');
        IF NOT EXISTS(SELECT FROM jsonb_array_elements(equipment->'assets') a WHERE a->>'serial'=work->>'target') THEN
            RAISE EXCEPTION 'The Asset Register revision must contain the asset serial' USING ERRCODE='22023';
        END IF;
    END IF;
    IF NOT EXISTS(SELECT FROM webos_field_service.visit_receipt r JOIN webos_exchange.file_revision f ON f.revision=r.accepted
        WHERE (f.owner_subject,f.item,f.ordinal)=(owner_id,split_part(visit,'.',1)::uuid,split_part(visit,'.',2)::bigint)) THEN
        RAISE EXCEPTION 'The Field Service revision must be an accepted visit completion' USING ERRCODE='22023';
    END IF;
END
$$;

ALTER FUNCTION webos_inventory.write_native(text,uuid,bigint,jsonb) RENAME TO write_native_before_estate_work;

CREATE FUNCTION webos_inventory.write_native(who text,file_id uuid,edition bigint,doc jsonb) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog SET jit=off AS $$
DECLARE incoming jsonb; prior jsonb:='[]'; carried jsonb:='[]'; entry jsonb; effective_owner text;
BEGIN
    SELECT coalesce(jsonb_agg(a),'[]') INTO incoming FROM webos_inventory.estate_history(doc#>'{backup,data}') a;
    IF edition>1 AND EXISTS(SELECT FROM webos_inventory.field_fact n WHERE (n.subject,n.item)=(who,file_id)
        AND n.until IS NULL AND n.path[1:2]=ARRAY['k:backup','k:data']
        AND (n.path[cardinality(n.path)]='k:estateWorkId' OR n.value='"estate-work"')) THEN
        SELECT coalesce(jsonb_agg(a),'[]') INTO prior FROM webos_inventory.estate_history(
            webos_inventory.read_native(who,file_id,edition-1)#>'{backup,data}') a;
        IF EXISTS(SELECT FROM jsonb_array_elements(prior) old
            WHERE NOT EXISTS(SELECT FROM jsonb_array_elements(incoming) a WHERE a=old)) THEN
            RAISE EXCEPTION 'Accepted estate work and its stock movements must be retained' USING ERRCODE='WF409';
        END IF;
    END IF;
    IF incoming<>'[]' THEN
        SELECT p.owner_subject INTO effective_owner FROM webos_teams.working_copy w
          JOIN webos_teams.project p USING(business,project) WHERE (w.worker,w.item)=(who,file_id);
        IF edition=1 THEN
            -- The team copier binds the local item just after saving edition one.
            -- Only identical, already accepted rows from an assigned source carry forward.
            SELECT coalesce(jsonb_agg(row.entry),'[]') INTO carried FROM webos_teams.document_location p
              JOIN webos_teams.project_grant g USING(business,project)
              CROSS JOIN LATERAL webos_inventory.estate_history(
                  webos_inventory.read_native(p.owner_subject,p.item,p.ordinal)#>'{backup,data}') row(entry)
              WHERE (p.kind,p.document_key,g.subject,g.command)=('inventory',doc->>'projectId',who,'inventory.read-project');
        END IF;
        FOR entry IN SELECT a FROM jsonb_array_elements(incoming) a WHERE a->>'kind'='estate-work'
            AND NOT EXISTS(SELECT FROM jsonb_array_elements(prior||carried) old WHERE old=a) LOOP
            PERFORM webos_inventory.require_estate_references(coalesce(effective_owner,who),entry->'work');
        END LOOP;
        IF EXISTS(SELECT FROM jsonb_array_elements(incoming) a JOIN jsonb_array_elements(prior||carried) old
            ON old->>'kind'='estate-work' AND old->>'id'=a->>'estateWorkId'
            WHERE NOT EXISTS(SELECT FROM jsonb_array_elements(prior||carried) accepted WHERE accepted=a)) THEN
            RAISE EXCEPTION 'Accepted estate work cannot acquire new stock movements' USING ERRCODE='WF409';
        END IF;
    END IF;
    PERFORM webos_inventory.write_native_before_estate_work(who,file_id,edition,doc);
END
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA webos_inventory FROM PUBLIC;
COMMIT;
