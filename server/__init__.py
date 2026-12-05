"""Authorize Inventory through the existing signed WebOS Files principal."""
import base64
from decimal import Decimal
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

REPLENISH_SOURCE = ('business','project','revision')
REPLENISH_CHOICE = (*REPLENISH_SOURCE,'location','product','supplier','window','safety')
REPLENISH_FIELDS = {
    'replenish-list': (),
    'replenish-purchase': ('purchase',),
    'replenish-options': REPLENISH_SOURCE,
    'replenish-review': REPLENISH_CHOICE,
    'replenish-send': ('target',*REPLENISH_CHOICE,'supplierAccount','digest','quantity','unitPrice','note'),
    'replenish-confirm': ('purchase','target','digest'),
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



def replenish_value(request, field):
    value = request[field]
    if field in ('business','project','target','purchase'):
        return UUID(identifier(value))
    if field == 'revision':
        project_revision(identifier(request['project']),value)
        return value
    if field in ('location','product','supplier') and isinstance(value,str) and '\x00' not in value and 1 <= len(value.encode()) <= 240:
        return value
    if field == 'supplierAccount' and isinstance(value,str) and value.startswith('user:'):
        identifier(value[5:])
        return value
    if field == 'window' and type(value) is int and value in (7,14,30):
        return value
    if field == 'safety' and type(value) is int and 0 <= value <= 90:
        return value
    if field == 'digest' and isinstance(value,str) and re.fullmatch(r'[a-f0-9]{64}',value):
        return value
    if field in ('quantity','unitPrice') and isinstance(value,str):
        places = 3 if field == 'quantity' else 2
        if re.fullmatch(r'(0|[1-9][0-9]{0,13})(\.[0-9]{1,'+str(places)+r'})?',value):
            return Decimal(value)
    if field == 'note' and isinstance(value,str) and '\x00' not in value and 1 <= len(value.strip()) <= 600:
        return value.strip()
    raise Denied('Review the branch replenishment form')


def replenish_request(store, principal, request):
    operation = request['operation']
    fields = REPLENISH_FIELDS[operation]
    exact(request,('resource','operation',*fields))
    args = tuple(replenish_value(request,field) for field in fields)
    statement = 'SELECT webos_inventory.'+operation.replace('-','_')+'('+','.join('%s' for _ in fields)+')'
    transaction = store.mutation if operation in ('replenish-send','replenish-confirm') else store.tree
    with transaction(principal) as db:
        return db.execute(statement,args).fetchone()[0]


def dispatch(store, principal, request):
    if principal.kind != 'registered' or request.get('resource') != 'inventory':
        raise Denied('Sign in for managed stockrooms')
    operation = request.get('operation')
    if not isinstance(operation,str):
        raise Denied('Unknown Inventory command')
    if operation in PROJECT_FIELDS:
        return project_request(store,principal,request)
    if operation in REPLENISH_FIELDS:
        return replenish_request(store,principal,request)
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
