"""Authorize Inventory through the existing signed WebOS Files principal."""
from uuid import UUID

from webos_storage.policy import Denied, exact, parts
from webos_storage.team_projects import TEAM_FIELDS, dispatch_project


def dispatch(store, principal, request):
    if principal.kind != 'registered':
        raise Denied('Sign in for managed stockrooms')
    operation = request.get('operation')
    if isinstance(operation, str) and operation in TEAM_FIELDS:
        return dispatch_project(store, principal, request, app='inventory')
    fields = ('resource', 'operation', 'business', 'path')
    if operation == 'stock-connect':
        fields += ('revision', 'route', 'location')
    elif operation not in ('stock-options', 'stock-status'):
        raise Denied('Unknown Inventory command')
    exact(request, fields)
    business = identifier(request['business'])
    path = list(parts(request['path']))
    with store.tree(principal) as db:
        if operation == 'stock-options':
            options, = db.execute('SELECT webos_inventory.till_options(%s,%s)', (business, path)).fetchone()
            return {'options': options}
        if operation == 'stock-status':
            status, = db.execute('SELECT webos_inventory.posting_status(%s,%s)', (business, path)).fetchone()
            return {'status': status}
        revision, location = request['revision'], request['location']
        if any(not isinstance(value, str) or not 1 <= len(value) <= 128 for value in (revision, location)):
            raise Denied('Expected the accepted stockroom revision and location')
        route, = db.execute('SELECT webos_inventory.connect_till(%s,%s,%s,%s,%s)', (
            business, path, revision, identifier(request['route']), location,
        )).fetchone()
    return {'route': str(route)}


def identifier(value):
    try:
        if not isinstance(value, str) or str(UUID(value)) != value:
            raise ValueError
    except ValueError as error:
        raise Denied('Expected a business or till ID') from error
    return value
