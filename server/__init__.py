"""Authorize Inventory through the existing signed WebOS Files principal."""
import base64
from datetime import date
from decimal import Decimal
import math
import re
from uuid import UUID

from aiohttp import web
import psycopg
from psycopg.types.json import Jsonb

from webos_storage.policy import Denied, exact, integer, parts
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

RETAIL_FIELDS = {
    'retail-list': (),
    'retail-options': ('project', 'revision'),
    'retail-publish': ('target', 'business', 'project', 'revision', 'product', 'location', 'staging'),
    'retail-reserve': ('target', 'listing', 'channel', 'quantity'),
    'retail-details': ('order',),
    'retail-transition': ('order', 'state'),
    'retail-fleet': ('order', 'event', 'project', 'revision'),
    'retail-returns': ('listing',),
    'retail-quarantine': ('listing', 'route', 'refund', 'location', 'reason'),
}

FARM_SOURCE = ('business','project','revision')
FARM_FIELDS = {
    'farm-list': (),
    'farm-batch-details': ('batch',),
    'farm-options': FARM_SOURCE,
    'farm-offer': ('target',*FARM_SOURCE,'work','destination','keeper'),
    'farm-receive': ('batch','digest'),
    'farm-cancel': ('batch',),
    'farm-season': (*FARM_SOURCE,'work','from','through'),
}

PRODUCTION_FIELDS = {
    'production-list': (),
    'production-details': ('batch',),
    'production-options': FARM_SOURCE,
    'production-issue': ('target',*FARM_SOURCE,'timeBook','operator','keeper','title','materials','receiving','lines'),
    'production-complete': ('batch','amounts'),
    'production-quote': ('batch',),
    'production-receive': ('batch','digest'),
    'production-publish': ('batch','target'),
}

RECALL_FIELDS = {
    'recall-list': (),
    'recall-details': ('batch',),
    'recall-enroll': ('batch','distributor'),
    'recall-dispatch': ('batch','target','customer','destination','quantity'),
    'recall-fail': ('batch','reason'),
    'recall-notice-send': ('shipment','target'),
    'recall-helpdesk-books': ('shipment',),
    'recall-request': ('shipment','target','helpBook','revision','quantity'),
    'recall-fleet-attach': ('target','phase','project','revision'),
    'recall-fleet-books': ('batch',),
    'recall-replacement-bins': ('batch',),
    'recall-replace': ('case','source'),
}

WHOLESALE_SOURCES = ('business','crm','crmRevision','stockroom','stockRevision')
WHOLESALE_FIELDS = {
    'wholesale-list': (),
    'wholesale-details': ('order',),
    'wholesale-options': WHOLESALE_SOURCES,
    'wholesale-offer': ('target','business','crm','crmRevision','pipeline','deal','stockroom','stockRevision',
                        'buyer','warehouse','billing','destination','lines'),
    'wholesale-accept': ('order',),
    'wholesale-release': ('order',),
    'wholesale-dispatch': ('order','target','lines'),
    'wholesale-link-fleet': ('shipment','project','revision'),
    'wholesale-receive': ('shipment',),
    'wholesale-bill-shipment': ('shipment','project','revision'),
}


COUNT_SOURCE = ('business', 'project', 'revision')
COUNT_COPY = ('project', 'revision')
COUNT_FIELDS = {
    'count-list': (),
    'count-details': ('submission',),
    'count-options': COUNT_SOURCE,
    'count-connect': (*COUNT_SOURCE, 'location', 'accounting', 'accountingRevision', 'book', 'asset', 'variance'),
    'count-preview': COUNT_COPY,
    'count-submit': (*COUNT_COPY, 'reasons'),
    'count-decide': ('submission', 'digest', 'declineNote'),
}
COUNT_WRITES = ('count-connect', 'count-submit', 'count-decide')


TRANSFER_SOURCE = ('business', 'project', 'revision')
TRANSFER_FIELDS = {
    'branch-transfer-list': (),
    'branch-transfer-details': ('transfer',),
    'branch-transfer-options': TRANSFER_SOURCE,
    'branch-transfer-plan': ('transfer', *TRANSFER_SOURCE, 'origin', 'destination', 'sender', 'carrier', 'receiver', 'lines'),
    'branch-transfer-dispatch': ('transfer',),
    'branch-transfer-fleet': ('transfer', 'phase', 'project', 'revision'),
    'branch-transfer-receive': ('transfer',),
    'branch-transfer-cancel': ('transfer',),
}
TRANSFER_WRITES = ('branch-transfer-plan', 'branch-transfer-dispatch', 'branch-transfer-fleet',
                   'branch-transfer-receive', 'branch-transfer-cancel')

