// Public, untrusted exchange of Bitcoin trade proposals. Only counterparties can sign.
// Finalized trades can be replayed independently of this directory using their exported order file.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Psbt } from 'bitcoinjs-lib';
import { sharedRequest } from './shared-origin.mjs';
const route='/api/mainnet/bitcoin-orders';
const address=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const hash=/^[a-f0-9]{64}$/;
const inscription=/^[a-f0-9]{64}i0$/;
const err=(msg, status=400)=>Object.assign(Error(msg),{status});
async function input(req) {
  if(req.headers['content-type']?.split(';')[0] !== 'application/json') throw err('Send a JSON order.');
  let size=0; const chunks=[];
  for await (const b of req) {size+=b.length;if(size>192*1024)throw err('Order file is too large.',413);chunks.push(b);}
  try{return JSON.parse(Buffer.concat(chunks).toString());}catch{throw err('Invalid JSON order.');}
}
function validOrder(o,bitcoinGenesis) {
  if(!o || o.format!=='satfold/bitcoin-order/1' || !inscription.test(o.inscriptionId) || !address.test(o.mint) ||
    o.fill?.bitcoinGenesis!==bitcoinGenesis || o.inventory?.bitcoinGenesis!==bitcoinGenesis || o.inventory?.mint!==o.mint || o.fill?.mint!==o.mint || !Array.isArray(o.funding) || o.funding.length!==1 || !/^[a-f0-9]+$/.test(o.funding[0]?.rawTransaction||'') ||
    typeof o.psbtBase64!=='string') throw err('Invalid Bitcoin sale order.');
  const psbt=Psbt.fromBase64(o.psbtBase64);
  if(psbt.inputCount!==2 || psbt.txOutputs.length<3 || psbt.txOutputs.length>5) throw err('Unexpected transaction layout.');
  return createHash('sha256').update(psbt.data.globalMap.unsignedTx.toBuffer()).digest('hex');
}
export function createBitcoinOrders(root,{service=null,requireNative,bitcoinGenesis='000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f'}={}) {
  if(service && typeof requireNative!=='function') throw Error('Public orders require a release-pinned launch directory.');
  let db;
  function database() {
    if(!db){mkdirSync(root,{recursive:true,mode:0o700});db=new DatabaseSync(join(root,'bitcoin-orders.sqlite'));db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, mint TEXT NOT NULL, body TEXT NOT NULL, txid TEXT UNIQUE, signed TEXT, created INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS orders_mint ON orders(mint,created);');}
    return db;
  }
  function reply(res,status,value){res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(value));}
  async function serve(req,res,next) {
    if(req.url?.split('?')[0]!==route)return next?.();
    try {
      const {url,pins}=sharedRequest(req,service);
      if(req.method==='GET'){
        if(url.searchParams.has('txid')){
          const txid=url.searchParams.get('txid');if(!hash.test(txid))throw err('Invalid transaction ID.');
          const row=database().prepare('SELECT body FROM orders WHERE txid=?').get(txid);
          if(!row)throw err('The Bitcoin spend has no published sale record here. Import the parties’ matching order file to recover it.',404);
          const order=JSON.parse(row.body);
          if(pins)requireNative(order.mint,order.inscriptionId,pins);
          return reply(res,200,order);
        }
        const mint=url.searchParams.get('mint');if(!address.test(mint))throw err('Specify the launch mint.');
        if(pins)requireNative(mint,null,pins);
        const rows=database().prepare('SELECT id,body,txid,signed FROM orders WHERE mint=? AND created>? ORDER BY created DESC LIMIT 24').all(mint,Date.now()-86400000);
        return reply(res,200,rows.map(r=>({id:r.id,order:JSON.parse(r.body),txid:r.txid,signed:r.signed})));
      }
      if(req.method!=='POST' || req.headers.origin!==url.origin)throw err('A same-origin request is required.',403);
      const payload=await input(req);
      if(pins)requireNative(payload?.order?.mint,payload?.order?.inscriptionId || '',pins);
      const id=validOrder(payload.order,bitcoinGenesis);
      const db=database();
      if(payload.signed) {
        const {Transaction}=await import('bitcoinjs-lib');
        const tx=Transaction.fromHex(payload.signed);
        const p=Psbt.fromBase64(payload.order.psbtBase64);
        const skeleton=tx.clone();
        for(let i=0;i<skeleton.ins.length;i++){skeleton.setInputScript(i,new Uint8Array());skeleton.setWitness(i,[]);}
        if(!tx.hasWitnesses() || Buffer.compare(skeleton.toBuffer(),Buffer.from(p.data.globalMap.unsignedTx.toBuffer()))!==0)throw err('Signed transaction differs from the original order.');
        // Final records are durable. Do not let a different witness replace the first stored wire.
        const record=db.prepare('SELECT body,signed FROM orders WHERE id=?').get(id);
        if(!record)throw err('Publish the reviewed order first.',409);
        const saved=JSON.parse(record.body);
        const {verifyAllocationFill}=await import('../mainnet/bitcoin-allocation.mjs');
        verifyAllocationFill({inventory:saved.inventory,fill:saved.fill,funding:saved.funding,rawTransaction:payload.signed,settlementHeight:saved.fill.quoteHeight});
        if(record.signed && record.signed!==payload.signed)throw err('Another signature is already stored. Inspect the transaction ID.',409);
        db.prepare('UPDATE orders SET signed=?,txid=? WHERE id=?').run(payload.signed,tx.getId(),id);
        return reply(res,200,{id,txid:tx.getId()});
      }
      // New orders require a real buyer signature; read-only lookups and simulations cannot fill the book.
      const { validateBuyerOrderSignature }=await import('../mainnet/bitcoin-checkout.mjs');
      await validateBuyerOrderSignature(payload.order);
      db.prepare('DELETE FROM orders WHERE signed IS NULL AND created<?').run(Date.now()-86400000);
      const existing=db.prepare('SELECT body FROM orders WHERE id=?').get(id);
      if(!existing && db.prepare('SELECT COUNT(*) AS n FROM orders WHERE mint=? AND signed IS NULL').get(payload.order.mint).n>=128)throw err('This market has reached its open order limit.',429);
      if(!existing && db.prepare('SELECT COUNT(*) AS n FROM orders WHERE signed IS NULL').get().n>=1024)throw err('The order directory is busy.',429);
      db.prepare('INSERT OR IGNORE INTO orders(id,mint,body,created) VALUES (?,?,?,?)').run(id,payload.order.mint,JSON.stringify(payload.order),Date.now());
      reply(res,200,{id});
    } catch(e){reply(res,e.status||400,{error:e.message||'The order could not be processed.'});}
  }
  serve.close=()=>{db?.close();db=undefined;};return serve;
}
