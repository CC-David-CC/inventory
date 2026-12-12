"""Inventory request dispatcher with an in-memory substitute for the SQL functions.
The browser test supplies synthetic identities and invokes this module over stdio.
"""

import json
import sys
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server import TRANSFER_WRITES, Denied, dispatch


def uid(n):
    return str(UUID(int=n))


team, project, fleet, second = map(uid, range(1, 5))
workers = {
    role: "user:" + uid(i)
    for i, role in enumerate(["manager", "sender", "carrier", "receiver", "observer"], 10)
}
locations = [
    {"id": "east", "name": "East"},
    {"id": "west", "name": "West"},
    {"id": "empty", "name": "Annex"},
]
products = [
    {"id": "pear", "sku": "P1", "name": "Pear", "unit": "each", "stock": {"east": 5, "west": 0}},
    {"id": "rice", "sku": "R1", "name": "Rice", "unit": "kg", "stock": {"east": 6.25, "west": 0}},
]


def require(condition, message="This transfer is unavailable for your assignment"):
    if not condition:
        raise Denied(message)


class Store:
    def __init__(self):
        self.calls = []
        self.events = []
        self.orders = {}
        self.on_project_activity = lambda principal: self.events.append(principal.sub)
        self.deny = False
        self.role = "manager"

    @contextmanager
    def tree(self, principal):
        require(principal.sub == workers[self.role])
        require(self.op not in TRANSFER_WRITES)
        yield self

    @contextmanager
    def mutation(self, principal):
        require(principal.sub == workers[self.role] and self.op in TRANSFER_WRITES)
        require(not self.deny)
        yield self

    def execute(self, sql, values):
        assert sql.startswith("SELECT webos_inventory." + self.op.replace("-", "_") + "(")
        self.calls.append(self.op)
        result = self.transition(*[str(a) if isinstance(a, UUID) else getattr(a, "obj", a) for a in values])
        return SimpleNamespace(fetchone=lambda: (result,))

    def transition(self, *values):
        op = self.op.removeprefix("branch-transfer-")
        rows = list(reversed(list(self.orders.values())))
        if op == "list":
            businesses = [{"id": team, "name": "Orchard Co"}] if self.role == "manager" else []
            visible = rows if self.role != "observer" else []
            return {
                "businesses": businesses,
                "transfers": [
                    {k: r[k] for k in ("id", "owner", "origin", "destination", "reference", "state")}
                    for r in visible[:100]
                ],
            }
        if op in ["options", "plan"]:
            require(self.role == "manager")
            require(
                tuple(values[-3:] if op == "options" else values[1:4]) == (team, project, project + ".1"),
                "Stale stockroom",
            )
            if op == "options":
                return {
                    "locations": locations,
                    "products": products,
                    "workers": [
                        {"id": workers[r], "name": r, "fleet": r == "carrier"}
                        for r in ("sender", "carrier", "receiver")
                    ],
                }
            ident, _, _, revision, origin, destination, sender, carrier, receiver, items = values
            require(
                (origin, destination) == ("east", "west") and sender != receiver,
                "Choose distinct branches and storekeepers",
            )
            require([sender, carrier, receiver] == [workers[r] for r in ("sender", "carrier", "receiver")])
            lines = []
            for line in items:
                p = next(p for p in products if p["id"] == line["product"])
                amount = line["quantity"]
                require(
                    0 < amount <= p["stock"][origin] and (p["unit"] != "each" or int(amount) == amount),
                    "Insufficient stock",
                )
                lines.append(dict(line, name=p["name"], sku=p["sku"], unit=p["unit"], inTransit=0))
            self.orders[ident] = {
                "id": ident,
                "reference": "BT-" + ident.upper(),
                "state": "planned",
                "owner": "Orchard Co",
                "origin": "East",
                "destination": "West",
                "workers": {r: r for r in workers},
                "revisions": {"planned": revision},
                "lines": lines,
            }
        ident = values[0]
        require(self.role != "observer" and ident in self.orders)
        row = self.orders[ident]
        if op == "cancel":
            require(self.role == "manager" and row["state"] == "planned")
            row["state"] = "canceled"
        elif op in ["dispatch", "receive"]:
            sending = op == "dispatch"
            require(
                (self.role, row["state"])
                == (("sender", "planned") if sending else ("receiver", "at_destination"))
            )
            for line in row["lines"]:
                p = next(p for p in products if p["id"] == line["product"])
                amount = line["quantity"]
                if sending:
                    require(p["stock"]["east"] >= amount)
                    p["stock"]["east"] -= amount
                    line["inTransit"] = amount
                else:
                    p["stock"]["west"] += amount
                    line["inTransit"] = 0
            row["state"] = "dispatched" if sending else "received"
            row["revisions"]["dispatch" if sending else "receipt"] = project + (".2" if sending else ".3")
        elif op == "fleet":
            _, phase, job, rev = values
            leaving = phase == "departed"
            require(self.role == "carrier" and row["state"] == ("dispatched" if leaving else "en_route"))
            require(job == fleet and rev == fleet + (".1" if leaving else ".2"), "No matching signed event")
            row["fleetProject"] = job
            row["state"] = "en_route" if leaving else "at_destination"
            row["revisions"]["departure" if leaving else "delivery"] = rev
        return dict(row, roles=[self.role])

    def run(self, op, args):
        if op == "inspect":
            return {"calls": self.calls, "events": self.events, "orders": self.orders, "products": products}
        if op == "role":
            self.role = args["role"]
            self.deny = args.get("deny", False)
            return None
        if op == "project-list":
            require(self.role == "carrier" and args["resource"] == "fleet")
            delivered = next(reversed(self.orders.values()))["state"] == "en_route"
            return {
                "projects": [
                    {"id": second, "title": "Unmatched route", "acceptedRevision": second + ".1"},
                    {
                        "id": fleet,
                        "title": "Orchard delivery",
                        "acceptedRevision": fleet + (".2" if delivered else ".1"),
                    },
                ],
                "next": None,
            }
        self.op = op
        principal = SimpleNamespace(kind="registered", sub=workers[self.role])
        return dispatch(self, principal, dict(args, operation=op))


if __name__ == "__main__":
    store = Store()
    for line in sys.stdin:
        try:
            reply = {"result": store.run(*json.loads(line))}
        except Denied as error:
            reply = {"denied": str(error)}
        print(json.dumps(reply), flush=True)