REGIONAL_SOURCE = ('business', 'project', 'revision', 'stockroom', 'stockRevision')
REGIONAL_FIELDS = {
    'regional-directory': (),
    'regional-details': ('shipment',),
    'regional-pdf': ('shipment',),
    'regional-offer-options': REGIONAL_SOURCE,
    'regional-offer': ('shipment', *REGIONAL_SOURCE, 'terms'),
    'regional-receive-options': ('shipment', 'business', 'project', 'revision'),
    'regional-accept': ('shipment', 'digest', 'business', 'project', 'revision', 'location', 'product'),
    'regional-clear': ('shipment', 'side', 'clearance'),
    'regional-dispatch': ('shipment',),
    'regional-fleet': ('shipment', 'phase', 'project', 'revision'),
    'regional-charge-options': ('shipment', 'project', 'revision'),
    'regional-attach-charge': ('shipment', 'kind', 'project', 'revision', 'expense'),
    'regional-receive': ('shipment', 'quantity'),
}
REGIONAL_WRITES = ('regional-offer', 'regional-accept', 'regional-clear', 'regional-dispatch',
                   'regional-fleet', 'regional-attach-charge', 'regional-receive')

CONSIGN_SOURCE = ('project', 'revision')
CONSIGN_ORIGIN = ('business', *CONSIGN_SOURCE, 'stockroom', 'stockRevision')
CONSIGN_FIELDS = {
    'consign-list': (),
    'consign-details': ('consignment',),
    'consign-pdf': ('consignment',),
    'consign-offer-options': CONSIGN_ORIGIN,
    'consign-offer': ('consignment', *CONSIGN_ORIGIN, 'terms'),
    'consign-warehouse-options': ('consignment', 'business', *CONSIGN_SOURCE),
    'consign-accept': ('consignment', 'digest', 'business', *CONSIGN_SOURCE, 'location', 'operator'),
    'consign-dispatch': ('consignment',),
    'consign-receive': ('consignment', 'quantity'),
    'consign-count': ('consignment', 'entry', 'quantity', 'note'),
    'consign-accounts': ('consignment', *CONSIGN_SOURCE),
    'consign-bind-ledger': ('consignment', *CONSIGN_SOURCE, 'book', 'bank', 'income', 'payable'),
    'consign-move': ('consignment', 'entry', 'kind', 'quantity', 'reference', 'amount'),
    'consign-return': ('consignment', 'entry', 'quantity'),
    'consign-remit': ('consignment', 'entry', 'amount', 'reference'),
}
CONSIGN_WRITES = ('consign-offer', 'consign-accept', 'consign-dispatch', 'consign-receive', 'consign-count',
                  'consign-bind-ledger', 'consign-move', 'consign-return', 'consign-remit')
MARKET_SOURCE = ('project', 'revision')
MARKET_ORIGIN = ('business', *MARKET_SOURCE, 'stockroom', 'stockRevision')
MARKET_FIELDS = {
    'market-list': (),
    'market-details': ('trade',),
    'market-pdf': ('trade',),
    'market-options': MARKET_ORIGIN,
    'market-offer': ('trade', *MARKET_ORIGIN, 'terms'),
    'market-buyer-options': ('trade', 'business', *MARKET_SOURCE),
    'market-accept': ('trade', 'business', *MARKET_SOURCE, 'product', 'location', 'digest'),
    'market-inspect': ('trade', 'accepted', 'rejected', 'measured', 'rejectedGrade', 'note'),
    'market-draft': ('trade', *MARKET_SOURCE),
}
MARKET_WRITES = ('market-offer', 'market-accept', 'market-inspect', 'market-draft')
BARTER_SOURCE = ('project', 'revision')
BARTER_ORIGIN = ('business', *BARTER_SOURCE, 'stockroom', 'stockRevision')
BARTER_FIELDS = {
    'barter-list': (),
    'barter-details': ('settlement',),
    'barter-pdf': ('settlement',),
    'barter-receipt-csv': ('settlement',),
    'barter-options': BARTER_ORIGIN,
    'barter-offer': ('settlement', *BARTER_ORIGIN, 'terms'),
    'barter-receive-options': ('settlement', 'business', *BARTER_SOURCE),
    'barter-accept': ('settlement', 'business', *BARTER_SOURCE, 'product', 'location', 'bookkeeper', 'digest'),
    'barter-dispatch': ('settlement',),
    'barter-receive': ('settlement', 'quantity', 'note'),
    'barter-route-options': ('settlement', *BARTER_SOURCE),
    'barter-bind': ('settlement', *BARTER_SOURCE, 'book', 'mapping'),
    'barter-record-transfer': ('settlement', 'reference'),
    'barter-post': ('settlement', 'phase'),
}
BARTER_WRITES = ('barter-offer', 'barter-accept', 'barter-dispatch', 'barter-receive', 'barter-bind',
                 'barter-record-transfer', 'barter-post')
