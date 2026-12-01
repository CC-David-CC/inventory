"""Authorize Inventory through the existing signed WebOS Files principal."""
import base64
import re
from uuid import UUID

from webos_storage.policy import Denied, exact, parts
from webos_storage.team_projects import TEAM_CATALOG_FIELDS, TEAM_FIELDS, dispatch_project


MAX_PROJECT_BYTES = 32 * 1024 * 1024
PROJECT_FIELDS = {
    'project-list': ('after',),
    'project-open': ('project', 'expectedRevision'),
    'project-save': ('project', 'title', 'expectedRevision', 'data'),
}


def identifier(value):
    try:
        if isinstance(value, str) and str(UUID(value)) == value:
            return value
    except ValueError:
        pass
    raise Denied('Expected an immutable project or business ID')


def project_revision(project, value):
    if not isinstance(value, str) or not re.fullmatch(re.escape(project) + r'\.[1-9][0-9]{0,18}', value):
        raise Denied('Expected the accepted project revision')


def receipt(row):
    item, title, revision, digest, size = row[:5]
    return {'id':str(item), 'title':title, 'acceptedRevision':revision, 'sha256':digest, 'bytes':size}


def notify(store, principal):
    if store.on_project_activity:
        store.on_project_activity(principal)


def project_request(store, principal, request):
    operation = request['operation']
    exact(request, ('resource', 'operation', *PROJECT_FIELDS[operation]))
    if operation == 'project-list':
        after = request['after']
        with store.tree(principal) as db:
            rows = db.execute('SELECT * FROM webos_inventory.list_projects(%s)',
                              (None if after is None else identifier(after),)).fetchall()
        return {'projects':[receipt(row) for row in rows[:64]], 'next':str(rows[63][0]) if len(rows)>64 else None}
    project = identifier(request['project'])
    expected = request['expectedRevision']
    if expected is not None:
        project_revision(project, expected)
    if operation == 'project-open':
        with store.tree(principal) as db:
            row = db.execute('SELECT * FROM webos_inventory.open_project(%s,%s)', (project,expected)).fetchone()
        return {**receipt(row), 'data':base64.b64encode(row[5]).decode('ascii')}

    title, encoded = request['title'], request['data']
    if not isinstance(title,str) or title != title.strip() or not 1 <= len(title) <= 120:
        raise Denied('Expected a stockroom name')
    if not isinstance(encoded,str) or not 0 < len(encoded) <= 4*((MAX_PROJECT_BYTES+2)//3):
        raise Denied('Expected a bounded stockroom')
    try:
        data = base64.b64decode(encoded, validate=True)
    except ValueError:
        raise Denied('Invalid stockroom encoding') from None
    with store.mutation(principal) as db:
        row = db.execute('SELECT * FROM webos_inventory.save_project(%s,%s,%s,%s)',(project,title,expected,data)).fetchone()
    notify(store,principal)
    return receipt(row)



def dispatch(store, principal, request):
    if principal.kind != 'registered' or request.get('resource') != 'inventory':
        raise Denied('Sign in for managed stockrooms')
    operation = request.get('operation')
    if not isinstance(operation,str):
        raise Denied('Unknown Inventory command')
    if operation in PROJECT_FIELDS:
        return project_request(store,principal,request)
    if operation in TEAM_FIELDS or operation in TEAM_CATALOG_FIELDS:
        result = dispatch_project(store,principal,request,app='inventory',catalog_projects=True)
        if operation == 'team-app-submit':
            notify(store,principal)
        return result
    catalog = 'project' in request
    selector = 'project' if catalog else 'path'
    fields = ('resource', 'operation', 'business', selector)
    if operation == 'stock-connect':
        fields += ('revision', 'route', 'location')
    elif operation not in ('stock-options', 'stock-status'):
        raise Denied('Unknown Inventory command')
    exact(request, fields)
    business = identifier(request['business'])
    source = identifier(request['project']) if catalog else list(parts(request['path']))
    with store.tree(principal) as db:
        if operation == 'stock-options':
            query = ('SELECT webos_inventory.catalog_till_options(%s,%s)' if catalog else
                     'SELECT webos_inventory.till_options(%s,%s)')
            options, = db.execute(query,(business,source)).fetchone()
            return {'options': options}
        if operation == 'stock-status':
            query = ('SELECT webos_inventory.catalog_posting_status(%s,%s)' if catalog else
                     'SELECT webos_inventory.posting_status(%s,%s)')
            status, = db.execute(query,(business,source)).fetchone()
            return {'status': status}
        revision, location = request['revision'], request['location']
        if any(not isinstance(value,str) or not 1 <= len(value) <= 128 for value in (revision,location)):
            raise Denied('Expected the accepted stockroom revision and location')
        if catalog:
            project_revision(source,revision)
        query = ('SELECT webos_inventory.connect_catalog_till(%s,%s,%s,%s,%s)' if catalog else
                 'SELECT webos_inventory.connect_till(%s,%s,%s,%s,%s)')
        route, = db.execute(query,(business,source,revision,identifier(request['route']),location)).fetchone()
    return {'route': str(route)}
