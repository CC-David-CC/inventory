"""Exercise isolated Inventory branch workflows with a local WebOS package and simulated PostgreSQL functions."""

import argparse
import hashlib
import json
import os
import subprocess
import sys
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

HOST = """async()=>{
  const {installBranchTransfers}=await import('/native/branch-transfers.mjs');
  const {createCommandRegistry}=await import('/command-registry.mjs');
  const element=document.querySelector('.window-content');
  const project='00000000-0000-0000-0000-000000000002';
  let session, controller;
  window.dirty=false;
  window.mount=role=>{
    if(controller)controller.abort();
    controller=new AbortController();
    session={role};
    element.replaceChildren(Object.assign(document.createElement('div'),{className:'binary-studio-tools'}));
    const studio={element,inspect:()=>({project,title:'Orchard',acceptedRevision:project+'.1',dirty:window.dirty})};
    const registry=window.registry=createCommandRegistry({currentSession:()=>session,currentSubject:()=>session.role});
    const commands=registry.scope({windowId:'1',appId:'inventory',owner:role,isOpen:()=>!controller.signal.aborted});
    const files={request:async(op,args)=>{
      const reply=await invoke(op,args);
      if(reply.denied)throw Error(reply.denied);
      return reply.result;
    }};
    window.end=()=>controller.abort();
    installBranchTransfers(studio,{files,valid:()=>session.role===role},controller.signal,commands);
  };
}"""


@contextmanager
def service(options):
    child = subprocess.Popen(
        [options.service_python, "-B", "-u", str(Path(__file__).with_name("branch_service.py"))],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    )

    def invoke(op, args):
        child.stdin.write(json.dumps([op, args]) + "\n")
        child.stdin.flush()
        reply = child.stdout.readline()
        if not reply:
            raise RuntimeError("Offline Inventory fixture stopped")
        return json.loads(reply)

    try:
        yield invoke
    finally:
        child.stdin.close()
        assert child.wait(timeout=8) == 0