AGENCY_SOURCE = ('project', 'revision')
AGENCY_ORIGIN = ('business', *AGENCY_SOURCE, 'stockroom', 'stockRevision')
AGENCY_FIELDS = {
    'agency-list': (),
    'agency-details': ('mission',),
    'agency-pdf': ('mission',),
    'agency-options': AGENCY_ORIGIN,
    'agency-offer': ('mission', *AGENCY_ORIGIN, 'terms'),
    'agency-sign-agent': ('mission', 'business', 'digest'),
    'agency-supplier-options': ('mission', 'business', *AGENCY_SOURCE),
    'agency-sign-supplier': ('mission', 'business', *AGENCY_SOURCE, 'product', 'location', 'digest'),
    'agency-expense-options': ('mission', *AGENCY_SOURCE),
    'agency-attach-expense': ('mission', *AGENCY_SOURCE, 'expense'),
    'agency-expense-original': ('mission',),
    'agency-record': ('mission', 'phase', 'reference'),
    'agency-release': ('mission',),
    'agency-receive': ('mission', 'quantity', 'note'),
    'agency-ledger-options': ('mission', *AGENCY_SOURCE),
    'agency-bind': ('mission', *AGENCY_SOURCE, 'book', 'mapping'),
    'agency-post': ('mission', 'stage'),
}
AGENCY_WRITES = ('agency-offer', 'agency-sign-agent', 'agency-sign-supplier', 'agency-attach-expense', 'agency-record',
                 'agency-release', 'agency-receive', 'agency-bind', 'agency-post')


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


def retail_value(request, field):
    value = request[field]
    if field in ('target', 'business', 'project', 'revision', 'product', 'location'):
        return replenish_value(request, field)
    if field in ('listing', 'order', 'route'):
        return UUID(identifier(value))
    if field == 'staging' and isinstance(value, str) and '\x00' not in value and 1 <= len(value.encode()) <= 240:
        return value
    if field == 'channel' and value in ('pickup', 'shipping'):
        return value
    if field == 'state' and value in ('picked', 'staged', 'collected', 'dispatched', 'cancelled'):
        return value
    if field == 'event' and value in ('departed', 'delivered'):
        return value
    if field == 'destination':
        return regional_text(value, 240)
    if field == 'refund' and isinstance(value, str) and re.fullmatch(r'refund:[A-Za-z0-9_-]{1,128}', value):
        return value
    if field == 'reason':
        return regional_text(value, 600)
    if field == 'quantity' and type(value) is int and 1 <= value <= 999:
        return value
    raise Denied('Review the retail order form')


def farm_value(request, field):
    value = request[field]
    if field == 'batch':
        return UUID(identifier(value))
    if field in ('target','business','project','revision','digest'):
        return replenish_value(request,field)
    if field == 'keeper' and isinstance(value,str) and value.startswith('user:'):
        identifier(value[5:])
        return value
    if field in ('work','destination') and isinstance(value,str) and re.fullmatch(r'[A-Za-z0-9_-]{1,128}',value):
        return value
    if field in ('from','through') and isinstance(value,str) and re.fullmatch(r'[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}',value):
        try:
            return date.fromisoformat(value)
        except ValueError:
            pass
    raise Denied('Review the harvest handoff form')


def production_quantity(value, minimum):
    if type(value) not in (int,float) or not minimum <= value <= 9007199254740 or not math.isfinite(value):
        raise Denied('Enter a valid production quantity')
    precise = Decimal(str(value))
    if precise != precise.quantize(Decimal('.001')):
        raise Denied('Use no more than three decimal places')
    return value


