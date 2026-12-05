BEGIN;

ALTER FUNCTION webos_inventory.validate_backup(jsonb) RENAME TO validate_backup_before_meal_plans;

CREATE FUNCTION webos_inventory.validate_backup(backup jsonb) RETURNS void
LANGUAGE plpgsql STABLE SET search_path=pg_catalog SET jit=off AS $$
DECLARE data jsonb:=backup->'data'; plans jsonb:=coalesce(data->'mealPlans','[]'); plan jsonb; ingredient jsonb;
BEGIN
    PERFORM webos_inventory.validate_backup_before_meal_plans(backup);
    IF jsonb_typeof(plans) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'Invalid pantry meal requests' USING ERRCODE='22023';
    END IF;
    IF EXISTS(SELECT FROM jsonb_array_elements(plans) a GROUP BY a->>'id' HAVING count(*)>1) THEN
        RAISE EXCEPTION 'Duplicate pantry meal request' USING ERRCODE='22023';
    END IF;
    FOR plan IN SELECT x FROM jsonb_array_elements(plans) x LOOP
        IF jsonb_typeof(plan) IS DISTINCT FROM 'object'
            OR coalesce(plan->>'id','') !~ '^[A-Za-z0-9_-]{1,128}$'
            OR coalesce(plan->>'locationId','') !~ '^[A-Za-z0-9_-]{1,128}$'
            OR jsonb_typeof(plan->'name') IS DISTINCT FROM 'string'
            OR length(btrim(plan->>'name')) NOT BETWEEN 1 AND 120
            OR jsonb_typeof(plan->'neededOn') IS DISTINCT FROM 'string'
            OR NOT coalesce(plan->>'neededOn' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND
                pg_input_is_valid(plan->>'neededOn','date'),false)
            OR jsonb_typeof(plan->'requestedAt') IS DISTINCT FROM 'number'
            OR coalesce(plan->>'requestedAt','') !~ '^[1-9][0-9]{0,14}$'
            OR jsonb_typeof(plan->'lines') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'Invalid pantry meal request' USING ERRCODE='22023';
        END IF;
        IF jsonb_array_length(plan->'lines') NOT BETWEEN 1 AND 100 OR EXISTS(
            SELECT FROM jsonb_array_elements(plan->'lines') a GROUP BY a->>'id' HAVING count(*)>1) THEN
            RAISE EXCEPTION 'Invalid or duplicate pantry ingredients' USING ERRCODE='22023';
        END IF;
        FOR ingredient IN SELECT x FROM jsonb_array_elements(plan->'lines') x LOOP
            IF jsonb_typeof(ingredient) IS DISTINCT FROM 'object'
                OR coalesce(ingredient->>'id','') !~ '^[A-Za-z0-9_-]{1,128}$'
                OR jsonb_typeof(ingredient->'name') IS DISTINCT FROM 'string'
                OR length(btrim(ingredient->>'name')) NOT BETWEEN 1 AND 120
                OR jsonb_typeof(ingredient->'unit') IS DISTINCT FROM 'string'
                OR length(btrim(ingredient->>'unit')) NOT BETWEEN 1 AND 12
                OR jsonb_typeof(ingredient->'qty') IS DISTINCT FROM 'number' THEN
                RAISE EXCEPTION 'Invalid pantry ingredient' USING ERRCODE='22023';
            END IF;
            IF (ingredient->>'qty')::numeric NOT BETWEEN .001 AND 1000000000
                OR round((ingredient->>'qty')::numeric,CASE ingredient->>'unit' WHEN 'each' THEN 0 ELSE 3 END)
                    <> (ingredient->>'qty')::numeric THEN
                RAISE EXCEPTION 'Invalid pantry ingredient quantity' USING ERRCODE='22023';
            END IF;
        END LOOP;
    END LOOP;
    IF EXISTS(SELECT FROM jsonb_array_elements(data->'orders') o WHERE o ? 'mealPlanId'
        AND NOT EXISTS(SELECT FROM jsonb_array_elements(plans) p
            WHERE (p->>'id',p->>'locationId')=(o->>'mealPlanId',o->>'locationId'))) THEN
        RAISE EXCEPTION 'Pantry order must name its meal request and destination' USING ERRCODE='22023';
    END IF;
END
$$;

REVOKE ALL ON FUNCTION webos_inventory.validate_backup(jsonb) FROM PUBLIC;
COMMIT;
