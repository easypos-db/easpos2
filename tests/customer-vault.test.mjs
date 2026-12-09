import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const ui=fs.readFileSync(new URL('../public/ui.js',import.meta.url),'utf8');
const start=ui.indexOf("const LOCAL_CUSTOMERS_KEY='easypos_local_customers_v1',");
const end=ui.indexOf('function renderNav()',start);
assert.ok(start>=0&&end>start,'browser customer archive helpers are present');
function vault(){
  const values=new Map();
  const context={localStorage:{getItem:key=>values.get(key)||null,setItem:(key,value)=>values.set(key,String(value)),removeItem:key=>values.delete(key)},crypto:{randomUUID:()=>String(Math.random())},fetch:()=>{throw new Error('unexpected network request')},Date,Set,JSON,String,Number,Math,Array};
  vm.runInNewContext(ui.slice(start,end)+';globalThis.vault={getLocalCustomers,saveLocalCustomer,captureOrderCustomers,getCustomerArchive,LOCAL_CUSTOMERS_KEY};',context);
  return context.vault;
}
test('browser customer archive merges imported and incoming customers without any network access',async()=>{
  const store=vault();
  assert.equal(store.LOCAL_CUSTOMERS_KEY,'easypos_local_customers_v1');
  assert.equal(store.saveLocalCustomer({name:'Ege T',phone:'',address:'Test Sokak 3',orderCount:4}),true);
  await store.captureOrderCustomers([
    {id:42,serviceType:'package',customer:'Ege T',phone:'',area:'Test Sokak 3',platform:'Trendyol',created:1000},
    {id:42,serviceType:'package',customer:'Ege T',phone:'',area:'Test Sokak 3',platform:'Trendyol',created:1000},
    {id:43,serviceType:'pickup',customer:'Ege T',phone:'',area:'Test Sokak 3',platform:'Restoran',created:2000},
    {id:44,serviceType:'table',customer:'Masa 2',phone:'',area:'Salon',platform:'Restoran',created:3000},
  ]);
  const rows=await store.getCustomerArchive();
  assert.equal(rows.length,1);
  assert.equal(rows[0].orderCount,6);
  assert.equal(rows[0].phone,'');
  assert.equal(rows[0].platform,'Restoran');
  assert.deepEqual(Array.from(rows[0].platforms).sort(),['Restoran','Trendyol']);
});
test('customers without phones remain separate by name and address, tables are excluded',()=>{
  const store=vault();
  store.saveLocalCustomer({name:'Ayça F',phone:'',address:'Adres 1'});
  store.saveLocalCustomer({name:'Ayça F',phone:'',address:'Adres 2'});
  store.saveLocalCustomer({name:'Masa 1',phone:'',address:'Salon'});
  assert.equal(store.getLocalCustomers().length,2);
});

test('incoming orders are not collected until this browser has opted into the local archive',async()=>{
  const store=vault();
  await store.captureOrderCustomers([{id:9,serviceType:'package',customer:'Private Customer',phone:'5551234567',area:'Private Address',platform:'Trendyol'}]);
  assert.equal(store.getLocalCustomers().length,0);
});