def production_value(request, field):
    value = request[field]
    if field in ('business','project','revision','target','batch','digest'):
        return farm_value(request,field)
    if field == 'timeBook':
        return UUID(identifier(value))
    if field in ('operator','keeper') and isinstance(value,str) and value.startswith('user:'):
        identifier(value[5:])
        return value
    if field in ('materials','receiving') and isinstance(value,str) and re.fullmatch(r'[A-Za-z0-9_-]{1,128}',value):
        return value
    if field == 'title' and isinstance(value,str) and value == value.strip() and 1 <= len(value) <= 120 and not re.search(r'[\x00-\x1f\x7f]',value):
        return value
    if field == 'lines' and isinstance(value,list) and 2 <= len(value) <= 40:
        lines = []
        for line in value:
            if not isinstance(line,dict) or set(line) != {'kind','product','quantity'}:
                raise Denied('Enter a planned stock item and quantity')
            kind, product = line['kind'], line['product']
            if kind not in ('input','output','byproduct','waste') or not isinstance(product,str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}',product):
                raise Denied('Choose a valid production line')
            lines.append({'kind':kind,'product':product,'quantity':production_quantity(line['quantity'],.001)})
        return Jsonb(lines)
    if field == 'amounts' and isinstance(value,list) and 2 <= len(value) <= 40:
        return Jsonb([production_quantity(q,0) for q in value])
    raise Denied('Review the production batch form')


def recall_value(request, field):
    value = request[field]
    if field in ('batch','target','shipment','project','helpBook','case'):
        return UUID(identifier(value))
    if field == 'revision':
        project_revision(identifier(request.get('project') or request.get('helpBook')),value)
        return value
    if field in ('distributor','customer') and isinstance(value,str) and value.startswith('user:'):
        identifier(value[5:])
        return value
    if field == 'quantity':
        return Decimal(str(production_quantity(value,.001)))
    if field == 'phase' and value in ('shipment','return','replacement'):
        return value
    if field == 'source' and isinstance(value,str) and re.fullmatch(r'[A-Za-z0-9_-]{1,128}',value):
        return value
    if field in ('destination','reason') and isinstance(value,str) and value == value.strip() and not '\x00' in value:
        if 1 <= len(value) <= (160 if field == 'destination' else 600):
            return value
    raise Denied('Review the recall form')


def wholesale_lines(operation, value):
    if not isinstance(value,list) or not 1 <= len(value) <= 100:
        raise Denied('Choose at least one order line')
    dispatch = operation == 'wholesale-dispatch'
    required = {'position','quantity'} if dispatch else {'product','bin','quantity','rate'}
    lines = []
    for line in value:
        if not isinstance(line,dict) or set(line) != required:
            raise Denied('Review the order lines')
        quantity = production_quantity(line['quantity'],.001)
        if dispatch:
            position = line['position']
            if type(position) is not int or not 1 <= position <= 100:
                raise Denied('Choose an order line')
            lines.append({'position':position,'quantity':quantity})
        else:
            product, location = line['product'],line['bin']
            if any(not isinstance(key,str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}',key)
                   for key in (product,location)):
                raise Denied('Choose a saved SKU and source location')
            rate = production_quantity(line['rate'],.01)
            if Decimal(str(rate)) != Decimal(str(rate)).quantize(Decimal('.01')):
                raise Denied('Use two decimal places for the unit price')
            lines.append({'product':product,'bin':location,'quantity':quantity,'rate':rate})
    if dispatch:
        lines.sort(key=lambda row: row['position'])
    return Jsonb(lines)


def wholesale_value(request, field):
    value = request[field]
    if field in ('business','crm','stockroom','project','order','target','shipment'):
        return UUID(identifier(value))
    if field in ('crmRevision','stockRevision','revision'):
        source = {'crmRevision':'crm','stockRevision':'stockroom','revision':'project'}[field]
        project_revision(identifier(request[source]),value)
        return value
    if field in ('buyer','warehouse','billing') and isinstance(value,str) and value.startswith('user:'):
        identifier(value[5:])
        return value
    if field in ('pipeline','deal','destination') and isinstance(value,str) and value==value.strip() and 1 <= len(value)<=160:
        if not re.search(r'[\x00-\x1f\x7f]',value):
            return value
    if field == 'lines':
        return wholesale_lines(request['operation'],value)
    raise Denied('Review the wholesale order')


