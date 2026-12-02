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
            sql("INSERT INTO webos_files.released_app VALUES('inventory') ON CONFLICT DO NOTHING")
            sql('INSERT INTO webos_teams.registered_access VALUES(true) ON CONFLICT DO NOTHING')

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


def verify_retirement(database, stockroom, opening, closing, *, catalog=False, migration=None):
    expected = ('webos_qa_retired_pos_package01',239) if migration else ('webos_qa_retired_inventory_package01',240)
    if database != expected[0]:
        raise ValueError('Use the isolated Inventory retirement restore')
    checks=[]
    with psycopg.connect(dbname=database) as db:
        sql=db.execute
        sql("SET LOCAL statement_timeout='65s'")
        assert sql('SELECT count(*) FROM webos_release.migration').fetchone()==(expected[1],)
        if migration:
            sql('SET LOCAL ROLE webos_live_migrator')
            sql(migration)
            sql('RESET ROLE')
        epochs=sql('SELECT t.epoch::text,a.epoch::text FROM webos_files.tree_authority t '
                   'CROSS JOIN webos_files.admission_authority a').fetchone()

        def one(query,*args):
            return sql(query,args).fetchone()[0]

        def check(label,value):
            assert value,label
            checks.append(label)

        def deny(label,state,action):
            try:
                with db.transaction():
                    action()
            except psycopg.Error as error:
                assert error.sqlstate==state,(label,str(error))
            else:
                raise AssertionError(label)
            checks.append(label)

        def account():
            subject,sid='user:'+str(uuid4()),str(uuid4())
            x,y=(secrets.token_urlsafe(32) for _ in range(2))
            sql('INSERT INTO webos_identity.account(subject,username,password_hash,created) VALUES(%s,%s,%s,1)',
                (subject,'qastock'+uuid4().hex[:12],'synthetic-unusable-hash'))
            sql('INSERT INTO webos_identity.registered_session VALUES(%s,%s,%s,0,%s,%s,%s)',
                (secrets.token_urlsafe(32),sid,subject,int(time.time())+1600,x,y))
            return subject,sid,x,y,*epochs

        @contextmanager
        def signed(identity, ready=True):
            with db.transaction():
                sql('SET LOCAL ROLE webos_live_files')
                assert sql('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user').fetchone()==(False,False)
                for key,value in zip(('subject','session','key_x','key_y','tree_epoch','admission_epoch'),identity,strict=True):
                    sql('SELECT set_config(%s,%s,true)',('webos_files.'+key,value))
                if ready and one('SELECT webos_files.open_home()')=='pending':
                    sql("SELECT webos_files.finish_tree_home(ARRAY['Documents'])")
                yield
                sql('RESET ROLE')

        def renewal(query,*args):
            with db.transaction():
                sql('SET LOCAL ROLE webos_live_renewal')
                assert sql('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user').fetchone()==(False,False)
                result=one(query,*args)
                sql('RESET ROLE')
                return result

        def token(row):
            return f'{row[0]}.{row[1]}'

        def catalog_info(row):
            item,_,revision,digest,size=row[:5]
            return item,int(revision.rsplit('.',1)[1]),digest,size

        def save(schema,name,doc,previous=None):
            body=json.dumps(doc).encode()
            if catalog:
                return catalog_info(sql(f'SELECT * FROM {schema}.save_project(%s,%s,%s,%s)',
                                        (previous[0] if previous else uuid4(),name,token(previous) if previous else None,body)).fetchone())
            return sql('SELECT * FROM webos_files.accept_transfer(%s,%s,%s,%s,%s)',
                       ([name],previous[2] if previous else None,body,sha256(body).hexdigest(),
                        token(previous) if previous else None)).fetchone()[:4]

        def read(schema,name,row):
            if catalog:
                return one(f'SELECT body FROM {schema}.open_project(%s,%s)',row[0],token(row))
            return one('SELECT webos_files.open_generated(%s,%s,%s)',[name],*row[:2])

        def head(schema,name,item):
            if catalog:
                return catalog_info(sql(f'SELECT * FROM {schema}.open_project(%s,NULL)',(item,)).fetchone())
            return sql('SELECT * FROM webos_files.file_info(%s)',([name],)).fetchone()[:4]

        owner,worker,outsider=account(),account(),account()
        subject=owner[0]
        business=uuid4()
        app='webos_inventory'
        room='Market stockroom.stockroom'
        share_name='Shared market count.stockroom'
        ledger_name='Market till ledger.accountingbook'
        till_name='Current notebook till.posregister'
        private_name='Private count draft.stockroom'
        photo_path='inventory/images/stock-count-wax.webp'
        draft_photo_path='inventory/images/notebook-for-pos.webp'
        picture=b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jOioAAAAASUVORK5CYII=')
        private_picture=picture+uuid4().bytes
        old_picture=sha256(picture).hexdigest()
        new_picture=sha256(private_picture).hexdigest()
        collection={k:[] for k in one('SELECT webos_accounting.collections()')}
        collection['accounts']=[{'id':'cash','type':'bank'},{'id':'sales','type':'income'}]
        ledger={'app':'accounting','version':1,'projectId':str(uuid4()),'backup':{
            'format':'puter-bookkeeping-backup','version':1,'settings':{'currency':'USD'},'collections':collection}}
        account_map=json.dumps({'cash':'cash','sales':'sales'})
        sku_map=json.dumps({opening['backup']['products'][0]['id']:'NOTEBOOK'})

        def connect_till(name,row,book):
            if catalog:
                return one('SELECT webos_pos.connect_catalog_till(%s,NULL,%s,%s,NULL,%s,%s,%s,%s::jsonb,%s::jsonb)',
                           business,row[0],token(row),book[0],token(book),'@primary',account_map,sku_map)
            return one('SELECT webos_pos.connect_till(%s,%s,%s,%s,%s,%s,%s::jsonb,%s::jsonb)',
                       business,[name],token(row),[ledger_name],token(book),'@primary',account_map,sku_map)

        def connect_stock(name,row,route,shelf):
            key='connect_catalog_till' if catalog else 'connect_till'
            return one(f'SELECT webos_inventory.{key}(%s,%s,%s,%s,%s)',business,
                       row[0] if catalog else [name],token(row),route,shelf)

        def till_decisions(name,row):
            operation='catalog_till_status' if catalog else 'till_status'
            return one(f'SELECT webos_pos.{operation}(%s,%s)',business,
                       row[0] if catalog else [name])['decisions']

        def ordinals(row):
            return [r[0] for r in sql('SELECT ordinal FROM webos_files.revision WHERE (subject,id)=(%s,%s) ORDER BY ordinal',
                                      (subject,row[0]))]

        def exact(row):
            body=one('SELECT webos_files.revision_bytes(%s,%s,%s)',subject,*row[:2])
            assert (sha256(body).hexdigest(),len(body))==row[2:4],row
            return json.loads(body)

        with signed(owner):
            one("SELECT webos_teams.create_business(%s,'Synthetic market stockroom')",business)
            one('SELECT webos_teams.set_worker(%s,%s,true)',business,worker[0])
            initial=save(app,room,stockroom)
            marked=json.loads(read(app,room,initial))
            data=marked['backup']['data']
            shelf=data['locations'][0]['id']
            notebook=dict(deepcopy(data['products'][0]),id='notebook-for-pos',name='Pocket notebook',
                          sku='NOTEBOOK',unit='each',trackExpiry=False,stock={shelf:10},quantity=10,locationId=shelf)
            wax=dict(deepcopy(data['products'][0]),id='stock-count-wax',name='Cold-set wax',sku='COUNT-WAX',unit='kg',
                     trackExpiry=True,stock={shelf:3.125},quantity=3.125,locationId=shelf,imagePath=photo_path,
                     lots={shelf:[{'date':'2027-06-11','qty':1.125},{'date':'','qty':2}]})
            data['products'] += [notebook,wax]
            transfer=next(a for a in data['activity'] if a.get('transfer'))
            data['activity'].remove(transfer)
            data.setdefault('archives',{}).setdefault(transfer['localDate'][:7],[]).append(transfer)
            counted={'id':'accepted-market-count','scope':{'locationId':shelf},'startedAt':1796001000000,
                     'committedAt':1796002000000,'total':1,'counted':1,'skipped':0,'matched':1,'adjusted':0,
                     'varied':0,'unitsOver':0,'unitsShort':0,'measured':0,'value':0,'lines':[]}
            data['stocktakes'].append(counted)
            marked['photos']=[{'path':photo_path,'type':'image/png','size':len(picture)}]
            marked['files']={photo_path:b64encode(picture).decode()}
            counted_row=save(app,room,marked,initial)
            check('The completed count, archived transfer and exact lot sizes reopen together',
                  json.loads(read(app,room,counted_row))==marked)

            book=save('webos_accounting',ledger_name,ledger)
            till=save('webos_pos',till_name,opening)
            main_route=connect_till(till_name,till,book)
            check('The physical stockroom receives the selected managed till route',
                  connect_stock(room,counted_row,main_route,shelf)==main_route)
            sale_doc=json.loads(read('webos_pos',till_name,till))
            sale=next(row for day in closing['backup']['sales'].values() for row in day if row['type']=='sale')
            sale_doc['backup']['sales'][sale['date'][:7]]=[sale]
            sale_doc['backup']['settings']['nextReceipt']=sale['number']+1
            save('webos_pos',till_name,sale_doc,till)
            stock_event,=[r['stockEvent'] for r in till_decisions(till_name,till)]
            check('One signed sale posts its journal and then applies one stock delivery',
                  one('SELECT webos_accounting.advance()')==0 and one('SELECT webos_inventory.advance()')==0
                  and one('SELECT webos_inventory.advance()') is None)
            posted=head(app,room,counted_row[0])
            received=json.loads(read(app,room,posted))
            rebuilt=next(p for p in received['backup']['data']['products'] if p['id']==notebook['id'])
            check('The posted sale takes the mapped shelf from ten notebooks to nine',
                  rebuilt['quantity']==9 and rebuilt['stock']=={shelf:9})

            pure=deepcopy(marked)
            pure['projectId']=str(uuid4())
            pure['workspace']={'stocktake':{'rows':[{'productId':notebook['id'],'counted':None}]},
                               'takeout':None,'restorePoints':[]}
            pure_data=pure['backup']['data']
            for name in ('activity','orders','stocktakes','snapshots'):
                pure_data[name]=[]
            pure_data.pop('archives',None)
            pure_data['products']=[dict(notebook,quantity=0,stock={},imagePath=draft_photo_path)]
            pure['photos']=[{'path':draft_photo_path,'type':'image/png','size':len(private_picture)}]
            pure['files']={draft_photo_path:b64encode(private_picture).decode()}
            private=save(app,private_name,pure)
            purchasing_name='Supplier history.stockroom'
            purchasing=deepcopy(pure)
            purchasing['projectId']=str(uuid4())
            purchasing['photos']=[]
            purchasing['files']={}
            purchasing['workspace']={'stocktake':None,'takeout':None,'restorePoints':[]}
            purchasing['backup']['data']['products'][0].pop('imagePath')
            order={'id':'order-mkt-01','supplierId':None,'supplierName':'Fictional wholesaler','reference':'MKT-01',
                   'status':'ordered','createdAt':1796001000000,'orderedAt':1796001000000,'receivedAt':None,
                   'lines':[{'productId':notebook['id'],'unit':'each','qty':15,'received':0}]}
            purchasing['backup']['data']['orders']=[order]
            ordered=save(app,purchasing_name,purchasing)
            order['status']='cancelled'
            order['cancelledAt']=1796002000000
            cancelled=save(app,purchasing_name,purchasing,ordered)
            history_till='Imported historic till.posregister'
            historic=deepcopy(closing)
            historic['projectId']=str(uuid4())
            historic['shop'].update(id='historic-import',name='Historic notebook till')
            imported=save('webos_pos',history_till,historic)
            dormant=connect_till(history_till,imported,head('webos_accounting',ledger_name,book[0]))
            assert connect_stock(private_name,private,dormant,shelf)==dormant
            check('Opening history kept a till origin without issuing a second stock event',
                  till_decisions(history_till,imported)==[])

            newer=deepcopy(received)
            newer['workspace']['stocktake']={'rows':[{'productId':wax['id'],'expected':3.125,'counted':None}]}
            newer['workspace']['takeout']={'lines':[{'id':'draft-wax','productId':wax['id'],'qty':0.125}]}
            newer['photos'][0]['size']=len(private_picture)
            newer['files'][photo_path]=b64encode(private_picture).decode()
            draft=save(app,room,newer,posted)
            check('The private count changes the revision and retains its temporary photo before cleanup',
                  draft[1]>posted[1] and json.loads(read(app,room,draft))==newer)
            shared=save(app,share_name,received)
            if catalog:
                granted=one("SELECT webos_teams.share_app_document('inventory',%s,%s,%s,%s,'edit')",
                            business,shared[0],token(shared),worker[0])
            else:
                granted=one("SELECT webos_teams.share_document('inventory',%s,%s,%s,%s,'edit')",
                            business,[share_name],token(shared),worker[0])
            deny('Files runtime cannot purge Inventory project facts','42501',lambda:one(
                'SELECT webos_inventory.purge_private_project(%s,%s)',subject,private[0]))

        def purge():
            return renewal('SELECT webos_credit.purge_retired_files(%s)',subject)

        deny('Renewal cannot clean an active stockroom owner','42501',purge)
        one('SELECT webos_credit.finish_signup(%s)',subject)
        charge=str(uuid4())
        one("SELECT webos_ledger.reserve_charge(%s,%s,9801,'Synthetic previous charge')",charge,subject)
        one("SELECT webos_ledger.finish_charge(%s,%s,'posted')",charge,subject)
        due=one('UPDATE webos_credit.account_lifetime SET paid_through='
                'floor(extract(epoch FROM clock_timestamp()))-60 WHERE subject=%s RETURNING paid_through',subject)
        check('The manager can retire after both destinations acknowledge the sale',
              renewal('SELECT webos_credit.process_due(%s,%s)',subject,due)=='retiring')
        check('Only the explicitly shared stockroom enters the team archive',sql(
            "SELECT project,ordinal,digest FROM webos_teams.retired_project_entry WHERE subject=%s AND kind='inventory'",(subject,)
        ).fetchall()==[(granted,shared[1],shared[2])])
        swept=purge()
        assert swept['removed']>=1 and swept['deferred']==0,swept
        check('The private stockroom, its unused Stock link and temporary image are removed',
              not ordinals(private) and not one('SELECT EXISTS(SELECT FROM webos_inventory.till_route WHERE route=%s)',dormant)
              and not one('SELECT EXISTS(SELECT FROM webos_inventory.till_product WHERE route=%s)',dormant)
              and not one('SELECT EXISTS(SELECT FROM webos_files.content WHERE digest=%s)',new_picture))
        check('The historical till and its Accounting origin survive Stock unlinking',
              exact(imported)['backup']['sales'] and one('SELECT EXISTS(SELECT FROM webos_pos.till WHERE route=%s)',dormant))
        check('A placed purchase order and its cancellation survive even in an empty stockroom',
              ordinals(cancelled)==[ordered[1],cancelled[1]]
              and exact(ordered)['backup']['data']['orders'][0]['status']=='ordered'
              and exact(cancelled)['backup']['data']['orders'][0]['status']=='cancelled')
        check('Only the initial stock, applied count and delivered sale editions survive in the private stockroom',
              ordinals(posted)==[initial[1],counted_row[1],posted[1]])
        for kept in (initial,counted_row,posted,shared):
            exact(kept)
        checks.append('All retained inventory editions reconstruct their exact pre-retirement bytes')
        check('The accepted count, archived transfer and both lots stay unchanged',
              exact(counted_row)['backup']['data']['stocktakes']==[counted]
              and exact(posted)['backup']['data']['archives']==received['backup']['data']['archives']
              and sql('SELECT expires,quantity FROM webos_inventory.stock_fact WHERE (subject,item,scope,product)=(%s,%s,'
                      '%s,%s) AND until IS NULL ORDER BY expires',(subject,posted[0],'',wax['id'])).fetchall()
              ==[('',2000),('2027-06-11',1125)])
        check('Original receipt data and image bytes remain available at the delivered edition',
              one('SELECT bytes FROM webos_files.content WHERE digest=%s',old_picture)==picture
              and one('SELECT ordinal FROM webos_inventory.delivery WHERE event=%s',stock_event)==posted[1]
              and one('SELECT count(*) FROM webos_inventory.delivery_entry WHERE event=%s',stock_event)==1)
        with signed(owner, ready=False):
            deny('The retired manager cannot reopen the archived project from the old session','42501',
                 lambda:read(app,room,posted))
        with signed(outsider):
            deny('An unrelated account cannot copy an archived stockroom','42501',lambda:one(
                "SELECT webos_teams.take_app_document('inventory',%s,%s,'Guessed project',%s)",business,granted,uuid4()))
        with signed(worker):
            check('The worker’s prior edit grant is now a read-only archive',sql(
                "SELECT project,permission,catalog FROM webos_teams.document_sources('inventory')"
            ).fetchall()==[(granted,'read',catalog)])
            copy_name='Recovered market count.stockroom'
            if catalog:
                copied=one("SELECT webos_teams.take_app_document('inventory',%s,%s,%s,%s)",business,granted,copy_name,uuid4())
                body=one('SELECT body FROM webos_inventory.open_project(%s,NULL)',copied)
                edit=lambda:one("SELECT webos_teams.submit_app_document('inventory',%s,%s,%s,%s,%s)",
                                business,granted,copied,f'{copied}.1',token(shared))
            else:
                copied=one("SELECT webos_teams.take_document('inventory',%s,%s,%s,%s)",business,granted,copy_name,uuid4())
                body=one('SELECT webos_files.open_generated(%s,%s,1)',[copy_name],copied)
                edit=lambda:one("SELECT webos_teams.submit_document('inventory',%s,%s,%s,%s,%s)",
                                business,granted,[copy_name],f'{copied}.1',token(shared))
            check('The worker reopens the exact previously shared accepted bytes',sha256(body).hexdigest()==shared[2])
            deny('The worker cannot submit a modification to the retired stockroom','42501',edit)
        check('A repeated cleanup leaves the archived evidence intact',purge()==dict(
            removed=0,directories=0,content=0,preserved=swept['preserved'],deferred=0))
        sql('SET CONSTRAINTS ALL IMMEDIATE')
        db.rollback()
    return {'checks':checks,'count':len(checks),'testDataRolledBack':True}


if __name__=='__main__':
    print(json.dumps(verify(sys.argv[1],json.load(sys.stdin),sys.argv[2] if len(sys.argv)>2 else None),indent=2))
