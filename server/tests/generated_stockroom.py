"""Round-trip Inventory projects through the signed PostgreSQL Files boundary."""
from base64 import b64decode, b64encode
from contextlib import contextmanager
from copy import deepcopy
from hashlib import sha256
import json
import secrets
import sys
import time
from uuid import uuid4

import psycopg


def verify(database, fixtures, posting_business=None, *, catalog=False, runtime_role='webos_qa_files', registered=False):
    if not database.startswith('webos_qa_'):
        raise ValueError('Expected a private QA database')
    if runtime_role not in ('webos_qa_files','webos_live_files'):
        raise ValueError('Expected a non-owner Files runtime role')
    with psycopg.connect(dbname=database) as db:
        sql = db.execute
        tree, admission = sql('SELECT t.epoch::text,a.epoch::text FROM webos_files.tree_authority t '
                              'CROSS JOIN webos_files.admission_authority a').fetchone()
        if registered:
            sql("INSERT INTO webos_files.released_app VALUES('inventory')")
            sql('INSERT INTO webos_teams.registered_access VALUES(true)')

        def login(subject, enrolled):
            session = str(uuid4())
            x, y = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
            sql('INSERT INTO webos_identity.registered_session VALUES(%s,%s,%s,0,%s,%s,%s)',
                (secrets.token_urlsafe(32),session,subject,int(time.time())+300,x,y))
            if registered:
                sql("DELETE FROM webos_files.app_preview WHERE (app,subject)=('inventory',%s)",(subject,))
                sql('DELETE FROM webos_teams.enrolled WHERE subject=%s',(subject,))
            elif enrolled:
                sql("INSERT INTO webos_files.app_preview VALUES('inventory',%s) ON CONFLICT DO NOTHING",(subject,))
            return subject,session,x,y,tree,admission

        def account(enrolled):
            subject = 'user:' + str(uuid4())
            sql('INSERT INTO webos_identity.account(subject,username,password_hash,created) VALUES(%s,%s,%s,1)',
                (subject,'qainventory'+uuid4().hex[:12],'unusable'))
            return login(subject,enrolled)

        @contextmanager
        def signed(actor):
            with db.transaction():
                sql('SET LOCAL ROLE '+runtime_role)
                assert sql('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user').fetchone()==(False,False)
                names = ('subject','session','key_x','key_y','tree_epoch','admission_epoch')
                for key,value in zip(names,actor,strict=True):
                    sql('SELECT set_config(%s,%s,true)',('webos_files.'+key,value))
                if sql('SELECT webos_files.open_home()').fetchone()==('pending',):
                    sql("SELECT webos_files.finish_tree_home(ARRAY['Documents'])")
                yield
                sql('RESET ROLE')

        def save(path, body, previous=None):
            if isinstance(body,dict):
                body=json.dumps(body).encode()
            revision=f'{previous[0]}.{previous[1]}' if previous else None
            return sql('SELECT * FROM webos_files.accept_transfer(%s,%s,%s,%s,%s)',
                       ([path],previous[2] if previous else None,body,sha256(body).hexdigest(),revision)).fetchone()

        def read(path, row):
            return sql('SELECT webos_files.open_generated(%s,%s,%s)',([path],*row[:2])).fetchone()[0]

        def refused(state, operation):
            try:
                with db.transaction():
                    operation()
            except psycopg.Error as error:
                assert error.sqlstate==state,str(error)
            else:
                raise AssertionError('Invalid Inventory operation was accepted')

        owner, other, ordinary=account(True),account(True),account(False)
        picture=b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jOioAAAAASUVORK5CYII=')
        photo_path='inventory/images/inventory-lot-test.webp'
        names=[]
        with signed(owner):
            reopened={}
            for index,(name,raw) in enumerate(fixtures.items()):
                path=f'{index}.stockroom'; original=b64decode(raw)
                first=save(path,original)
                body=read(path,first)
                canon=json.loads(body)
                assert first[1:]==(1,sha256(body).hexdigest(),len(body),True,False)
                assert canon['backup']==json.loads(original)['backup'] and 'journal' not in canon
                assert canon['workspace']=={'restorePoints':[],'stocktake':None,'takeout':None}
                assert save(path,body,first)==first
                reopened[name]=(path,first,body,original)
                names.append(name)
            path, first, first_bytes, original=reopened['06-beekeeper/Stock - Reference.stockroom']
            candidate=json.loads(first_bytes)
            products=candidate['backup']['data']['products']
            shelf=candidate['backup']['data']['locations'][0]['id']
            new=deepcopy(products[0]); new.update(id='inventory-lot-test',name='Wax',sku='WAX-TEST',unit='kg',
                trackExpiry=True,quantity=3.125,stock={shelf:3.125},locationId=shelf,price=12.51,imagePath=photo_path,
                lots={shelf:[{'date':'2027-06-11','qty':1.125},{'date':'','qty':2}]})
            products.append(new)
            candidate['photos']=[{'path':photo_path,'type':'image/png','size':len(picture)}]
            candidate['files']={photo_path:b64encode(picture).decode()}
            archived=deepcopy(candidate['backup']); archived['exportedAt']=1796120000000
            candidate['workspace']={'stocktake':{'rows':[{'productId':new['id'],'expected':3.125,'counted':None}]},
                'takeout':{'lines':[{'id':'draft-line','productId':new['id'],'qty':1.001}]},
                'restorePoints':[{'id':'retained','reason':'before-adjustment','backup':archived}]}
            later=save(path,candidate,first)
            later_bytes=read(path,later)
            assert later[0]==first[0] and later[1]==2 and json.loads(later_bytes)==candidate
            refused('WF409',lambda:save(path,candidate,first))

            for key, value in [('quantity',3.126),('unit','each'),('price',12.511),('locationId','unowned-shelf')]:
                broken=deepcopy(candidate); broken['backup']['data']['products'][-1][key]=value
                refused('22023',lambda:save(path,broken,later))
            broken=deepcopy(candidate); broken['backup']['data']['products'][-1]['lots'][shelf][0]['qty']=1
            refused('22023',lambda:save(path,broken,later))
            broken=deepcopy(candidate); broken['photos'][0]['size']+=1
            refused('22023',lambda:save(path,broken,later))
            broken=json.loads(original); broken['app']='accounting'
            refused('22023',lambda:save('wrong.stockroom',broken))
            broken=json.loads(original)
            next(value for key,value in broken['journal'] if key=='inv:products:v2')[0]['quantity']+=1
            refused('22023',lambda:save('diverging.stockroom',broken))
            transfer=next(row for row in candidate['backup']['data']['activity'] if row.get('transfer'))
            corrected=deepcopy(candidate)
            correction=deepcopy(transfer)
            correction.update(id='transfer-correction-test',transfer=False,correctsTransferId=transfer['id'],moved=1,
                              locationId=transfer['toLocationId'],toLocationId=transfer['locationId'])
            corrected['backup']['data']['activity'].insert(0,correction)
            with db.transaction(force_rollback=True):
                assert json.loads(read(path,save(path,corrected,later)))==corrected
            correction['correctsTransferId']='wrong-transfer'
            refused('22023',lambda:save(path,corrected,later))
            correction.update(correctsTransferId=transfer['id'],moved=transfer['moved']+1)
            refused('22023',lambda:save(path,corrected,later))
            assert read(path,later)==later_bytes
            refused('42501',lambda:sql('SELECT 1 FROM webos_inventory.stock_fact LIMIT 1'))

        with signed(other):
            refused('WF409',lambda:read(path,later))
            assert read(path,save(path,later_bytes))==later_bytes
        with signed(ordinary):
            if registered:
                refused('WF409',lambda:read(path,later))
                assert json.loads(read('outside.stockroom',save('outside.stockroom',original)))['backup']==json.loads(original)['backup']
            else:
                refused('42501',lambda:save('outside.stockroom',original))

        history=sql('SELECT ordinal,codec,opaque_digest,webos_files.revision_bytes(subject,id,ordinal) '
                    'FROM webos_files.revision WHERE (subject,id)=(%s,%s) ORDER BY ordinal',(owner[0],first[0])).fetchall()
        assert history==[(1,'inventory/1-json-1',None,first_bytes),(2,'inventory/1-json-1',None,later_bytes)]
        stocks=sql("""SELECT scope,expires,quantity FROM webos_inventory.stock_fact
                      WHERE (subject,item,product)=(%s,%s,'inventory-lot-test') ORDER BY scope,expires""",
                   (owner[0],first[0])).fetchall()
        assert stocks==[('','',2000),('','2027-06-11',1125),('retained','',2000),('retained','2027-06-11',1125)]
        assert sql("""SELECT count(*) FROM webos_inventory.field_fact WHERE (subject,item)=(%s,%s)
                      AND path && ARRAY['k:products'] AND path && ARRAY['k:stock','k:lots','k:quantity']""",
                   (owner[0],first[0])).fetchone()==(0,)
        assert sql('SELECT bytes FROM webos_inventory.photo_fact JOIN webos_files.content USING(digest) '
                   'WHERE (subject,item,path)=(%s,%s,%s)',(owner[0],first[0],photo_path)).fetchone()==(picture,)
        assert sql('SELECT count(*) FROM webos_files.content WHERE digest=ANY(%s)',
                   ([sha256(b).hexdigest() for b in (original,first_bytes,later_bytes)],)).fetchone()==(0,)
        posting={}
        if posting_business:
            raw=b64decode(fixtures['06-beekeeper/Stock - Start.stockroom'])
            posting=verify_posting(sql,signed,login,save,read,refused,raw,posting_business,catalog=catalog)
        sql('SET CONSTRAINTS ALL IMMEDIATE')
        db.rollback()
        return {'legacyProjects':names,'acceptedEditions':len(history),'typedLotThousandths':stocks,
                'serializedStockroomBlobs':0,'originalImageBytesMatched':True,'staleAndMalformedSaveRejected':True,
                'outsideAccessDenied':True,'transferCorrectionValidated':True,'testDataRolledBack':True,**posting}