def count_value(request, field):
    value = request[field]
    if field in ('business', 'project', 'accounting', 'submission'):
        return UUID(identifier(value))
    if field in ('revision', 'accountingRevision'):
        source = 'project' if field == 'revision' else 'accounting'
        project_revision(identifier(request[source]), value)
        return value
    if field == 'digest' and isinstance(value, str) and re.fullmatch(r'[a-f0-9]{64}', value):
        return value
    if field == 'declineNote' and value is None:
        return None
    limit = 300 if field == 'declineNote' else 160
    if field in ('location', 'book', 'asset', 'variance', 'declineNote') and isinstance(value, str):
        if 1 <= len(value.strip()) <= limit and '\x00' not in value:
            return value.strip()
    if field == 'reasons' and isinstance(value, dict) and len(value) <= 10000:
        for product, explanation in value.items():
            if not product or len(product) > 160 or '\x00' in product or not isinstance(explanation, dict):
                raise Denied('Choose a reason for each difference')
            exact(explanation, ('reason', 'note'))
            reason, note = explanation['reason'], explanation['note']
            if reason not in ('spoilage', 'breakage', 'correction') or not isinstance(note, str):
                raise Denied('Choose a reason for each difference')
            if not 1 <= len(note.strip()) <= 300 or '\x00' in note:
                raise Denied('Explain each difference in 300 characters or fewer')
        return Jsonb(value)
    raise Denied('Review the stock count form')