def run(browser, args, width, invoke):
    phone = width < 600
    out = args.evidence / f"{args.renderer}-{width}"
    out.mkdir(parents=True, exist_ok=True)
    record = {"browser": browser.version, "ok": [], "errors": [], "width": width, "source": args.source}
    config = json.loads((args.manifest or args.viewer / "assets/desktop/apps.json").read_text())
    package = next(app for app in config["apps"] if app["id"] == "inventory")
    entry = (args.viewer / Path(package["path"]).parent).resolve()
    assert entry.is_relative_to(args.viewer.resolve())
    for key, meta in package["files"].items():
        assert (entry / key).resolve().is_relative_to(entry)
        assert hashlib.sha256((entry / key).read_bytes()).hexdigest() == meta["sha256"], key
    record["verifiedFiles"] = len(package["files"])
    module = (
        Path(__file__).resolve().parents[1] / "public/branch-transfers.mjs"
        if args.source
        else entry / "native/branch-transfers.mjs"
    ).read_bytes()
    record["branchModule"] = hashlib.sha256(module).hexdigest()
    style = (
        Path(__file__).resolve().parents[1] / "webos/inventory-tools.css"
        if args.source
        else entry / "inventory-tools.css"
    ).read_bytes()
    record["inventoryStyle"] = hashlib.sha256(style).hexdigest()
    p = browser.new_page(
        viewport={"width": width, "height": 724 if phone else 840},
        is_mobile=phone,
        has_touch=phone,
        service_workers="block",
    )
    p.set_default_timeout(4500)

    def route(r):
        url = urlsplit(r.request.url)
        if url.netloc == "isolated.invalid":
            if url.path == "/":
                return r.fulfill(
                    content_type="text/html",
                    body='<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/workspace.css"><link rel="stylesheet" href="/inventory-tools.css"><style>body{font:14px system-ui}</style><div class="window-content"></div>',
                )
            if url.path == "/inventory-tools.css":
                return r.fulfill(content_type="text/css", body=style)
            if url.path == "/workspace.css":
                return r.fulfill(content_type="text/css", path=entry / "workspace.css")
            if url.path == "/native/branch-transfers.mjs":
                return r.fulfill(content_type="text/javascript", body=module)
            if url.path == "/command-registry.mjs":
                return r.fulfill(content_type="text/javascript", path=args.registry)
        record["errors"].append("Unexpected request " + url.path)
        r.abort()

    p.context.route("**/*", route)
    p.on("pageerror", lambda err: record["errors"].append(str(err)))
    p.on("console", lambda msg: record["errors"].append(msg.text) if msg.type == "error" else None)
    p.expose_function("invoke", invoke)
    p.goto("https://isolated.invalid/")
    p.evaluate(HOST)
    record["renderer"] = p.evaluate(
        """()=>{let gl=document.createElement('canvas').getContext('webgl2');return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL)}"""
    )
    print(out, record["renderer"])
    assert ("SwiftShader" if args.renderer == "soft" else args.adapter) in record["renderer"]
    if args.renderer == "gpu":
        assert not any(
            name in record["renderer"].lower()
            for name in ["swiftshader", "software", "llvmpipe", "lavapipe"]
        )
    dialog = p.locator("dialog[open]")

    def check(group, condition):
        if not condition:
            raise AssertionError(group)
        record["ok"].append(group)

    def button(name):
        return p.get_by_role("button", name=name, exact=True)

    def field(name):
        return p.get_by_label(name, exact=True)

    def click(name):
        btn = button(name)
        btn.tap() if phone else btn.click()
        p.wait_for_function("!document.querySelector('dialog[open] section[inert]')")

    def role(name):
        invoke("role", {"role": name})
        p.evaluate("role=>mount(role)", name)
        click("Branch transfers")

    def state():
        return invoke("inspect", {})["result"]

    def shot(name):
        p.screenshot(path=out / (name + ".png"))

    def cmd(query):
        return p.evaluate(
            """async args=>{try{return await registry.execute({windowId:'1',command:'find-transfers',args})}catch(error){return {denied:error.message}}}""",
            query,
        )

    def choose(label, text):
        p.get_by_role("combobox", name=label, exact=True).select_option(label=text)

    def nooverflow():
        return dialog.evaluate("el=>el.clientWidth>=el.scrollWidth")

    def plan():
        click("Plan a branch transfer")
        click("Choose business")
        choose("Sending branch", "Annex")
        check("Empty origin offers recovery", "No stock at this branch" in dialog.inner_text())
        choose("Sending branch", "East")
        choose("Receiving branch", "East")
        choose("Sending storekeeper", "sender")
        choose("Receiving storekeeper", "sender")
        choose("Stock item 1", "Pear · P1")
        qty = field("Quantity 1")
        qty.fill("3")
        click("Review transfer plan")
        check("Reject identical branches", "different sending" in dialog.inner_text())
        choose("Receiving branch", "West")
        click("Review transfer plan")
        check("Reject identical storekeepers", "separate receiving" in dialog.inner_text())
        choose("Receiving storekeeper", "receiver")
        for value in ["0", "1.2", "8"]:
            qty.fill(value)
            check("Reject invalid each quantity " + value, not qty.evaluate("el=>el.checkValidity()"))
        qty.fill("3")
        click("Add item")
        choose("Stock item 2", "Pear · P1")
        field("Quantity 2").fill("1")
        click("Review transfer plan")
        check("Reject duplicate stock lines", "once" in dialog.inner_text())
        choose("Stock item 2", "Rice · R1")
        qty2 = field("Quantity 2")
        check("Changing product clears quantity", not qty2.input_value())
        qty2.fill("1.2345")
        check("Reject fourth decimal", not qty2.evaluate("el=>el.checkValidity()"))
        qty2.fill("1.125")
        check(
            "Quantity and availability remain visible",
            "6.25 kg available" in dialog.inner_text() and nooverflow(),
        )
        check("Correcting a line clears prior validation", not dialog.locator("header p").inner_text())
        if phone:
            check(
                "Phone controls are at least 44 px tall",
                dialog.locator("button,select,input").evaluate_all(
                    "els=>els.every(el=>el.offsetHeight>=44)"
                ),
            )
        shot("plan")
        count = len(state()["orders"])
        click("Review transfer plan")
        check(
            "Review has selected route and quantities before saving",
            len(state()["orders"]) == count
            and "1.125 kg" in dialog.inner_text()
            and "East → West" in dialog.inner_text(),
        )
        click("Edit transfer plan")
        check("Edit preserves quantities", qty2.input_value() == "1.125")
        click("Review transfer plan")
        click("Save transfer plan")
        check(
            "Save creates one plan without moving stock",
            len(state()["orders"]) == count + 1 and state()["products"][0]["stock"]["east"] == 5,
        )
        return next(reversed(state()["orders"]))

    def search_and_open(query):
        field("Find a transfer").fill(query)
        found = cmd({"query": query})
        cards = p.locator("article:visible")
        check(
            "UI and agent search agree for " + query,
            cards.count() == found["total"] == 1
            and found["transfers"][0]["reference"] in cards.inner_text(),
        )
        click("Open transfer")

    try:
        role("observer")
        check(
            "Unassigned user has no plan or transfer",
            not button("Plan a branch transfer").count() and cmd({"query": "east"})["total"] == 0,
        )
        role("manager")
        p.evaluate("window.dirty=true")
        click("Plan a branch transfer")
        check(
            "Dirty projects cannot submit plans",
            "Open and save" in dialog.inner_text() and not state()["orders"],
        )
        p.evaluate("window.dirty=false")
        canceled = plan()
        check("Manager cannot sign dispatch", not button("Sign dispatch").count())
        click("Cancel transfer plan")
        check("Cancellation requires confirmation", state()["orders"][canceled]["state"] == "planned")
        click("Back to transfer")
        click("Cancel transfer plan")
        click("Confirm cancellation")
        check(
            "Manager cancellation releases no stock",
            state()["orders"][canceled]["state"] == "canceled" and not state()["events"],
        )
        click("All transfers")
        current = plan()
        role("sender")
        check(
            "Invalid agent requests rejected",
            all(
                "denied" in cmd(q)
                for q in [{"query": " "}, {"query": "a" * 121}, {"query": "east", "dispatch": True}]
            ),
        )
        search_and_open("East READY")
        check("Sender cannot cancel", not button("Cancel transfer plan").count())
        click("All transfers")
        check("Directory search persists", field("Find a transfer").input_value() == "East READY")
        click("Open transfer")
        click("Sign dispatch")
        check("No movement before confirmation", not state()["events"] and nooverflow())
        check(
            "Focus stays on Back before signing",
            button("Back to transfer").evaluate("el=>el===document.activeElement"),
        )
        shot("dispatch-review")
        invoke("role", {"role": "sender", "deny": True})
        click("Confirm dispatch")
        check(
            "Revoked authority prevents dispatch",
            "unavailable" in dialog.inner_text() and not state()["events"],
        )
        click("Back to transfer")
        invoke("role", {"role": "sender"})
        click("Sign dispatch")
        click("Confirm dispatch")
        row = state()["orders"][current]
        check(
            "Dispatch updates origin and in-transit once",
            row["state"] == "dispatched"
            and state()["products"][0]["stock"] == {"east": 2, "west": 0}
            and row["lines"][1]["inTransit"] == 1.125,
        )
        role("carrier")
        search_and_open("fleet pending")
        click("Link Fleet departure")
        choose("Signed Fleet project", "Unmatched route")
        click("Attach Fleet departure")
        check(
            "Unmatched Fleet evidence rejected",
            state()["orders"][current]["state"] == "dispatched"
            and "No matching signed event" in dialog.inner_text(),
        )
        choose("Signed Fleet project", "Orchard delivery")
        click("Attach Fleet departure")
        check("Carrier departure recorded", state()["orders"][current]["state"] == "en_route")
        click("Link Fleet delivery")
        check(
            "Delivery locked to same project",
            p.get_by_role("combobox", name="Signed Fleet project").locator("option").count() == 2,
        )
        click("Attach Fleet delivery")
        check(
            "Delivery waits for receiver",
            state()["orders"][current]["state"] == "at_destination"
            and not button("Sign branch receipt").count(),
        )
        check(
            "Waiting role identifies the receiving worker",
            "Waiting for receiver to sign the branch receipt" in dialog.inner_text(),
        )
        role("receiver")
        search_and_open("awaiting receipt")
        click("Sign branch receipt")
        click("Back to transfer")
        check("Receipt preview leaves goods in transit", len(state()["events"]) == 1)
        click("Sign branch receipt")
        click("Confirm receipt")
        st = state()
        check(
            "Final totals and two stock notifications reconcile",
            len(st["events"]) == 2
            and st["products"][0]["stock"] == {"east": 2, "west": 3}
            and st["products"][1]["stock"] == {"east": 5.125, "west": 1.125},
        )
        check("Receipt cannot be repeated", not button("Sign branch receipt").count())
        click("Close")
        click("Branch transfers")
        search_and_open("received WEST")
        check(
            "Closed and reopened details have no horizontal overflow",
            nooverflow() and "Received" in dialog.inner_text(),
        )
        shot("received")
        dialog.locator("summary").click()
        check(
            "All five stockroom and Fleet editions remain accessible",
            dialog.locator("details dd").count() == 8 and nooverflow(),
        )
        p.evaluate("end()")
        check("Command unavailable after close", "denied" in cmd({"query": "east"}))
        assert not record["errors"]
    except Exception:
        shot("failure")
        raise
    finally:
        record["storage"] = state()
        (out / "report.json").write_text(json.dumps(record, indent=2))
        print(len(record["ok"]), record["errors"])
        p.context.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("viewer", type=Path)
    parser.add_argument("registry", type=Path)
    parser.add_argument("evidence", type=Path)
    parser.add_argument("--manifest", type=Path)
    parser.add_argument("--source", action="store_true")
    parser.add_argument("--service-python", default=sys.executable)
    parser.add_argument("--renderer", choices=["gpu", "soft"], required=True)
    parser.add_argument("--adapter")
    parser.add_argument("--widths", type=int, nargs="+", default=[390, 1280])
    args = parser.parse_args()
    if not __debug__ or (args.renderer == "gpu" and not args.adapter):
        parser.error("Run with assertions and specify a GPU adapter")
    os.umask(0o077)
    with sync_playwright() as pw:
        flags = (
            ["--enable-gpu", "--ignore-gpu-blocklist", "--use-gl=angle", "--use-angle=gl"]
            if args.renderer == "gpu"
            else ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"]
        )
        b = pw.chromium.launch(
            channel="chromium",
            headless=True,
            args=flags + ["--disable-background-networking", "--disable-component-update"],
        )
        try:
            for width in args.widths:
                with service(args) as invoke:
                    run(b, args, width, invoke)
        finally:
            b.close()


if __name__ == "__main__":
    main()