def verify_posting(sql,signed,login,save,read,refused,fixture,business,*,catalog=False):
    manager=login(sql("SELECT subject FROM webos_teams.member WHERE business=%s AND role='manager'",
                      (business,)).fetchone()[0],True)
    rows=sql("""SELECT line.quantity::int,e.route,a.actor,e.id FROM webos_pos.stock_event e
          JOIN webos_pos.till t USING(route) JOIN webos_pos.acceptance a USING(route,source_key)
          JOIN webos_pos.stock_line line ON line.event=e.id WHERE t.business=%s AND line.sku='NOTEBOOK'
          ORDER BY line.quantity""",(business,)).fetchall()
    assert [row[0] for row in rows]==[-3,-1,1],rows
    (_,route_a,worker_a,event_a),(_,route_b,worker_b,event_b),(_,return_route,_,return_event)=rows
    assert route_a==return_route and route_a!=route_b and worker_a!=worker_b
    worker=login(worker_a,True)
    name='Recorded sales stockroom.stockroom'
    items={}

    def revision(row):
        return f'{row[0]}.{row[1]}'

    def item(path):
        return items.setdefault(path,uuid4())

    def save_book(path,body,prior=None):
        if not catalog:
            return save(path,body,prior)
        payload=json.dumps(body).encode() if isinstance(body,dict) else body
        project, _, token, digest, size=sql('SELECT * FROM webos_inventory.save_project(%s,%s,%s,%s)',
            (item(path),path,revision(prior) if prior else None,payload)).fetchone()
        return project,int(token.rsplit('.',1)[1]),digest,size

    def read_book(path,row):
        if catalog:
            return sql('SELECT body FROM webos_inventory.open_project(%s,%s)',(item(path),revision(row))).fetchone()[0]
        return read(path,row)

    def current():
        if catalog:
            project, _, token, digest, size, _ = sql('SELECT * FROM webos_inventory.open_project(%s,NULL)',(item(name),)).fetchone()
            return project,int(token.rsplit('.',1)[1]),digest,size
        return sql('SELECT * FROM webos_files.file_info(%s)',([name],)).fetchone()

    def options():
        query='catalog_till_options' if catalog else 'till_options'
        return sql(f'SELECT webos_inventory.{query}(%s,%s)',(business,item(name) if catalog else [name])).fetchone()[0]

    def connect(row,route,shelf):
        query='connect_catalog_till' if catalog else 'connect_till'
        return sql(f'SELECT webos_inventory.{query}(%s,%s,%s,%s,%s)',
                   (business,item(name) if catalog else [name],revision(row),route,shelf)).fetchone()[0]

    def advance():
        return sql('SELECT webos_inventory.advance()').fetchone()[0]

    def status():
        query='catalog_posting_status' if catalog else 'posting_status'
        return sql(f'SELECT webos_inventory.{query}(%s,%s)',(business,item(name) if catalog else [name])).fetchone()[0]

    with signed(worker):
        refused('42501',options)
        assert advance() is None
        refused('42501',lambda:sql('SELECT webos_inventory.deliver(%s,%s)',(business,event_a)))

    with signed(manager):
        imported=save_book(name,fixture)
        doc=json.loads(read_book(name,imported))
        doc['projectId']=str(uuid4())
        products=doc['backup']['data']['products']
        a,b=(location['id'] for location in doc['backup']['data']['locations'])
        notebook=deepcopy(products[0]); notebook.update(id='notebook-for-pos',name='Pocket notebook',sku='NOTEBOOK',unit='each',
            trackExpiry=False,stock={a:1,b:2},quantity=3,locationId=a)
        products.append(notebook)
        name='Notebook till integration.stockroom'
        opening=save_book(name,doc)
        tills=options()['tills']
        assert {t['route'] for t in tills}=={str(route_a),str(route_b)}
        assert len({t['name'] for t in tills})==2 and all(t['name'] for t in tills)
        refused('22023',lambda:connect(opening,route_a,'missing-location'))
        assert connect(opening,route_a,a)==route_a and connect(opening,route_a,a)==route_a
        refused('WF409',lambda:connect(opening,route_a,b))
        assert advance()==0 and current()[:3]==opening[:3]
        failed=next(row for row in status() if row['event']==str(event_a))
        assert failed['revision'] is None and 'Insufficient stock' in failed['issue']
        assert advance()>0
        notebook.update(stock={a:10,b:2},quantity=12)
        supplied=save_book(name,doc,opening)
        refused('WF409',lambda:connect(opening,route_b,b))
        assert connect(supplied,route_b,b)==route_b

    sql("UPDATE webos_inventory.retry SET retry_after=clock_timestamp() WHERE event=%s",(event_a,))
    with signed(manager):
        for _ in range(3):
            assert advance()==0
        assert advance() is None
        accepted=current()
        assert accepted[1]==5
        rebuilt=json.loads(read_book(name,accepted))
        stored=next(p for p in rebuilt['backup']['data']['products'] if p['id']=='notebook-for-pos')
        assert stored['stock']=={a:8,b:1} and stored['quantity']==9
        history=[row for row in rebuilt['backup']['data']['activity'] if row['id'].startswith('pos-')]
        assert sorted(row['delta'] for row in history)==[-3,-1,1]
        proofs=status()
        assert {row['event'] for row in proofs}=={str(event_a),str(event_b),str(return_event)}
        assert all(row['revision'] and row['issue'] is None for row in proofs)
        assert next(row['original'] for row in proofs if row['event']==str(return_event))==str(event_a)
        refused('WF409',lambda:save_book(name,doc,accepted))
        altered=deepcopy(rebuilt)
        next(row for row in altered['backup']['data']['activity'] if row['id'].startswith('pos-'))['delta']=1000
        refused('WF409',lambda:save_book(name,altered,accepted))
        assert read_book(name,accepted)==read_book(name,current())
        copied=save_book('Reopened independent original.stockroom',doc)
        assert copied[0]!=accepted[0] and advance() is None and current()[:3]==accepted[:3]
    if catalog:
        with signed(worker):
            refused('WF404',lambda:sql('SELECT * FROM webos_inventory.open_project(%s,NULL)',(accepted[0],)))
        assert sql('SELECT count(*) FROM webos_files.location WHERE id=ANY(%s)',(list(items.values()),)).fetchone()==(0,)
        assert sql('SELECT count(*) FROM webos_files.revision WHERE id=ANY(%s) AND opaque_digest IS NOT NULL',
                   (list(items.values()),)).fetchone()==(0,)
    order=sql('SELECT event::text,ordinal FROM webos_inventory.delivery WHERE item=%s ORDER BY ordinal',
              (accepted[0],)).fetchall()
    assert len(order)==3 and dict(order)[str(event_a)]<dict(order)[str(return_event)]
    assert sql('SELECT count(*) FROM webos_inventory.retry WHERE event=%s',(event_a,)).fetchone()==(0,)
    tracked={'unit':'kg','trackExpiry':True,'quantity':4,'stock':{a:4},
             'lots':{a:[{'date':'2027-06-11','qty':1.25},{'date':'2027-07-01','qty':1.75},{'date':'','qty':1}]}}
    after_sale=sql('SELECT webos_inventory.apply_movement(%s::jsonb,%s,-1.5,1)',(json.dumps(tracked),a)).fetchone()[0]
    assert after_sale['lots'][a]==[{'date':'2027-07-01','qty':1.5},{'date':'','qty':1}]
    after_return=sql('SELECT webos_inventory.apply_movement(%s::jsonb,%s,0.125,2)',(json.dumps(after_sale),a)).fetchone()[0]
    assert after_return['lots'][a]==[{'date':'2027-07-01','qty':1.5},{'date':'','qty':1.125}]
    return {'catalogStockroom':catalog,'stockMovements':[-3,-1,1],'closingLocationBalances':[8,1],'receivingRevisions':[3,4,5],
            'insufficientStockRetried':True,'nonRestockReturnOmitted':True,'repeatDeliveryAndCopyDidNotApplyAgain':True,
            'finishedPostingProtectedFromReplace':True,'measuredExpirySaleAndReturnMatched':True}


if __name__=='__main__':
    print(json.dumps(verify(sys.argv[1],json.load(sys.stdin),sys.argv[2] if len(sys.argv)>2 else None),indent=2))