def branch_transfer_value(request, field):
    value = request[field]
    if field in ('business', 'project', 'transfer'):
        return UUID(identifier(value))
    if field == 'revision':
        project_revision(identifier(request['project']), value)
        return value
    if field in ('sender', 'carrier', 'receiver') and isinstance(value, str) and value.startswith('user:'):
        identifier(value[5:])
        return value
    if field in ('origin', 'destination') and isinstance(value, str) and re.fullmatch(r'[A-Za-z0-9_-]{1,128}', value):
        return value
    if field == 'phase' and value in ('departed', 'delivered'):
        return value
    if field == 'lines' and isinstance(value, list) and 1 <= len(value) <= 100:
        lines = []
        products = set()
        for entry in value:
            if not isinstance(entry, dict):
                raise Denied('Choose an item and quantity for each transfer line')
            exact(entry, ('product', 'quantity'))
            product = entry['product']
            if not isinstance(product, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', product) or product in products:
                raise Denied('Choose each stock item once')
            products.add(product)
            lines.append({'product':product, 'quantity':production_quantity(entry['quantity'], .001)})
        return Jsonb(lines)
    raise Denied('Review the branch transfer form')


def regional_text(value, limit):
    if not isinstance(value, str) or not 1 <= len(value.strip()) <= limit or re.search(r'[\x00-\x1f\x7f]', value):
        raise Denied('Enter a valid shipment reference or location')
    return value.strip()


def regional_terms(terms):
    if not isinstance(terms, dict):
        raise Denied('Review the shipment terms')
    exact(terms, ('contract', 'document', 'pdf', 'origin', 'product', 'quantity', 'originRegion',
                  'destinationRegion', 'destination', 'buyer', 'carrier', 'originOffice', 'destinationOffice',
                  'ownershipAt', 'freightBy', 'dutyBy', 'settlementBy'))
    for key in ('buyer', 'carrier', 'originOffice', 'destinationOffice'):
        person = terms[key]
        if not isinstance(person, str) or not person.startswith('user:'):
            raise Denied('Select the named parties to this shipment')
        identifier(person[5:])
    for key in ('contract', 'document', 'origin', 'product'):
        regional_text(terms[key], 160)
    if not isinstance(terms['pdf'], str) or not re.fullmatch(r'[a-f0-9]{64}', terms['pdf']):
        raise Denied('Choose the original agreement PDF')
    for key, choices in (
        ('ownershipAt', ('departure', 'receipt')), ('freightBy', ('seller', 'buyer')),
        ('dutyBy', ('seller', 'buyer')), ('settlementBy', ('seller', 'buyer', 'none')),
    ):
        if terms[key] not in choices:
            raise Denied('Select ownership and each payer')
    areas = {key: regional_text(terms[key], 160) for key in ('originRegion', 'destinationRegion', 'destination')}
    return Jsonb({**terms, **areas, 'quantity':production_quantity(terms['quantity'], .001)})


def regional_value(request, field):
    value = request[field]
    if field in ('shipment', 'business', 'project', 'stockroom'):
        return UUID(identifier(value))
    if field in ('revision', 'stockRevision'):
        project_revision(identifier(request['project' if field == 'revision' else 'stockroom']), value)
        return value
    if field == 'terms':
        return regional_terms(value)
    if field == 'quantity':
        return Jsonb(production_quantity(value, .001))
    if field == 'digest' and isinstance(value, str) and re.fullmatch(r'[a-f0-9]{64}', value):
        return value
    if field in ('location', 'product', 'clearance', 'expense'):
        return regional_text(value, 160)
    choices = {'side':('origin', 'destination'), 'phase':('departed', 'delivered'), 'kind':('freight', 'duty', 'settlement')}
    if value in choices.get(field, ()):
        return value
    raise Denied('Review the regional shipment form')


def consign_person(value):
    if not isinstance(value, str) or not value.startswith('user:'):
        raise Denied('Choose the named consignee or warehouse operator')
    identifier(value[5:])
    return value


def consign_terms(value):
    if not isinstance(value, dict):
        raise Denied('Review the consignment terms')
    exact(value, ('contract', 'document', 'pdf', 'location', 'product', 'quantity', 'consignee', 'commissionBps'))
    if not isinstance(value['pdf'], str) or not re.fullmatch(r'[a-f0-9]{64}', value['pdf']):
        raise Denied('Choose the original consignment PDF')
    keys = {k:regional_text(value[k],160) for k in ('contract','document','location','product')}
    return Jsonb({**value, **keys, 'quantity':production_quantity(value['quantity'], .001),
                 'consignee':consign_person(value['consignee']), 'commissionBps':integer(value['commissionBps'],0,9999)})


def consign_value(request, field):
    value = request[field]
    if field in ('consignment', 'business', 'project', 'stockroom', 'entry'):
        return UUID(identifier(value))
    if field in ('revision', 'stockRevision'):
        project_revision(identifier(request['project' if field=='revision' else 'stockroom']),value)
        return value
    if field=='terms':
        return consign_terms(value)
    if field=='digest' and isinstance(value,str) and re.fullmatch(r'[a-f0-9]{64}',value):
        return value
    if field=='operator':
        return consign_person(value)
    if field=='quantity':
        return Jsonb(production_quantity(value,0 if request['operation']=='consign-count' else .001))
    if field=='amount':
        if request.get('kind')=='return' and value is None:
            return None
        if request.get('kind')!='return':
            return integer(value,1,9_007_199_254_740_991)
    if field=='kind' and value in ('sale','return'):
        return value
    if field in ('location','note','book','bank','income','payable','reference'):
        return regional_text(value,400 if field=='note' else 160)
    raise Denied('Review the consignment form')


def market_terms(value):
    if not isinstance(value, dict):
        raise Denied('Review the market terms')
    exact(value, ('contract', 'document', 'pdf', 'location', 'product', 'buyer', 'clerk',
                  'pack', 'packSize', 'packs', 'grade'))
    if not isinstance(value['pdf'], str) or not re.fullmatch(r'[a-f0-9]{64}', value['pdf']):
        raise Denied('Choose the original market agreement')
    for field in ('buyer', 'clerk'):
        if not isinstance(value[field], str) or not value[field].startswith('user:'):
            raise Denied('Name the buyer and market clerk')
        identifier(value[field][5:])
    return Jsonb({**value, **{field: regional_text(value[field], 160)
                              for field in ('contract', 'document', 'location', 'product')},
                  'pack': regional_text(value['pack'], 32), 'grade': regional_text(value['grade'], 80),
                  'packSize': production_quantity(value['packSize'], .001), 'packs':integer(value['packs'], 1, 1_000_000)})


def market_value(request, field):
    value = request[field]
    if field in ('trade', 'business', 'project', 'stockroom'):
        return UUID(identifier(value))
    if field in ('revision', 'stockRevision'):
        project_revision(identifier(request['project' if field=='revision' else 'stockroom']), value)
        return value
    if field == 'terms':
        return market_terms(value)
    if field == 'digest':
        if isinstance(value, str) and re.fullmatch(r'[a-f0-9]{64}', value):
            return value
        raise Denied('Review the original market terms')
    if field in ('accepted', 'rejected'):
        return integer(value, 0, 1_000_000)
    if field == 'measured':
        return Jsonb(production_quantity(value, 0))
    if field == 'rejectedGrade':
        return None if value is None else regional_text(value, 80)
    return regional_text(value, 500 if field=='note' else 160)


def barter_person(value):
    if not isinstance(value, str) or not value.startswith('user:'):
        raise Denied('Choose the addressed participant')
    identifier(value[5:])
    return value


def barter_terms(value):
    if not isinstance(value, dict):
        raise Denied('Review the settlement terms')
    exact(value, ('contract', 'document', 'pdf', 'product', 'location', 'landlord', 'bookkeeper',
                  'quantity', 'credit', 'rate'))
    if not isinstance(value['pdf'], str) or not re.fullmatch(r'[a-f0-9]{64}', value['pdf']):
        raise Denied('Choose the original agreement')
    return Jsonb({**value, **{field: regional_text(value[field], 160)
                              for field in ('contract', 'document', 'location', 'product')},
                  'landlord': barter_person(value['landlord']), 'bookkeeper': barter_person(value['bookkeeper']),
                  'quantity': production_quantity(value['quantity'], .001),
                  'credit': integer(value['credit'], 1, 9_007_199_254_740_991),
                  'rate': None if value['rate'] is None else integer(value['rate'], 1, 1_000_000)})


def barter_value(request, field):
    value = request[field]
    if field in ('settlement', 'business', 'project', 'stockroom'):
        return UUID(identifier(value))
    if field in ('revision', 'stockRevision'):
        project_revision(identifier(request['project' if field=='revision' else 'stockroom']), value)
        return value
    if field == 'terms':
        return barter_terms(value)
    if field == 'bookkeeper':
        return barter_person(value)
    if field == 'digest':
        if isinstance(value, str) and re.fullmatch(r'[a-f0-9]{64}', value):
            return value
        raise Denied('Review the original signed terms')
    if field == 'quantity':
        return Jsonb(production_quantity(value, .001))
    if field == 'mapping':
        keys = {'obligation','balance','stock','valuation','cost','wallet','fee'}
        if not isinstance(value, dict) or value.keys()-keys:
            raise Denied('Choose the original Accounting accounts')
        return Jsonb({key: regional_text(item, 160) for key, item in value.items()})
    if field == 'phase' and value not in ('goods', 'wallet'):
        raise Denied('Choose goods or the recorded wallet payment')
    return regional_text(value, 500 if field=='note' else 160)


def agency_terms(value):
    if not isinstance(value, dict):
        raise Denied('Review the market authorization')
    exact(value, ('contract', 'document', 'pdf', 'product', 'location', 'agent', 'supplier',
                  'quantity', 'market', 'purchaseCap', 'commission', 'feeCap'))
    if not isinstance(value['pdf'], str) or not re.fullmatch(r'[a-f0-9]{64}', value['pdf']):
        raise Denied('Choose the original buying agreement')
    return Jsonb({**value, **{field: regional_text(value[field], 160)
                              for field in ('contract', 'document', 'product', 'location', 'market')},
                  **{field: barter_person(value[field]) for field in ('agent', 'supplier')},
                  **{field: integer(value[field], 1 if field=='purchaseCap' else 0, 90_071_992_547_409)
                     for field in ('purchaseCap', 'commission', 'feeCap')},
                  'quantity': production_quantity(value['quantity'], .001)})


def agency_value(request, field):
    value = request[field]
    if field in ('mission', 'business', 'project', 'stockroom'):
        return UUID(identifier(value))
    if field in ('revision', 'stockRevision'):
        project_revision(identifier(request['project' if field=='revision' else 'stockroom']), value)
        return value
    if field == 'terms':
        return agency_terms(value)
    if field == 'digest':
        if isinstance(value, str) and re.fullmatch(r'[a-f0-9]{64}', value):
            return value
        raise Denied('Review the exact authorization')
    if field == 'quantity':
        return Jsonb(production_quantity(value, .001))
    if field == 'mapping':
        if not isinstance(value, dict):
            raise Denied('Choose the principal’s original accounts')
        exact(value, ('held', 'wallet', 'stock', 'fee', 'commission'))
        return Jsonb({key: regional_text(item, 160) for key, item in value.items()})
    if field == 'phase' and value not in ('advance', 'purchase', 'return'):
        raise Denied('Choose the authorized payment step')
    if field == 'stage' and value not in ('advance', 'settlement'):
        raise Denied('Choose the advance or settlement journal')
    return regional_text(value, 500 if field=='note' else 160)


def workflow_request(store, principal, request, fields, value, writes):
    operation = request['operation']
    exact(request,('resource','operation',*fields))
    args = tuple(value(request,field) for field in fields)
    statement = 'SELECT webos_inventory.'+operation.replace('-','_')+'('+','.join('%s' for _ in fields)+')'
    transaction = store.mutation if operation in writes else store.tree
    with transaction(principal) as db:
        return db.execute(statement,args).fetchone()[0]


def dispatch(store, principal, request):
    if principal.kind != 'registered' or request.get('resource') != 'inventory':
        raise Denied('Sign in for managed stockrooms')
    operation = request.get('operation')
    if not isinstance(operation,str):
        raise Denied('Unknown Inventory command')
    if operation == 'indoor-stockroom':
        exact(request, ('resource', 'operation', 'business', 'stockroom', 'locations'))
        names = request['locations']
        if not isinstance(names, list) or not 1 <= len(names) <= 20 or any(
            not isinstance(name, str) or not name or len(name) > 128 or '\x00' in name for name in names
        ):
            raise Denied('Choose saved Inventory locations')
        with store.tree(principal) as db:
            return db.execute('SELECT webos_inventory.indoor_stockroom(%s,%s,%s::text[])',
                (identifier(request['business']), identifier(request['stockroom']), names)).fetchone()[0]
    if operation in PROJECT_FIELDS:
        return project_request(store,principal,request)
    if operation in REPLENISH_FIELDS:
        return workflow_request(store,principal,request,REPLENISH_FIELDS[operation],replenish_value,
                                ('replenish-send','replenish-confirm'))
    if operation in RETAIL_FIELDS:
        fields = RETAIL_FIELDS[operation]
        if operation == 'retail-reserve' and 'destination' in request:
            fields += ('destination',)
        return workflow_request(store, principal, request, fields, retail_value,
                                ('retail-publish', 'retail-reserve', 'retail-transition', 'retail-fleet', 'retail-quarantine'))
    if operation in FARM_FIELDS:
        return workflow_request(store,principal,request,FARM_FIELDS[operation],farm_value,
                                ('farm-offer','farm-receive','farm-cancel'))
    if operation in PRODUCTION_FIELDS:
        return workflow_request(store,principal,request,PRODUCTION_FIELDS[operation],production_value,
                                ('production-issue','production-complete','production-receive','production-publish'))
    if operation in RECALL_FIELDS:
        return workflow_request(store,principal,request,RECALL_FIELDS[operation],recall_value,
                                ('recall-enroll','recall-dispatch','recall-fail','recall-notice-send','recall-request',
                                 'recall-fleet-attach','recall-replace'))
    if operation in WHOLESALE_FIELDS:
        return workflow_request(store,principal,request,WHOLESALE_FIELDS[operation],wholesale_value,
                                WHOLESALE_FIELDS.keys()-{'wholesale-list','wholesale-details','wholesale-options'})
    if operation in COUNT_FIELDS:
        result = workflow_request(store, principal, request, COUNT_FIELDS[operation], count_value, COUNT_WRITES)
        if operation == 'count-decide':
            notify(store, principal)
        return result
    if operation in TRANSFER_FIELDS:
        result = workflow_request(store, principal, request, TRANSFER_FIELDS[operation], branch_transfer_value, TRANSFER_WRITES)
        if operation in ('branch-transfer-dispatch', 'branch-transfer-receive'):
            notify(store, principal)
        return result
    if operation in REGIONAL_FIELDS:
        result = workflow_request(store, principal, request, REGIONAL_FIELDS[operation], regional_value, REGIONAL_WRITES)
        if operation in ('regional-dispatch', 'regional-receive'):
            notify(store, principal)
        return result
    if operation in CONSIGN_FIELDS:
        result = workflow_request(store, principal, request, CONSIGN_FIELDS[operation], consign_value, CONSIGN_WRITES)
        if operation in ('consign-dispatch', 'consign-return', 'consign-move', 'consign-remit'):
            notify(store, principal)
        return result
    if operation in MARKET_FIELDS:
        try:
            result = workflow_request(store, principal, request, MARKET_FIELDS[operation], market_value, MARKET_WRITES)
        except psycopg.Error as error:
            if error.sqlstate != 'WM409':
                raise
            raise web.HTTPConflict(text=error.diag.message_primary) from error
        if operation in ('market-inspect', 'market-draft'):
            notify(store, principal)
        return result
    if operation in BARTER_FIELDS:
        try:
            result = workflow_request(store, principal, request, BARTER_FIELDS[operation], barter_value, BARTER_WRITES)
        except psycopg.Error as error:
            if error.sqlstate != 'WM409':
                raise
            raise web.HTTPConflict(text=error.diag.message_primary) from error
        if operation in ('barter-dispatch', 'barter-receive', 'barter-post'):
            notify(store, principal)
        return result
    if operation in AGENCY_FIELDS:
        try:
            result = workflow_request(store, principal, request, AGENCY_FIELDS[operation], agency_value, AGENCY_WRITES)
        except psycopg.Error as error:
            if error.sqlstate != 'WM409':
                raise
            raise web.HTTPConflict(text=error.diag.message_primary) from error
        if operation in ('agency-release', 'agency-receive', 'agency-post'):
            notify(store, principal)
        return result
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
