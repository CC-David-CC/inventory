BEGIN;

-- A configured stockroom has one authorized manager who can advance the
-- queue. Serialize acceptance with expiry of that destination account.
CREATE FUNCTION webos_inventory.lock_till_destination() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE destination_owner text;
BEGIN
    SELECT p.owner_subject INTO destination_owner
    FROM webos_inventory.till_route r JOIN webos_teams.project p ON (p.business,p.project)=(r.business,r.destination)
    WHERE r.route=NEW.route;
    IF NOT FOUND THEN RETURN NEW; END IF;
    PERFORM FROM webos_identity.account a WHERE a.subject=destination_owner FOR SHARE;
    IF NOT FOUND OR EXISTS(SELECT FROM webos_ledger.retired r WHERE r.subject=destination_owner) THEN
        RAISE EXCEPTION 'The Inventory destination account has retired' USING ERRCODE='WF409';
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION webos_inventory.lock_till_destination() FROM PUBLIC;
CREATE TRIGGER lock_till_stock_destination BEFORE INSERT ON webos_pos.stock_event
FOR EACH ROW EXECUTE FUNCTION webos_inventory.lock_till_destination();

CREATE FUNCTION webos_inventory.wait_for_till_stock() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF EXISTS(
        SELECT FROM webos_teams.project p JOIN webos_inventory.till_route r
          ON (r.business,r.destination)=(p.business,p.project)
        JOIN webos_pos.stock_event e USING(route)
        WHERE p.kind='inventory' AND p.owner_subject=NEW.subject
          AND NOT EXISTS(SELECT FROM webos_inventory.delivery d WHERE d.event=e.id)
    ) THEN
        RAISE EXCEPTION 'Accepted till stock movements are still awaiting delivery' USING ERRCODE='P4805';
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION webos_inventory.wait_for_till_stock() FROM PUBLIC;
CREATE TRIGGER wait_for_till_stock BEFORE INSERT ON webos_ledger.retired
FOR EACH ROW EXECUTE FUNCTION webos_inventory.wait_for_till_stock();

-- The retiring POS till may be removed before its Inventory destination.
-- Used routes keep their receipt and mapping independently of the listing.
CREATE FUNCTION webos_inventory.release_unused_till_link() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF NOT EXISTS(SELECT FROM webos_teams.project p JOIN webos_files.retired_home h ON h.subject=p.owner_subject
                  WHERE (p.business,p.project)=(OLD.business,OLD.project))
        OR EXISTS(SELECT FROM webos_pos.stock_event e WHERE e.route=OLD.route) THEN
        RETURN OLD;
    END IF;
    DELETE FROM webos_inventory.till_product WHERE route=OLD.route;
    DELETE FROM webos_inventory.till_route WHERE route=OLD.route;
    RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION webos_inventory.release_unused_till_link() FROM PUBLIC;
CREATE TRIGGER release_unused_till_stock_link BEFORE DELETE ON webos_pos.till
FOR EACH ROW EXECUTE FUNCTION webos_inventory.release_unused_till_link();

COMMIT;
